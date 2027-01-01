import express from 'express';
import type {
  DepartmentName,
  GoodsReceivedNote,
  GoodsReceivedNoteLine,
  GuestSearchResult,
  HandoverModuleScope,
  OperationalUnitName,
  PaymentMethod,
  PosRecipeCosting,
  PosTerminalProvider,
  RecipeIngredientLine,
  RoomChangeRecord,
  RoomStatus,
  SalesPointName,
  ShiftHandover,
  StaffRole,
  StaffUser,
  SupervisorUnit,
  TerminalPaymentDetails,
} from '../src/types/hotel.ts';
import {
  getSupervisorScope,
  getWaiterAllowedSalesPoints,
  getWaiterAllowedUnits,
  getWaiterDepartment,
  isLaundryReceptionist,
} from '../src/lib/supervisorScope.ts';
import {
  getBlockingHandoverForUser,
  getDepartmentForHandoverUnit,
  HANDOVER_INVENTORY_UNITS,
  HANDOVER_POS_UNITS,
} from '../src/lib/shiftHandover.ts';
import type { HotelDatabase } from './seed.ts';
import {
  createAuthMiddleware,
  createMfaChallenge,
  CSRF_COOKIE_NAME,
  decryptSensitive,
  encryptSensitive,
  evaluateStaffNetworkAccess,
  extractDeviceMetadata,
  generateCsrfToken,
  generateMfaSecretHex,
  hashPassword,
  isPrivilegedRole,
  maskSensitive,
  normalizeUsername,
  sanitizePlainText,
  sanitizeStaffUser,
  SESSION_COOKIE_NAME,
  signSessionToken,
  validatePasswordPolicy,
  validateUsername,
  verifyMfaChallengeToken,
  verifyPassword,
  type AuthedRequest,
} from './auth.ts';
import {
  broadcastRfidEvent,
  generateNextGrnNumber,
  getAllowedBranchIdsForUser,
  getDbSnapshot,
  getManagementSnapshot,
  getPublicCatalog,
  recalculateFolio,
  recordSecurityAudit,
  subscribeSse,
  touchActiveSession,
  withTransaction,
} from './db.ts';
import { pushStaffNotification, registerExtendedRoutes } from './routesExtensions.ts';
import {
  createMutationGuardMiddleware,
  registerDataProtectionRoutes,
} from './routesDataProtection.ts';
import {
  enqueueStaffWelcomeEmail,
  resolveSafeAppOrigin,
  scheduleOutboxDispatch,
  timingSafeTokenHashEqual,
} from './emailNotifications.ts';
import { buildScheduledCheckOutIso } from './seedExtensions.ts';
import {
  datesOverlap,
  diffDays,
  getLagosDateString,
  getLagosShiftDate,
  getLagosShiftDateFromIso,
  SHIFT_WINDOW_LABEL,
} from './time.ts';

const VALID_SUPERVISOR_UNITS: SupervisorUnit[] = [
  'Front Desk & Rooms',
  'Restaurant & Bar POS',
  'Laundry Desk',
  'Housekeeping',
  'Inventory & Store',
  'Finance & Accounts',
  'Maintenance & Utilities',
];

const VALID_OPERATIONAL_UNITS: OperationalUnitName[] = [
  'Front Desk',
  'Bar',
  'Main Restaurant',
  'Pool Bar',
  'Laundry Desk',
  'Housekeeping',
  'Inventory & Store',
  'Finance & Accounts',
  'Maintenance & Utilities',
];

function applyStaffUnitAssignment(
  target: {
    assignedUnit?: OperationalUnitName;
    department: DepartmentName;
    salesPoint?: SalesPointName;
    shiftAssignment: string;
  },
  unit: OperationalUnitName,
  shiftAssignment?: string
): void {
  target.assignedUnit = unit;
  switch (unit) {
    case 'Front Desk':
      target.department = 'Front Desk';
      target.salesPoint = 'Front Desk';
      break;
    case 'Bar':
      target.department = 'Bar';
      target.salesPoint = 'Sky Lounge Bar';
      break;
    case 'Main Restaurant':
      target.department = 'Restaurant';
      target.salesPoint = 'Main Restaurant';
      break;
    case 'Pool Bar':
      target.department = 'Bar';
      target.salesPoint = 'Pool Bar';
      break;
    case 'Laundry Desk':
      target.department = 'Laundry';
      target.salesPoint = 'Laundry Desk';
      break;
    case 'Housekeeping':
      target.department = 'Housekeeping';
      break;
    case 'Inventory & Store':
      target.department = 'Inventory';
      break;
    case 'Finance & Accounts':
      target.department = 'Finance';
      break;
    case 'Maintenance & Utilities':
      target.department = 'Maintenance';
      break;
  }
  if (shiftAssignment && String(shiftAssignment).trim()) {
    target.shiftAssignment = String(shiftAssignment).trim();
  }
}

function assertSupervisorUnit(user: StaffUser, allowedUnits: SupervisorUnit[]): void {
  if (user.role === 'Supervisor') {
    if (!user.supervisorUnit || !allowedUnits.includes(user.supervisorUnit)) {
      throw new Error(
        `Supervisor unit "${user.supervisorUnit || 'Unassigned'}" is not authorized for ${allowedUnits.join(' or ')} actions.`
      );
    }
  }
  if (
    isLaundryReceptionist(user) &&
    !allowedUnits.includes('Laundry Desk')
  ) {
    throw new Error('Laundry Receptionist accounts are restricted to Laundry Desk operations.');
  }
}

function assertNoBlockingHandover(
  db: HotelDatabase,
  user: StaffUser,
  moduleScope: HandoverModuleScope,
  allowedUnits?: OperationalUnitName[]
): void {
  const blocking = getBlockingHandoverForUser(db.shiftHandovers, user, moduleScope, allowedUnits);
  if (blocking) {
    throw new Error(
      `Shift Handover ${blocking.handoverRef} (${blocking.unit}) from ${blocking.outgoingStaffName} must be acknowledged before accessing ${moduleScope} operations.`
    );
  }
}

function attachTerminalPayment(
  db: HotelDatabase,
  salesPoint: SalesPointName,
  paymentMethod: PaymentMethod,
  terminalPayload: unknown,
  amountNgn: number,
  nowIso: string
): TerminalPaymentDetails | undefined {
  if (paymentMethod !== 'POS' || amountNgn <= 0) return undefined;
  if (!Array.isArray(db.posTerminals)) db.posTerminals = [];

  const raw = (terminalPayload && typeof terminalPayload === 'object' ? terminalPayload : {}) as {
    id?: string;
    terminalId?: string;
    provider?: PosTerminalProvider;
    rrn?: string;
    authCode?: string;
    cardScheme?: 'Verve' | 'Mastercard' | 'Visa';
    maskedPan?: string;
  };

  const requestedTerminal =
    (raw.id ? db.posTerminals.find((t) => t.id === raw.id) : undefined) ||
    (raw.terminalId ? db.posTerminals.find((t) => t.terminalId === raw.terminalId) : undefined);

  if (requestedTerminal && requestedTerminal.status === 'Maintenance') {
    throw new Error(`POS Terminal "${requestedTerminal.label}" is currently under Maintenance.`);
  }

  const terminal =
    requestedTerminal ||
    db.posTerminals.find((t) => t.salesPoint === salesPoint && t.status === 'Online') ||
    db.posTerminals.find((t) => t.status === 'Online');

  const cardScheme: 'Verve' | 'Mastercard' | 'Visa' =
    raw.cardScheme === 'Verve' || raw.cardScheme === 'Visa' || raw.cardScheme === 'Mastercard'
      ? raw.cardScheme
      : 'Mastercard';

  const cleanRrn =
    typeof raw.rrn === 'string' && raw.rrn.trim().length >= 6
      ? raw.rrn.trim().slice(0, 20)
      : String(Math.floor(400000000000 + Math.random() * 599999999999));

  const cleanAuth =
    typeof raw.authCode === 'string' && raw.authCode.trim().length >= 4
      ? raw.authCode.trim().slice(0, 12)
      : String(Math.floor(100000 + Math.random() * 899999));

  const cleanPan =
    typeof raw.maskedPan === 'string' && raw.maskedPan.trim().length >= 4
      ? raw.maskedPan.trim().slice(0, 19)
      : `**** ${Math.floor(1000 + Math.random() * 8999)}`;

  if (terminal) {
    terminal.settledCountToday = (terminal.settledCountToday || 0) + 1;
    terminal.settledVolumeTodayNgn = (terminal.settledVolumeTodayNgn || 0) + Math.round(amountNgn);
    terminal.lastBatchAt = nowIso;
  }

  return {
    terminalId: terminal?.terminalId || raw.terminalId || 'TID-20410900',
    terminalLabel: terminal?.label || `${salesPoint} POS Terminal`,
    provider: (raw.provider || terminal?.provider || 'Paystack Terminal') as PosTerminalProvider,
    rrn: cleanRrn,
    authCode: cleanAuth,
    cardScheme,
    maskedPan: cleanPan,
    settledAt: nowIso,
  };
}

function resolveMovementShiftMeta(
  db: HotelDatabase,
  staff: { id: string; name: string },
  isoTimestamp: string,
  issuedTo?: string
) {
  const shiftDate = getLagosShiftDateFromIso(isoTimestamp);
  const openShift = db.shiftReports.find(
    (s) => s.staffId === staff.id && s.shiftDate === shiftDate && s.status === 'Open'
  );
  return {
    staffId: staff.id,
    shiftDate,
    shiftRef: openShift?.shiftRef || `24H-${shiftDate}`,
    ...(issuedTo ? { issuedTo } : {}),
  };
}

export function createApiRouter() {
  const router = express.Router();
  const requireStaff = createAuthMiddleware(
    (id) => getDbSnapshot().staff.find((s) => s.id === id),
    (sid) => getDbSnapshot().sessions.find((s) => s.id === sid),
    (sid, idleMin) => touchActiveSession(sid, idleMin),
    () => getDbSnapshot().securityPolicy?.sessionIdleTimeoutMinutes || 30
  );

  router.get('/health', (_req, res) => {
    res.json({ ok: true, status: 'healthy', timestamp: new Date().toISOString() });
  });

  // Enterprise idempotency (duplicate prevention) & immutable audit hook
  // Authenticate first so unauthenticated callers can never probe cached idempotency keys.
  const staffAuthGate = requireStaff();
  router.use('/staff', (req: AuthedRequest, res, next) => {
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
      staffAuthGate(req, res, (err?: unknown) => {
        if (err) {
          next(err);
          return;
        }
        createMutationGuardMiddleware(req, res, next);
      });
      return;
    }
    next();
  });

  // ---------------------------------------------------------------------------
  // REAL-TIME SSE STREAM
  // ---------------------------------------------------------------------------
  router.get('/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, ts: new Date().toISOString() })}\n\n`);

    const unsubscribe = subscribeSse((event, data) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    });

    const keepAlive = setInterval(() => {
      res.write(': ping\n\n');
    }, 25000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  // ---------------------------------------------------------------------------
  // PUBLIC HOTEL ENDPOINTS (No private financial or other-guest PII exposure)
  // ---------------------------------------------------------------------------
  router.get('/public/catalog', (_req, res) => {
    res.json(getPublicCatalog());
  });

  router.get('/public/availability', (req, res) => {
    const checkIn = String(req.query.checkIn || '');
    const checkOut = String(req.query.checkOut || '');
    const guests = Math.max(1, Number(req.query.guests || 1));

    if (!/^\d{4}-\d{2}-\d{2}$/.test(checkIn) || !/^\d{4}-\d{2}-\d{2}$/.test(checkOut)) {
      res.status(400).json({ error: 'Valid checkIn and checkOut dates (YYYY-MM-DD) are required.' });
      return;
    }
    const nights = diffDays(checkIn, checkOut);
    if (nights < 1 || nights > 90) {
      res.status(400).json({ error: 'Stay duration must be between 1 and 90 nights.' });
      return;
    }

    const db = getDbSnapshot();
    const results = db.categories
      .filter((c) => c.capacity >= guests)
      .map((cat) => {
        const availableRooms = db.rooms.filter((room) => {
          if (room.categoryId !== cat.id) return false;
          if (room.status === 'Out of Service' || room.status === 'Under Maintenance') return false;
          const conflict = db.reservations.some(
            (r) =>
              r.roomId === room.id &&
              (r.status === 'Confirmed' || r.status === 'Checked In') &&
              datesOverlap(checkIn, checkOut, r.checkInDate, r.checkOutDate)
          );
          return !conflict;
        });

        return {
          category: cat,
          availableCount: availableRooms.length,
          nights,
          estimatedTotalNgn: cat.baseRateNgn * nights,
        };
      });

    res.json({ checkIn, checkOut, nights, guests, results });
  });

  router.post('/public/reservations', async (req, res) => {
    const {
      categoryId,
      checkInDate,
      checkOutDate,
      guestName,
      guestPhone,
      guestEmail,
      guestCount,
      depositNgn,
      paymentMethod,
    } = req.body ?? {};

    if (!categoryId || !checkInDate || !checkOutDate || !guestName || !guestPhone || !guestEmail) {
      res.status(400).json({ error: 'All guest details, room category, and dates are required.' });
      return;
    }
    const nights = diffDays(String(checkInDate), String(checkOutDate));
    if (nights < 1 || nights > 90) {
      res.status(400).json({ error: 'Check-out date must be at least 1 night after check-in.' });
      return;
    }

    try {
      const reservation = await withTransaction((db) => {
        const category = db.categories.find((c) => c.id === categoryId);
        if (!category) {
          throw new Error('Selected room category does not exist.');
        }
        const count = Math.max(1, Number(guestCount || 1));
        if (count > category.capacity) {
          throw new Error(`Guest count exceeds maximum capacity (${category.capacity}) for ${category.name}.`);
        }

        // Prevent double booking: find an unconflicted room
        const room = db.rooms.find((rm) => {
          if (rm.categoryId !== category.id) return false;
          if (rm.status === 'Out of Service' || rm.status === 'Under Maintenance') return false;
          const hasConflict = db.reservations.some(
            (r) =>
              r.roomId === rm.id &&
              (r.status === 'Confirmed' || r.status === 'Checked In') &&
              datesOverlap(String(checkInDate), String(checkOutDate), r.checkInDate, r.checkOutDate)
          );
          return !hasConflict;
        });

        if (!room) {
          throw new Error(`No ${category.name} rooms are available for ${checkInDate} to ${checkOutDate}.`);
        }

        const nightlyRateNgn = category.baseRateNgn;
        const roomSubtotalNgn = nightlyRateNgn * nights;
        const parsedDeposit = Math.max(0, Math.min(roomSubtotalNgn, Math.round(Number(depositNgn || 0))));
        const validPayMethod: PaymentMethod =
          parsedDeposit > 0 && (paymentMethod === 'POS' || paymentMethod === 'Bank Transfer')
            ? paymentMethod
            : parsedDeposit > 0
              ? 'Bank Transfer'
              : 'N/A';

        const bookingNum = db.counters.booking++;
        const bookingRef = `GLM-2611-${String(bookingNum).padStart(4, '0')}`;
        const nowIso = new Date().toISOString();
        const todayLagos = getLagosDateString();

        const newRes = {
          id: `res_${Date.now()}_${bookingNum}`,
          bookingRef,
          source: 'online' as const,
          guestName: String(guestName).trim().slice(0, 120),
          guestPhone: String(guestPhone).trim().slice(0, 40),
          guestEmail: String(guestEmail).trim().toLowerCase().slice(0, 120),
          idType: 'Pending Verification',
          idNumber: '',
          guestCount: count,
          categoryId: category.id,
          roomId: room.id,
          roomNumber: room.roomNumber,
          checkInDate: String(checkInDate),
          checkOutDate: String(checkOutDate),
          nights,
          nightlyRateNgn,
          roomSubtotalNgn,
          discountNgn: 0,
          discountReason: '',
          depositNgn: parsedDeposit,
          status: 'Confirmed' as const,
          folioId: null,
          createdAt: nowIso,
          checkedInAt: null,
          checkedOutAt: null,
          createdByStaffId: null,
          createdByName: 'Online Guest Portal',
        };

        db.reservations.unshift(newRes);

        if (String(checkInDate) === todayLagos && (room.status === 'Available' || room.status === 'Inspected')) {
          room.status = 'Reserved';
          room.activeReservationId = newRes.id;
        }

        if (parsedDeposit > 0) {
          const txNum = db.counters.tx++;
          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${txNum}`,
            txRef: `TX-2611-${txNum}`,
            dateLagos: todayLagos,
            department: 'Accommodation',
            salesPoint: 'Online Booking',
            txType: 'Revenue',
            paymentMethod: validPayMethod,
            amountNgn: parsedDeposit,
            description: `Online booking deposit (${bookingRef}, Room ${room.roomNumber})`,
            folioId: null,
            reservationId: newRes.id,
            staffId: 'online_portal',
            staffName: 'Online Guest Portal',
            createdAt: nowIso,
          });
        }

        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: 'Online Reservation Created',
          department: 'Front Desk',
          actorName: newRes.guestName,
          actorRole: 'guest',
          details: `Booked ${category.name} Room ${room.roomNumber} (${checkInDate} → ${checkOutDate}, Ref: ${bookingRef})`,
          createdAt: nowIso,
        });

        return newRes;
      });

      res.status(201).json({ reservation });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to complete booking.' });
    }
  });

  router.get('/public/reservations/lookup', (req, res) => {
    const bookingRef = String(req.query.bookingRef || '').trim().toUpperCase();
    const contact = String(req.query.contact || '').trim().toLowerCase();

    if (!bookingRef || !contact) {
      res.status(400).json({ error: 'Booking reference and matching email or phone are required.' });
      return;
    }

    const db = getDbSnapshot();
    const match = db.reservations.find(
      (r) =>
        r.bookingRef.toUpperCase() === bookingRef &&
        (r.guestEmail.toLowerCase() === contact || r.guestPhone.replace(/\s+/g, '').toLowerCase() === contact.replace(/\s+/g, ''))
    );

    if (!match) {
      res.status(404).json({ error: 'No matching reservation found. Verify your booking reference and contact details.' });
      return;
    }

    const category = db.categories.find((c) => c.id === match.categoryId);
    res.json({
      bookingRef: match.bookingRef,
      guestName: match.guestName,
      categoryName: category?.name ?? 'Suite',
      roomNumber: match.roomNumber,
      checkInDate: match.checkInDate,
      checkOutDate: match.checkOutDate,
      nights: match.nights,
      nightlyRateNgn: match.nightlyRateNgn,
      roomSubtotalNgn: match.roomSubtotalNgn,
      discountNgn: match.discountNgn,
      depositNgn: match.depositNgn,
      status: match.status,
    });
  });

  // ---------------------------------------------------------------------------
  // AUTHENTICATION ENDPOINTS (PASSWORD POLICY + LOCKOUT + MFA + SESSION TRACKING)
  // ---------------------------------------------------------------------------
  router.post('/auth/login', async (req, res) => {
    const { username, email, password } = req.body ?? {};
    if ((!username && email) || String(username ?? '').includes('@')) {
      res.status(400).json({
        error: 'Email sign-in is disabled. Please sign in with your assigned username and password.',
      });
      return;
    }
    if (!username || !password) {
      res.status(400).json({ error: 'Username and password are required.' });
      return;
    }

    const cleanUsername = normalizeUsername(username);
    if (!cleanUsername) {
      res.status(400).json({ error: 'Username and password are required.' });
      return;
    }
    const { ipAddress, deviceLabel } = extractDeviceMetadata(req);

    try {
      const outcome = await withTransaction((db) => {
        if (!Array.isArray(db.loginAttempts)) db.loginAttempts = [];
        if (!Array.isArray(db.sessions)) db.sessions = [];
        const policy = db.securityPolicy || {
          mfaRequiredForPrivileged: true,
          sessionIdleTimeoutMinutes: 30,
          sessionAbsoluteHours: 8,
          maxFailedLoginAttempts: 5,
          lockoutDurationMinutes: 15,
          minPasswordLength: 10,
          automatedCheckoutTimeWat: '14:00 WAT (2:00 PM)',
        };

        // Strictly match assigned username (never fall back to email)
        const user = db.staff.find((s) => (s.username || '').toLowerCase() === cleanUsername);
        const now = Date.now();
        const nowIso = new Date(now).toISOString();

        if (!user || !user.active) {
          db.loginAttempts.unshift({
            id: `lga_${now}`,
            email: cleanUsername,
            username: cleanUsername,
            staffId: user?.id || null,
            staffName: user?.name || null,
            success: false,
            mfaStage: 'Password',
            reason: !user ? 'Unknown username' : 'Inactive account',
            ipAddress,
            deviceLabel,
            createdAt: nowIso,
          });
          return { status: 401 as const, body: { error: 'Invalid staff credentials or inactive account.' } };
        }

        if (user.lockedUntil && new Date(user.lockedUntil).getTime() > now) {
          const minsLeft = Math.max(1, Math.ceil((new Date(user.lockedUntil).getTime() - now) / 60000));
          db.loginAttempts.unshift({
            id: `lga_${now}`,
            email: cleanUsername,
            username: cleanUsername,
            staffId: user.id,
            staffName: user.name,
            success: false,
            mfaStage: 'Password',
            reason: `Account locked (${minsLeft}m remaining)`,
            ipAddress,
            deviceLabel,
            createdAt: nowIso,
          });
          return {
            status: 423 as const,
            body: {
              error: `Account temporarily locked after repeated failed attempts. Try again in ${minsLeft} minute(s) or contact Super Administrator.`,
            },
          };
        }

        if (!verifyPassword(String(password), user.passwordHash)) {
          user.failedLoginCount = (user.failedLoginCount || 0) + 1;
          let lockMsg = 'Invalid staff credentials.';
          if (user.failedLoginCount >= policy.maxFailedLoginAttempts) {
            user.lockedUntil = new Date(now + policy.lockoutDurationMinutes * 60_000).toISOString();
            lockMsg = `Too many failed login attempts. Account locked for ${policy.lockoutDurationMinutes} minutes.`;
            recordSecurityAudit(db, {
              actorStaffId: user.id,
              actorName: user.name,
              actorRole: user.role,
              branchId: user.branchId || 'br_vi',
              action: 'Account Temporarily Locked',
              resourceType: 'StaffUser',
              resourceId: user.staffCode,
              summary: `Locked ${user.username || user.staffCode} for ${policy.lockoutDurationMinutes}m after ${user.failedLoginCount} failed login attempts.`,
              ipAddress,
            });
          }
          db.loginAttempts.unshift({
            id: `lga_${now}`,
            email: cleanUsername,
            username: cleanUsername,
            staffId: user.id,
            staffName: user.name,
            success: false,
            mfaStage: 'Password',
            reason: lockMsg,
            ipAddress,
            deviceLabel,
            createdAt: nowIso,
          });
          return { status: user.lockedUntil ? (423 as const) : (401 as const), body: { error: lockMsg } };
        }

        // Password verified -> reset failed counter
        user.failedLoginCount = 0;
        user.lockedUntil = null;

        // Enforce individual Static IP / LAN restriction policy
        const netCheck = evaluateStaffNetworkAccess(user, ipAddress);
        if (!netCheck.allowed) {
          db.loginAttempts.unshift({
            id: `lga_${now}`,
            email: cleanUsername,
            username: cleanUsername,
            staffId: user.id,
            staffName: user.name,
            success: false,
            mfaStage: 'Password',
            reason: `Blocked by ${netCheck.mode} policy (${ipAddress})`,
            ipAddress,
            deviceLabel,
            createdAt: nowIso,
          });
          recordSecurityAudit(db, {
            actorStaffId: user.id,
            actorName: user.name,
            actorRole: user.role,
            branchId: user.branchId || 'br_vi',
            action: 'Sign-In Blocked by Network Policy',
            resourceType: 'StaffUser',
            resourceId: user.staffCode,
            summary: `Blocked login for ${user.username || user.staffCode} from ${ipAddress}. ${netCheck.reason}`,
            ipAddress,
          });
          return {
            status: 403 as const,
            body: { error: netCheck.reason || 'Access denied by IP/LAN network restriction policy.' },
          };
        }

        const mfaActive =
          (user.mfaEnabled ?? isPrivilegedRole(user.role)) &&
          (policy.mfaRequiredForPrivileged || user.mfaEnabled);

        if (mfaActive) {
          const challenge = createMfaChallenge(user);
          db.loginAttempts.unshift({
            id: `lga_${now}`,
            email: cleanUsername,
            username: cleanUsername,
            staffId: user.id,
            staffName: user.name,
            success: true,
            mfaStage: 'MFA',
            reason: 'Password verified; awaiting 6-digit MFA code',
            ipAddress,
            deviceLabel,
            createdAt: nowIso,
          });
          return {
            status: 200 as const,
            body: {
              mfaRequired: true,
              challengeToken: challenge.challengeToken,
              mfaMethod: 'TOTP / One-Time Verification Code',
              staffName: user.name,
              staffRole: user.role,
              // Sandbox verification code for immediate workstation verification
              verificationCodePreview: challenge.otpCode,
            },
          };
        }

        // Non-MFA standard operational terminal session creation
        const sessionId = `sess_${now}_${Math.random().toString(36).slice(2, 8)}`;
        const csrfToken = generateCsrfToken();
        const sanitized = sanitizeStaffUser(user);
        const absMs = policy.sessionAbsoluteHours * 3600_000;
        const idleMs = policy.sessionIdleTimeoutMinutes * 60_000;
        const token = signSessionToken(sanitized, sessionId, csrfToken, absMs);

        user.lastLoginAt = nowIso;
        db.sessions.unshift({
          id: sessionId,
          staffId: user.id,
          staffName: user.name,
          role: user.role,
          branchId: user.branchId || 'br_vi',
          deviceLabel,
          ipAddress,
          createdAt: nowIso,
          lastActivityAt: nowIso,
          expiresAt: new Date(now + absMs).toISOString(),
          idleExpiresAt: new Date(now + idleMs).toISOString(),
          revoked: false,
        });
        db.loginAttempts.unshift({
          id: `lga_${now}`,
          email: cleanUsername,
          username: cleanUsername,
          staffId: user.id,
          staffName: user.name,
          success: true,
          mfaStage: 'Complete',
          reason: 'Session issued',
          ipAddress,
          deviceLabel,
          createdAt: nowIso,
        });
        return {
          status: 200 as const,
          cookieToken: token,
          csrfToken,
          maxAge: absMs,
          body: { user: sanitized, token, csrfToken, sessionId },
        };
      });

      if (outcome.cookieToken) {
        res.cookie(SESSION_COOKIE_NAME, outcome.cookieToken, {
          httpOnly: true,
          sameSite: 'lax',
          path: '/',
          maxAge: outcome.maxAge,
        });
        res.cookie(CSRF_COOKIE_NAME, outcome.csrfToken, {
          httpOnly: false,
          sameSite: 'lax',
          path: '/',
          maxAge: outcome.maxAge,
        });
      }
      res.status(outcome.status).json(outcome.body);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Login error.' });
    }
  });

  router.post('/auth/mfa/verify', async (req, res) => {
    const { challengeToken, code } = req.body ?? {};
    if (!challengeToken || !code) {
      res.status(400).json({ error: 'Challenge token and 6-digit MFA code are required.' });
      return;
    }
    const { ipAddress, deviceLabel } = extractDeviceMetadata(req);

    try {
      const outcome = await withTransaction((db) => {
        const policy = db.securityPolicy;
        const result = verifyMfaChallengeToken(String(challengeToken), String(code), (id) =>
          db.staff.find((s) => s.id === id)
        );
        const now = Date.now();
        const nowIso = new Date(now).toISOString();

        if (!result.valid || !result.user) {
          if (result.user) {
            result.user.failedLoginCount = (result.user.failedLoginCount || 0) + 1;
            if (result.user.failedLoginCount >= policy.maxFailedLoginAttempts) {
              result.user.lockedUntil = new Date(now + policy.lockoutDurationMinutes * 60_000).toISOString();
            }
          }
          db.loginAttempts.unshift({
            id: `lga_mfa_${now}`,
            email: result.user?.username || result.user?.staffCode || 'unknown',
            username: result.user?.username || undefined,
            staffId: result.user?.id || null,
            staffName: result.user?.name || null,
            success: false,
            mfaStage: 'MFA',
            reason: result.reason || 'Invalid MFA code',
            ipAddress,
            deviceLabel,
            createdAt: nowIso,
          });
          return { status: 401 as const, body: { error: result.reason || 'Invalid MFA code.' } };
        }

        const user = result.user;
        const netCheck = evaluateStaffNetworkAccess(user, ipAddress);
        if (!netCheck.allowed) {
          db.loginAttempts.unshift({
            id: `lga_mfa_${now}`,
            email: user.username || user.staffCode,
            username: user.username,
            staffId: user.id,
            staffName: user.name,
            success: false,
            mfaStage: 'MFA',
            reason: `Blocked by ${netCheck.mode} policy (${ipAddress})`,
            ipAddress,
            deviceLabel,
            createdAt: nowIso,
          });
          return {
            status: 403 as const,
            body: { error: netCheck.reason || 'Access denied by IP/LAN network restriction policy.' },
          };
        }
        user.failedLoginCount = 0;
        user.lockedUntil = null;
        user.lastLoginAt = nowIso;

        const sessionId = `sess_${now}_${Math.random().toString(36).slice(2, 8)}`;
        const csrfToken = generateCsrfToken();
        const sanitized = sanitizeStaffUser(user);
        const absMs = policy.sessionAbsoluteHours * 3600_000;
        const idleMs = policy.sessionIdleTimeoutMinutes * 60_000;
        const token = signSessionToken(sanitized, sessionId, csrfToken, absMs);

        db.sessions.unshift({
          id: sessionId,
          staffId: user.id,
          staffName: user.name,
          role: user.role,
          branchId: user.branchId || 'br_vi',
          deviceLabel,
          ipAddress,
          createdAt: nowIso,
          lastActivityAt: nowIso,
          expiresAt: new Date(now + absMs).toISOString(),
          idleExpiresAt: new Date(now + idleMs).toISOString(),
          revoked: false,
        });
        db.loginAttempts.unshift({
          id: `lga_mfa_${now}`,
          email: user.username || user.staffCode,
          username: user.username,
          staffId: user.id,
          staffName: user.name,
          success: true,
          mfaStage: 'Complete',
          reason: 'Password + MFA verified',
          ipAddress,
          deviceLabel,
          createdAt: nowIso,
        });
        recordSecurityAudit(db, {
          actorStaffId: user.id,
          actorName: user.name,
          actorRole: user.role,
          branchId: user.branchId || 'br_vi',
          action: 'Privileged MFA Sign-In Verified',
          resourceType: 'StaffSession',
          resourceId: sessionId,
          summary: `${user.name} (${user.role}) completed MFA sign-in from ${deviceLabel} (${ipAddress}).`,
          ipAddress,
        });
        return {
          status: 200 as const,
          cookieToken: token,
          csrfToken,
          maxAge: absMs,
          body: { user: sanitized, token, csrfToken, sessionId },
        };
      });

      if (outcome.cookieToken) {
        res.cookie(SESSION_COOKIE_NAME, outcome.cookieToken, {
          httpOnly: true,
          sameSite: 'lax',
          path: '/',
          maxAge: outcome.maxAge,
        });
        res.cookie(CSRF_COOKIE_NAME, outcome.csrfToken, {
          httpOnly: false,
          sameSite: 'lax',
          path: '/',
          maxAge: outcome.maxAge,
        });
      }
      res.status(outcome.status).json(outcome.body);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'MFA verification error.' });
    }
  });

  router.post('/auth/logout', requireStaff(), async (req: AuthedRequest, res) => {
    if (req.sessionId) {
      await withTransaction((db) => {
        const s = db.sessions.find((sess) => sess.id === req.sessionId);
        if (s) {
          s.revoked = true;
          s.revokedByName = req.staffUser?.name || 'Self';
        }
      });
    }
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.clearCookie(CSRF_COOKIE_NAME, { path: '/' });
    res.json({ ok: true });
  });

  router.post('/auth/change-password', requireStaff(), async (req: AuthedRequest, res) => {
    const { currentPassword, newPassword } = req.body ?? {};
    const policyErr = validatePasswordPolicy(String(newPassword || ''));
    if (policyErr) {
      res.status(400).json({ error: policyErr });
      return;
    }
    try {
      await withTransaction((db) => {
        const record = db.staff.find((s) => s.id === req.staffUser!.id);
        if (!record) throw new Error('Account not found.');
        if (!verifyPassword(String(currentPassword || ''), record.passwordHash)) {
          throw new Error('Current password is incorrect.');
        }
        record.passwordHash = hashPassword(String(newPassword));
        record.passwordUpdatedAt = new Date().toISOString();
        recordSecurityAudit(db, {
          actorStaffId: record.id,
          actorName: record.name,
          actorRole: record.role,
          branchId: record.branchId || 'br_vi',
          action: 'Staff Password Changed',
          resourceType: 'StaffUser',
          resourceId: record.staffCode,
          summary: `${record.name} updated their password in compliance with fintech password policy.`,
          ipAddress: req.ip,
        });
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to change password.' });
    }
  });

  // Public single-use password reset completion endpoint (triggered from welcome/reset email link)
  router.post('/auth/reset-password', async (req, res) => {
    const rawToken = String(req.body?.token || '').trim();
    const newPassword = String(req.body?.newPassword || '');
    if (!rawToken || rawToken.length < 20) {
      res.status(400).json({ error: 'A valid password reset token is required.' });
      return;
    }
    const policyErr = validatePasswordPolicy(newPassword);
    if (policyErr) {
      res.status(400).json({ error: policyErr });
      return;
    }

    try {
      await withTransaction((db) => {
        const now = Date.now();
        const nowIso = new Date(now).toISOString();
        const tokenRec = (db.passwordResetTokens || []).find((t) =>
          timingSafeTokenHashEqual(rawToken, t.tokenHash)
        );
        if (!tokenRec || tokenRec.usedAt || new Date(tokenRec.expiresAt).getTime() <= now) {
          throw new Error('This password reset link is invalid or has expired. Please request a new one.');
        }

        const staff = db.staff.find((s) => s.id === tokenRec.staffId);
        if (!staff || !staff.active) {
          throw new Error('Account is unavailable for password reset.');
        }

        staff.passwordHash = hashPassword(newPassword);
        staff.passwordUpdatedAt = nowIso;
        staff.mustChangePassword = false;
        staff.failedLoginCount = 0;
        staff.lockedUntil = null;
        tokenRec.usedAt = nowIso;

        // Revoke any existing sessions for this staff member after a password reset
        for (const sess of db.sessions) {
          if (sess.staffId === staff.id && !sess.revoked) {
            sess.revoked = true;
            sess.revokedByName = 'Password Reset';
          }
        }

        recordSecurityAudit(db, {
          actorStaffId: staff.id,
          actorName: staff.name,
          actorRole: staff.role,
          branchId: staff.branchId || 'br_vi',
          action: 'Staff Password Reset Completed',
          resourceType: 'StaffUser',
          resourceId: staff.staffCode,
          summary: `${staff.name} completed password reset via single-use email token; existing sessions revoked.`,
          ipAddress: req.ip,
        });
      });

      res.json({ ok: true, message: 'Password updated successfully. You may now sign in.' });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to reset password.' });
    }
  });

  router.get('/auth/me', requireStaff(), (req: AuthedRequest, res) => {
    res.json({ user: req.staffUser, csrfToken: req.csrfToken, sessionId: req.sessionId });
  });

  // ---------------------------------------------------------------------------
  // PRIVATE MANAGEMENT STATE
  // ---------------------------------------------------------------------------
  router.get('/staff/state', requireStaff(), (req: AuthedRequest, res) => {
    res.json(getManagementSnapshot(req.staffUser));
  });

  // ---------------------------------------------------------------------------
  // ROOMS & CATEGORIES (Admin + Front Desk / Housekeeping)
  // ---------------------------------------------------------------------------
  router.post('/staff/categories', requireStaff(['Super Administrator', 'Administrator']), async (req: AuthedRequest, res) => {
    const { name, code, baseRateNgn, capacity, description, amenities } = req.body ?? {};
    if (!name || !code || !baseRateNgn || Number(baseRateNgn) <= 0) {
      res.status(400).json({ error: 'Category name, code, and positive nightly rate are required.' });
      return;
    }

    try {
      const created = await withTransaction((db) => {
        const cat = {
          id: `cat_${Date.now()}`,
          name: String(name).trim(),
          code: String(code).trim().toUpperCase(),
          baseRateNgn: Math.round(Number(baseRateNgn)),
          capacity: Math.max(1, Math.round(Number(capacity || 2))),
          description: String(description || 'Tailored luxury accommodation at Gladmann Hotel.').trim(),
          amenities: Array.isArray(amenities) ? amenities.map(String) : ['High-Speed Wi-Fi', 'RFID Keycard'],
          imageUrl: '/src/assets/images/room_deluxe_king_1794833977896.jpg',
        };
        db.categories.push(cat);
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: 'Room Category Created',
          department: 'Accommodation',
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          details: `Created category ${cat.name} (${cat.code}) at ₦${cat.baseRateNgn.toLocaleString('en-NG')}/night`,
          createdAt: new Date().toISOString(),
        });
        return cat;
      });
      res.status(201).json({ category: created });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create category.' });
    }
  });

  router.patch('/staff/categories/:id', requireStaff(['Super Administrator', 'Administrator']), async (req: AuthedRequest, res) => {
    const { baseRateNgn, description, capacity, syncRooms } = req.body ?? {};
    try {
      const updated = await withTransaction((db) => {
        const cat = db.categories.find((c) => c.id === req.params.id);
        if (!cat) throw new Error('Category not found.');
        if (baseRateNgn !== undefined) {
          const parsed = Math.round(Number(baseRateNgn));
          if (parsed <= 0) throw new Error('Nightly rate must be positive.');
          cat.baseRateNgn = parsed;
          if (syncRooms) {
            for (const rm of db.rooms) {
              if (rm.categoryId === cat.id) rm.rateNgn = parsed;
            }
          }
        }
        if (description !== undefined) cat.description = String(description).trim();
        if (capacity !== undefined) cat.capacity = Math.max(1, Math.round(Number(capacity)));

        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: 'Category Rate Updated',
          department: 'Accommodation',
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          details: `Updated ${cat.name} rate to ₦${cat.baseRateNgn.toLocaleString('en-NG')}`,
          createdAt: new Date().toISOString(),
        });
        return cat;
      });
      res.json({ category: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update category.' });
    }
  });

  router.post('/staff/rooms', requireStaff(['Super Administrator', 'Administrator']), async (req: AuthedRequest, res) => {
    const { roomNumber, floor, categoryId, notes } = req.body ?? {};
    if (!roomNumber || !categoryId) {
      res.status(400).json({ error: 'Room number and category are required.' });
      return;
    }

    try {
      const room = await withTransaction((db) => {
        if (db.rooms.some((r) => r.roomNumber === String(roomNumber).trim())) {
          throw new Error(`Room ${roomNumber} already exists.`);
        }
        const cat = db.categories.find((c) => c.id === categoryId);
        if (!cat) throw new Error('Category not found.');

        const created = {
          id: `rm_${Date.now()}`,
          roomNumber: String(roomNumber).trim(),
          floor: Math.max(1, Number(floor || 1)),
          categoryId: cat.id,
          roomType: cat.name,
          rateNgn: cat.baseRateNgn,
          description: cat.description,
          capacity: cat.capacity,
          amenities: cat.amenities,
          photoUrl: cat.imageUrl,
          status: 'Available' as RoomStatus,
          activeReservationId: null,
          activeFolioId: null,
          activeRfidCardId: null,
          notes: String(notes || '').trim(),
        };
        db.rooms.push(created);
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: 'Room Added',
          department: 'Accommodation',
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          details: `Added Room ${created.roomNumber} (${cat.name})`,
          createdAt: new Date().toISOString(),
        });
        return created;
      });
      res.status(201).json({ room });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create room.' });
    }
  });

  router.patch(
    '/staff/rooms/:id/status',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor']),
    async (req: AuthedRequest, res) => {
      const { status, notes } = req.body ?? {};
      const allowedStatuses: RoomStatus[] = [
        'Available',
        'Reserved',
        'Occupied',
        'Awaiting Cleaning',
        'Cleaning in Progress',
        'Inspected',
        'Under Maintenance',
        'Out of Service',
      ];
      if (!allowedStatuses.includes(status)) {
        res.status(400).json({ error: 'Invalid room status.' });
        return;
      }

      try {
        const room = await withTransaction((db) => {
          assertSupervisorUnit(req.staffUser!, ['Housekeeping', 'Front Desk & Rooms']);
          const target = db.rooms.find((r) => r.id === req.params.id);
          if (!target) throw new Error('Room not found.');
          if (target.status === 'Occupied' && status !== 'Occupied') {
            throw new Error('Occupied rooms cannot change status directly. Complete guest check-out first.');
          }
          if (status === 'Occupied' && !target.activeReservationId) {
            throw new Error('Cannot set room to Occupied without an active check-in.');
          }
          const prev = target.status;
          target.status = status;
          if (notes !== undefined) target.notes = String(notes).trim();

          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: 'Room Status Updated',
            department: req.staffUser!.department,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `Room ${target.roomNumber}: ${prev} → ${status}`,
            createdAt: new Date().toISOString(),
          });
          return target;
        });
        res.json({ room });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update room status.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // OPTION A HELPER: Dedicated Pre-Bound Per-Room Keycard Auto-Activation
  // ---------------------------------------------------------------------------
  const activateBoundRoomKeycard = (
    db: HotelDatabase,
    room: HotelDatabase['rooms'][number],
    reservation: HotelDatabase['reservations'][number],
    actor: NonNullable<AuthedRequest['staffUser']>,
    nowIso: string,
    cleanTappedUid = ''
  ): {
    card: HotelDatabase['rfidCards'][number] | null;
    keycardStatus: 'Activated' | 'Pending ICT Binding';
    rfidLog: HotelDatabase['rfidAccessLogs'][number];
  } => {
    const roomBranchId = room.branchId || reservation.branchId || 'br_vi';

    // Safeguard 3: Atomically revoke any previously active/expired card for this room
    // belonging to a different reservation so unreturned cards can never stay live.
    for (const existing of db.rfidCards) {
      if (
        (existing.roomId === room.id || existing.boundRoomId === room.id) &&
        (existing.status === 'Active' || existing.status === 'Expired') &&
        existing.reservationId !== reservation.id
      ) {
        if (existing.boundRoomId === room.id && existing.status === 'Expired') {
          existing.status = 'Standby';
          existing.lockSyncStatus = 'Deactivated';
        } else {
          existing.status = 'Revoked';
          existing.lockSyncStatus = 'Deactivated';
        }
        existing.revokedAt = nowIso;
        existing.roomId = null;
        existing.roomNumber = null;
        existing.reservationId = null;
        existing.guestName = null;
        existing.expiresAt = null;
        db.rfidAccessLogs.unshift({
          id: `rlog_${Date.now()}_prev_${Math.random().toString(36).slice(2, 6)}`,
          branchId: roomBranchId,
          cardUid: existing.cardUid,
          roomNumber: room.roomNumber,
          guestName: reservation.guestName,
          eventType: 'Keycard Revoked',
          staffId: 'system_checkin_rule',
          staffName: 'Automated Check-In Rule',
          staffRole: 'System',
          result: 'Denied',
          reason: `Prior keycard deactivated before activating Room ${room.roomNumber} for ${reservation.bookingRef}`,
          scannedAt: nowIso,
        });
      }
    }

    let boundCard: HotelDatabase['rfidCards'][number] | undefined;

    if (cleanTappedUid && actor.role === 'ICT') {
      const matched = db.rfidCards.find((c) => c.cardUid.toUpperCase() === cleanTappedUid);
      if (!matched) {
        throw new Error(
          `Card ${cleanTappedUid} is not registered in ICT inventory. Pre-encode & bind it to Room ${room.roomNumber} first.`
        );
      }
      if ((matched.branchId || 'br_vi') !== roomBranchId) {
        throw new Error(`Card ${matched.cardUid} belongs to another branch.`);
      }
      if (matched.status === 'Lost' || matched.status === 'Revoked') {
        throw new Error(
          `Card ${matched.cardUid} is ${matched.status} and cannot be activated until explicitly cleared by ICT.`
        );
      }
      if (matched.status === 'Active' && matched.reservationId !== reservation.id) {
        throw new Error(
          `Card ${matched.cardUid} is currently Active on Room ${matched.roomNumber} (${matched.guestName}).`
        );
      }
      if (matched.boundRoomId && matched.boundRoomId !== room.id) {
        throw new Error(
          `Card ${matched.cardUid} is permanently bound to Room ${matched.boundRoomNumber}. Unbind it in ICT first.`
        );
      }
      boundCard = matched;
      if (!boundCard.boundRoomId) {
        boundCard.boundRoomId = room.id;
        boundCard.boundRoomNumber = room.roomNumber;
        boundCard.boundByName = actor.name;
        boundCard.boundAt = nowIso;
      }
    } else {
      // Safeguard 2: ONLY activate a card pre-encoded & permanently bound to THIS room in Standby state.
      // Never grab from Unassigned pool, never reuse Revoked/Lost cards, never invent random UIDs.
      boundCard = db.rfidCards.find(
        (c) =>
          (c.branchId || 'br_vi') === roomBranchId &&
          c.boundRoomId === room.id &&
          c.status === 'Standby'
      );
    }

    if (!boundCard) {
      room.activeRfidCardId = null;
      const pendingLog: HotelDatabase['rfidAccessLogs'][number] = {
        id: `rlog_${Date.now()}_pnd`,
        branchId: roomBranchId,
        cardUid: 'UNBOUND',
        roomNumber: room.roomNumber,
        guestName: reservation.guestName,
        eventType: 'Keycard Issued',
        staffId: 'system_checkin_rule',
        staffName: 'Automated Check-In Rule',
        staffRole: 'System',
        result: 'Denied',
        reason: `Pending ICT binding: No pre-encoded Standby card is bound to Room ${room.roomNumber} (${reservation.bookingRef})`,
        scannedAt: nowIso,
      };
      db.rfidAccessLogs.unshift(pendingLog);
      return { card: null, keycardStatus: 'Pending ICT Binding', rfidLog: pendingLog };
    }

    const expiresAt = reservation.scheduledCheckOutAt || buildScheduledCheckOutIso(reservation.checkOutDate);
    boundCard.branchId = roomBranchId;
    boundCard.roomId = room.id;
    boundCard.roomNumber = room.roomNumber;
    boundCard.reservationId = reservation.id;
    boundCard.guestName = reservation.guestName;
    boundCard.status = 'Active';
    boundCard.autoExpired = false;
    boundCard.lockSyncStatus = 'Synced';
    boundCard.expiresAt = expiresAt;
    boundCard.issuedAt = nowIso;
    boundCard.revokedAt = null;
    // Safeguard 4: Audit-safe attribution (distinguishes ICT binder from automated check-in activation)
    boundCard.issuedByName = cleanTappedUid && actor.role === 'ICT' ? actor.name : 'Automated Check-In Rule';
    room.activeRfidCardId = boundCard.id;

    const rfidLog: HotelDatabase['rfidAccessLogs'][number] = {
      id: `rlog_${Date.now()}_act`,
      branchId: roomBranchId,
      cardUid: boundCard.cardUid,
      roomNumber: room.roomNumber,
      guestName: reservation.guestName,
      eventType: 'Keycard Issued',
      staffId: cleanTappedUid && actor.role === 'ICT' ? actor.id : 'system_checkin_rule',
      staffName: cleanTappedUid && actor.role === 'ICT' ? actor.name : 'Automated Check-In Rule',
      staffRole: cleanTappedUid && actor.role === 'ICT' ? actor.role : 'System',
      result: 'Granted',
      reason: `Activated pre-bound ICT card ${boundCard.cardUid} (bound by ${boundCard.boundByName || 'ICT'}) for ${reservation.bookingRef}; expires ${expiresAt}`,
      scannedAt: nowIso,
    };
    db.rfidAccessLogs.unshift(rfidLog);
    return { card: boundCard, keycardStatus: 'Activated', rfidLog };
  };

  // ---------------------------------------------------------------------------
  // RESERVATIONS, CHECK-IN, CHECK-OUT & GUEST FOLIO
  // ---------------------------------------------------------------------------
  router.post('/staff/reservations', requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist']), async (req: AuthedRequest, res) => {
    const {
      source,
      guestName,
      guestPhone,
      guestEmail,
      idType,
      idNumber,
      returningSourceReservationId,
      guestCount,
      roomId,
      checkInDate,
      checkOutDate,
      discountNgn,
      discountReason,
      depositNgn,
      paymentMethod,
      corporateAccountId,
      terminalPayment: terminalPayload,
      immediateCheckIn,
      tappedCardUid,
    } = req.body ?? {};

    if (!guestName || !guestPhone || !roomId || !checkInDate || !checkOutDate) {
      res.status(400).json({ error: 'Guest name, phone, room selection, and dates are required.' });
      return;
    }

    const nights = diffDays(String(checkInDate), String(checkOutDate));
    if (nights < 1 || nights > 90) {
      res.status(400).json({ error: 'Check-out must be 1 to 90 nights after check-in.' });
      return;
    }

    try {
      const result = await withTransaction((db) => {
        assertSupervisorUnit(req.staffUser!, ['Front Desk & Rooms']);
        const room = db.rooms.find((r) => r.id === roomId);
        if (!room) throw new Error('Selected room not found.');
        if (room.status === 'Out of Service' || room.status === 'Under Maintenance') {
          throw new Error(`Room ${room.roomNumber} is currently ${room.status}.`);
        }

        // Overlap guard prevents double booking
        const conflict = db.reservations.find(
          (r) =>
            r.roomId === room.id &&
            (r.status === 'Confirmed' || r.status === 'Checked In') &&
            datesOverlap(String(checkInDate), String(checkOutDate), r.checkInDate, r.checkOutDate)
        );
        if (conflict) {
          throw new Error(
            `Double booking prevented: Room ${room.roomNumber} is already booked (${conflict.bookingRef}: ${conflict.checkInDate} to ${conflict.checkOutDate}).`
          );
        }

        const nightlyRateNgn = room.rateNgn;
        const roomSubtotalNgn = nightlyRateNgn * nights;
        const requestedDiscount = Math.max(0, Math.round(Number(discountNgn || 0)));

        // Role-based discount guard: Front desk can authorize up to 10%; larger requires admin or approval
        let appliedDiscount = requestedDiscount;
        let pendingApproval = false;
        if (
          requestedDiscount > roomSubtotalNgn * 0.1 &&
          req.staffUser!.role !== 'Super Administrator' &&
          req.staffUser!.role !== 'Administrator'
        ) {
          appliedDiscount = 0;
          pendingApproval = true;
        }

        const parsedDeposit = Math.max(0, Math.min(roomSubtotalNgn, Math.round(Number(depositNgn || 0))));
        const validPayMethod: PaymentMethod =
          parsedDeposit > 0 &&
          (paymentMethod === 'Cash' ||
            paymentMethod === 'POS' ||
            paymentMethod === 'Bank Transfer' ||
            paymentMethod === 'Corporate Account' ||
            paymentMethod === 'Complimentary')
            ? paymentMethod
            : parsedDeposit > 0
              ? 'POS'
              : 'N/A';

        const bookingNum = db.counters.booking++;
        const bookingRef = `GLM-2611-${String(bookingNum).padStart(4, '0')}`;
        const nowIso = new Date().toISOString();
        const todayLagos = getLagosDateString();

        const returningPrior = returningSourceReservationId
          ? db.reservations.find((r) => r.id === String(returningSourceReservationId))
          : undefined;

        const rawIdNum = String(idNumber || '').trim();
        const useReturningId = Boolean(returningPrior && (!rawIdNum || rawIdNum.includes('***')));
        const resolvedIdType = sanitizePlainText(idType || returningPrior?.idType || 'International Passport', 60);
        const resolvedIdMasked = useReturningId
          ? returningPrior!.idNumber || maskSensitive(decryptSensitive(returningPrior!.idNumberEncrypted))
          : maskSensitive(rawIdNum);
        const resolvedIdEncrypted = useReturningId
          ? returningPrior!.idNumberEncrypted || ''
          : encryptSensitive(rawIdNum);

        const requestedCorpId = corporateAccountId ? String(corporateAccountId).trim() : '';
        if (paymentMethod === 'Corporate Account' && !requestedCorpId && !returningPrior?.corporateAccountId) {
          throw new Error('Please select an existing Corporate Account when the deposit method is Corporate Account.');
        }
        const selectedCorp = requestedCorpId
          ? db.corporateAccounts.find((c) => c.id === requestedCorpId)
          : returningPrior?.corporateAccountId
            ? db.corporateAccounts.find((c) => c.id === returningPrior.corporateAccountId)
            : undefined;
        if (requestedCorpId && !selectedCorp) {
          throw new Error('Selected corporate account was not found.');
        }
        if (selectedCorp && selectedCorp.status === 'Suspended') {
          throw new Error(`Corporate account ${selectedCorp.organizationName} is currently suspended.`);
        }
        if (
          selectedCorp &&
          (selectedCorp.branchId || 'br_vi') !== (room.branchId || req.staffUser!.branchId || 'br_vi') &&
          req.staffUser!.role !== 'Super Administrator'
        ) {
          throw new Error('Selected corporate account belongs to a different branch.');
        }

        const reservation = {
          id: `res_${Date.now()}_${bookingNum}`,
          branchId: room.branchId || req.staffUser!.branchId || 'br_vi',
          bookingRef,
          source: (source === 'walk_in' ? 'walk_in' : 'front_desk') as 'walk_in' | 'front_desk',
          guestName: sanitizePlainText(guestName, 120),
          guestPhone: sanitizePlainText(guestPhone, 40),
          guestEmail: sanitizePlainText(guestEmail || '', 120).toLowerCase(),
          idType: resolvedIdType,
          idNumber: resolvedIdMasked,
          idNumberEncrypted: resolvedIdEncrypted,
          guestCount: Math.max(1, Number(guestCount || 1)),
          categoryId: room.categoryId,
          roomId: room.id,
          roomNumber: room.roomNumber,
          checkInDate: String(checkInDate),
          checkOutDate: String(checkOutDate),
          scheduledCheckOutAt: buildScheduledCheckOutIso(String(checkOutDate)),
          extensionStatus: 'None' as const,
          extensions: [],
          corporateAccountId: selectedCorp?.id || null,
          corporateAccountNumber: selectedCorp?.accountNumber || null,
          corporateOrganizationName: selectedCorp?.organizationName || null,
          nights,
          nightlyRateNgn,
          roomSubtotalNgn,
          discountNgn: appliedDiscount,
          discountReason: sanitizePlainText(discountReason || '', 200),
          depositNgn: parsedDeposit,
          status: 'Confirmed' as const,
          folioId: null as string | null,
          createdAt: nowIso,
          checkedInAt: null as string | null,
          checkedOutAt: null,
          createdByStaffId: req.staffUser!.id,
          createdByName: req.staffUser!.name,
        };

        db.reservations.unshift(reservation);

        if (pendingApproval) {
          const aprNum = db.counters.approval++;
          db.approvals.unshift({
            id: `app_${Date.now()}_${aprNum}`,
            reqRef: `APR-2611-${String(aprNum).padStart(2, '0')}`,
            requestType: 'Discount',
            department: 'Front Desk',
            title: `Discount Approval (>10%) — ${bookingRef}`,
            description: `Requested ₦${requestedDiscount.toLocaleString('en-NG')} discount for ${reservation.guestName} (${discountReason || 'Guest concession'})`,
            amountNgn: requestedDiscount,
            targetId: reservation.id,
            requestedByStaffId: req.staffUser!.id,
            requestedByName: req.staffUser!.name,
            status: 'Pending',
            reviewedByName: null,
            reviewNotes: '',
            createdAt: nowIso,
            resolvedAt: null,
          });
        }

        let depositTerminalPayment: TerminalPaymentDetails | undefined;
        if (parsedDeposit > 0) {
          depositTerminalPayment = attachTerminalPayment(
            db,
            'Front Desk',
            validPayMethod,
            terminalPayload,
            parsedDeposit,
            nowIso
          );
          const txNum = db.counters.tx++;
          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${txNum}`,
            txRef: `TX-2611-${txNum}`,
            dateLagos: todayLagos,
            department: 'Accommodation',
            salesPoint: 'Front Desk',
            txType: 'Revenue',
            paymentMethod: validPayMethod,
            amountNgn: parsedDeposit,
            description: `Reservation deposit (${bookingRef}, Room ${room.roomNumber})`,
            folioId: null,
            reservationId: reservation.id,
            ...(selectedCorp ? { corporateAccountId: selectedCorp.id } : {}),
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            ...(depositTerminalPayment ? { terminalPayment: depositTerminalPayment } : {}),
            createdAt: nowIso,
          });
        }

        let walkInKeycardStatus: 'Activated' | 'Pending ICT Binding' | undefined;
        let walkInIssuedCard: HotelDatabase['rfidCards'][number] | null = null;
        let walkInRfidLog: HotelDatabase['rfidAccessLogs'][number] | null = null;

        if (immediateCheckIn) {
          // Safeguard 1: Verify room readiness, guest ID, and payment/corporate authorization
          if (room.status !== 'Available' && room.status !== 'Inspected') {
            throw new Error(
              `Immediate check-in blocked: Room ${room.roomNumber} is currently "${room.status}". Room must be Available or Inspected.`
            );
          }
          if (!resolvedIdMasked) {
            throw new Error('Government ID number is required before checking in and activating a room keycard.');
          }
          const isAuthorizedComp =
            paymentMethod === 'Complimentary' &&
            ['Super Administrator', 'Administrator', 'General Manager', 'Managing Director'].includes(
              req.staffUser!.role
            );
          if (parsedDeposit <= 0 && !selectedCorp && !isAuthorizedComp) {
            throw new Error(
              'Payment verification required: record a deposit, select an active Corporate Account, or use an executive-authorized Complimentary stay before keycard activation.'
            );
          }

          const folioNum = db.counters.folio++;
          const folioId = `fol_${Date.now()}_${folioNum}`;
          reservation.status = 'Checked In' as unknown as typeof reservation.status;
          reservation.checkedInAt = nowIso;
          reservation.folioId = folioId;

          db.folios.unshift({
            id: folioId,
            folioNumber: `FOL-2611-${String(folioNum).padStart(4, '0')}`,
            reservationId: reservation.id,
            roomId: room.id,
            roomNumber: room.roomNumber,
            guestName: reservation.guestName,
            guestPhone: reservation.guestPhone,
            guestEmail: reservation.guestEmail,
            status: 'Open',
            totalChargesNgn: 0,
            totalPaymentsNgn: 0,
            totalDiscountsNgn: 0,
            totalAdjustmentsNgn: 0,
            balanceNgn: 0,
            openedAt: nowIso,
            closedAt: null,
            ...(reservation.corporateAccountId
              ? {
                  corporateAccountId: reservation.corporateAccountId,
                  corporateAccountNumber: reservation.corporateAccountNumber || null,
                  corporateOrganizationName: reservation.corporateOrganizationName || null,
                }
              : {}),
          });

          const txCharge = db.counters.tx++;
          db.folioEntries.push({
            id: `fe_${Date.now()}_${txCharge}`,
            folioId,
            entryType: 'Charge',
            department: 'Accommodation',
            salesPoint: 'Front Desk',
            description: `${room.roomType} Room ${room.roomNumber} (${nights} nights @ ₦${nightlyRateNgn.toLocaleString('en-NG')})`,
            amountNgn: roomSubtotalNgn,
            paymentMethod: 'Room Charge',
            transactionRef: `TX-2611-${txCharge}`,
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            createdAt: nowIso,
          });

          if (appliedDiscount > 0) {
            const txDisc = db.counters.tx++;
            db.folioEntries.push({
              id: `fe_${Date.now()}_${txDisc}`,
              folioId,
              entryType: 'Discount',
              department: 'Accommodation',
              salesPoint: 'Front Desk',
              description: discountReason || 'Authorized check-in discount',
              amountNgn: appliedDiscount,
              paymentMethod: 'N/A',
              transactionRef: `TX-2611-${txDisc}`,
              staffId: req.staffUser!.id,
              staffName: req.staffUser!.name,
              createdAt: nowIso,
            });
            db.ledgerTransactions.unshift({
              id: `ltx_${Date.now()}_${txDisc}`,
              txRef: `TX-2611-${txDisc}`,
              dateLagos: todayLagos,
              department: 'Accommodation',
              salesPoint: 'Front Desk',
              txType: 'Discount',
              paymentMethod: 'N/A',
              amountNgn: appliedDiscount,
              description: `Discount on ${bookingRef} (${discountReason || 'Authorized'})`,
              folioId,
              reservationId: reservation.id,
              staffId: req.staffUser!.id,
              staffName: req.staffUser!.name,
              createdAt: nowIso,
            });
          }

          if (parsedDeposit > 0) {
            const txDep = db.counters.tx++;
            db.folioEntries.push({
              id: `fe_${Date.now()}_${txDep}`,
              folioId,
              entryType: 'Payment',
              department: 'Accommodation',
              salesPoint: 'Front Desk',
              description: `Check-in deposit (${validPayMethod})`,
              amountNgn: parsedDeposit,
              paymentMethod: validPayMethod,
              transactionRef: `TX-2611-${txDep}`,
              staffId: req.staffUser!.id,
              staffName: req.staffUser!.name,
              ...(depositTerminalPayment ? { terminalPayment: depositTerminalPayment } : {}),
              createdAt: nowIso,
            });
          }

          recalculateFolio(db, folioId);

          room.status = 'Occupied';
          room.activeReservationId = reservation.id;
          room.activeFolioId = folioId;

          const cleanTappedUid =
            req.staffUser!.role === 'ICT'
              ? sanitizePlainText(tappedCardUid || '', 64).toUpperCase()
              : '';
          const activation = activateBoundRoomKeycard(
            db,
            room,
            reservation,
            req.staffUser!,
            nowIso,
            cleanTappedUid
          );
          walkInIssuedCard = activation.card;
          walkInKeycardStatus = activation.keycardStatus;
          walkInRfidLog = activation.rfidLog;
        } else if (String(checkInDate) === todayLagos && (room.status === 'Available' || room.status === 'Inspected')) {
          room.status = 'Reserved';
          room.activeReservationId = reservation.id;
        }

        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: immediateCheckIn
            ? walkInKeycardStatus === 'Activated'
              ? 'Walk-In Check-In & Bound Keycard Activated'
              : 'Walk-In Check-In (Keycard Pending ICT Binding)'
            : 'Reservation Created',
          department: 'Front Desk',
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          details: `${reservation.guestName} · Room ${room.roomNumber} (${bookingRef})${
            walkInKeycardStatus ? ` · Keycard: ${walkInKeycardStatus}` : ''
          }`,
          createdAt: nowIso,
        });

        return {
          reservation,
          pendingApproval,
          issuedRfidLog: walkInRfidLog,
          keycardStatus: walkInKeycardStatus,
          rfidCard: walkInIssuedCard
            ? {
                id: walkInIssuedCard.id,
                cardUid: walkInIssuedCard.cardUid,
                status: walkInIssuedCard.status,
                lockSyncStatus: walkInIssuedCard.lockSyncStatus,
                roomNumber: walkInIssuedCard.roomNumber,
              }
            : null,
        };
      });

      if (result.issuedRfidLog) {
        broadcastRfidEvent(result.issuedRfidLog);
      }
      res.status(201).json({
        reservation: result.reservation,
        pendingApproval: result.pendingApproval,
        keycardStatus: result.keycardStatus,
        rfidCard: result.rfidCard,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create reservation.' });
    }
  });

  router.post('/staff/reservations/:id/check-in', requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist']), async (req: AuthedRequest, res) => {
    const {
      idType,
      idNumber,
      additionalDepositNgn,
      paymentMethod,
      corporateAccountId,
      terminalPayment: terminalPayload,
      tappedCardUid,
    } = req.body ?? {};
    try {
      const result = await withTransaction((db) => {
        assertSupervisorUnit(req.staffUser!, ['Front Desk & Rooms']);
        const reservation = db.reservations.find((r) => r.id === req.params.id);
        if (!reservation) throw new Error('Reservation not found.');
        if (reservation.status !== 'Confirmed') {
          throw new Error(`Reservation ${reservation.bookingRef} cannot be checked in (status: ${reservation.status}).`);
        }

        const room = db.rooms.find((r) => r.id === reservation.roomId);
        if (!room) throw new Error('Assigned room not found.');
        if (room.status === 'Occupied') {
          throw new Error(`Room ${room.roomNumber} is still Occupied. Complete prior checkout first.`);
        }
        if (room.status !== 'Available' && room.status !== 'Inspected' && room.status !== 'Reserved') {
          throw new Error(
            `Check-in blocked: Room ${room.roomNumber} is "${room.status}". Room must be Available, Inspected, or Reserved.`
          );
        }
        if (room.status === 'Reserved' && room.activeReservationId && room.activeReservationId !== reservation.id) {
          throw new Error(`Room ${room.roomNumber} is currently held for another reservation.`);
        }

        const nowIso = new Date().toISOString();
        const todayLagos = getLagosDateString();
        if (idType) reservation.idType = String(idType);
        if (idNumber && !String(idNumber).includes('***')) {
          reservation.idNumberEncrypted = encryptSensitive(String(idNumber).trim());
          reservation.idNumber = maskSensitive(String(idNumber).trim());
        }

        const reqCorpId = corporateAccountId ? String(corporateAccountId).trim() : '';
        if (paymentMethod === 'Corporate Account' && !reqCorpId && !reservation.corporateAccountId) {
          throw new Error('Please select an existing Corporate Account for Corporate Account payment.');
        }
        const linkedCorp = reqCorpId
          ? db.corporateAccounts.find((c) => c.id === reqCorpId)
          : reservation.corporateAccountId
            ? db.corporateAccounts.find((c) => c.id === reservation.corporateAccountId)
            : undefined;
        if (reqCorpId && !linkedCorp) {
          throw new Error('Selected corporate account was not found.');
        }
        if (linkedCorp && linkedCorp.status === 'Suspended' && reqCorpId) {
          throw new Error(`Corporate account ${linkedCorp.organizationName} is currently suspended.`);
        }
        if (linkedCorp) {
          reservation.corporateAccountId = linkedCorp.id;
          reservation.corporateAccountNumber = linkedCorp.accountNumber;
          reservation.corporateOrganizationName = linkedCorp.organizationName;
        }

        const folioNum = db.counters.folio++;
        const folioId = `fol_${Date.now()}_${folioNum}`;
        const folio = {
          id: folioId,
          folioNumber: `FOL-2611-${String(folioNum).padStart(4, '0')}`,
          reservationId: reservation.id,
          roomId: room.id,
          roomNumber: room.roomNumber,
          guestName: reservation.guestName,
          guestPhone: reservation.guestPhone,
          guestEmail: reservation.guestEmail,
          status: 'Open' as const,
          totalChargesNgn: 0,
          totalPaymentsNgn: 0,
          totalDiscountsNgn: 0,
          totalAdjustmentsNgn: 0,
          balanceNgn: 0,
          openedAt: nowIso,
          closedAt: null,
          ...(reservation.corporateAccountId
            ? {
                corporateAccountId: reservation.corporateAccountId,
                corporateAccountNumber: reservation.corporateAccountNumber || null,
                corporateOrganizationName: reservation.corporateOrganizationName || null,
              }
            : {}),
        };
        db.folios.unshift(folio);

        const txCharge = db.counters.tx++;
        db.folioEntries.push({
          id: `fe_${Date.now()}_${txCharge}`,
          folioId,
          entryType: 'Charge',
          department: 'Accommodation',
          salesPoint: 'Front Desk',
          description: `${room.roomType} Room ${room.roomNumber} (${reservation.nights} nights @ ₦${reservation.nightlyRateNgn.toLocaleString('en-NG')})`,
          amountNgn: reservation.roomSubtotalNgn,
          paymentMethod: 'Room Charge',
          transactionRef: `TX-2611-${txCharge}`,
          staffId: req.staffUser!.id,
          staffName: req.staffUser!.name,
          createdAt: nowIso,
        });

        if (reservation.discountNgn > 0) {
          const txDisc = db.counters.tx++;
          db.folioEntries.push({
            id: `fe_${Date.now()}_${txDisc}`,
            folioId,
            entryType: 'Discount',
            department: 'Accommodation',
            salesPoint: 'Front Desk',
            description: reservation.discountReason || 'Reservation discount',
            amountNgn: reservation.discountNgn,
            paymentMethod: 'N/A',
            transactionRef: `TX-2611-${txDisc}`,
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            createdAt: nowIso,
          });
        }

        if (reservation.depositNgn > 0) {
          const txDep = db.counters.tx++;
          db.folioEntries.push({
            id: `fe_${Date.now()}_${txDep}`,
            folioId,
            entryType: 'Payment',
            department: 'Accommodation',
            salesPoint: 'Front Desk',
            description: 'Prior reservation deposit applied',
            amountNgn: reservation.depositNgn,
            paymentMethod: 'Bank Transfer',
            transactionRef: `TX-2611-${txDep}`,
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            createdAt: nowIso,
          });
        }

        const extraDeposit = Math.max(0, Math.round(Number(additionalDepositNgn || 0)));
        if (extraDeposit > 0) {
          const payMethod: PaymentMethod =
            paymentMethod === 'Cash' ||
            paymentMethod === 'POS' ||
            paymentMethod === 'Bank Transfer' ||
            paymentMethod === 'Corporate Account' ||
            paymentMethod === 'Complimentary'
              ? paymentMethod
              : 'POS';
          const terminalPayment = attachTerminalPayment(
            db,
            'Front Desk',
            payMethod,
            terminalPayload,
            extraDeposit,
            nowIso
          );
          const txExtra = db.counters.tx++;
          const txRef = `TX-2611-${txExtra}`;
          db.folioEntries.push({
            id: `fe_${Date.now()}_${txExtra}`,
            folioId,
            entryType: 'Payment',
            department: 'Accommodation',
            salesPoint: 'Front Desk',
            description: `Check-in payment (${payMethod})`,
            amountNgn: extraDeposit,
            paymentMethod: payMethod,
            transactionRef: txRef,
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            ...(terminalPayment ? { terminalPayment } : {}),
            createdAt: nowIso,
          });
          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${txExtra}`,
            txRef,
            dateLagos: todayLagos,
            department: 'Accommodation',
            salesPoint: 'Front Desk',
            txType: 'Revenue',
            paymentMethod: payMethod,
            amountNgn: extraDeposit,
            description: `Check-in deposit for Room ${room.roomNumber} (${reservation.guestName})`,
            folioId,
            reservationId: reservation.id,
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            ...(terminalPayment ? { terminalPayment } : {}),
            createdAt: nowIso,
          });
        }

        recalculateFolio(db, folioId);

        // Safeguard 1: Check ID and payment/corporate authorization before activating keycard
        const hasVerifiedId = Boolean(
          (idNumber && String(idNumber).trim().length > 0 && !String(idNumber).includes('***')) ||
            reservation.idNumberEncrypted ||
            reservation.idNumber
        );
        if (!hasVerifiedId) {
          throw new Error('Government ID number is required before checking in and activating a room keycard.');
        }
        const isAuthorizedComp =
          paymentMethod === 'Complimentary' &&
          ['Super Administrator', 'Administrator', 'General Manager', 'Managing Director'].includes(
            req.staffUser!.role
          );
        if (
          reservation.depositNgn <= 0 &&
          extraDeposit <= 0 &&
          !linkedCorp &&
          !isAuthorizedComp
        ) {
          throw new Error(
            'Payment verification required: collect a deposit, link an active Corporate Account, or use an executive-authorized Complimentary stay before keycard activation.'
          );
        }

        reservation.status = 'Checked In';
        reservation.checkedInAt = nowIso;
        reservation.folioId = folioId;
        reservation.scheduledCheckOutAt = reservation.scheduledCheckOutAt || buildScheduledCheckOutIso(reservation.checkOutDate);

        room.status = 'Occupied';
        room.activeReservationId = reservation.id;
        room.activeFolioId = folioId;

        const cleanTappedUid =
          req.staffUser!.role === 'ICT'
            ? sanitizePlainText(tappedCardUid || '', 64).toUpperCase()
            : '';
        const activation = activateBoundRoomKeycard(
          db,
          room,
          reservation,
          req.staffUser!,
          nowIso,
          cleanTappedUid
        );

        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action:
            activation.keycardStatus === 'Activated'
              ? 'Guest Check-In & Bound Keycard Activated'
              : 'Guest Check-In Completed (Keycard Pending ICT Binding)',
          department: 'Front Desk',
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          details: `Checked in ${reservation.guestName} to Room ${room.roomNumber}; Folio ${folio.folioNumber} opened; Keycard: ${
            activation.card ? activation.card.cardUid : activation.keycardStatus
          }`,
          createdAt: nowIso,
        });

        return {
          reservation,
          folio,
          keycardStatus: activation.keycardStatus,
          rfidCard: activation.card
            ? {
                id: activation.card.id,
                cardUid: activation.card.cardUid,
                status: activation.card.status,
                lockSyncStatus: activation.card.lockSyncStatus,
                roomNumber: activation.card.roomNumber,
              }
            : null,
          rfidLog: activation.rfidLog,
        };
      });
      broadcastRfidEvent(result.rfidLog);
      res.json({
        reservation: result.reservation,
        folio: result.folio,
        keycardStatus: result.keycardStatus,
        rfidCard: result.rfidCard,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Check-in failed.' });
    }
  });

  router.patch('/staff/reservations/:id/cancel', requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist']), async (req: AuthedRequest, res) => {
    try {
      const updated = await withTransaction((db) => {
        assertSupervisorUnit(req.staffUser!, ['Front Desk & Rooms']);
        const reservation = db.reservations.find((r) => r.id === req.params.id);
        if (!reservation) throw new Error('Reservation not found.');
        if (reservation.status !== 'Confirmed') {
          throw new Error('Only Confirmed reservations can be cancelled.');
        }
        reservation.status = 'Cancelled';
        const room = db.rooms.find((r) => r.id === reservation.roomId);
        if (room && room.activeReservationId === reservation.id && room.status === 'Reserved') {
          room.status = 'Available';
          room.activeReservationId = null;
        }
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: 'Reservation Cancelled',
          department: 'Front Desk',
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          details: `Cancelled reservation ${reservation.bookingRef} (${reservation.guestName})`,
          createdAt: new Date().toISOString(),
        });
        return reservation;
      });
      res.json({ reservation: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to cancel reservation.' });
    }
  });

  // Room Change / Transfer (Preserves historical room assignments & creates auditable RoomChangeRecord)
  router.post(
    '/staff/reservations/:id/change-room',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist']),
    async (req: AuthedRequest, res) => {
      const { newRoomId, reason } = req.body ?? {};
      const cleanReason = sanitizePlainText(reason, 280);
      if (!newRoomId || cleanReason.length < 4) {
        res.status(400).json({ error: 'Select a target room and provide a room-change reason (min 4 characters).' });
        return;
      }

      try {
        const result = await withTransaction((db) => {
          assertSupervisorUnit(req.staffUser!, ['Front Desk & Rooms']);
          const resv = db.reservations.find((r) => r.id === req.params.id);
          if (!resv) throw new Error('Reservation not found.');
          if (resv.status !== 'Confirmed' && resv.status !== 'Checked In') {
            throw new Error(`Room change is only allowed for Confirmed or Checked In stays (current: ${resv.status}).`);
          }
          if (resv.roomId === newRoomId) {
            throw new Error(`Guest is already assigned to Room ${resv.roomNumber}.`);
          }

          const oldRoom = db.rooms.find((r) => r.id === resv.roomId);
          const newRoom = db.rooms.find((r) => r.id === newRoomId);
          if (!newRoom) throw new Error('Selected target room was not found.');
          if ((newRoom.branchId || 'br_vi') !== (resv.branchId || 'br_vi')) {
            throw new Error('Intra-hotel room change requires a room in the same branch. Use Branch Transfers for inter-branch moves.');
          }
          if (
            newRoom.status === 'Occupied' ||
            newRoom.status === 'Reserved' ||
            newRoom.status === 'Under Maintenance' ||
            newRoom.status === 'Out of Service'
          ) {
            throw new Error(`Target Room ${newRoom.roomNumber} is currently ${newRoom.status} and unavailable for transfer.`);
          }

          const conflict = db.reservations.find(
            (other) =>
              other.id !== resv.id &&
              other.roomId === newRoom.id &&
              (other.status === 'Confirmed' || other.status === 'Checked In') &&
              datesOverlap(resv.checkInDate, resv.checkOutDate, other.checkInDate, other.checkOutDate)
          );
          if (conflict) {
            throw new Error(
              `Room ${newRoom.roomNumber} has an overlapping reservation (${conflict.bookingRef} · ${conflict.guestName}).`
            );
          }

          const nowIso = new Date().toISOString();
          const todayLagos = getLagosDateString();
          const previousRoomId = resv.roomId;
          const previousRoomNumber = resv.roomNumber;
          const previousRateNgn = resv.nightlyRateNgn;

          // Update old room status while clearing active stay pointers
          if (oldRoom && oldRoom.activeReservationId === resv.id) {
            oldRoom.status = resv.status === 'Checked In' ? 'Awaiting Cleaning' : 'Available';
            oldRoom.activeReservationId = null;
            oldRoom.activeFolioId = null;
            oldRoom.activeRfidCardId = null;
            oldRoom.notes = `Guest transferred from Rm ${previousRoomNumber} to Rm ${newRoom.roomNumber} on ${todayLagos}`;
          }

          // Update reservation current room assignment (prior stays preserved in roomChanges & historical folioEntries)
          resv.roomId = newRoom.id;
          resv.roomNumber = newRoom.roomNumber;
          resv.categoryId = newRoom.categoryId;

          const linkedFolio = resv.folioId ? db.folios.find((f) => f.id === resv.folioId) : null;
          if (linkedFolio) {
            linkedFolio.roomId = newRoom.id;
            linkedFolio.roomNumber = newRoom.roomNumber;
          }

          // Assign target room
          newRoom.status = resv.status === 'Checked In' ? 'Occupied' : 'Reserved';
          newRoom.activeReservationId = resv.id;
          newRoom.activeFolioId = resv.folioId || null;
          newRoom.notes = `Room change from Rm ${previousRoomNumber}: ${cleanReason}`;

          // Deactivate old room's card & activate new room's dedicated pre-bound card (Option A)
          let transferredCardUid: string | null = null;
          for (const card of db.rfidCards) {
            if (card.reservationId === resv.id && card.status === 'Active') {
              const isBoundToOld = card.boundRoomId === oldRoom?.id;
              card.status = isBoundToOld ? 'Standby' : 'Revoked';
              card.lockSyncStatus = 'Deactivated';
              card.revokedAt = nowIso;
              card.roomId = null;
              card.roomNumber = null;
              card.reservationId = null;
              card.guestName = null;
              card.expiresAt = null;
              db.rfidAccessLogs.unshift({
                id: `rlog_${Date.now()}_rc_out`,
                branchId: resv.branchId || 'br_vi',
                cardUid: card.cardUid,
                roomNumber: previousRoomNumber,
                guestName: resv.guestName,
                eventType: 'Keycard Revoked',
                staffId: 'system_checkin_rule',
                staffName: 'Automated Check-In Rule',
                staffRole: 'System',
                result: 'Denied',
                reason: `Deactivated old room keycard on transfer Rm ${previousRoomNumber} → Rm ${newRoom.roomNumber}`,
                scannedAt: nowIso,
              });
            }
          }
          if (resv.status === 'Checked In') {
            const nextActivation = activateBoundRoomKeycard(
              db,
              newRoom,
              resv,
              req.staffUser!,
              nowIso
            );
            transferredCardUid = nextActivation.card?.cardUid || null;
          }

          if (!Array.isArray(db.roomChanges)) db.roomChanges = [];
          if (typeof db.counters.roomChange !== 'number') {
            db.counters.roomChange = db.roomChanges.length + 1;
          }
          const seq = db.counters.roomChange++;
          const changeRef = `RMC-2611-${String(seq).padStart(3, '0')}`;

          const record: RoomChangeRecord = {
            id: `rmc_${Date.now()}_${seq}`,
            changeRef,
            branchId: resv.branchId || req.staffUser!.branchId || 'br_vi',
            reservationId: resv.id,
            bookingRef: resv.bookingRef,
            folioId: linkedFolio?.id || null,
            folioNumber: linkedFolio?.folioNumber || null,
            guestName: resv.guestName,
            previousRoomId,
            previousRoomNumber,
            newRoomId: newRoom.id,
            newRoomNumber: newRoom.roomNumber,
            previousRateNgn,
            newRateNgn: newRoom.rateNgn,
            reason: cleanReason,
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            staffRole: req.staffUser!.role,
            createdAt: nowIso,
          };

          db.roomChanges.unshift(record);

          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            branchId: record.branchId,
            action: 'Guest Room Change Recorded',
            department: 'Front Desk',
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `${changeRef}: ${resv.guestName} (${resv.bookingRef}${linkedFolio ? ` / ${linkedFolio.folioNumber}` : ''}) moved Rm ${previousRoomNumber} → Rm ${newRoom.roomNumber}. Reason: ${cleanReason}`,
            createdAt: nowIso,
          });

          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: record.branchId,
            action: 'Front Desk Room Change',
            resourceType: 'RoomChangeRecord',
            resourceId: changeRef,
            summary: `${resv.guestName} moved from Room ${previousRoomNumber} to Room ${newRoom.roomNumber} (${cleanReason})${transferredCardUid ? ` · Door lock synced` : ''}`,
            ipAddress: req.ip,
          });

          return {
            roomChange: record,
            reservation: { ...resv, idNumberEncrypted: undefined },
            folio: linkedFolio,
            previousRoom: oldRoom,
            newRoom,
          };
        });

        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to process room change.' });
      }
    }
  );

  // Enhanced Guest Search across current & historical records (Folio #, Name, Guest ID, Phone, Booking Ref)
  router.get(
    '/staff/front-desk/guest-search',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist', 'Auditor']),
    (req: AuthedRequest, res) => {
      try {
        assertSupervisorUnit(req.staffUser!, ['Front Desk & Rooms', 'Finance & Accounts']);
        const db = getDbSnapshot();
        const allowedBranches = getAllowedBranchIdsForUser(db, req.staffUser!);
        const qRaw = String(req.query.q || '').trim().toLowerCase();

        const scopedReservations = db.reservations.filter(
          (r) => !allowedBranches || allowedBranches.has(r.branchId || 'br_vi')
        );
        const folioById = new Map(db.folios.map((f) => [f.id, f]));
        const folioByResId = new Map(db.folios.map((f) => [f.reservationId, f]));
        const roomById = new Map(db.rooms.map((rm) => [rm.id, rm]));
        const roomChangesCountByRes = new Map<string, number>();
        for (const rc of db.roomChanges || []) {
          roomChangesCountByRes.set(rc.reservationId, (roomChangesCountByRes.get(rc.reservationId) || 0) + 1);
        }

        const results: GuestSearchResult[] = [];
        for (const r of scopedReservations) {
          const folio = (r.folioId ? folioById.get(r.folioId) : undefined) || folioByResId.get(r.id) || null;
          const room = roomById.get(r.roomId);
          const decryptedId = r.idNumberEncrypted ? decryptSensitive(r.idNumberEncrypted) : '';
          const maskedId = r.idNumber || maskSensitive(decryptedId);

          if (qRaw) {
            const hay = [
              r.guestName,
              r.guestPhone,
              r.guestEmail,
              r.bookingRef,
              r.roomNumber,
              folio?.folioNumber || '',
              maskedId,
              decryptedId,
              r.corporateOrganizationName || '',
            ]
              .join(' ')
              .toLowerCase();
            if (!hay.includes(qRaw)) continue;
          }

          results.push({
            reservationId: r.id,
            bookingRef: r.bookingRef,
            folioId: folio?.id || null,
            folioNumber: folio?.folioNumber || null,
            guestName: r.guestName,
            guestPhone: r.guestPhone,
            guestEmail: r.guestEmail,
            guestIdType: r.idType,
            guestIdMasked: maskedId || '—',
            roomId: r.roomId,
            roomNumber: r.roomNumber,
            roomType: room?.roomType || 'Guest Room',
            status: r.status,
            folioStatus: folio?.status || null,
            checkInDate: r.checkInDate,
            checkOutDate: r.checkOutDate,
            balanceNgn: folio?.balanceNgn ?? Math.max(0, r.roomSubtotalNgn - r.discountNgn - r.depositNgn),
            corporateOrganizationName: r.corporateOrganizationName || folio?.corporateOrganizationName || null,
            roomChangeCount: roomChangesCountByRes.get(r.id) || 0,
          });
        }

        results.sort((a, b) => {
          const activeOrder = (st: string) =>
            st === 'Checked In' ? 0 : st === 'Confirmed' ? 1 : st === 'Checked Out' ? 2 : 3;
          const diff = activeOrder(a.status) - activeOrder(b.status);
          if (diff !== 0) return diff;
          return b.checkInDate.localeCompare(a.checkInDate);
        });

        res.json({ results: results.slice(0, 100), totalCount: results.length });
      } catch (err) {
        res.status(403).json({ error: err instanceof Error ? err.message : 'Unable to search guest records.' });
      }
    }
  );

  router.post('/staff/folios/:id/entries', requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist']), async (req: AuthedRequest, res) => {
    const {
      entryType,
      department,
      description,
      amountNgn,
      paymentMethod,
      corporateAccountId,
      terminalPayment: terminalPayload,
    } = req.body ?? {};
    const amount = Math.round(Number(amountNgn || 0));
    if (!amount || amount <= 0 || !description) {
      res.status(400).json({ error: 'Positive amount and description are required.' });
      return;
    }

    try {
      const result = await withTransaction((db) => {
        assertSupervisorUnit(req.staffUser!, ['Front Desk & Rooms']);
        const folio = db.folios.find((f) => f.id === req.params.id);
        if (!folio) throw new Error('Guest folio not found.');
        if (folio.status !== 'Open') throw new Error('Cannot post entries to a closed folio.');

        const validType =
          entryType === 'Payment' || entryType === 'Discount' || entryType === 'Adjustment' || entryType === 'Charge'
            ? entryType
            : 'Charge';

        if (
          validType === 'Discount' &&
          req.staffUser!.role !== 'Super Administrator' &&
          req.staffUser!.role !== 'Administrator' &&
          amount > folio.totalChargesNgn * 0.1
        ) {
          throw new Error('Discounts exceeding 10% require Administrator or Super Administrator authorization.');
        }

        const txNum = db.counters.tx++;
        const txRef = `TX-2611-${txNum}`;
        const nowIso = new Date().toISOString();
        const todayLagos = getLagosDateString();
        const dept: DepartmentName = department || 'Other Services';
        const payMethod: PaymentMethod =
          validType === 'Payment'
            ? paymentMethod === 'Cash' ||
              paymentMethod === 'POS' ||
              paymentMethod === 'Bank Transfer' ||
              paymentMethod === 'Corporate Account' ||
              paymentMethod === 'Complimentary'
              ? paymentMethod
              : 'POS'
            : validType === 'Charge'
              ? 'Room Charge'
              : 'N/A';

        let entryCorpId = folio.corporateAccountId || null;
        if (validType === 'Payment' && payMethod === 'Corporate Account') {
          const reqCorp = corporateAccountId ? String(corporateAccountId).trim() : '';
          const corp = reqCorp
            ? db.corporateAccounts.find((c) => c.id === reqCorp)
            : entryCorpId
              ? db.corporateAccounts.find((c) => c.id === entryCorpId)
              : undefined;
          if (!corp) {
            throw new Error('Please select an existing Corporate Account for Corporate Account payments.');
          }
          if (corp.status === 'Suspended' && reqCorp) {
            throw new Error(`Corporate account ${corp.organizationName} is currently suspended.`);
          }
          entryCorpId = corp.id;
          if (!folio.corporateAccountId) {
            folio.corporateAccountId = corp.id;
            folio.corporateAccountNumber = corp.accountNumber;
            folio.corporateOrganizationName = corp.organizationName;
            const resRec = db.reservations.find((r) => r.id === folio.reservationId);
            if (resRec) {
              resRec.corporateAccountId = corp.id;
              resRec.corporateAccountNumber = corp.accountNumber;
              resRec.corporateOrganizationName = corp.organizationName;
            }
          }
        }

        const terminalPayment =
          validType === 'Payment'
            ? attachTerminalPayment(db, 'Front Desk', payMethod, terminalPayload, amount, nowIso)
            : undefined;

        const entry = {
          id: `fe_${Date.now()}_${txNum}`,
          folioId: folio.id,
          entryType: validType,
          department: dept,
          salesPoint: 'Front Desk' as SalesPointName,
          description: String(description).trim(),
          amountNgn: amount,
          paymentMethod: payMethod,
          transactionRef: txRef,
          staffId: req.staffUser!.id,
          staffName: req.staffUser!.name,
          ...(terminalPayment ? { terminalPayment } : {}),
          createdAt: nowIso,
        };
        db.folioEntries.push(entry);
        const updatedFolio = recalculateFolio(db, folio.id)!;

        if (validType === 'Payment' || validType === 'Discount') {
          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${txNum}`,
            txRef,
            dateLagos: todayLagos,
            department: dept,
            salesPoint: 'Front Desk',
            txType: validType === 'Payment' ? 'Revenue' : 'Discount',
            paymentMethod: payMethod,
            amountNgn: amount,
            description: `${folio.folioNumber} · ${entry.description}`,
            folioId: folio.id,
            reservationId: folio.reservationId,
            ...(entryCorpId ? { corporateAccountId: entryCorpId } : {}),
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            ...(terminalPayment ? { terminalPayment } : {}),
            createdAt: nowIso,
          });
        }

        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: `Folio ${validType} Posted`,
          department: dept,
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          details: `${folio.folioNumber} (Room ${folio.roomNumber}): ${validType} ₦${amount.toLocaleString('en-NG')} — ${entry.description}`,
          createdAt: nowIso,
        });

        return { entry, folio: updatedFolio };
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to post folio entry.' });
    }
  });

  router.post('/staff/folios/:id/checkout', requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist']), async (req: AuthedRequest, res) => {
    const {
      paymentMethod,
      paymentAmountNgn,
      corporateAccountId,
      terminalPayment: terminalPayload,
      transferToCityLedger,
    } = req.body ?? {};
    try {
      const result = await withTransaction((db) => {
        assertSupervisorUnit(req.staffUser!, ['Front Desk & Rooms']);
        const folio = db.folios.find((f) => f.id === req.params.id);
        if (!folio) throw new Error('Guest folio not found.');
        if (folio.status === 'Closed') throw new Error('This guest folio is already closed.');

        const unreceivedCharges = (db.pendingFolioCharges || []).filter(
          (c) => c.folioId === folio.id && c.status === 'Pending Front Desk Receipt'
        );
        if (unreceivedCharges.length > 0) {
          throw new Error(
            `${unreceivedCharges.length} departmental room charge(s) (${unreceivedCharges
              .map((c) => c.sourceOrderRef)
              .join(', ')}) are still awaiting Front Desk receipt. Receive or reject them before checkout.`
          );
        }

        recalculateFolio(db, folio.id);
        const nowIso = new Date().toISOString();
        const todayLagos = getLagosDateString();

        const settleAmount = Math.max(0, Math.round(Number(paymentAmountNgn || 0)));
        if (settleAmount > 0) {
          const validMethod: PaymentMethod =
            paymentMethod === 'Cash' ||
            paymentMethod === 'POS' ||
            paymentMethod === 'Bank Transfer' ||
            paymentMethod === 'Corporate Account' ||
            paymentMethod === 'Complimentary'
              ? paymentMethod
              : 'POS';
          const terminalPayment = attachTerminalPayment(
            db,
            'Front Desk',
            validMethod,
            terminalPayload,
            settleAmount,
            nowIso
          );
          const txNum = db.counters.tx++;
          const txRef = `TX-2611-${txNum}`;

          db.folioEntries.push({
            id: `fe_${Date.now()}_${txNum}`,
            folioId: folio.id,
            entryType: 'Payment',
            department: 'Accommodation',
            salesPoint: 'Front Desk',
            description: `Final checkout settlement (${validMethod})`,
            amountNgn: settleAmount,
            paymentMethod: validMethod,
            transactionRef: txRef,
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            ...(terminalPayment ? { terminalPayment } : {}),
            createdAt: nowIso,
          });

          let checkoutCorpId = folio.corporateAccountId || null;
          if (validMethod === 'Corporate Account') {
            const reqCorp = corporateAccountId ? String(corporateAccountId).trim() : '';
            const corp = reqCorp
              ? db.corporateAccounts.find((c) => c.id === reqCorp)
              : checkoutCorpId
                ? db.corporateAccounts.find((c) => c.id === checkoutCorpId)
                : undefined;
            if (!corp) {
              throw new Error('Please select an existing Corporate Account for Corporate Account checkout.');
            }
            if (corp.status === 'Suspended' && reqCorp) {
              throw new Error(`Corporate account ${corp.organizationName} is currently suspended.`);
            }
            checkoutCorpId = corp.id;
            folio.corporateAccountId = corp.id;
            folio.corporateAccountNumber = corp.accountNumber;
            folio.corporateOrganizationName = corp.organizationName;
            const resRec = db.reservations.find((r) => r.id === folio.reservationId);
            if (resRec) {
              resRec.corporateAccountId = corp.id;
              resRec.corporateAccountNumber = corp.accountNumber;
              resRec.corporateOrganizationName = corp.organizationName;
            }
          }

          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${txNum}`,
            txRef,
            dateLagos: todayLagos,
            department: 'Accommodation',
            salesPoint: 'Front Desk',
            txType: 'Revenue',
            paymentMethod: validMethod,
            amountNgn: settleAmount,
            description: `Checkout settlement ${folio.folioNumber} (Room ${folio.roomNumber}, ${folio.guestName})`,
            folioId: folio.id,
            reservationId: folio.reservationId,
            ...(checkoutCorpId ? { corporateAccountId: checkoutCorpId } : {}),
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            ...(terminalPayment ? { terminalPayment } : {}),
            createdAt: nowIso,
          });

          recalculateFolio(db, folio.id);
        }

        const allowCityLedgerTransfer =
          Boolean(transferToCityLedger) &&
          (Boolean(folio.corporateAccountId) ||
            req.staffUser!.role === 'Super Administrator' ||
            req.staffUser!.role === 'Administrator' ||
            req.staffUser!.role === 'Supervisor');

        if (folio.balanceNgn > 0 && !allowCityLedgerTransfer) {
          throw new Error(
            `Outstanding balance of ₦${folio.balanceNgn.toLocaleString('en-NG')} remains. Full settlement is required (or transfer to City Ledger for authorized corporate/credit check-out).`
          );
        }

        folio.status = 'Closed';
        folio.closedAt = nowIso;

        const reservation = db.reservations.find((r) => r.id === folio.reservationId);
        if (reservation) {
          reservation.status = 'Checked Out';
          reservation.checkedOutAt = nowIso;
        }

        // Deactivate RFID access on checkout (keep dedicated room binding in Standby)
        const revokedCards: string[] = [];
        const revokedLogs: any[] = [];
        for (const card of db.rfidCards) {
          if (card.roomId === folio.roomId && (card.status === 'Active' || card.status === 'Expired')) {
            const isBoundToRoom = card.boundRoomId === folio.roomId;
            card.status = isBoundToRoom ? 'Standby' : 'Revoked';
            card.lockSyncStatus = 'Deactivated';
            card.revokedAt = nowIso;
            card.roomId = null;
            card.roomNumber = null;
            card.reservationId = null;
            card.guestName = null;
            card.expiresAt = null;
            revokedCards.push(card.cardUid);
            const rLog = {
              id: `rlog_${Date.now()}_co_${revokedCards.length}`,
              branchId: folio.branchId || 'br_vi',
              cardUid: card.cardUid,
              roomNumber: folio.roomNumber,
              guestName: folio.guestName,
              eventType: 'Keycard Revoked' as const,
              staffId: req.staffUser!.id,
              staffName: req.staffUser!.name,
              staffRole: req.staffUser!.role,
              result: 'Denied' as const,
              reason: isBoundToRoom
                ? 'Bound room keycard deactivated & returned to Standby on check-out'
                : 'Unbound keycard revoked upon guest check-out',
              scannedAt: nowIso,
            };
            db.rfidAccessLogs.unshift(rLog);
            revokedLogs.push(rLog);
          }
        }

        const room = db.rooms.find((r) => r.id === folio.roomId);
        if (room) {
          room.status = 'Awaiting Cleaning';
          room.activeReservationId = null;
          room.activeFolioId = null;
          room.activeRfidCardId = null;
          room.notes = `Checked out ${todayLagos} — awaiting housekeeping`;
        }

        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: 'Check-Out & RFID Revocation',
          department: 'Front Desk',
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          details: `Closed ${folio.folioNumber} (Room ${folio.roomNumber}), revoked RFID [${revokedCards.join(', ') || 'None'}], room marked Awaiting Cleaning`,
          createdAt: nowIso,
        });

        return { folio, revokedCards, room, revokedLogs };
      });
      for (const rl of result.revokedLogs) {
        broadcastRfidEvent(rl);
      }
      res.json({ folio: result.folio, revokedCards: result.revokedCards, room: result.room });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Checkout failed.' });
    }
  });

  // ---------------------------------------------------------------------------
  // FRONT DESK FOLIO CHARGE RECEIPT & APPROVAL QUEUE
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/folio-charges/:id/receive',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist']),
    async (req: AuthedRequest, res) => {
      try {
        const result = await withTransaction((db) => {
          assertSupervisorUnit(req.staffUser!, ['Front Desk & Rooms']);
          const pending = (db.pendingFolioCharges || []).find((c) => c.id === req.params.id);
          if (!pending) throw new Error('Pending folio charge record not found.');
          if (pending.status !== 'Pending Front Desk Receipt') {
            throw new Error(`This charge has already been ${pending.status.toLowerCase()}.`);
          }

          const folio = db.folios.find((f) => f.id === pending.folioId && f.status === 'Open');
          if (!folio) throw new Error('Target guest folio is closed or unavailable.');

          const nowIso = new Date().toISOString();
          const txNum = db.counters.tx++;
          const txRef = `TX-2611-${txNum}`;

          const entry = {
            id: `fe_${Date.now()}_${txNum}`,
            folioId: folio.id,
            entryType: 'Charge' as const,
            department: pending.department,
            salesPoint: pending.salesPoint,
            description: pending.description,
            amountNgn: pending.amountNgn,
            paymentMethod: 'Room Charge' as const,
            transactionRef: txRef,
            staffId: pending.submittedByStaffId,
            staffName: `${pending.submittedByName} (Rec: ${req.staffUser!.name})`,
            createdAt: nowIso,
          };
          db.folioEntries.push(entry);
          const updatedFolio = recalculateFolio(db, folio.id)!;

          pending.status = 'Received & Posted';
          pending.reviewedByStaffId = req.staffUser!.id;
          pending.reviewedByName = req.staffUser!.name;
          pending.resolvedAt = nowIso;

          if (pending.sourceType === 'POS') {
            const ord = db.posOrders.find((o) => o.id === pending.sourceOrderId);
            if (ord) {
              ord.folioChargeStatus = 'Posted to Folio';
              if (!ord.settledAt) ord.settledAt = nowIso;
            }
          } else {
            const lnd = db.laundryOrders.find((o) => o.id === pending.sourceOrderId);
            if (lnd) {
              lnd.folioChargeStatus = 'Posted to Folio';
            }
          }

          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: 'Front Desk Received Room Charge',
            department: 'Front Desk',
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `Received ${pending.chargeRef} (${pending.sourceOrderRef}) for Room ${pending.roomNumber} · ₦${pending.amountNgn.toLocaleString('en-NG')} posted to ${folio.folioNumber}`,
            createdAt: nowIso,
          });

          return { charge: pending, entry, folio: updatedFolio };
        });
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to receive folio charge.' });
      }
    }
  );

  router.post(
    '/staff/folio-charges/:id/reject',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist']),
    async (req: AuthedRequest, res) => {
      const { reason } = req.body ?? {};
      try {
        const charge = await withTransaction((db) => {
          assertSupervisorUnit(req.staffUser!, ['Front Desk & Rooms']);
          const pending = (db.pendingFolioCharges || []).find((c) => c.id === req.params.id);
          if (!pending) throw new Error('Pending folio charge record not found.');
          if (pending.status !== 'Pending Front Desk Receipt') {
            throw new Error(`This charge has already been ${pending.status.toLowerCase()}.`);
          }

          const nowIso = new Date().toISOString();
          pending.status = 'Rejected';
          pending.reviewedByStaffId = req.staffUser!.id;
          pending.reviewedByName = req.staffUser!.name;
          pending.rejectionReason = String(reason || 'Rejected at Front Desk').trim();
          pending.resolvedAt = nowIso;

          if (pending.sourceType === 'POS') {
            const ord = db.posOrders.find((o) => o.id === pending.sourceOrderId);
            if (ord) ord.folioChargeStatus = 'Rejected';
          } else {
            const lnd = db.laundryOrders.find((o) => o.id === pending.sourceOrderId);
            if (lnd) lnd.folioChargeStatus = 'Rejected';
          }

          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: 'Front Desk Rejected Room Charge',
            department: 'Front Desk',
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `Rejected ${pending.chargeRef} (${pending.sourceOrderRef}) for Room ${pending.roomNumber}: ${pending.rejectionReason}`,
            createdAt: nowIso,
          });

          return pending;
        });
        res.json({ charge });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to reject folio charge.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // DEPARTMENTAL POS (RESTAURANT & BAR)
  // ---------------------------------------------------------------------------
  router.post('/staff/pos/orders', requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist', 'Waiter']), async (req: AuthedRequest, res) => {
    const { salesPoint, items, paymentMethod, roomNumber, tableOrRoom, discountNgn, terminalPayment: terminalPayload } = req.body ?? {};
    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'Order must contain at least one menu item.' });
      return;
    }

    try {
      const order = await withTransaction((db) => {
        assertSupervisorUnit(req.staffUser!, ['Restaurant & Bar POS', 'Front Desk & Rooms']);
        const sp: 'Main Restaurant' | 'Sky Lounge Bar' | 'Pool Bar' =
          salesPoint === 'Sky Lounge Bar' || salesPoint === 'Pool Bar' ? salesPoint : 'Main Restaurant';
        if (req.staffUser!.role === 'Waiter') {
          const allowedPoints = getWaiterAllowedSalesPoints(req.staffUser!);
          if (!allowedPoints.includes(sp)) {
            throw new Error(
              `Your waiter terminal (${getWaiterDepartment(req.staffUser!)} Waiter) is restricted to ${allowedPoints.join(' / ')}.`
            );
          }
        }
        const spUnit: OperationalUnitName =
          sp === 'Sky Lounge Bar' ? 'Bar' : sp === 'Pool Bar' ? 'Pool Bar' : 'Main Restaurant';
        assertNoBlockingHandover(db, req.staffUser!, 'POS', [spUnit]);

        const nowIso = new Date().toISOString();
        const todayLagos = getLagosDateString();
        const orderNum = db.counters.order++;
        const orderRef = `ORD-${orderNum}`;
        const orderId = `ord_${Date.now()}_${orderNum}`;

        let subtotalNgn = 0;
        const resolvedItems = items.map((reqItem: { itemId: string; qty: number }) => {
          const menu = db.menuItems.find((m) => m.id === reqItem.itemId && m.active);
          if (!menu) throw new Error(`Menu item ${reqItem.itemId} is unavailable.`);
          const qty = Math.max(1, Math.round(Number(reqItem.qty || 1)));
          const lineTotalNgn = menu.priceNgn * qty;
          subtotalNgn += lineTotalNgn;

          // Atomic departmental stock deduction if linked (leaves Central Store untouched until released)
          if (menu.linkedInventoryId && menu.linkedInventoryQty > 0) {
            const inv = db.inventoryItems.find((i) => i.id === menu.linkedInventoryId);
            if (inv) {
              const deduct = menu.linkedInventoryQty * qty;
              const prevDept = inv.departmentStock ?? 0;
              inv.departmentStock = Math.max(0, prevDept - deduct);
              db.inventoryMovements.unshift({
                id: `imv_${Date.now()}_${inv.id}_${Math.random().toString(36).slice(2, 6)}`,
                branchId: inv.branchId || req.staffUser!.branchId || 'br_vi',
                itemId: inv.id,
                itemName: inv.name,
                department: inv.department,
                location: 'Department',
                movementType: 'Deduction',
                quantityDelta: -deduct,
                previousStock: prevDept,
                newStock: inv.departmentStock,
                reference: orderRef,
                staffName: req.staffUser!.name,
                ...resolveMovementShiftMeta(db, req.staffUser!, nowIso, sp),
                createdAt: nowIso,
              });
            }
          }

          return {
            itemId: menu.id,
            name: menu.name,
            qty,
            unitPriceNgn: menu.priceNgn,
            lineTotalNgn,
          };
        });

        const parsedDiscount = Math.max(0, Math.min(subtotalNgn, Math.round(Number(discountNgn || 0))));
        if (
          parsedDiscount > subtotalNgn * 0.15 &&
          req.staffUser!.role !== 'Super Administrator' &&
          req.staffUser!.role !== 'Administrator'
        ) {
          throw new Error('POS discounts over 15% require Administrator or Super Administrator authorization.');
        }
        const totalNgn = subtotalNgn - parsedDiscount;

        const validMethod: PaymentMethod =
          paymentMethod === 'Cash' ||
          paymentMethod === 'POS' ||
          paymentMethod === 'Bank Transfer' ||
          paymentMethod === 'Room Charge' ||
          paymentMethod === 'Corporate Account' ||
          paymentMethod === 'Complimentary'
            ? paymentMethod
            : 'POS';

        const dept: 'Restaurant' | 'Bar' = sp === 'Sky Lounge Bar' || sp === 'Pool Bar' ? 'Bar' : 'Restaurant';

        let folioId: string | null = null;
        let resolvedRoomNumber: string | null = null;
        let guestName: string | null = 'Walk-in Guest';
        let folioChargeStatus: 'Pending Front Desk Receipt' | undefined;

        if (validMethod === 'Room Charge') {
          const room = db.rooms.find((r) => r.roomNumber === String(roomNumber || '').trim());
          if (!room || room.status !== 'Occupied' || !room.activeFolioId) {
            throw new Error(`Room ${roomNumber || '?'} does not have an active checked-in Guest Folio for room charges.`);
          }
          const folio = db.folios.find((f) => f.id === room.activeFolioId && f.status === 'Open');
          if (!folio) throw new Error('Open Guest Folio not found for selected room.');
          folioId = folio.id;
          resolvedRoomNumber = room.roomNumber;
          guestName = folio.guestName;
          folioChargeStatus = 'Pending Front Desk Receipt';

          if (!Array.isArray(db.pendingFolioCharges)) db.pendingFolioCharges = [];
          const fcNum = db.counters.folioCharge++;
          const chargeRef = `FCHG-2611-${String(fcNum).padStart(2, '0')}`;
          db.pendingFolioCharges.unshift({
            id: `fchg_${Date.now()}_${fcNum}`,
            chargeRef,
            sourceType: 'POS',
            sourceOrderId: orderId,
            sourceOrderRef: orderRef,
            department: dept,
            salesPoint: sp,
            folioId: folio.id,
            roomNumber: room.roomNumber,
            guestName: folio.guestName,
            description: `POS Order ${orderRef} (${resolvedItems.map((i) => `${i.qty}x ${i.name}`).join(', ')})`,
            items: resolvedItems,
            amountNgn: totalNgn,
            submittedByStaffId: req.staffUser!.id,
            submittedByName: req.staffUser!.name,
            status: 'Pending Front Desk Receipt',
            reviewedByStaffId: null,
            reviewedByName: null,
            rejectionReason: '',
            createdAt: nowIso,
            resolvedAt: null,
          });
        }

        let orderTerminalPayment: TerminalPaymentDetails | undefined;
        if (validMethod !== 'Room Charge') {
          orderTerminalPayment = attachTerminalPayment(
            db,
            sp,
            validMethod,
            terminalPayload,
            totalNgn,
            nowIso
          );
          const txNum = db.counters.tx++;
          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${txNum}`,
            txRef: `TX-2611-${txNum}`,
            dateLagos: todayLagos,
            department: dept,
            salesPoint: sp,
            txType: 'Revenue',
            paymentMethod: validMethod,
            amountNgn: totalNgn,
            description: `POS Order ${orderRef} at ${sp}`,
            folioId: null,
            reservationId: null,
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            ...(orderTerminalPayment ? { terminalPayment: orderTerminalPayment } : {}),
            createdAt: nowIso,
          });
        }

        if (parsedDiscount > 0) {
          const txDisc = db.counters.tx++;
          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${txDisc}`,
            txRef: `TX-2611-${txDisc}`,
            dateLagos: todayLagos,
            department: dept,
            salesPoint: sp,
            txType: 'Discount',
            paymentMethod: 'N/A',
            amountNgn: parsedDiscount,
            description: `POS Discount on ${orderRef}`,
            folioId,
            reservationId: null,
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            createdAt: nowIso,
          });
        }

        const newOrder = {
          id: orderId,
          orderRef,
          department: dept,
          salesPoint: sp,
          tableOrRoom: resolvedRoomNumber ? `Room ${resolvedRoomNumber}` : String(tableOrRoom || 'Counter').trim(),
          folioId,
          roomNumber: resolvedRoomNumber,
          guestName,
          items: resolvedItems,
          subtotalNgn,
          discountNgn: parsedDiscount,
          totalNgn,
          paymentMethod: validMethod,
          ...(orderTerminalPayment ? { terminalPayment: orderTerminalPayment } : {}),
          ...(folioChargeStatus ? { folioChargeStatus } : {}),
          status: 'Pending' as const,
          statusHistory: [
            {
              status: 'Pending',
              actorStaffId: req.staffUser!.id,
              actorName: req.staffUser!.name,
              actorRole: req.staffUser!.role,
              note: `Order created at ${sp} (${validMethod})`,
              changedAt: nowIso,
            },
          ],
          staffId: req.staffUser!.id,
          staffName: req.staffUser!.name,
          createdAt: nowIso,
          settledAt: validMethod === 'Room Charge' ? null : nowIso,
        };

        db.posOrders.unshift(newOrder);
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: validMethod === 'Room Charge' ? 'POS Room Charge Queued for Front Desk' : 'POS Order Placed',
          department: dept,
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          details: `${orderRef} at ${sp} · ₦${totalNgn.toLocaleString('en-NG')} (${validMethod})${
            validMethod === 'Room Charge' ? ` — awaiting Front Desk receipt for Room ${resolvedRoomNumber}` : ''
          }`,
          createdAt: nowIso,
        });

        return newOrder;
      });
      res.status(201).json({ order });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to place POS order.' });
    }
  });

  router.patch('/staff/pos/orders/:id/status', requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Waiter']), async (req: AuthedRequest, res) => {
    const { status, note } = req.body ?? {};
    if (!['Pending', 'Preparing', 'Served', 'Settled', 'Cancelled'].includes(status)) {
      res.status(400).json({ error: 'Invalid POS order status.' });
      return;
    }
    const cleanNote = sanitizePlainText(note || '', 200);
    if (status === 'Cancelled' && req.staffUser!.role === 'Waiter') {
      res.status(403).json({ error: 'Waiters cannot cancel orders directly. Request Supervisor or Administrator cancellation.' });
      return;
    }
    if (status === 'Cancelled' && cleanNote.length < 4) {
      res.status(400).json({ error: 'Provide a clear reason (min 4 characters) when cancelling an order.' });
      return;
    }

    try {
      const order = await withTransaction((db) => {
        assertSupervisorUnit(req.staffUser!, ['Restaurant & Bar POS']);
        const target = db.posOrders.find((o) => o.id === req.params.id);
        if (!target) throw new Error('Order not found.');
        if (req.staffUser!.role === 'Waiter') {
          const allowedPoints = getWaiterAllowedSalesPoints(req.staffUser!);
          if (!allowedPoints.includes(target.salesPoint)) {
            throw new Error(
              `Your waiter terminal (${getWaiterDepartment(req.staffUser!)} Waiter) cannot update ${target.salesPoint} orders.`
            );
          }
        }
        if (target.voidStatus === 'Voided') {
          throw new Error('Voided orders cannot change fulfilment status.');
        }
        const spUnit: OperationalUnitName =
          target.salesPoint === 'Sky Lounge Bar'
            ? 'Bar'
            : target.salesPoint === 'Pool Bar'
              ? 'Pool Bar'
              : 'Main Restaurant';
        assertNoBlockingHandover(db, req.staffUser!, 'POS', [spUnit]);
        const prevStatus = target.status;
        const nowIso = new Date().toISOString();
        target.status = status;
        if (status === 'Settled' && !target.settledAt) target.settledAt = nowIso;
        if (!Array.isArray(target.statusHistory)) {
          target.statusHistory = [
            {
              status: prevStatus,
              actorStaffId: target.staffId,
              actorName: target.staffName,
              actorRole: 'Staff',
              note: 'Initial order logged',
              changedAt: target.createdAt,
            },
          ];
        }
        target.statusHistory.push({
          status,
          actorStaffId: req.staffUser!.id,
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          ...(cleanNote ? { note: cleanNote } : {}),
          changedAt: nowIso,
        });

        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          branchId: target.branchId || req.staffUser!.branchId || 'br_vi',
          action: status === 'Cancelled' ? 'POS Order Cancelled' : 'POS Order Status Updated',
          department: target.department,
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          details: `${target.orderRef} (${target.salesPoint}): ${prevStatus} → ${status}${cleanNote ? ` · ${cleanNote}` : ''}`,
          createdAt: nowIso,
        });
        recordSecurityAudit(db, {
          actorStaffId: req.staffUser!.id,
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          branchId: target.branchId || req.staffUser!.branchId || 'br_vi',
          action: status === 'Cancelled' ? 'POS Order Cancelled' : 'POS Order Status Updated',
          resourceType: 'PosOrder',
          resourceId: target.orderRef,
          summary: `${target.orderRef} status changed ${prevStatus} → ${status}${cleanNote ? ` (${cleanNote})` : ''}`,
          ipAddress: req.ip,
        });
        return target;
      });
      res.json({ order });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update order status.' });
    }
  });

  // ---------------------------------------------------------------------------
  // LAUNDRY OPERATIONS (POS DOCKET STYLE + CUSTOM CUSTOMER NAME + FRONT DESK FOLIO QUEUE)
  // ---------------------------------------------------------------------------
  router.post('/staff/laundry/orders', requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist']), async (req: AuthedRequest, res) => {
    if (req.staffUser!.role === 'Receptionist' && !isLaundryReceptionist(req.staffUser!)) {
      res.status(403).json({ error: 'Only Laundry Receptionists, Laundry Supervisors, or Administrators may log Laundry Desk dockets.' });
      return;
    }
    const {
      items,
      paymentMethod,
      roomNumber,
      guestName,
      customerPhone,
      customerType,
      garmentTagCode,
      discountNgn,
      terminalPayment: terminalPayload,
    } = req.body ?? {};
    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'Add at least one garment/service item to the laundry docket.' });
      return;
    }

    try {
      const order = await withTransaction((db) => {
        assertSupervisorUnit(req.staffUser!, ['Laundry Desk', 'Front Desk & Rooms']);
        assertNoBlockingHandover(db, req.staffUser!, 'POS', ['Laundry Desk']);

        let subtotalNgn = 0;
        const resolvedItems = items.map((reqItem: { itemId: string; qty: number }) => {
          const svc = db.laundryServices.find((s) => s.id === reqItem.itemId && s.active !== false);
          if (!svc) throw new Error('Selected laundry service item is unavailable.');
          const qty = Math.max(1, Math.round(Number(reqItem.qty || 1)));
          const lineTotalNgn = svc.priceNgn * qty;
          subtotalNgn += lineTotalNgn;
          return { itemId: svc.id, name: svc.name, qty, unitPriceNgn: svc.priceNgn, lineTotalNgn };
        });

        const parsedDiscount = Math.max(0, Math.min(subtotalNgn, Math.round(Number(discountNgn || 0))));
        if (
          parsedDiscount > subtotalNgn * 0.15 &&
          req.staffUser!.role !== 'Super Administrator' &&
          req.staffUser!.role !== 'Administrator'
        ) {
          throw new Error('Laundry discounts over 15% require Administrator or Super Administrator authorization.');
        }
        const totalNgn = subtotalNgn - parsedDiscount;

        const validMethod: PaymentMethod =
          paymentMethod === 'Cash' ||
          paymentMethod === 'POS' ||
          paymentMethod === 'Bank Transfer' ||
          paymentMethod === 'Room Charge' ||
          paymentMethod === 'Corporate Account' ||
          paymentMethod === 'Complimentary'
            ? paymentMethod
            : 'Room Charge';

        const nowIso = new Date().toISOString();
        const todayLagos = getLagosDateString();
        const lndNum = db.counters.laundry++;
        const orderRef = `LND-${lndNum}`;
        const orderId = `lnd_${Date.now()}_${lndNum}`;

        let folioId: string | null = null;
        let resolvedRoom: string | null = null;
        const typedName = String(guestName || '').trim();
        let resolvedGuest = typedName || 'Walk-in Guest';
        let folioChargeStatus: 'Pending Front Desk Receipt' | undefined;
        let laundryTerminalPayment: TerminalPaymentDetails | undefined;

        if (validMethod === 'Room Charge') {
          const room = db.rooms.find((r) => r.roomNumber === String(roomNumber || '').trim());
          if (!room || room.status !== 'Occupied' || !room.activeFolioId) {
            throw new Error(`Room ${roomNumber || '?'} has no active checked-in Guest Folio.`);
          }
          const folio = db.folios.find((f) => f.id === room.activeFolioId && f.status === 'Open');
          if (!folio) throw new Error('Open Guest Folio not found.');
          folioId = folio.id;
          resolvedRoom = room.roomNumber;
          resolvedGuest = typedName || folio.guestName;
          folioChargeStatus = 'Pending Front Desk Receipt';

          if (!Array.isArray(db.pendingFolioCharges)) db.pendingFolioCharges = [];
          const fcNum = db.counters.folioCharge++;
          db.pendingFolioCharges.unshift({
            id: `fchg_${Date.now()}_${fcNum}`,
            chargeRef: `FCHG-2611-${String(fcNum).padStart(2, '0')}`,
            sourceType: 'Laundry',
            sourceOrderId: orderId,
            sourceOrderRef: orderRef,
            department: 'Laundry',
            salesPoint: 'Laundry Desk',
            folioId: folio.id,
            roomNumber: room.roomNumber,
            guestName: resolvedGuest,
            description: `Laundry ${orderRef} for ${resolvedGuest} (${resolvedItems.map((i) => `${i.qty}x ${i.name}`).join(', ')})`,
            items: resolvedItems,
            amountNgn: totalNgn,
            submittedByStaffId: req.staffUser!.id,
            submittedByName: req.staffUser!.name,
            status: 'Pending Front Desk Receipt',
            reviewedByStaffId: null,
            reviewedByName: null,
            rejectionReason: '',
            createdAt: nowIso,
            resolvedAt: null,
          });
        } else {
          laundryTerminalPayment = attachTerminalPayment(
            db,
            'Laundry Desk',
            validMethod,
            terminalPayload,
            totalNgn,
            nowIso
          );
          const txNum = db.counters.tx++;
          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${txNum}`,
            txRef: `TX-2611-${txNum}`,
            dateLagos: todayLagos,
            department: 'Laundry',
            salesPoint: 'Laundry Desk',
            txType: 'Revenue',
            paymentMethod: validMethod,
            amountNgn: totalNgn,
            description: `Laundry ${orderRef} (${resolvedGuest})`,
            folioId: null,
            reservationId: null,
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            ...(laundryTerminalPayment ? { terminalPayment: laundryTerminalPayment } : {}),
            createdAt: nowIso,
          });
        }

        if (parsedDiscount > 0) {
          const txDisc = db.counters.tx++;
          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${txDisc}`,
            txRef: `TX-2611-${txDisc}`,
            dateLagos: todayLagos,
            department: 'Laundry',
            salesPoint: 'Laundry Desk',
            txType: 'Discount',
            paymentMethod: 'N/A',
            amountNgn: parsedDiscount,
            description: `Laundry Discount on ${orderRef}`,
            folioId,
            reservationId: null,
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            createdAt: nowIso,
          });
        }

        const resolvedCustomerType: 'In-House Guest' | 'Outside Customer' =
          customerType === 'Outside Customer' || (!resolvedRoom && validMethod !== 'Room Charge')
            ? 'Outside Customer'
            : 'In-House Guest';

        const created = {
          id: orderId,
          branchId: req.staffUser!.branchId || 'br_vi',
          orderRef,
          guestName: resolvedGuest,
          ...(customerPhone ? { customerPhone: sanitizePlainText(customerPhone, 30) } : {}),
          customerType: resolvedCustomerType,
          ...(garmentTagCode ? { garmentTagCode: sanitizePlainText(garmentTagCode, 40) } : {}),
          roomNumber: resolvedRoom,
          folioId,
          items: resolvedItems,
          subtotalNgn,
          discountNgn: parsedDiscount,
          totalNgn,
          paymentMethod: validMethod,
          ...(laundryTerminalPayment ? { terminalPayment: laundryTerminalPayment } : {}),
          ...(folioChargeStatus ? { folioChargeStatus } : {}),
          status: 'Received' as const,
          statusHistory: [
            {
              status: 'Received',
              actorStaffId: req.staffUser!.id,
              actorName: req.staffUser!.name,
              actorRole: req.staffUser!.role,
              note: `Laundry docket logged (${validMethod})`,
              changedAt: nowIso,
            },
          ],
          staffId: req.staffUser!.id,
          staffName: req.staffUser!.name,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        db.laundryOrders.unshift(created);
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: validMethod === 'Room Charge' ? 'Laundry Charge Queued for Front Desk' : 'Laundry Order Logged',
          department: 'Laundry',
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          details: `${orderRef} for ${resolvedGuest} · ₦${totalNgn.toLocaleString('en-NG')} (${validMethod})`,
          createdAt: nowIso,
        });
        return created;
      });
      res.status(201).json({ order });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create laundry order.' });
    }
  });

  router.patch('/staff/laundry/orders/:id/status', requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist']), async (req: AuthedRequest, res) => {
    if (req.staffUser!.role === 'Receptionist' && !isLaundryReceptionist(req.staffUser!)) {
      res.status(403).json({ error: 'Only Laundry Receptionists, Laundry Supervisors, or Administrators may update Laundry Desk dockets.' });
      return;
    }
    const { status, note } = req.body ?? {};
    if (!['Received', 'Washing', 'Ironing', 'Ready', 'Delivered', 'Cancelled'].includes(status)) {
      res.status(400).json({ error: 'Invalid laundry status.' });
      return;
    }
    if (status === 'Cancelled' && req.staffUser!.role === 'Receptionist') {
      res.status(403).json({ error: 'Laundry Receptionists cannot cancel dockets directly. Use Flag Void for Supervisor or Administrator approval.' });
      return;
    }
    const cleanNote = sanitizePlainText(note || '', 200);
    if (status === 'Cancelled' && cleanNote.length < 4) {
      res.status(400).json({ error: 'Provide a clear reason (min 4 characters) when cancelling a laundry docket.' });
      return;
    }

    try {
      const order = await withTransaction((db) => {
        assertSupervisorUnit(req.staffUser!, ['Laundry Desk', 'Front Desk & Rooms']);
        assertNoBlockingHandover(db, req.staffUser!, 'POS', ['Laundry Desk']);
        const target = db.laundryOrders.find((o) => o.id === req.params.id);
        if (!target) throw new Error('Laundry order not found.');
        if (target.voidStatus === 'Voided') {
          throw new Error('Voided laundry orders cannot change status.');
        }
        const prevStatus = target.status;
        const nowIso = new Date().toISOString();
        target.status = status;
        target.updatedAt = nowIso;
        if (!Array.isArray(target.statusHistory)) {
          target.statusHistory = [
            {
              status: prevStatus,
              actorStaffId: target.staffId,
              actorName: target.staffName,
              actorRole: 'Staff',
              note: 'Initial docket received',
              changedAt: target.createdAt,
            },
          ];
        }
        target.statusHistory.push({
          status,
          actorStaffId: req.staffUser!.id,
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          ...(cleanNote ? { note: cleanNote } : {}),
          changedAt: nowIso,
        });
        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          branchId: target.branchId || req.staffUser!.branchId || 'br_vi',
          action: status === 'Cancelled' ? 'Laundry Order Cancelled' : 'Laundry Order Status Updated',
          department: 'Laundry',
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          details: `${target.orderRef} (${target.guestName}): ${prevStatus} → ${status}${cleanNote ? ` · ${cleanNote}` : ''}`,
          createdAt: nowIso,
        });
        recordSecurityAudit(db, {
          actorStaffId: req.staffUser!.id,
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          branchId: target.branchId || req.staffUser!.branchId || 'br_vi',
          action: status === 'Cancelled' ? 'Laundry Order Cancelled' : 'Laundry Order Status Updated',
          resourceType: 'LaundryOrder',
          resourceId: target.orderRef,
          summary: `${target.orderRef} status changed ${prevStatus} → ${status}${cleanNote ? ` (${cleanNote})` : ''}`,
          ipAddress: req.ip,
        });
        return target;
      });
      res.json({ order });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update laundry order.' });
    }
  });

  // ---------------------------------------------------------------------------
  // INVENTORY & STORE REQUISITION RELEASE WORKFLOW
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/inventory/requisitions',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Inventory', 'Waiter']),
    async (req: AuthedRequest, res) => {
      const { itemId, quantityRequested, items, department, notes } = req.body ?? {};
      const rawItems: Array<{ itemId: string; quantityRequested: number }> =
        Array.isArray(items) && items.length > 0
          ? items
          : itemId && quantityRequested
            ? [{ itemId, quantityRequested }]
            : [];

      if (rawItems.length === 0) {
        res.status(400).json({ error: 'Add at least one inventory item and quantity to your requisition list.' });
        return;
      }

      try {
        const requisition = await withTransaction((db) => {
          const viewer = req.staffUser!;
          assertNoBlockingHandover(db, viewer, 'Inventory');
          const supScope = viewer.role === 'Supervisor' ? getSupervisorScope(viewer.supervisorUnit) : null;

          const resolvedLines = rawItems.map((entry) => {
            const item = db.inventoryItems.find((i) => i.id === entry.itemId);
            if (!item) throw new Error(`Inventory item ${entry.itemId} not found.`);
            if (
              supScope &&
              !supScope.canAccessCentralStoreAll &&
              !supScope.inventoryDepartments.includes(item.department)
            ) {
              throw new Error(
                `Supervisor (${supScope.unit}) cannot requisition items from ${item.department}.`
              );
            }
            const qty = Math.max(1, Math.round(Number(entry.quantityRequested || 0)));
            return {
              itemId: item.id,
              sku: item.sku,
              itemName: item.name,
              unit: item.unit,
              department: item.department,
              quantityRequested: qty,
              unitCostNgn: item.unitCostNgn,
            };
          });

          const reqNum = db.counters.req++;
          const reqRef = `REQ-2611-${String(reqNum).padStart(2, '0')}`;
          const nowIso = new Date().toISOString();
          const primary = resolvedLines[0];
          const reqDept = (department || primary.department) as DepartmentName;
          if (
            supScope &&
            !supScope.canAccessCentralStoreAll &&
            !supScope.inventoryDepartments.includes(reqDept)
          ) {
            throw new Error(
              `Supervisor (${supScope.unit}) can only submit requisitions for ${supScope.inventoryDepartments.join(' / ')}.`
            );
          }
          const totalQty = resolvedLines.reduce((s, l) => s + l.quantityRequested, 0);
          const estimatedCostNgn = resolvedLines.reduce((s, l) => s + l.quantityRequested * l.unitCostNgn, 0);

          const created = {
            id: `sreq_${Date.now()}_${reqNum}`,
            reqRef,
            itemId: primary.itemId,
            itemName:
              resolvedLines.length > 1
                ? `${primary.itemName} (+${resolvedLines.length - 1} more)`
                : primary.itemName,
            department: reqDept,
            quantityRequested: totalQty,
            items: resolvedLines.map((l, idx) => ({
              id: `rln_${Date.now()}_${reqNum}_${idx + 1}`,
              itemId: l.itemId,
              sku: l.sku,
              itemName: l.itemName,
              unit: l.unit,
              quantityRequested: l.quantityRequested,
              quantityReleased: 0,
              unitCostNgn: l.unitCostNgn,
              status: 'Pending' as const,
              decisionByName: null,
              decisionAt: null,
            })),
            estimatedCostNgn,
            requestedByStaffId: req.staffUser!.id,
            requestedByName: req.staffUser!.name,
            notes: String(notes || '').trim(),
            status: 'Pending' as const,
            approvedByName: null,
            createdAt: nowIso,
            resolvedAt: null,
          };
          db.stockRequisitions.unshift(created);

          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: 'Department Requisition Submitted',
            department: reqDept,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `${reqRef} for ${reqDept}: ${resolvedLines
              .map((l) => `${l.quantityRequested} ${l.unit} ${l.itemName}`)
              .join(', ')} — awaiting Store release`,
            createdAt: nowIso,
          });

          return created;
        });
        res.status(201).json({ requisition });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to submit requisition.' });
      }
    }
  );

  router.post(
    '/staff/inventory/requisitions/:id/release',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Inventory']),
    async (req: AuthedRequest, res) => {
      const { itemIds, lines: requestedReleaseLines } = req.body ?? {};
      try {
        const requisition = await withTransaction((db) => {
          assertSupervisorUnit(req.staffUser!, ['Inventory & Store']);
          assertNoBlockingHandover(db, req.staffUser!, 'Inventory');
          const sreq = db.stockRequisitions.find((r) => r.id === req.params.id);
          if (!sreq) throw new Error('Stock requisition not found.');
          if (sreq.status === 'Released' || sreq.status === 'Rejected' || sreq.status === 'Fulfilled') {
            throw new Error(`Requisition ${sreq.reqRef} is already ${sreq.status}.`);
          }

          if (!Array.isArray(sreq.items) || sreq.items.length === 0) {
            const matchedInv = db.inventoryItems.find((i) => i.id === sreq.itemId);
            sreq.items = [
              {
                id: `rln_${sreq.id}_1`,
                itemId: sreq.itemId,
                sku: matchedInv?.sku,
                itemName: sreq.itemName,
                unit: matchedInv?.unit || 'units',
                quantityRequested: sreq.quantityRequested,
                quantityReleased: 0,
                unitCostNgn: matchedInv?.unitCostNgn || 0,
                status: 'Pending',
                decisionByName: null,
                decisionAt: null,
              },
            ];
          } else {
            for (let idx = 0; idx < sreq.items.length; idx++) {
              const l = sreq.items[idx];
              if (!l.status) l.status = 'Pending';
              if (!l.id) l.id = `rln_${sreq.id}_${idx + 1}`;
            }
          }

          const customQtyMap = new Map<string, number>();
          let targetIds: string[] | null = null;
          if (Array.isArray(requestedReleaseLines) && requestedReleaseLines.length > 0) {
            targetIds = [];
            for (const entry of requestedReleaseLines as Array<{ itemId: string; quantityToRelease?: number }>) {
              if (!entry.itemId) continue;
              targetIds.push(entry.itemId);
              if (entry.quantityToRelease !== undefined) {
                customQtyMap.set(entry.itemId, Math.round(Number(entry.quantityToRelease)));
              }
            }
          } else if (Array.isArray(itemIds) && itemIds.length > 0) {
            targetIds = itemIds.map((x: unknown) => String(x));
          }

          const pendingLines = sreq.items.filter((l) => (l.status || 'Pending') === 'Pending');
          if (pendingLines.length === 0) {
            throw new Error(`No pending items remain on ${sreq.reqRef}.`);
          }

          const linesToRelease = targetIds
            ? pendingLines.filter((l) => targetIds!.includes(l.itemId))
            : pendingLines;

          if (linesToRelease.length === 0) {
            throw new Error('Select at least one pending item on the requisition to release.');
          }

          // Resolve exact release quantities and validate Central Store balance before mutating
          const releasePlans = linesToRelease.map((line) => {
            const inv = db.inventoryItems.find((i) => i.id === line.itemId);
            if (!inv) throw new Error(`Inventory item ${line.itemName} not found.`);
            const qtyToRelease = customQtyMap.has(line.itemId)
              ? customQtyMap.get(line.itemId)!
              : line.quantityRequested;
            if (qtyToRelease < 1 || qtyToRelease > line.quantityRequested) {
              throw new Error(
                `Release quantity for ${inv.name} must be between 1 and ${line.quantityRequested} ${inv.unit}.`
              );
            }
            if (inv.storeStock < qtyToRelease) {
              throw new Error(
                `Insufficient Central Store stock for ${inv.name}: ${inv.storeStock} ${inv.unit} available, ${qtyToRelease} requested.`
              );
            }
            return { line, inv, qtyToRelease };
          });

          const nowIso = new Date().toISOString();
          for (const { line, inv, qtyToRelease } of releasePlans) {
            const prevStore = inv.storeStock;
            const prevDept = inv.departmentStock ?? 0;

            inv.storeStock = prevStore - qtyToRelease;
            inv.currentStock = inv.storeStock;
            inv.departmentStock = prevDept + qtyToRelease;

            line.status = 'Released';
            line.quantityReleased = qtyToRelease;
            line.decisionByName = req.staffUser!.name;
            line.decisionAt = nowIso;

            db.inventoryMovements.unshift({
              id: `imv_${Date.now()}_rel_${inv.id}`,
              branchId: inv.branchId || sreq.branchId || req.staffUser!.branchId || 'br_vi',
              itemId: inv.id,
              itemName: inv.name,
              department: sreq.department,
              location: 'Central Store',
              movementType: 'Store Release',
              quantityDelta: -qtyToRelease,
              previousStock: prevStore,
              newStock: inv.storeStock,
              reference: sreq.reqRef,
              unitCostNgn: inv.unitCostNgn,
              notes: `Released ${qtyToRelease} of ${line.quantityRequested} ${inv.unit} to ${sreq.department}`,
              staffName: req.staffUser!.name,
              ...resolveMovementShiftMeta(db, req.staffUser!, nowIso, `${sreq.department} (${sreq.requestedByName})`),
              createdAt: nowIso,
            });

            db.inventoryMovements.unshift({
              id: `imv_${Date.now()}_dept_${inv.id}`,
              branchId: inv.branchId || sreq.branchId || req.staffUser!.branchId || 'br_vi',
              itemId: inv.id,
              itemName: inv.name,
              department: sreq.department,
              location: 'Department',
              movementType: 'Requisition',
              quantityDelta: qtyToRelease,
              previousStock: prevDept,
              newStock: inv.departmentStock,
              reference: sreq.reqRef,
              unitCostNgn: inv.unitCostNgn,
              staffName: req.staffUser!.name,
              ...resolveMovementShiftMeta(db, req.staffUser!, nowIso, `${sreq.department} (${sreq.requestedByName})`),
              createdAt: nowIso,
            });
          }

          const remainingPending = sreq.items.filter((l) => (l.status || 'Pending') === 'Pending').length;
          const anyReleased = sreq.items.some((l) => l.status === 'Released');
          const anyRejected = sreq.items.some((l) => l.status === 'Rejected');

          if (remainingPending > 0) {
            sreq.status = anyReleased || anyRejected ? 'Partially Released' : 'Pending';
            sreq.resolvedAt = null;
          } else if (anyReleased && anyRejected) {
            sreq.status = 'Partially Released';
            sreq.resolvedAt = nowIso;
          } else if (anyReleased) {
            sreq.status = 'Released';
            sreq.resolvedAt = nowIso;
          } else {
            sreq.status = 'Rejected';
            sreq.resolvedAt = nowIso;
          }
          sreq.approvedByName = req.staffUser!.name;

          if (remainingPending === 0) {
            const linkedApr = db.approvals.find((a) => a.targetId === sreq.id && a.status === 'Pending');
            if (linkedApr) {
              linkedApr.status = anyReleased ? 'Approved' : 'Rejected';
              linkedApr.reviewedByName = req.staffUser!.name;
              linkedApr.resolvedAt = nowIso;
            }
          }

          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: 'Store Stock Released to Department',
            department: sreq.department,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `Released ${releasePlans.map((p) => `${p.qtyToRelease} ${p.inv.unit} ${p.inv.name}`).join(', ')} (${sreq.reqRef}) from Central Store to ${sreq.department}`,
            createdAt: nowIso,
          });

          return sreq;
        });
        res.json({ requisition });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to release requisition.' });
      }
    }
  );

  router.post(
    '/staff/inventory/requisitions/:id/reject',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Inventory']),
    async (req: AuthedRequest, res) => {
      const { reason, itemIds } = req.body ?? {};
      try {
        const requisition = await withTransaction((db) => {
          assertSupervisorUnit(req.staffUser!, ['Inventory & Store']);
          assertNoBlockingHandover(db, req.staffUser!, 'Inventory');
          const sreq = db.stockRequisitions.find((r) => r.id === req.params.id);
          if (!sreq) throw new Error('Stock requisition not found.');
          if (sreq.status === 'Released' || sreq.status === 'Rejected' || sreq.status === 'Fulfilled') {
            throw new Error(`Requisition ${sreq.reqRef} is already ${sreq.status}.`);
          }

          if (!Array.isArray(sreq.items) || sreq.items.length === 0) {
            const matchedInv = db.inventoryItems.find((i) => i.id === sreq.itemId);
            sreq.items = [
              {
                id: `rln_${sreq.id}_1`,
                itemId: sreq.itemId,
                sku: matchedInv?.sku,
                itemName: sreq.itemName,
                unit: matchedInv?.unit || 'units',
                quantityRequested: sreq.quantityRequested,
                quantityReleased: 0,
                unitCostNgn: matchedInv?.unitCostNgn || 0,
                status: 'Pending',
                decisionByName: null,
                decisionAt: null,
              },
            ];
          } else {
            for (let idx = 0; idx < sreq.items.length; idx++) {
              const l = sreq.items[idx];
              if (!l.status) l.status = 'Pending';
              if (!l.id) l.id = `rln_${sreq.id}_${idx + 1}`;
            }
          }

          const targetIds =
            Array.isArray(itemIds) && itemIds.length > 0
              ? itemIds.map((x: unknown) => String(x))
              : null;

          const pendingLines = sreq.items.filter((l) => (l.status || 'Pending') === 'Pending');
          const linesToReject = targetIds
            ? pendingLines.filter((l) => targetIds.includes(l.itemId))
            : pendingLines;

          if (linesToReject.length === 0) {
            throw new Error('Select at least one pending item on the requisition to reject.');
          }

          const cleanReason = String(reason || 'Declined by Central Store').trim();
          const nowIso = new Date().toISOString();

          for (const line of linesToReject) {
            line.status = 'Rejected';
            line.quantityReleased = 0;
            line.rejectionReason = cleanReason;
            line.decisionByName = req.staffUser!.name;
            line.decisionAt = nowIso;
          }

          const remainingPending = sreq.items.filter((l) => (l.status || 'Pending') === 'Pending').length;
          const anyReleased = sreq.items.some((l) => l.status === 'Released');

          if (remainingPending > 0) {
            sreq.status = anyReleased ? 'Partially Released' : 'Pending';
            sreq.resolvedAt = null;
          } else if (anyReleased) {
            sreq.status = 'Partially Released';
            sreq.resolvedAt = nowIso;
          } else {
            sreq.status = 'Rejected';
            sreq.notes = cleanReason;
            sreq.resolvedAt = nowIso;
          }
          sreq.approvedByName = req.staffUser!.name;

          if (remainingPending === 0) {
            const linkedApr = db.approvals.find((a) => a.targetId === sreq.id && a.status === 'Pending');
            if (linkedApr) {
              linkedApr.status = anyReleased ? 'Approved' : 'Rejected';
              linkedApr.reviewedByName = req.staffUser!.name;
              linkedApr.resolvedAt = nowIso;
            }
          }

          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: 'Store Requisition Line(s) Rejected',
            department: sreq.department,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `Rejected ${linesToReject.map((l) => l.itemName).join(', ')} on ${sreq.reqRef}: ${cleanReason}`,
            createdAt: nowIso,
          });

          return sreq;
        });
        res.json({ requisition });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to reject requisition.' });
      }
    }
  );

  router.post(
    '/staff/inventory/restock',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Inventory']),
    async (req: AuthedRequest, res) => {
      const { itemId, quantity, unitCostNgn, items, supplierName, notes } = req.body ?? {};
      const rawLines: Array<{ itemId: string; quantity: number; unitCostNgn?: number }> =
        Array.isArray(items) && items.length > 0
          ? items
          : itemId && quantity
            ? [{ itemId, quantity, unitCostNgn }]
            : [];

      if (rawLines.length === 0) {
        res.status(400).json({ error: 'Add at least one item and positive quantity to the Central Store Goods Receipt.' });
        return;
      }

      try {
        const result = await withTransaction((db) => {
          assertSupervisorUnit(req.staffUser!, ['Inventory & Store']);
          assertNoBlockingHandover(db, req.staffUser!, 'Inventory');

          // Always auto-generate a strictly sequential, immutable GRN number (manual overrides blocked)
          const resolvedRef = generateNextGrnNumber(db);
          const cleanSupplier =
            typeof supplierName === 'string' && supplierName.trim()
              ? sanitizePlainText(supplierName, 120)
              : 'Approved Vendor';
          const cleanNotes =
            typeof notes === 'string' && notes.trim() ? sanitizePlainText(notes, 240) : '';
          const nowIso = new Date().toISOString();
          const todayLagos = getLagosDateString();

          // Consolidate duplicate itemIds within the same GRN batch while validating quantities
          const mergedMap = new Map<string, { itemId: string; quantity: number; unitCostNgn?: number }>();
          for (const line of rawLines) {
            const qty = Math.round(Number(line.quantity || 0));
            if (!line.itemId || qty <= 0) {
              throw new Error('Each Goods Receipt item requires a valid SKU and positive quantity.');
            }
            const parsedCost =
              line.unitCostNgn !== undefined && Number(line.unitCostNgn) > 0
                ? Math.round(Number(line.unitCostNgn))
                : undefined;
            const existing = mergedMap.get(line.itemId);
            if (existing) {
              existing.quantity += qty;
              if (parsedCost !== undefined) existing.unitCostNgn = parsedCost;
            } else {
              mergedMap.set(line.itemId, { itemId: line.itemId, quantity: qty, unitCostNgn: parsedCost });
            }
          }

          const updatedItems = [];
          const createdMovements = [];
          const grnLines: GoodsReceivedNoteLine[] = [];
          const summaryParts: string[] = [];

          for (const entry of mergedMap.values()) {
            const target = db.inventoryItems.find((i) => i.id === entry.itemId);
            if (!target) throw new Error(`Inventory item ${entry.itemId} not found.`);

            const prev = target.storeStock ?? target.currentStock ?? 0;
            if (entry.unitCostNgn !== undefined) {
              target.unitCostNgn = entry.unitCostNgn;
            }
            target.storeStock = prev + entry.quantity;
            target.currentStock = target.storeStock;

            const movement = {
              id: `imv_${Date.now()}_${target.id}_${Math.random().toString(36).slice(2, 6)}`,
              branchId: target.branchId || req.staffUser!.branchId || 'br_vi',
              itemId: target.id,
              itemName: target.name,
              department: target.department,
              location: 'Central Store' as const,
              movementType: 'Restock' as const,
              quantityDelta: entry.quantity,
              previousStock: prev,
              newStock: target.storeStock,
              reference: resolvedRef,
              supplierName: cleanSupplier,
              unitCostNgn: target.unitCostNgn,
              notes: cleanNotes || undefined,
              staffName: req.staffUser!.name,
              ...resolveMovementShiftMeta(db, req.staffUser!, nowIso, 'Central Store'),
              createdAt: nowIso,
            };
            db.inventoryMovements.unshift(movement);
            createdMovements.push(movement);
            updatedItems.push(target);
            grnLines.push({
              itemId: target.id,
              sku: target.sku,
              itemName: target.name,
              department: target.department,
              unit: target.unit,
              quantity: entry.quantity,
              unitCostNgn: target.unitCostNgn,
              lineTotalNgn: entry.quantity * target.unitCostNgn,
              previousStoreStock: prev,
              newStoreStock: target.storeStock,
            });
            summaryParts.push(`+${entry.quantity} ${target.unit} ${target.name}`);
          }

          const totalUnits = grnLines.reduce((s, l) => s + l.quantity, 0);
          const totalValueNgn = grnLines.reduce((s, l) => s + l.lineTotalNgn, 0);
          const branchId = updatedItems[0]?.branchId || req.staffUser!.branchId || 'br_vi';

          if (!Array.isArray(db.goodsReceivedNotes)) db.goodsReceivedNotes = [];
          const grnRecord: GoodsReceivedNote = {
            id: `grn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            grnNumber: resolvedRef,
            branchId,
            source: 'Direct Receipt',
            supplierName: cleanSupplier,
            receivedDate: todayLagos,
            notes: cleanNotes,
            items: grnLines,
            totalUnits,
            totalValueNgn,
            status: 'Issued',
            createdByStaffId: req.staffUser!.id,
            createdByName: req.staffUser!.name,
            createdAt: nowIso,
            voidRequest: null,
            voidResolution: null,
            auditTrail: [
              {
                id: `grna_${Date.now()}`,
                action: 'Issued',
                actorStaffId: req.staffUser!.id,
                actorName: req.staffUser!.name,
                actorRole: req.staffUser!.role,
                note: `Issued ${resolvedRef} (${totalUnits} unit(s), ₦${totalValueNgn.toLocaleString('en-NG')}) from ${cleanSupplier}`,
                createdAt: nowIso,
              },
            ],
          };
          db.goodsReceivedNotes.unshift(grnRecord);

          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            branchId,
            action: 'Central Store Goods Receipt (GRN)',
            department: 'Inventory',
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `${resolvedRef} from ${cleanSupplier}: ${summaryParts.join(', ')}`,
            createdAt: nowIso,
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId,
            action: 'GRN Issued',
            resourceType: 'GoodsReceivedNote',
            resourceId: resolvedRef,
            summary: `Issued ${resolvedRef} (${totalUnits} units, ₦${totalValueNgn.toLocaleString('en-NG')}) from ${cleanSupplier}`,
            ipAddress: req.ip,
          });

          return {
            reference: resolvedRef,
            grn: grnRecord,
            supplierName: cleanSupplier,
            item: updatedItems[0],
            items: updatedItems,
            movements: createdMovements,
          };
        });
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Restock failed.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // FINANCE, APPROVALS, EXPENSES & SHIFT REPORTS
  // ---------------------------------------------------------------------------
  router.post('/staff/expenses', requireStaff(['Super Administrator', 'Administrator']), async (req: AuthedRequest, res) => {
    const { department, category, description, amountNgn, paymentMethod } = req.body ?? {};
    const amount = Math.round(Number(amountNgn || 0));
    if (!department || !category || !description || amount <= 0) {
      res.status(400).json({ error: 'Department, category, description, and positive amount are required.' });
      return;
    }

    try {
      const expense = await withTransaction((db) => {
        const expNum = db.counters.expense++;
        const expenseRef = `EXP-2611-${String(expNum).padStart(2, '0')}`;
        const nowIso = new Date().toISOString();
        const todayLagos = getLagosDateString();
        const validPay: PaymentMethod =
          paymentMethod === 'Cash' ||
          paymentMethod === 'POS' ||
          paymentMethod === 'Bank Transfer' ||
          paymentMethod === 'Corporate Account' ||
          paymentMethod === 'Complimentary'
            ? paymentMethod
            : 'Bank Transfer';

        const created = {
          id: `exp_${Date.now()}_${expNum}`,
          expenseRef,
          department: department as DepartmentName,
          category: String(category).trim(),
          description: String(description).trim(),
          amountNgn: amount,
          paymentMethod: validPay,
          recordedByName: req.staffUser!.name,
          dateLagos: todayLagos,
          createdAt: nowIso,
        };
        db.expenses.unshift(created);

        const txNum = db.counters.tx++;
        db.ledgerTransactions.unshift({
          id: `ltx_${Date.now()}_${txNum}`,
          txRef: `TX-2611-${txNum}`,
          dateLagos: todayLagos,
          department: created.department,
          salesPoint: 'Front Desk',
          txType: 'Expense',
          paymentMethod: validPay,
          amountNgn: amount,
          description: `${expenseRef} · ${created.description}`,
          folioId: null,
          reservationId: null,
          staffId: req.staffUser!.id,
          staffName: req.staffUser!.name,
          createdAt: nowIso,
        });

        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: 'Expense Recorded',
          department: created.department,
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          details: `${expenseRef}: ₦${amount.toLocaleString('en-NG')} — ${created.description}`,
          createdAt: nowIso,
        });
        return created;
      });
      res.status(201).json({ expense });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to record expense.' });
    }
  });

  router.post('/staff/approvals/:id/resolve', requireStaff(['Super Administrator', 'Administrator']), async (req: AuthedRequest, res) => {
    const { decision, reviewNotes } = req.body ?? {};
    if (decision !== 'Approved' && decision !== 'Rejected') {
      res.status(400).json({ error: 'Decision must be Approved or Rejected.' });
      return;
    }

    try {
      const approval = await withTransaction((db) => {
        const apr = db.approvals.find((a) => a.id === req.params.id);
        if (!apr) throw new Error('Approval request not found.');
        if (apr.status !== 'Pending') throw new Error('This approval request has already been resolved.');

        const nowIso = new Date().toISOString();
        apr.status = decision;
        apr.reviewedByName = req.staffUser!.name;
        apr.reviewNotes = String(reviewNotes || '').trim();
        apr.resolvedAt = nowIso;

        if (decision === 'Approved') {
          if (apr.requestType === 'Discount') {
            const reservation = db.reservations.find((r) => r.id === apr.targetId);
            if (reservation) {
              reservation.discountNgn = apr.amountNgn;
              reservation.discountReason = apr.description;
              if (reservation.folioId) {
                const txNum = db.counters.tx++;
                db.folioEntries.push({
                  id: `fe_${Date.now()}_${txNum}`,
                  folioId: reservation.folioId,
                  entryType: 'Discount',
                  department: 'Accommodation',
                  salesPoint: 'Front Desk',
                  description: `Approved discount (${apr.reqRef})`,
                  amountNgn: apr.amountNgn,
                  paymentMethod: 'N/A',
                  transactionRef: `TX-2611-${txNum}`,
                  staffId: req.staffUser!.id,
                  staffName: req.staffUser!.name,
                  createdAt: nowIso,
                });
                recalculateFolio(db, reservation.folioId);
              }
            }
          } else if (apr.requestType === 'Requisition') {
            const sreq = db.stockRequisitions.find((r) => r.id === apr.targetId);
            if (sreq) {
              const lines =
                Array.isArray(sreq.items) && sreq.items.length > 0
                  ? sreq.items
                  : [{ itemId: sreq.itemId, itemName: sreq.itemName, unit: 'units', quantityRequested: sreq.quantityRequested, unitCostNgn: 0 }];

              for (const line of lines) {
                const inv = db.inventoryItems.find((i) => i.id === line.itemId);
                if (!inv) throw new Error(`Inventory item ${line.itemName} not found.`);
                if (inv.storeStock < line.quantityRequested) {
                  throw new Error(
                    `Insufficient Central Store stock for ${inv.name}: ${inv.storeStock} ${inv.unit} available, ${line.quantityRequested} requested.`
                  );
                }
              }

              for (const line of lines) {
                const inv = db.inventoryItems.find((i) => i.id === line.itemId)!;
                const prevStore = inv.storeStock;
                const prevDept = inv.departmentStock ?? 0;
                inv.storeStock = prevStore - line.quantityRequested;
                inv.currentStock = inv.storeStock;
                inv.departmentStock = prevDept + line.quantityRequested;

                db.inventoryMovements.unshift({
                  id: `imv_${Date.now()}_rel_${inv.id}`,
                  branchId: inv.branchId || sreq.branchId || req.staffUser!.branchId || 'br_vi',
                  itemId: inv.id,
                  itemName: inv.name,
                  department: sreq.department,
                  location: 'Central Store',
                  movementType: 'Store Release',
                  quantityDelta: -line.quantityRequested,
                  previousStock: prevStore,
                  newStock: inv.storeStock,
                  reference: sreq.reqRef,
                  staffName: req.staffUser!.name,
                  ...resolveMovementShiftMeta(db, req.staffUser!, nowIso, `${sreq.department} (${sreq.requestedByName})`),
                  createdAt: nowIso,
                });

                db.inventoryMovements.unshift({
                  id: `imv_${Date.now()}_dept_${inv.id}`,
                  branchId: inv.branchId || sreq.branchId || req.staffUser!.branchId || 'br_vi',
                  itemId: inv.id,
                  itemName: inv.name,
                  department: sreq.department,
                  location: 'Department',
                  movementType: 'Requisition',
                  quantityDelta: line.quantityRequested,
                  previousStock: prevDept,
                  newStock: inv.departmentStock,
                  reference: sreq.reqRef,
                  staffName: req.staffUser!.name,
                  ...resolveMovementShiftMeta(db, req.staffUser!, nowIso, `${sreq.department} (${sreq.requestedByName})`),
                  createdAt: nowIso,
                });
              }

              sreq.status = 'Released';
              sreq.approvedByName = req.staffUser!.name;
              sreq.resolvedAt = nowIso;
            }
          } else if (apr.requestType === 'Purchase Commitment') {
            const po = db.purchaseCommitments.find((p) => p.id === apr.targetId);
            if (po) {
              po.status = 'Approved';
              po.approvedByName = req.staffUser!.name;
            }
          } else if (apr.requestType === 'Stay Extension') {
            const [resId, extId] = String(apr.targetId).split(':');
            const reservation = db.reservations.find((r) => r.id === resId);
            const extRec = reservation?.extensions?.find((e) => e.id === extId);
            if (reservation && extRec && extRec.status === 'Pending Approval') {
              extRec.status = 'Approved & Applied';
              extRec.authorizedByName = req.staffUser!.name;
              extRec.resolvedAt = nowIso;
              reservation.checkOutDate = extRec.newCheckOutDate;
              reservation.scheduledCheckOutAt = extRec.newScheduledCheckOutAt;
              reservation.nights += extRec.additionalDays;
              reservation.roomSubtotalNgn += extRec.additionalChargeNgn;
              reservation.extensionStatus = 'Extended';

              for (const card of db.rfidCards) {
                if (card.reservationId === reservation.id && (card.status === 'Active' || card.status === 'Expired')) {
                  card.status = 'Active';
                  card.autoExpired = false;
                  card.revokedAt = null;
                  card.expiresAt = extRec.newScheduledCheckOutAt;
                }
              }

              if (reservation.folioId) {
                const txNum = db.counters.tx++;
                db.folioEntries.unshift({
                  id: `fe_${Date.now()}_${txNum}`,
                  branchId: reservation.branchId || 'br_vi',
                  folioId: reservation.folioId,
                  entryType: 'Charge',
                  department: 'Accommodation',
                  salesPoint: 'Front Desk',
                  description: `Approved Stay Extension (+${extRec.additionalDays} nights to ${extRec.newCheckOutDate} 2:00 PM WAT)`,
                  amountNgn: extRec.additionalChargeNgn,
                  paymentMethod: 'Room Charge',
                  transactionRef: `TX-2611-${txNum}`,
                  staffId: req.staffUser!.id,
                  staffName: req.staffUser!.name,
                  createdAt: nowIso,
                });
                recalculateFolio(db, reservation.folioId);
              }
            }
          }
        } else {
          if (apr.requestType === 'Requisition') {
            const sreq = db.stockRequisitions.find((r) => r.id === apr.targetId);
            if (sreq) {
              sreq.status = 'Rejected';
              sreq.approvedByName = req.staffUser!.name;
              sreq.resolvedAt = nowIso;
            }
          } else if (apr.requestType === 'Purchase Commitment') {
            const po = db.purchaseCommitments.find((p) => p.id === apr.targetId);
            if (po) po.status = 'Cancelled';
          } else if (apr.requestType === 'Stay Extension') {
            const [resId, extId] = String(apr.targetId).split(':');
            const reservation = db.reservations.find((r) => r.id === resId);
            const extRec = reservation?.extensions?.find((e) => e.id === extId);
            if (reservation && extRec) {
              extRec.status = 'Rejected';
              extRec.authorizedByName = req.staffUser!.name;
              extRec.resolvedAt = nowIso;
              reservation.extensionStatus = 'None';
            }
          }
        }

        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: `Approval ${decision}`,
          department: apr.department,
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          details: `${apr.reqRef} (${apr.title}) marked ${decision}`,
          createdAt: nowIso,
        });

        return apr;
      });
      res.json({ approval });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to resolve approval.' });
    }
  });

  router.post('/staff/shifts/open', requireStaff(), async (req: AuthedRequest, res) => {
    const { salesPoint, notes } = req.body ?? {};
    try {
      const shift = await withTransaction((db) => {
        const shiftDate = getLagosShiftDate();
        const existingOpen = db.shiftReports.find(
          (s) => s.staffId === req.staffUser!.id && s.shiftDate === shiftDate && s.status === 'Open'
        );
        if (existingOpen) return existingOpen;

        const shNum = db.counters.shift++;
        const sp = (salesPoint || req.staffUser!.salesPoint || 'Front Desk') as SalesPointName;
        const dept = req.staffUser!.department;
        const nowIso = new Date().toISOString();

        const matchingTx = db.ledgerTransactions.filter(
          (t) =>
            t.staffId === req.staffUser!.id &&
            getLagosShiftDateFromIso(t.createdAt, t.dateLagos) === shiftDate &&
            t.txType === 'Revenue' &&
            !t.voided
        );
        const expCash = matchingTx.filter((t) => t.paymentMethod === 'Cash').reduce((a, b) => a + b.amountNgn, 0);
        const expPos = matchingTx.filter((t) => t.paymentMethod === 'POS').reduce((a, b) => a + b.amountNgn, 0);
        const expTrf = matchingTx.filter((t) => t.paymentMethod === 'Bank Transfer').reduce((a, b) => a + b.amountNgn, 0);
        const expCorporate = matchingTx.filter((t) => t.paymentMethod === 'Corporate Account').reduce((a, b) => a + b.amountNgn, 0);

        const created = {
          id: `shf_${Date.now()}_${shNum}`,
          shiftRef: `SHF-2611-${String(shNum).padStart(2, '0')}`,
          staffId: req.staffUser!.id,
          staffName: req.staffUser!.name,
          department: dept,
          salesPoint: sp,
          shiftDate,
          status: 'Open' as const,
          expectedCashNgn: expCash,
          expectedPosNgn: expPos,
          expectedTransferNgn: expTrf,
          expectedCorporateNgn: expCorporate,
          declaredCashNgn: 0,
          declaredPosNgn: 0,
          declaredTransferNgn: 0,
          varianceNgn: 0,
          notes: String(notes || `${req.staffUser!.role} ${SHIFT_WINDOW_LABEL} opened`).trim(),
          openedAt: nowIso,
          submittedAt: null,
        };
        db.shiftReports.unshift(created);
        return created;
      });
      res.status(201).json({ shift });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to open shift.' });
    }
  });

  router.post('/staff/shifts/:id/submit', requireStaff(), async (req: AuthedRequest, res) => {
    const { declaredCashNgn, declaredPosNgn, declaredTransferNgn, notes } = req.body ?? {};
    try {
      const shift = await withTransaction((db) => {
        const target = db.shiftReports.find((s) => s.id === req.params.id);
        if (!target) throw new Error('Shift report not found.');
        if (target.status !== 'Open') throw new Error('Shift report has already been submitted.');
        if (
          target.staffId !== req.staffUser!.id &&
          req.staffUser!.role !== 'Super Administrator' &&
          req.staffUser!.role !== 'Administrator' &&
          req.staffUser!.role !== 'Supervisor'
        ) {
          throw new Error('You may only submit your own shift report.');
        }

        // Compute authoritative expected totals across the 24h (07:30 - 07:30 WAT) window
        const matchingTx = db.ledgerTransactions.filter(
          (t) =>
            t.staffId === target.staffId &&
            getLagosShiftDateFromIso(t.createdAt, t.dateLagos) === target.shiftDate &&
            t.txType === 'Revenue' &&
            !t.voided
        );
        const expCash = matchingTx.filter((t) => t.paymentMethod === 'Cash').reduce((a, b) => a + b.amountNgn, 0);
        const expPos = matchingTx.filter((t) => t.paymentMethod === 'POS').reduce((a, b) => a + b.amountNgn, 0);
        const expTrf = matchingTx.filter((t) => t.paymentMethod === 'Bank Transfer').reduce((a, b) => a + b.amountNgn, 0);
        const expCorporate = matchingTx.filter((t) => t.paymentMethod === 'Corporate Account').reduce((a, b) => a + b.amountNgn, 0);

        target.expectedCashNgn = expCash;
        target.expectedPosNgn = expPos;
        target.expectedTransferNgn = expTrf;
        target.expectedCorporateNgn = expCorporate;
        target.declaredCashNgn = Math.max(0, Math.round(Number(declaredCashNgn || 0)));
        target.declaredPosNgn = Math.max(0, Math.round(Number(declaredPosNgn || 0)));
        target.declaredTransferNgn = Math.max(0, Math.round(Number(declaredTransferNgn || 0)));

        const expectedTotal = expCash + expPos + expTrf;
        const declaredTotal = target.declaredCashNgn + target.declaredPosNgn + target.declaredTransferNgn;
        target.varianceNgn = declaredTotal - expectedTotal;
        target.notes = String(notes || target.notes || '').trim();
        target.status = 'Submitted';
        target.submittedAt = new Date().toISOString();

        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: 'Shift Report Submitted',
          department: target.department,
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          details: `${target.shiftRef} (${SHIFT_WINDOW_LABEL}) submitted (Declared ₦${declaredTotal.toLocaleString('en-NG')}, Variance ₦${target.varianceNgn.toLocaleString('en-NG')})`,
          createdAt: target.submittedAt,
        });

        return target;
      });
      res.json({ shift });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to submit shift report.' });
    }
  });

  router.post(
    '/staff/shifts/:id/reconcile',
    requireStaff(['Super Administrator', 'Administrator', 'Auditor']),
    async (req: AuthedRequest, res) => {
      const { notes } = req.body ?? {};
      try {
        const shift = await withTransaction((db) => {
          const target = db.shiftReports.find((s) => s.id === req.params.id);
          if (!target) throw new Error('Shift report not found.');
          if (target.status === 'Open') {
            throw new Error('Cannot audit-reconcile an Open shift before cashier submission.');
          }
          target.status = 'Reconciled';
          if (notes && String(notes).trim()) {
            target.notes = `${target.notes ? `${target.notes} · ` : ''}Audit: ${String(notes).trim()}`;
          }
          const nowIso = new Date().toISOString();
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: 'Shift Audit Reconciled',
            department: target.department,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `${target.shiftRef} verified & marked Reconciled by ${req.staffUser!.name} (${req.staffUser!.role})`,
            createdAt: nowIso,
          });
          return target;
        });
        res.json({ shift });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to reconcile shift.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // SUPERVISOR SHIFT LOGS & UNIT STAFF ASSIGNMENT
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/shift-logs',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor']),
    async (req: AuthedRequest, res) => {
      const {
        logDate,
        shiftPeriod,
        unit,
        assignedStaffIds,
        title,
        activities,
        handoverNotes,
        status,
        syncStaffUnit,
      } = req.body ?? {};

      if (!VALID_OPERATIONAL_UNITS.includes(unit)) {
        res.status(400).json({ error: 'Select a valid operational unit (e.g. Front Desk, Bar).' });
        return;
      }
      if (!String(title || '').trim() || !String(activities || '').trim()) {
        res.status(400).json({ error: 'Shift log title and daily activities summary are required.' });
        return;
      }
      const staffIds: string[] = Array.isArray(assignedStaffIds)
        ? Array.from(new Set(assignedStaffIds.map((x) => String(x).trim()).filter(Boolean)))
        : [];
      if (staffIds.length === 0) {
        res.status(400).json({ error: 'Assign at least one staff member to this unit shift log.' });
        return;
      }

      const resolvedDate =
        typeof logDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(logDate.trim())
          ? logDate.trim()
          : getLagosShiftDate();
      const resolvedPeriod = String(shiftPeriod || SHIFT_WINDOW_LABEL).trim();
      const validStatuses = ['Active', 'Handed Over', 'Reviewed'] as const;
      const resolvedStatus: 'Active' | 'Handed Over' | 'Reviewed' = validStatuses.includes(status)
        ? status
        : 'Active';

      try {
        const shiftLog = await withTransaction((db) => {
          if (req.staffUser!.role === 'Supervisor') {
            const supScope = getSupervisorScope(req.staffUser!.supervisorUnit);
            if (!supScope.operationalUnits.includes(unit)) {
              throw new Error(
                `Supervisor (${supScope.unit}) can only record shift logs for ${supScope.operationalUnits.join(' / ')}.`
              );
            }
          }
          if (!Array.isArray(db.shiftLogs)) db.shiftLogs = [];
          if (typeof db.counters.shiftLog !== 'number') db.counters.shiftLog = db.shiftLogs.length + 1;

          const resolvedStaff = staffIds.map((sid) => {
            const member = db.staff.find((s) => s.id === sid);
            if (!member) throw new Error(`Selected staff member (${sid}) was not found.`);
            return member;
          });

          if (syncStaffUnit) {
            for (const member of resolvedStaff) {
              applyStaffUnitAssignment(member, unit as OperationalUnitName, resolvedPeriod);
            }
          }

          const seq = db.counters.shiftLog++;
          const logRef = `SLG-2611-${String(seq).padStart(2, '0')}`;
          const nowIso = new Date().toISOString();
          const recordedRoleLabel =
            req.staffUser!.role === 'Supervisor' && req.staffUser!.supervisorUnit
              ? `Supervisor (${req.staffUser!.supervisorUnit})`
              : req.staffUser!.role;

          const created = {
            id: `slg_${Date.now()}_${seq}`,
            logRef,
            logDate: resolvedDate,
            shiftPeriod: resolvedPeriod,
            unit: unit as OperationalUnitName,
            assignedStaffIds: resolvedStaff.map((s) => s.id),
            assignedStaffNames: resolvedStaff.map((s) => s.name),
            title: String(title).trim(),
            activities: String(activities).trim(),
            handoverNotes: String(handoverNotes || '').trim(),
            status: resolvedStatus,
            recordedByStaffId: req.staffUser!.id,
            recordedByName: req.staffUser!.name,
            recordedByRole: recordedRoleLabel,
            reviewedByName: resolvedStatus === 'Reviewed' ? req.staffUser!.name : null,
            createdAt: nowIso,
            updatedAt: nowIso,
          };

          db.shiftLogs.unshift(created);
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: 'Shift Log Recorded',
            department: unit === 'Bar' || unit === 'Pool Bar' ? 'Bar' : unit === 'Main Restaurant' ? 'Restaurant' : unit === 'Laundry Desk' ? 'Laundry' : unit === 'Housekeeping' ? 'Housekeeping' : unit === 'Inventory & Store' ? 'Inventory' : unit === 'Finance & Accounts' ? 'Finance' : 'Front Desk',
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `${logRef} [${unit} · ${resolvedDate}] assigned to ${created.assignedStaffNames.join(', ')}: ${created.title}`,
            createdAt: nowIso,
          });

          return created;
        });

        res.status(201).json({ shiftLog });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to record shift log.' });
      }
    }
  );

  router.patch(
    '/staff/shift-logs/:id',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor']),
    async (req: AuthedRequest, res) => {
      const {
        logDate,
        shiftPeriod,
        unit,
        assignedStaffIds,
        title,
        activities,
        handoverNotes,
        status,
        syncStaffUnit,
      } = req.body ?? {};

      try {
        const shiftLog = await withTransaction((db) => {
          if (!Array.isArray(db.shiftLogs)) db.shiftLogs = [];
          const target = db.shiftLogs.find((l) => l.id === req.params.id);
          if (!target) throw new Error('Shift log entry not found.');

          if (req.staffUser!.role === 'Supervisor') {
            const supScope = getSupervisorScope(req.staffUser!.supervisorUnit);
            if (!supScope.operationalUnits.includes(target.unit)) {
              throw new Error(
                `Supervisor (${supScope.unit}) cannot modify shift logs for ${target.unit}.`
              );
            }
            if (unit !== undefined && !supScope.operationalUnits.includes(unit)) {
              throw new Error(
                `Supervisor (${supScope.unit}) cannot reassign shift logs to ${unit}.`
              );
            }
          }

          if (unit !== undefined) {
            if (!VALID_OPERATIONAL_UNITS.includes(unit)) {
              throw new Error('Invalid operational unit.');
            }
            target.unit = unit;
          }
          if (logDate !== undefined) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(String(logDate).trim())) {
              throw new Error('Log date must be in YYYY-MM-DD format.');
            }
            target.logDate = String(logDate).trim();
          }
          if (shiftPeriod !== undefined && String(shiftPeriod).trim()) {
            target.shiftPeriod = String(shiftPeriod).trim();
          }
          if (Array.isArray(assignedStaffIds)) {
            const ids = Array.from(new Set(assignedStaffIds.map((x) => String(x).trim()).filter(Boolean)));
            if (ids.length === 0) throw new Error('Assign at least one staff member to this shift log.');
            const members = ids.map((sid) => {
              const member = db.staff.find((s) => s.id === sid);
              if (!member) throw new Error(`Staff member (${sid}) not found.`);
              return member;
            });
            target.assignedStaffIds = members.map((m) => m.id);
            target.assignedStaffNames = members.map((m) => m.name);
            if (syncStaffUnit) {
              for (const m of members) {
                applyStaffUnitAssignment(m, target.unit, target.shiftPeriod);
              }
            }
          }
          if (title !== undefined && String(title).trim()) {
            target.title = String(title).trim();
          }
          if (activities !== undefined && String(activities).trim()) {
            target.activities = String(activities).trim();
          }
          if (handoverNotes !== undefined) {
            target.handoverNotes = String(handoverNotes).trim();
          }
          if (status !== undefined) {
            if (!['Active', 'Handed Over', 'Reviewed'].includes(status)) {
              throw new Error('Invalid shift log status.');
            }
            target.status = status;
            if (status === 'Reviewed') {
              target.reviewedByName = req.staffUser!.name;
            }
          }

          const nowIso = new Date().toISOString();
          target.updatedAt = nowIso;

          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: 'Shift Log Updated',
            department: target.unit === 'Bar' || target.unit === 'Pool Bar' ? 'Bar' : target.unit === 'Main Restaurant' ? 'Restaurant' : target.unit === 'Laundry Desk' ? 'Laundry' : target.unit === 'Housekeeping' ? 'Housekeeping' : target.unit === 'Inventory & Store' ? 'Inventory' : target.unit === 'Finance & Accounts' ? 'Finance' : 'Front Desk',
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `${target.logRef} (${target.unit}) updated — Status: ${target.status}, Assigned: ${target.assignedStaffNames.join(', ')}`,
            createdAt: nowIso,
          });

          return target;
        });

        res.json({ shiftLog });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update shift log.' });
      }
    }
  );

  router.post(
    '/staff/shift-logs/assign-unit',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor']),
    async (req: AuthedRequest, res) => {
      const { staffId, unit, shiftAssignment } = req.body ?? {};
      if (!staffId || !VALID_OPERATIONAL_UNITS.includes(unit)) {
        res.status(400).json({ error: 'Staff member and a valid operational unit are required.' });
        return;
      }

      try {
        const updatedUser = await withTransaction((db) => {
          if (req.staffUser!.role === 'Supervisor') {
            const supScope = getSupervisorScope(req.staffUser!.supervisorUnit);
            if (!supScope.operationalUnits.includes(unit)) {
              throw new Error(
                `Supervisor (${supScope.unit}) can only assign staff to ${supScope.operationalUnits.join(' / ')}.`
              );
            }
          }
          const target = db.staff.find((s) => s.id === staffId);
          if (!target) throw new Error('Staff account not found.');
          if (!target.active) throw new Error('Cannot assign an inactive staff member to a shift unit.');

          applyStaffUnitAssignment(target, unit as OperationalUnitName, shiftAssignment);

          const nowIso = new Date().toISOString();
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: 'Staff Assigned to Unit',
            department: target.department,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `Assigned ${target.name} (${target.staffCode}) to ${unit} · ${target.shiftAssignment}`,
            createdAt: nowIso,
          });

          return sanitizeStaffUser(target);
        });

        res.json({ user: updatedUser });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to assign staff to unit.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // RFID ACCESS CONTROL & REAL-TIME AUDIT LOGS
  // ---------------------------------------------------------------------------
  router.get(
    '/staff/rfid/logs',
    requireStaff(['Super Administrator', 'ICT', 'Auditor', 'Managing Director', 'General Manager']),
    (req: AuthedRequest, res) => {
      try {
        const snapshot = getManagementSnapshot(req.staffUser!);
        const allBranchLogs = snapshot.rfidAccessLogs || [];

        const staffFilter = String(req.query.staff || '').trim().toLowerCase();
        const guestFilter = String(req.query.guest || '').trim().toLowerCase();
        const resultFilter = String(req.query.result || '').trim();
        const eventTypeFilter = String(req.query.eventType || '').trim();
        const roomFilter = String(req.query.roomNumber || '').trim().toLowerCase();
        const qFilter = String(req.query.q || '').trim().toLowerCase();
        const fromRaw = String(req.query.from || '').trim();
        const toRaw = String(req.query.to || '').trim();
        const limitRaw = Number(req.query.limit || 200);
        const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 500) : 200;

        const fromMs = fromRaw ? new Date(fromRaw).getTime() : NaN;
        const toMs = toRaw ? new Date(toRaw).getTime() : NaN;

        const filtered = allBranchLogs.filter((log) => {
          if (staffFilter) {
            const idMatch = (log.staffId || '').toLowerCase() === staffFilter;
            const nameMatch = (log.staffName || '').toLowerCase().includes(staffFilter);
            if (!idMatch && !nameMatch) return false;
          }
          if (guestFilter) {
            if (!(log.guestName || '').toLowerCase().includes(guestFilter)) return false;
          }
          if (resultFilter && resultFilter !== 'All' && log.result !== resultFilter) {
            return false;
          }
          if (eventTypeFilter && eventTypeFilter !== 'All' && (log.eventType || 'Door Scan') !== eventTypeFilter) {
            return false;
          }
          if (roomFilter && !log.roomNumber.toLowerCase().includes(roomFilter)) {
            return false;
          }
          if (qFilter) {
            const hay = [
              log.cardUid,
              log.roomNumber,
              log.guestName || '',
              log.staffName || '',
              log.staffRole || '',
              log.eventType || 'Door Scan',
              log.reason || '',
            ]
              .join(' ')
              .toLowerCase();
            if (!hay.includes(qFilter)) return false;
          }
          if (!Number.isNaN(fromMs)) {
            const ts = new Date(log.scannedAt).getTime();
            if (Number.isNaN(ts) || ts < fromMs) return false;
          }
          if (!Number.isNaN(toMs)) {
            const ts = new Date(log.scannedAt).getTime();
            if (Number.isNaN(ts) || ts > toMs) return false;
          }
          return true;
        });

        const sorted = [...filtered].sort(
          (a, b) => new Date(b.scannedAt).getTime() - new Date(a.scannedAt).getTime()
        );

        const staffMap = new Map<string, { id: string; name: string; role: string }>();
        for (const s of snapshot.staffUsers || []) {
          staffMap.set(s.id, { id: s.id, name: s.name, role: s.role });
        }
        for (const log of allBranchLogs) {
          if (log.staffName) {
            const key = log.staffId || log.staffName;
            if (!staffMap.has(key)) {
              staffMap.set(key, {
                id: log.staffId || log.staffName,
                name: log.staffName,
                role: log.staffRole || 'Staff',
              });
            }
          }
        }

        const guestSet = new Set<string>();
        for (const log of allBranchLogs) {
          if (log.guestName) guestSet.add(log.guestName);
        }
        for (const r of snapshot.reservations || []) {
          if (r.guestName) guestSet.add(r.guestName);
        }

        res.json({
          logs: sorted.slice(0, limit),
          totalCount: sorted.length,
          allCount: allBranchLogs.length,
          staffMembers: Array.from(staffMap.values()).sort((a, b) => a.name.localeCompare(b.name)),
          guests: Array.from(guestSet).sort((a, b) => a.localeCompare(b)),
          serverTime: new Date().toISOString(),
        });
      } catch (err) {
        res.status(403).json({ error: err instanceof Error ? err.message : 'Unable to fetch RFID audit logs.' });
      }
    }
  );

  router.post('/staff/rfid/bind', requireStaff(['ICT']), async (req: AuthedRequest, res) => {
    const { roomId, cardId, cardUid, label } = req.body ?? {};
    if (!roomId) {
      res.status(400).json({ error: 'Target room selection is required to bind a keycard.' });
      return;
    }

    try {
      const outcome = await withTransaction((db) => {
        const room = db.rooms.find((r) => r.id === roomId);
        if (!room) throw new Error('Selected room not found.');
        const branchId = room.branchId || 'br_vi';
        if (branchId !== (req.staffUser!.branchId || 'br_vi')) {
          throw new Error('ICT can only bind RFID keycards to rooms in their assigned branch.');
        }

        const nowIso = new Date().toISOString();
        let targetCard: HotelDatabase['rfidCards'][number] | undefined;

        if (cardId) {
          targetCard = db.rfidCards.find((c) => c.id === cardId);
          if (!targetCard) throw new Error('Selected RFID card not found.');
          if ((targetCard.branchId || 'br_vi') !== branchId) {
            throw new Error('Selected card belongs to another branch.');
          }
          if (targetCard.status === 'Active') {
            throw new Error('Cannot re-bind an Active guest card. Revoke or check out first.');
          }
          if (targetCard.status === 'Revoked' || targetCard.status === 'Lost') {
            throw new Error(
              `Card ${targetCard.cardUid} is ${targetCard.status}. Explicitly clear/restore it in ICT before binding.`
            );
          }
        } else {
          const cleanUid = sanitizePlainText(String(cardUid || ''), 64).toUpperCase();
          if (!cleanUid || cleanUid.length < 4) {
            throw new Error('Provide a physical Card UID (at least 4 characters) or select an Unassigned card.');
          }
          const dup = db.rfidCards.find((c) => c.cardUid.toUpperCase() === cleanUid);
          if (dup) {
            throw new Error(`Card UID ${cleanUid} is already registered (${dup.status}).`);
          }
          targetCard = {
            id: `rfid_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            branchId,
            cardUid: cleanUid,
            label: sanitizePlainText(String(label || `Room ${room.roomNumber} Primary Keycard`), 80),
            boundRoomId: null,
            boundRoomNumber: null,
            boundByName: null,
            boundAt: null,
            lockSyncStatus: 'Standby',
            roomId: null,
            roomNumber: null,
            reservationId: null,
            guestName: null,
            status: 'Unassigned',
            expiresAt: null,
            autoExpired: false,
            issuedAt: null,
            revokedAt: null,
            issuedByName: null,
          };
          db.rfidCards.push(targetCard);
        }

        // Unbind any previous non-active Standby card for this room so 1 room maps cleanly to its current primary card
        for (const c of db.rfidCards) {
          if (
            c.id !== targetCard.id &&
            c.boundRoomId === room.id &&
            c.status === 'Standby'
          ) {
            c.boundRoomId = null;
            c.boundRoomNumber = null;
            c.status = 'Unassigned';
            c.lockSyncStatus = 'Deactivated';
          }
        }

        targetCard.boundRoomId = room.id;
        targetCard.boundRoomNumber = room.roomNumber;
        targetCard.boundByName = req.staffUser!.name;
        targetCard.boundAt = nowIso;
        targetCard.label = label
          ? sanitizePlainText(String(label), 80)
          : targetCard.label || `Room ${room.roomNumber} Primary Keycard`;
        targetCard.status = 'Standby';
        targetCard.lockSyncStatus = 'Standby';
        targetCard.roomId = null;
        targetCard.roomNumber = null;
        targetCard.reservationId = null;
        targetCard.guestName = null;
        targetCard.expiresAt = null;
        targetCard.autoExpired = false;

        const rfidLog: HotelDatabase['rfidAccessLogs'][number] = {
          id: `rlog_${Date.now()}_bind`,
          branchId,
          cardUid: targetCard.cardUid,
          roomNumber: room.roomNumber,
          guestName: null,
          eventType: 'Card Bound to Room',
          staffId: req.staffUser!.id,
          staffName: req.staffUser!.name,
          staffRole: req.staffUser!.role,
          result: 'Granted',
          reason: `ICT pre-encoded & permanently bound ${targetCard.cardUid} to Room ${room.roomNumber} (Standby — ready for verified check-in auto-activation)`,
          scannedAt: nowIso,
        };
        db.rfidAccessLogs.unshift(rfidLog);

        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: 'RFID Card Bound to Room',
          department: 'Front Desk',
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          details: `Bound ${targetCard.cardUid} to Room ${room.roomNumber} in Standby`,
          createdAt: nowIso,
        });

        return { card: targetCard, rfidLog };
      });
      broadcastRfidEvent(outcome.rfidLog);
      res.status(201).json({ card: outcome.card });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to bind RFID keycard.' });
    }
  });

  router.post('/staff/rfid/restore', requireStaff(['ICT']), async (req: AuthedRequest, res) => {
    const { cardId, unbind, reason } = req.body ?? {};
    if (!cardId) {
      res.status(400).json({ error: 'Card selection is required.' });
      return;
    }

    try {
      const outcome = await withTransaction((db) => {
        const target = db.rfidCards.find((c) => c.id === cardId);
        if (!target) throw new Error('RFID card not found.');
        if ((target.branchId || 'br_vi') !== (req.staffUser!.branchId || 'br_vi')) {
          throw new Error('ICT can only clear RFID cards belonging to their assigned branch.');
        }
        if (target.status === 'Active') {
          throw new Error('Active cards must be revoked or checked out before clearing.');
        }

        const nowIso = new Date().toISOString();
        const prevStatus = target.status;
        if (unbind || !target.boundRoomId) {
          target.boundRoomId = null;
          target.boundRoomNumber = null;
          target.status = 'Unassigned';
          target.lockSyncStatus = 'Deactivated';
        } else {
          const room = db.rooms.find((r) => r.id === target.boundRoomId);
          target.status = room ? 'Standby' : 'Unassigned';
          target.lockSyncStatus = room ? 'Standby' : 'Deactivated';
        }
        target.roomId = null;
        target.roomNumber = null;
        target.reservationId = null;
        target.guestName = null;
        target.expiresAt = null;
        target.autoExpired = false;

        const cleanReason = sanitizePlainText(String(reason || 'Physical card recovered & sanitized by ICT'), 160);
        const rfidLog: HotelDatabase['rfidAccessLogs'][number] = {
          id: `rlog_${Date.now()}_clr`,
          branchId: target.branchId || 'br_vi',
          cardUid: target.cardUid,
          roomNumber: target.boundRoomNumber || 'POOL',
          guestName: null,
          eventType: 'Card Cleared by ICT',
          staffId: req.staffUser!.id,
          staffName: req.staffUser!.name,
          staffRole: req.staffUser!.role,
          result: 'Granted',
          reason: `Cleared from ${prevStatus} → ${target.status}: ${cleanReason}`,
          scannedAt: nowIso,
        };
        db.rfidAccessLogs.unshift(rfidLog);

        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: 'RFID Card Cleared by ICT',
          department: 'Front Desk',
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          details: `${target.cardUid} cleared (${prevStatus} → ${target.status}): ${cleanReason}`,
          createdAt: nowIso,
        });

        return { card: target, rfidLog };
      });
      broadcastRfidEvent(outcome.rfidLog);
      res.json({ card: outcome.card });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to clear RFID keycard.' });
    }
  });

  router.post('/staff/rfid/issue', requireStaff(['ICT']), async (req: AuthedRequest, res) => {
    const { roomId, cardId } = req.body ?? {};
    if (!roomId) {
      res.status(400).json({ error: 'Room selection is required to encode an RFID keycard.' });
      return;
    }

    try {
      const outcome = await withTransaction((db) => {
        const room = db.rooms.find((r) => r.id === roomId);
        if (!room || room.status !== 'Occupied' || !room.activeReservationId) {
          throw new Error('RFID keycards can only be issued to an Occupied room with an active guest stay.');
        }
        const roomBranch = room.branchId || 'br_vi';
        if (roomBranch !== (req.staffUser!.branchId || 'br_vi')) {
          throw new Error('ICT can only issue RFID keycards for rooms in their assigned branch.');
        }
        const reservation = db.reservations.find((r) => r.id === room.activeReservationId);
        if (!reservation) throw new Error('Active reservation not found.');

        const nowIso = new Date().toISOString();

        // Safeguard 2: Never silently reuse Revoked/Lost or invent random UIDs
        let targetCard: HotelDatabase['rfidCards'][number] | undefined;
        if (cardId) {
          targetCard = db.rfidCards.find(
            (c) => c.id === cardId && (c.branchId || 'br_vi') === roomBranch
          );
          if (!targetCard) throw new Error('Selected RFID card not found in this branch.');
          if (targetCard.status === 'Revoked' || targetCard.status === 'Lost') {
            throw new Error(
              `Card ${targetCard.cardUid} is ${targetCard.status}. Clear/restore it first before issuing.`
            );
          }
          if (targetCard.status === 'Active' && targetCard.reservationId !== reservation.id) {
            throw new Error(`Card ${targetCard.cardUid} is Active on Room ${targetCard.roomNumber}.`);
          }
        } else {
          targetCard = db.rfidCards.find(
            (c) =>
              (c.branchId || 'br_vi') === roomBranch &&
              c.boundRoomId === room.id &&
              (c.status === 'Standby' || c.status === 'Expired')
          );
        }

        if (!targetCard) {
          throw new Error(
            `No Standby pre-bound keycard exists for Room ${room.roomNumber}. Use "Pre-Encode & Bind Card to Room" first.`
          );
        }

        // Revoke any previously active card for this room
        for (const existingCard of db.rfidCards) {
          if (
            existingCard.id !== targetCard.id &&
            existingCard.roomId === room.id &&
            (existingCard.status === 'Active' || existingCard.status === 'Expired')
          ) {
            existingCard.status = 'Revoked';
            existingCard.lockSyncStatus = 'Deactivated';
            existingCard.revokedAt = nowIso;
            existingCard.roomId = null;
            existingCard.roomNumber = null;
            existingCard.reservationId = null;
            existingCard.guestName = null;
          }
        }

        targetCard.boundRoomId = room.id;
        targetCard.boundRoomNumber = room.roomNumber;
        targetCard.boundByName = targetCard.boundByName || req.staffUser!.name;
        targetCard.boundAt = targetCard.boundAt || nowIso;
        targetCard.roomId = room.id;
        targetCard.roomNumber = room.roomNumber;
        targetCard.reservationId = reservation.id;
        targetCard.guestName = reservation.guestName;
        targetCard.status = 'Active';
        targetCard.lockSyncStatus = 'Synced';
        targetCard.autoExpired = false;
        targetCard.expiresAt = reservation.scheduledCheckOutAt || buildScheduledCheckOutIso(reservation.checkOutDate);
        targetCard.issuedAt = nowIso;
        targetCard.revokedAt = null;
        targetCard.issuedByName = req.staffUser!.name;
        room.activeRfidCardId = targetCard.id;

        const rfidLog: HotelDatabase['rfidAccessLogs'][number] = {
          id: `rlog_${Date.now()}_iss`,
          branchId: roomBranch,
          cardUid: targetCard.cardUid,
          roomNumber: room.roomNumber,
          guestName: reservation.guestName,
          eventType: 'Keycard Issued',
          staffId: req.staffUser!.id,
          staffName: req.staffUser!.name,
          staffRole: req.staffUser!.role,
          result: 'Granted',
          reason: `ICT encoded & activated ${targetCard.cardUid} for Room ${room.roomNumber} (${reservation.guestName})`,
          scannedAt: nowIso,
        };
        db.rfidAccessLogs.unshift(rfidLog);

        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: 'RFID Keycard Encoded',
          department: 'Front Desk',
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          details: `Encoded ${targetCard.cardUid} for Room ${room.roomNumber} (${reservation.guestName})`,
          createdAt: nowIso,
        });

        return { card: targetCard, rfidLog };
      });
      broadcastRfidEvent(outcome.rfidLog);
      res.json({ card: outcome.card });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to encode RFID keycard.' });
    }
  });

  router.post('/staff/rfid/revoke', requireStaff(['ICT']), async (req: AuthedRequest, res) => {
    const { cardId, markLost } = req.body ?? {};
    try {
      const outcome = await withTransaction((db) => {
        const target = db.rfidCards.find((c) => c.id === cardId);
        if (!target) throw new Error('RFID card not found.');
        if ((target.branchId || 'br_vi') !== (req.staffUser!.branchId || 'br_vi')) {
          throw new Error('ICT can only revoke RFID keycards belonging to their assigned branch.');
        }
        const nowIso = new Date().toISOString();
        const prevRoom = target.roomNumber;
        const prevGuest = target.guestName;
        const prevBranch = target.branchId || 'br_vi';
        target.status = markLost ? 'Lost' : 'Revoked';
        target.lockSyncStatus = 'Deactivated';
        target.revokedAt = nowIso;

        if (target.roomId) {
          const room = db.rooms.find((r) => r.id === target.roomId);
          if (room && room.activeRfidCardId === target.id) {
            room.activeRfidCardId = null;
          }
        }
        target.roomId = null;
        target.roomNumber = null;
        target.reservationId = null;
        target.guestName = null;

        const rfidLog = {
          id: `rlog_${Date.now()}_rev`,
          branchId: prevBranch,
          cardUid: target.cardUid,
          roomNumber: prevRoom || 'N/A',
          guestName: prevGuest,
          eventType: (markLost ? 'Marked Lost' : 'Keycard Revoked') as 'Marked Lost' | 'Keycard Revoked',
          staffId: req.staffUser!.id,
          staffName: req.staffUser!.name,
          staffRole: req.staffUser!.role,
          result: 'Denied' as const,
          reason: markLost
            ? `Keycard flagged lost and deactivated by ${req.staffUser!.name}`
            : `Keycard revoked by ${req.staffUser!.name}`,
          scannedAt: nowIso,
        };
        db.rfidAccessLogs.unshift(rfidLog);

        db.activityLogs.unshift({
          id: `act_${Date.now()}`,
          action: markLost ? 'RFID Card Marked Lost' : 'RFID Card Revoked',
          department: 'Front Desk',
          actorName: req.staffUser!.name,
          actorRole: req.staffUser!.role,
          details: `${target.cardUid} (Room ${prevRoom || 'N/A'}) deactivated`,
          createdAt: nowIso,
        });
        return { card: target, rfidLog };
      });
      broadcastRfidEvent(outcome.rfidLog);
      res.json({ card: outcome.card });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to revoke RFID card.' });
    }
  });

  router.post('/staff/rfid/scan', requireStaff(['ICT']), async (req: AuthedRequest, res) => {
    const { cardUid, roomNumber } = req.body ?? {};
    if (!cardUid || !roomNumber) {
      res.status(400).json({ error: 'Card UID and target room number are required.' });
      return;
    }

    try {
      const logEntry = await withTransaction((db) => {
        const card = db.rfidCards.find((c) => c.cardUid.toUpperCase() === String(cardUid).trim().toUpperCase());
        const room = db.rooms.find((r) => r.roomNumber === String(roomNumber).trim());
        if (room && (room.branchId || 'br_vi') !== (req.staffUser!.branchId || 'br_vi')) {
          throw new Error('ICT can only test door scans for rooms in their assigned branch.');
        }
        const nowIso = new Date().toISOString();

        let granted = false;
        let reason = 'Unknown RFID keycard UID';
        let guestName: string | null = null;

        if (card) {
          guestName = card.guestName;
          const isExpiredNow =
            Boolean(card.expiresAt) && new Date(card.expiresAt!).getTime() <= Date.now();

          if (card.status === 'Active' && isExpiredNow) {
            card.status = 'Expired';
            card.autoExpired = true;
            card.lockSyncStatus = 'Deactivated';
            card.revokedAt = nowIso;
            reason = `Keycard expired at 2:00 PM checkout cutoff (${card.expiresAt})`;
          } else if (card.status !== 'Active') {
            reason = `Keycard status is ${card.status}`;
          } else if (!room || card.roomNumber !== room.roomNumber || (card.boundRoomId && card.boundRoomId !== room.id)) {
            reason = `Keycard authorized for Room ${card.roomNumber || card.boundRoomNumber || 'None'}, not Room ${roomNumber}`;
          } else if (room.status !== 'Occupied') {
            reason = `Room ${room.roomNumber} is currently ${room.status}`;
          } else if (!card.reservationId || card.reservationId !== room.activeReservationId) {
            reason = `Keycard reservation mismatch — card is not bound to the current stay in Room ${room.roomNumber}`;
          } else {
            granted = true;
            reason = 'Active bound keycard verified (room, reservation, and expiry valid)';
          }
        }

        const log = {
          id: `rlog_${Date.now()}`,
          branchId: room?.branchId || card?.branchId || req.staffUser!.branchId || 'br_vi',
          cardUid: String(cardUid).trim().toUpperCase(),
          roomNumber: String(roomNumber).trim(),
          guestName,
          eventType: 'Door Scan' as const,
          staffId: req.staffUser!.id,
          staffName: req.staffUser!.name,
          staffRole: req.staffUser!.role,
          result: (granted ? 'Granted' : 'Denied') as 'Granted' | 'Denied',
          reason,
          scannedAt: nowIso,
        };
        db.rfidAccessLogs.unshift(log);
        return log;
      });
      broadcastRfidEvent(logEntry);
      res.json({ log: logEntry });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'RFID scan verification failed.' });
    }
  });

  // ---------------------------------------------------------------------------
  // INTERNAL & NIGHT AUDIT FINDINGS
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/audit-findings',
    requireStaff(['Super Administrator', 'Administrator', 'Auditor']),
    async (req: AuthedRequest, res) => {
      const { shiftDate, category, severity, targetRef, department, title, notes, status } = req.body ?? {};
      if (!String(title || '').trim() || !String(notes || '').trim()) {
        res.status(400).json({ error: 'Audit finding title and verification notes are required.' });
        return;
      }
      const validCats = [
        'Shift Variance',
        'Revenue & Discount',
        'Folio Integrity',
        'Inventory Control',
        'RFID & Access',
        'General Audit',
      ] as const;
      const validSev = ['Low', 'Medium', 'High'] as const;
      const validStatus = ['Open', 'Cleared', 'Escalated'] as const;

      try {
        const finding = await withTransaction((db) => {
          if (!Array.isArray(db.auditFindings)) db.auditFindings = [];
          if (typeof db.counters.audit !== 'number') db.counters.audit = db.auditFindings.length + 1;

          const seq = db.counters.audit++;
          const auditRef = `AUD-2611-${String(seq).padStart(2, '0')}`;
          const nowIso = new Date().toISOString();
          const resolvedShiftDate =
            typeof shiftDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(shiftDate.trim())
              ? shiftDate.trim()
              : getLagosShiftDate();
          const resolvedStatus = validStatus.includes(status) ? status : 'Open';
          const resolvedDept = (department || 'Finance') as DepartmentName;

          const created = {
            id: `aud_${Date.now()}_${seq}`,
            auditRef,
            shiftDate: resolvedShiftDate,
            category: validCats.includes(category) ? category : 'General Audit',
            severity: validSev.includes(severity) ? severity : 'Medium',
            targetRef: String(targetRef || 'GENERAL').trim(),
            department: resolvedDept,
            title: String(title).trim(),
            notes: String(notes).trim(),
            status: resolvedStatus,
            auditorStaffId: req.staffUser!.id,
            auditorName: req.staffUser!.name,
            resolvedByName: resolvedStatus === 'Cleared' ? req.staffUser!.name : null,
            createdAt: nowIso,
            resolvedAt: resolvedStatus === 'Cleared' ? nowIso : null,
          };

          db.auditFindings.unshift(created);
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: 'Audit Finding Logged',
            department: resolvedDept,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `${auditRef} [${created.category} · ${created.severity}] on ${created.targetRef}: ${created.title}`,
            createdAt: nowIso,
          });
          return created;
        });
        res.status(201).json({ finding });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to record audit finding.' });
      }
    }
  );

  router.patch(
    '/staff/audit-findings/:id',
    requireStaff(['Super Administrator', 'Administrator', 'Auditor']),
    async (req: AuthedRequest, res) => {
      const { status, notes } = req.body ?? {};
      if (!['Open', 'Cleared', 'Escalated'].includes(status)) {
        res.status(400).json({ error: 'Valid audit status (Open, Cleared, Escalated) is required.' });
        return;
      }

      try {
        const finding = await withTransaction((db) => {
          if (!Array.isArray(db.auditFindings)) db.auditFindings = [];
          const target = db.auditFindings.find((f) => f.id === req.params.id);
          if (!target) throw new Error('Audit finding not found.');
          const nowIso = new Date().toISOString();
          target.status = status;
          if (notes && String(notes).trim()) {
            target.notes = `${target.notes}\n[Update by ${req.staffUser!.name}]: ${String(notes).trim()}`;
          }
          if (status === 'Cleared') {
            target.resolvedByName = req.staffUser!.name;
            target.resolvedAt = nowIso;
          } else {
            target.resolvedByName = null;
            target.resolvedAt = null;
          }
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: `Audit Finding ${status}`,
            department: target.department,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `${target.auditRef} (${target.targetRef}) marked ${status}`,
            createdAt: nowIso,
          });
          return target;
        });
        res.json({ finding });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update audit finding.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // POS TERMINAL PAYMENT SYSTEMS (All Sales Points)
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/pos-terminals',
    requireStaff(['Super Administrator', 'Administrator']),
    async (req: AuthedRequest, res) => {
      const { terminalId, label, provider, salesPoint } = req.body ?? {};
      const validProviders: PosTerminalProvider[] = [
        'Paystack Terminal',
        'Moniepoint POS',
        'Opay Business',
        'Zenith NIBSS',
        'GTBank Terminal',
      ];
      const validSalesPoints: SalesPointName[] = [
        'Front Desk',
        'Main Restaurant',
        'Sky Lounge Bar',
        'Pool Bar',
        'Laundry Desk',
      ];
      if (!String(terminalId || '').trim() || !String(label || '').trim() || !validProviders.includes(provider) || !validSalesPoints.includes(salesPoint)) {
        res.status(400).json({ error: 'Terminal ID, label, valid provider, and sales point are required.' });
        return;
      }

      try {
        const terminal = await withTransaction((db) => {
          if (!Array.isArray(db.posTerminals)) db.posTerminals = [];
          const cleanTid = String(terminalId).trim().toUpperCase();
          if (db.posTerminals.some((t) => t.terminalId.toUpperCase() === cleanTid)) {
            throw new Error(`POS Terminal ${cleanTid} is already registered.`);
          }
          const created = {
            id: `term_${Date.now()}`,
            terminalId: cleanTid,
            label: String(label).trim(),
            provider: provider as PosTerminalProvider,
            salesPoint: salesPoint as SalesPointName,
            status: 'Online' as const,
            settledCountToday: 0,
            settledVolumeTodayNgn: 0,
            lastBatchAt: null,
          };
          db.posTerminals.push(created);
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: 'POS Terminal Registered',
            department: 'Finance',
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `Registered ${created.label} (${created.terminalId} · ${created.provider}) at ${created.salesPoint}`,
            createdAt: new Date().toISOString(),
          });
          return created;
        });
        res.status(201).json({ terminal });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to register POS terminal.' });
      }
    }
  );

  router.patch(
    '/staff/pos-terminals/:id',
    requireStaff(['Super Administrator', 'Administrator']),
    async (req: AuthedRequest, res) => {
      const { status, label, provider, salesPoint, resetBatch } = req.body ?? {};
      try {
        const terminal = await withTransaction((db) => {
          if (!Array.isArray(db.posTerminals)) db.posTerminals = [];
          const target = db.posTerminals.find((t) => t.id === req.params.id);
          if (!target) throw new Error('POS terminal not found.');
          if (status === 'Online' || status === 'Maintenance') target.status = status;
          if (label && String(label).trim()) target.label = String(label).trim();
          if (provider) target.provider = provider as PosTerminalProvider;
          if (salesPoint) target.salesPoint = salesPoint as SalesPointName;
          if (resetBatch) {
            target.settledCountToday = 0;
            target.settledVolumeTodayNgn = 0;
            target.lastBatchAt = new Date().toISOString();
          }
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: resetBatch ? 'POS Terminal Batch Settled' : 'POS Terminal Updated',
            department: 'Finance',
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `${target.label} (${target.terminalId}) · Status: ${target.status}${resetBatch ? ' · EOD batch closed' : ''}`,
            createdAt: new Date().toISOString(),
          });
          return target;
        });
        res.json({ terminal });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update POS terminal.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // ALL-POS CATALOG MANAGEMENT (Super Admin & Administrator Only + Removal Log)
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/catalog/items',
    requireStaff(['Super Administrator', 'Administrator']),
    async (req: AuthedRequest, res) => {
      const { salesPoint, name, category, priceNgn, linkedInventoryId, linkedInventoryQty, reason } = req.body ?? {};
      const validPoints = ['Main Restaurant', 'Sky Lounge Bar', 'Pool Bar', 'Laundry Desk'] as const;
      if (!validPoints.includes(salesPoint)) {
        res.status(400).json({ error: 'Select a valid POS outlet (Main Restaurant, Sky Lounge Bar, Pool Bar, or Laundry Desk).' });
        return;
      }
      const cleanName = String(name || '').trim();
      const parsedPrice = Math.round(Number(priceNgn || 0));
      if (!cleanName || parsedPrice <= 0) {
        res.status(400).json({ error: 'Item name and a positive price (NGN) are required.' });
        return;
      }

      try {
        const result = await withTransaction((db) => {
          if (!Array.isArray(db.posCatalogLogs)) db.posCatalogLogs = [];
          if (typeof db.counters.catalogLog !== 'number') db.counters.catalogLog = db.posCatalogLogs.length + 1;

          const nowIso = new Date().toISOString();
          const seq = db.counters.catalogLog++;
          const logRef = `CAT-2611-${String(seq).padStart(2, '0')}`;
          const cleanReason = String(reason || `Added new item to ${salesPoint}`).trim();

          if (salesPoint === 'Laundry Desk') {
            const validCats = ['Wash & Fold', 'Dry Clean', 'Express Press'] as const;
            const resolvedCat = validCats.includes(category) ? category : 'Wash & Fold';
            const newSvc = {
              id: `lnd_svc_${Date.now()}`,
              name: cleanName,
              category: resolvedCat,
              priceNgn: parsedPrice,
              active: true,
            };
            db.laundryServices.push(newSvc);

            const log = {
              id: `clog_${Date.now()}_${seq}`,
              logRef,
              action: 'Added' as const,
              salesPoint: 'Laundry Desk' as const,
              department: 'Laundry' as DepartmentName,
              itemId: newSvc.id,
              itemName: newSvc.name,
              category: resolvedCat,
              priceNgn: parsedPrice,
              reason: cleanReason,
              actorStaffId: req.staffUser!.id,
              actorName: req.staffUser!.name,
              actorRole: req.staffUser!.role,
              createdAt: nowIso,
            };
            db.posCatalogLogs.unshift(log);
            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              action: 'POS Catalog Item Added',
              department: 'Laundry',
              actorName: req.staffUser!.name,
              actorRole: req.staffUser!.role,
              details: `Added "${newSvc.name}" (₦${parsedPrice.toLocaleString('en-NG')}) to Laundry Desk`,
              createdAt: nowIso,
            });
            return { item: newSvc, log };
          } else {
            const dept: 'Restaurant' | 'Bar' =
              salesPoint === 'Sky Lounge Bar' || salesPoint === 'Pool Bar' ? 'Bar' : 'Restaurant';
            const resolvedCat = String(category || (dept === 'Bar' ? 'Cocktails' : 'Mains')).trim();
            const newMenu = {
              id: `mnu_${Date.now()}`,
              name: cleanName,
              department: dept,
              salesPoint: salesPoint as 'Main Restaurant' | 'Sky Lounge Bar' | 'Pool Bar',
              category: resolvedCat,
              priceNgn: parsedPrice,
              active: true,
              linkedInventoryId: linkedInventoryId ? String(linkedInventoryId) : null,
              linkedInventoryQty: linkedInventoryId ? Math.max(1, Number(linkedInventoryQty || 1)) : 0,
            };
            db.menuItems.push(newMenu);

            const log = {
              id: `clog_${Date.now()}_${seq}`,
              logRef,
              action: 'Added' as const,
              salesPoint: salesPoint as 'Main Restaurant' | 'Sky Lounge Bar' | 'Pool Bar',
              department: dept as DepartmentName,
              itemId: newMenu.id,
              itemName: newMenu.name,
              category: resolvedCat,
              priceNgn: parsedPrice,
              reason: cleanReason,
              actorStaffId: req.staffUser!.id,
              actorName: req.staffUser!.name,
              actorRole: req.staffUser!.role,
              createdAt: nowIso,
            };
            db.posCatalogLogs.unshift(log);
            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              action: 'POS Catalog Item Added',
              department: dept,
              actorName: req.staffUser!.name,
              actorRole: req.staffUser!.role,
              details: `Added "${newMenu.name}" (₦${parsedPrice.toLocaleString('en-NG')}) to ${salesPoint}`,
              createdAt: nowIso,
            });
            return { item: newMenu, log };
          }
        });
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to add POS item.' });
      }
    }
  );

  router.post(
    '/staff/catalog/items/:id/remove',
    requireStaff(['Super Administrator', 'Administrator']),
    async (req: AuthedRequest, res) => {
      const { reason } = req.body ?? {};
      const cleanReason = String(reason || '').trim();
      if (cleanReason.length < 3) {
        res.status(400).json({ error: 'A clear reason is mandatory before removing an item from a Point of Sale.' });
        return;
      }

      try {
        const result = await withTransaction((db) => {
          if (!Array.isArray(db.posCatalogLogs)) db.posCatalogLogs = [];
          if (typeof db.counters.catalogLog !== 'number') db.counters.catalogLog = db.posCatalogLogs.length + 1;

          const nowIso = new Date().toISOString();
          const seq = db.counters.catalogLog++;
          const logRef = `CAT-2611-${String(seq).padStart(2, '0')}`;

          const menu = db.menuItems.find((m) => m.id === req.params.id);
          if (menu) {
            if (!menu.active) throw new Error(`${menu.name} is already removed from ${menu.salesPoint}.`);
            menu.active = false;
            const log = {
              id: `clog_${Date.now()}_${seq}`,
              logRef,
              action: 'Removed' as const,
              salesPoint: menu.salesPoint,
              department: menu.department as DepartmentName,
              itemId: menu.id,
              itemName: menu.name,
              category: menu.category,
              priceNgn: menu.priceNgn,
              reason: cleanReason,
              actorStaffId: req.staffUser!.id,
              actorName: req.staffUser!.name,
              actorRole: req.staffUser!.role,
              createdAt: nowIso,
            };
            db.posCatalogLogs.unshift(log);
            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              action: 'POS Catalog Item Removed',
              department: menu.department,
              actorName: req.staffUser!.name,
              actorRole: req.staffUser!.role,
              details: `Removed "${menu.name}" from ${menu.salesPoint} · Reason: ${cleanReason}`,
              createdAt: nowIso,
            });
            return { item: menu, log };
          }

          const svc = db.laundryServices.find((s) => s.id === req.params.id);
          if (svc) {
            if (svc.active === false) throw new Error(`${svc.name} is already removed from Laundry Desk.`);
            svc.active = false;
            const log = {
              id: `clog_${Date.now()}_${seq}`,
              logRef,
              action: 'Removed' as const,
              salesPoint: 'Laundry Desk' as const,
              department: 'Laundry' as DepartmentName,
              itemId: svc.id,
              itemName: svc.name,
              category: svc.category,
              priceNgn: svc.priceNgn,
              reason: cleanReason,
              actorStaffId: req.staffUser!.id,
              actorName: req.staffUser!.name,
              actorRole: req.staffUser!.role,
              createdAt: nowIso,
            };
            db.posCatalogLogs.unshift(log);
            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              action: 'POS Catalog Item Removed',
              department: 'Laundry',
              actorName: req.staffUser!.name,
              actorRole: req.staffUser!.role,
              details: `Removed "${svc.name}" from Laundry Desk · Reason: ${cleanReason}`,
              createdAt: nowIso,
            });
            return { item: svc, log };
          }

          throw new Error('POS catalog item not found.');
        });
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to remove POS item.' });
      }
    }
  );

  router.post(
    '/staff/catalog/items/:id/restore',
    requireStaff(['Super Administrator', 'Administrator']),
    async (req: AuthedRequest, res) => {
      const { reason } = req.body ?? {};
      const cleanReason = String(reason || 'Restored to active POS catalog').trim();

      try {
        const result = await withTransaction((db) => {
          if (!Array.isArray(db.posCatalogLogs)) db.posCatalogLogs = [];
          if (typeof db.counters.catalogLog !== 'number') db.counters.catalogLog = db.posCatalogLogs.length + 1;
          const nowIso = new Date().toISOString();
          const seq = db.counters.catalogLog++;
          const logRef = `CAT-2611-${String(seq).padStart(2, '0')}`;

          const menu = db.menuItems.find((m) => m.id === req.params.id);
          if (menu) {
            menu.active = true;
            const log = {
              id: `clog_${Date.now()}_${seq}`,
              logRef,
              action: 'Restored' as const,
              salesPoint: menu.salesPoint,
              department: menu.department as DepartmentName,
              itemId: menu.id,
              itemName: menu.name,
              category: menu.category,
              priceNgn: menu.priceNgn,
              reason: cleanReason,
              actorStaffId: req.staffUser!.id,
              actorName: req.staffUser!.name,
              actorRole: req.staffUser!.role,
              createdAt: nowIso,
            };
            db.posCatalogLogs.unshift(log);
            return { item: menu, log };
          }

          const svc = db.laundryServices.find((s) => s.id === req.params.id);
          if (svc) {
            svc.active = true;
            const log = {
              id: `clog_${Date.now()}_${seq}`,
              logRef,
              action: 'Restored' as const,
              salesPoint: 'Laundry Desk' as const,
              department: 'Laundry' as DepartmentName,
              itemId: svc.id,
              itemName: svc.name,
              category: svc.category,
              priceNgn: svc.priceNgn,
              reason: cleanReason,
              actorStaffId: req.staffUser!.id,
              actorName: req.staffUser!.name,
              actorRole: req.staffUser!.role,
              createdAt: nowIso,
            };
            db.posCatalogLogs.unshift(log);
            return { item: svc, log };
          }

          throw new Error('POS catalog item not found.');
        });
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to restore POS item.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // DUAL VOID WORKFLOW:
  //   - Sales (POS, Laundry, Front Desk) -> Finance Void by Accountant (Administrator)
  //   - Non-Sale (Inventory, Maintenance Store, Housekeeping Inventory, Fuel Ledger) -> Audit Void by Auditor
  //   Both Accountant & Auditor see ALL voided transactions.
  // ---------------------------------------------------------------------------
  const SALE_VOID_SOURCES = new Set(['POS', 'Laundry', 'Front Desk']);
  const NON_SALE_VOID_SOURCES = new Set([
    'Inventory',
    'Maintenance Store',
    'Housekeeping Inventory',
    'Fuel Ledger',
  ]);

  router.post(
    '/staff/void-requests',
    requireStaff([
      'Super Administrator',
      'Administrator',
      'Managing Director',
      'General Manager',
      'Operations Manager',
      'Supervisor',
      'Receptionist',
      'Waiter',
      'Inventory',
      'Cost Control',
      'Auditor',
      'ICT',
    ]),
    async (req: AuthedRequest, res) => {
      const { sourceType, sourceId, flagReason } = req.body ?? {};
      const cleanReason = String(flagReason || '').trim();
      if (cleanReason.length < 4) {
        res.status(400).json({ error: 'Provide a clear reason (at least 4 characters) before flagging for void.' });
        return;
      }
      const isSaleSource = SALE_VOID_SOURCES.has(sourceType);
      const isNonSaleSource = NON_SALE_VOID_SOURCES.has(sourceType);
      if ((!isSaleSource && !isNonSaleSource) || !sourceId) {
        res.status(400).json({
          error:
            'Valid sourceType (POS, Laundry, Front Desk, Inventory, Maintenance Store, Housekeeping Inventory, Fuel Ledger) and sourceId are required.',
        });
        return;
      }
      if (isSaleSource && req.staffUser!.role === 'Receptionist') {
        if (isLaundryReceptionist(req.staffUser!) && sourceType !== 'Laundry') {
          res.status(403).json({ error: 'Laundry Receptionist may only flag Laundry Desk dockets for voiding.' });
          return;
        }
        if (!isLaundryReceptionist(req.staffUser!) && sourceType !== 'Front Desk') {
          res.status(403).json({ error: 'Front Desk Receptionist may only flag Front Desk folio transactions for voiding.' });
          return;
        }
      }
      if (isSaleSource && req.staffUser!.role === 'Waiter' && sourceType !== 'POS') {
        res.status(403).json({ error: 'Waiters may only flag POS orders from their assigned outlet for voiding.' });
        return;
      }

      try {
        const voidRequest = await withTransaction((db) => {
          if (!Array.isArray(db.voidRequests)) db.voidRequests = [];
          if (typeof db.counters.voidReq !== 'number') db.counters.voidReq = db.voidRequests.length + 1;

          const existing = db.voidRequests.find(
            (v) => v.sourceType === sourceType && v.sourceId === sourceId && v.status === 'Pending Void'
          );
          if (existing) {
            throw new Error(`Record ${existing.sourceRef} is already flagged for void (${existing.voidRef}).`);
          }

          let sourceRef = '';
          let department: DepartmentName = 'Restaurant';
          let salesPoint: SalesPointName | 'Central Store' = 'Main Restaurant';
          let amountNgn = 0;
          let paymentMethod: PaymentMethod = 'Cash';

          if (sourceType === 'POS') {
            const ord = db.posOrders.find((o) => o.id === sourceId);
            if (!ord) throw new Error('POS order not found.');
            if (req.staffUser!.role === 'Waiter') {
              const allowedPoints = getWaiterAllowedSalesPoints(req.staffUser!);
              if (!allowedPoints.includes(ord.salesPoint)) {
                throw new Error(
                  `Your waiter terminal (${getWaiterDepartment(req.staffUser!)} Waiter) cannot flag ${ord.salesPoint} orders for void.`
                );
              }
            }
            if (ord.voidStatus === 'Voided') throw new Error(`${ord.orderRef} has already been voided.`);
            ord.voidStatus = 'Flagged for Void';
            ord.voidReason = cleanReason;
            sourceRef = ord.orderRef;
            department = ord.department;
            salesPoint = ord.salesPoint;
            amountNgn = ord.totalNgn;
            paymentMethod = ord.paymentMethod;
          } else if (sourceType === 'Laundry') {
            const lnd = db.laundryOrders.find((o) => o.id === sourceId);
            if (!lnd) throw new Error('Laundry order not found.');
            if (lnd.voidStatus === 'Voided') throw new Error(`${lnd.orderRef} has already been voided.`);
            lnd.voidStatus = 'Flagged for Void';
            lnd.voidReason = cleanReason;
            sourceRef = lnd.orderRef;
            department = 'Laundry';
            salesPoint = 'Laundry Desk';
            amountNgn = lnd.totalNgn;
            paymentMethod = lnd.paymentMethod;
          } else if (sourceType === 'Front Desk') {
            const fe = db.folioEntries.find((e) => e.id === sourceId);
            if (!fe) throw new Error('Front Desk folio entry not found.');
            if (fe.voidStatus === 'Voided') throw new Error(`${fe.transactionRef} has already been voided.`);
            fe.voidStatus = 'Flagged for Void';
            fe.voidReason = cleanReason;
            sourceRef = fe.transactionRef;
            department = fe.department;
            salesPoint = fe.salesPoint;
            amountNgn = fe.amountNgn;
            paymentMethod = fe.paymentMethod;
          } else if (sourceType === 'Inventory') {
            const inv = db.inventoryItems.find((i) => i.id === sourceId);
            if (!inv) throw new Error('Inventory item not found.');
            if (inv.voidStatus === 'Voided') throw new Error(`${inv.sku} (${inv.name}) has already been voided by Audit.`);
            inv.voidStatus = 'Flagged for Void';
            inv.voidReason = cleanReason;
            sourceRef = `${inv.sku} · ${inv.name}`;
            department = inv.department;
            salesPoint = 'Central Store';
            amountNgn = Math.round(((inv.storeStock ?? inv.currentStock ?? 0) + (inv.departmentStock ?? 0)) * (inv.unitCostNgn || 0));
            paymentMethod = 'Cash';
          } else if (sourceType === 'Maintenance Store') {
            const mItem = (db.maintenanceStoreItems || []).find((i) => i.id === sourceId);
            if (!mItem) throw new Error('Maintenance store item not found.');
            if (mItem.voidStatus === 'Voided') throw new Error(`${mItem.sku} (${mItem.name}) has already been voided by Audit.`);
            mItem.voidStatus = 'Flagged for Void';
            mItem.voidReason = cleanReason;
            sourceRef = `${mItem.sku} · ${mItem.name}`;
            department = 'Maintenance' as DepartmentName;
            salesPoint = 'Central Store';
            amountNgn = Math.round((mItem.currentStock || 0) * (mItem.unitCostNgn || 0));
            paymentMethod = 'Cash';
          } else if (sourceType === 'Housekeeping Inventory') {
            const hkItem = (db.housekeepingInventoryItems || []).find((i) => i.id === sourceId);
            if (!hkItem) throw new Error('Housekeeping inventory item not found.');
            if (hkItem.voidStatus === 'Voided') throw new Error(`${hkItem.code} (${hkItem.name}) has already been voided by Audit.`);
            hkItem.voidStatus = 'Flagged for Void';
            hkItem.voidReason = cleanReason;
            sourceRef = `${hkItem.code} · ${hkItem.name}`;
            department = 'Housekeeping';
            salesPoint = 'Central Store';
            amountNgn = Math.round((hkItem.totalStock || 0) * (hkItem.unitValueNgn || 0));
            paymentMethod = 'Cash';
          } else {
            const fuel = (db.fuelLedger || []).find((f) => f.id === sourceId);
            if (!fuel) throw new Error('Fuel ledger entry not found.');
            if (fuel.voidStatus === 'Voided') throw new Error(`${fuel.entryRef} has already been voided by Audit.`);
            fuel.voidStatus = 'Flagged for Void';
            fuel.voidReason = cleanReason;
            sourceRef = fuel.entryRef;
            department = 'Maintenance' as DepartmentName;
            salesPoint = 'Central Store';
            amountNgn = Math.round(fuel.totalCostNgn || 0);
            paymentMethod = 'Cash';
          }

          const seq = db.counters.voidReq++;
          const voidRef = `VOID-2611-${String(seq).padStart(2, '0')}`;
          const nowIso = new Date().toISOString();
          const voidScope = isSaleSource ? 'Sale' : 'Non-Sale';
          const approvalAuthority = isSaleSource
            ? 'Accountant (Finance Void)'
            : 'Auditor (Audit Void)';

          const created = {
            id: `vrd_${Date.now()}_${seq}`,
            branchId: req.staffUser!.branchId || 'br_vi',
            voidRef,
            sourceType: sourceType as any,
            voidScope: voidScope as 'Sale' | 'Non-Sale',
            approvalAuthority: approvalAuthority as 'Accountant (Finance Void)' | 'Auditor (Audit Void)',
            sourceId: String(sourceId),
            sourceRef,
            department,
            salesPoint,
            amountNgn,
            paymentMethod,
            flagReason: cleanReason,
            flaggedByStaffId: req.staffUser!.id,
            flaggedByName: req.staffUser!.name,
            flaggedByRole: req.staffUser!.role,
            status: 'Pending Void' as const,
            adminNote: '',
            reviewedByStaffId: null,
            reviewedByName: null,
            reviewedByRole: null,
            createdAt: nowIso,
            resolvedAt: null,
          };

          db.voidRequests.unshift(created);
          pushStaffNotification(db, {
            branchId: created.branchId || 'br_vi',
            category: isSaleSource ? 'Finance' : 'Inventory',
            title: isSaleSource
              ? `Finance Void Requested (${voidRef})`
              : `Audit Void Requested (${voidRef})`,
            message: `${req.staffUser!.name} flagged ${sourceType} ${sourceRef} for ${approvalAuthority}: "${cleanReason}".`,
            targetRoles: ['Administrator', 'Auditor'],
            targetTab: isSaleSource ? 'pos_governance' : 'audit',
            resourceType: 'VoidRequest',
            resourceId: voidRef,
          });
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            branchId: created.branchId || 'br_vi',
            action: isSaleSource ? 'Sale Flagged for Finance Void' : 'Non-Sale Flagged for Audit Void',
            department,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `${voidRef} flagged ${sourceType} ${sourceRef} (${salesPoint} · ₦${amountNgn.toLocaleString('en-NG')}) [${approvalAuthority}] — Reason: ${cleanReason}`,
            createdAt: nowIso,
          });

          return created;
        });

        res.status(201).json({ voidRequest });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to flag record for void.' });
      }
    }
  );

  router.post(
    '/staff/void-requests/:id/resolve',
    requireStaff(['Administrator', 'Super Administrator', 'Auditor']),
    async (req: AuthedRequest, res) => {
      const { decision, adminNote } = req.body ?? {};
      if (decision !== 'Voided' && decision !== 'Rejected') {
        res.status(400).json({ error: 'Decision must be Voided or Rejected.' });
        return;
      }

      try {
        const actor = req.staffUser!;
        const resolved = await withTransaction((db) => {
          if (!Array.isArray(db.voidRequests)) db.voidRequests = [];
          const vr = db.voidRequests.find((v) => v.id === req.params.id);
          if (!vr) throw new Error('Void request not found.');
          if (vr.status !== 'Pending Void') {
            throw new Error(`Void request ${vr.voidRef} has already been ${vr.status.toLowerCase()}.`);
          }
          if (!vr.flagReason || vr.flagReason.trim().length < 3) {
            throw new Error('Cannot void a record without a mandatory flag reason.');
          }

          const isSaleSource = SALE_VOID_SOURCES.has(vr.sourceType);
          if (isSaleSource && actor.role !== 'Administrator' && actor.role !== 'Super Administrator') {
            const err = new Error('Sales voiding (Finance Void) is restricted to the Accountant (Administrator).');
            (err as any).statusCode = 403;
            throw err;
          }
          if (!isSaleSource && actor.role !== 'Auditor') {
            const err = new Error('Non-sale voiding (Audit Void) is restricted exclusively to the Auditor.');
            (err as any).statusCode = 403;
            throw err;
          }

          const nowIso = new Date().toISOString();
          const todayLagos = getLagosDateString();
          const cleanNote = String(adminNote || '').trim();
          if (decision === 'Rejected' && cleanNote.length < 3) {
            throw new Error('Provide a brief note/reason when rejecting a void request.');
          }

          vr.status = decision;
          vr.adminNote = cleanNote;
          vr.reviewedByStaffId = actor.id;
          vr.reviewedByName = actor.name;
          vr.reviewedByRole = actor.role;
          vr.resolvedAt = nowIso;

          if (decision === 'Rejected') {
            if (vr.sourceType === 'POS') {
              const ord = db.posOrders.find((o) => o.id === vr.sourceId);
              if (ord) { ord.voidStatus = 'None'; ord.voidReason = undefined; }
            } else if (vr.sourceType === 'Laundry') {
              const lnd = db.laundryOrders.find((o) => o.id === vr.sourceId);
              if (lnd) { lnd.voidStatus = 'None'; lnd.voidReason = undefined; }
            } else if (vr.sourceType === 'Front Desk') {
              const fe = db.folioEntries.find((e) => e.id === vr.sourceId);
              if (fe) { fe.voidStatus = 'None'; fe.voidReason = undefined; }
            } else if (vr.sourceType === 'Inventory') {
              const inv = db.inventoryItems.find((i) => i.id === vr.sourceId);
              if (inv) { inv.voidStatus = 'None'; inv.voidReason = undefined; }
            } else if (vr.sourceType === 'Maintenance Store') {
              const mItem = (db.maintenanceStoreItems || []).find((i) => i.id === vr.sourceId);
              if (mItem) { mItem.voidStatus = 'None'; mItem.voidReason = undefined; }
            } else if (vr.sourceType === 'Housekeeping Inventory') {
              const hkItem = (db.housekeepingInventoryItems || []).find((i) => i.id === vr.sourceId);
              if (hkItem) { hkItem.voidStatus = 'None'; hkItem.voidReason = undefined; }
            } else if (vr.sourceType === 'Fuel Ledger') {
              const fuel = (db.fuelLedger || []).find((f) => f.id === vr.sourceId);
              if (fuel) { fuel.voidStatus = 'None'; fuel.voidReason = undefined; }
            }

            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              branchId: vr.branchId || 'br_vi',
              action: isSaleSource ? 'Finance Void Request Rejected' : 'Audit Void Request Rejected',
              department: vr.department,
              actorName: actor.name,
              actorRole: actor.role,
              details: `Rejected void ${vr.voidRef} on ${vr.sourceType} ${vr.sourceRef}${cleanNote ? ` · Note: ${cleanNote}` : ''}`,
              createdAt: nowIso,
            });
            return vr;
          }

          // Execute Non-Sale Audit Void
          if (!isSaleSource) {
            if (vr.sourceType === 'Inventory') {
              const inv = db.inventoryItems.find((i) => i.id === vr.sourceId);
              if (inv) {
                inv.voidStatus = 'Voided';
                inv.voidReason = vr.flagReason;
                inv.voidedByName = actor.name;
                inv.voidedAt = nowIso;
                db.inventoryMovements.unshift({
                  id: `imv_${Date.now()}_avoid_${inv.id}`,
                  branchId: inv.branchId || actor.branchId || 'br_vi',
                  itemId: inv.id,
                  itemName: inv.name,
                  department: inv.department,
                  location: 'Central Store',
                  movementType: 'Adjustment',
                  quantityDelta: 0,
                  previousStock: inv.storeStock ?? inv.currentStock ?? 0,
                  newStock: inv.storeStock ?? inv.currentStock ?? 0,
                  reference: `${vr.voidRef} (Audit Void)`,
                  notes: `${vr.flagReason}${cleanNote ? ` | Auditor Note: ${cleanNote}` : ''}`,
                  staffName: actor.name,
                  createdAt: nowIso,
                });
              }
            } else if (vr.sourceType === 'Maintenance Store') {
              const mItem = (db.maintenanceStoreItems || []).find((i) => i.id === vr.sourceId);
              if (mItem) {
                mItem.voidStatus = 'Voided';
                mItem.voidReason = vr.flagReason;
                mItem.voidedByName = actor.name;
                mItem.voidedAt = nowIso;
                mItem.updatedAt = nowIso;
                if (!Array.isArray(db.maintenanceStoreMovements)) db.maintenanceStoreMovements = [];
                db.maintenanceStoreMovements.unshift({
                  id: `msmv_${Date.now()}_avoid`,
                  moveRef: vr.voidRef,
                  branchId: mItem.branchId || actor.branchId || 'br_vi',
                  itemId: mItem.id,
                  itemName: mItem.name,
                  category: mItem.category,
                  movementType: 'Adjustment',
                  quantityDelta: 0,
                  previousStock: mItem.currentStock,
                  newStock: mItem.currentStock,
                  unitCostNgn: mItem.unitCostNgn,
                  totalCostNgn: 0,
                  issuedTo: 'Audit Void',
                  notes: `Audit Voided (${vr.voidRef}): ${vr.flagReason}${cleanNote ? ` | ${cleanNote}` : ''}`,
                  staffId: actor.id,
                  staffName: actor.name,
                  createdAt: nowIso,
                });
              }
            } else if (vr.sourceType === 'Housekeeping Inventory') {
              const hkItem = (db.housekeepingInventoryItems || []).find((i) => i.id === vr.sourceId);
              if (hkItem) {
                hkItem.voidStatus = 'Voided';
                hkItem.voidReason = vr.flagReason;
                hkItem.voidedByName = actor.name;
                hkItem.voidedAt = nowIso;
                hkItem.updatedAt = nowIso;
              }
            } else if (vr.sourceType === 'Fuel Ledger') {
              const fuel = (db.fuelLedger || []).find((f) => f.id === vr.sourceId);
              if (fuel) {
                fuel.voidStatus = 'Voided';
                fuel.voidReason = vr.flagReason;
                fuel.voidedByName = actor.name;
                fuel.voidedAt = nowIso;
                if (fuel.entryType === 'Received') {
                  db.centralFuelTankLiters = Math.max(0, Number(((db.centralFuelTankLiters || 0) - fuel.quantityLiters).toFixed(2)));
                } else if (fuel.entryType === 'Discharged' && fuel.generatorId) {
                  const gen = (db.generators || []).find((g) => g.id === fuel.generatorId);
                  if (gen) {
                    const back = Math.min(gen.currentTankLiters, fuel.quantityLiters);
                    gen.currentTankLiters = Number((gen.currentTankLiters - back).toFixed(2));
                    gen.totalFuelDischargedLiters = Math.max(0, Number((gen.totalFuelDischargedLiters - fuel.quantityLiters).toFixed(2)));
                    db.centralFuelTankLiters = Number(((db.centralFuelTankLiters || 0) + back).toFixed(2));
                  }
                } else if (fuel.entryType === 'Run Log' && fuel.generatorId) {
                  const gen = (db.generators || []).find((g) => g.id === fuel.generatorId);
                  if (gen) {
                    gen.currentTankLiters = Number((gen.currentTankLiters + fuel.quantityLiters).toFixed(2));
                    gen.totalRuntimeHours = Math.max(0, Number((gen.totalRuntimeHours - (fuel.runtimeHours || 0)).toFixed(2)));
                    gen.totalFuelConsumedCalculatedLiters = Math.max(
                      0,
                      Number((gen.totalFuelConsumedCalculatedLiters - fuel.quantityLiters).toFixed(2))
                    );
                  }
                }
              }
            }

            const voidTxNum = db.counters.tx++;
            db.ledgerTransactions.unshift({
              id: `ltx_${Date.now()}_${voidTxNum}`,
              branchId: vr.branchId || 'br_vi',
              txRef: `TX-2611-${voidTxNum}`,
              dateLagos: todayLagos,
              department: vr.department,
              salesPoint: vr.salesPoint,
              txType: 'Void',
              paymentMethod: vr.paymentMethod,
              amountNgn: vr.amountNgn,
              description: `AUDIT VOID ${vr.voidRef} [${vr.sourceType}] (${vr.sourceRef}) — Reason: ${vr.flagReason}${cleanNote ? ` | Auditor Note: ${cleanNote}` : ''}`,
              folioId: null,
              reservationId: null,
              staffId: actor.id,
              staffName: actor.name,
              voidRef: vr.voidRef,
              createdAt: nowIso,
            });
            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              branchId: vr.branchId || 'br_vi',
              action: 'Non-Sale Audit Void Executed',
              department: vr.department,
              actorName: actor.name,
              actorRole: actor.role,
              details: `${vr.voidRef} audit-voided ${vr.sourceType} ${vr.sourceRef} (₦${vr.amountNgn.toLocaleString('en-NG')}) · Reason: ${vr.flagReason}${cleanNote ? ` · Note: ${cleanNote}` : ''}`,
              createdAt: nowIso,
            });
            return vr;
          }

          // Execute atomic Sales Finance Void reversal across order, folio, ledger, shift & inventory
          let origStaffId = '';
          let origCreatedAt = nowIso;
          let origTerminalId: string | undefined;

          if (vr.sourceType === 'POS') {
            const ord = db.posOrders.find((o) => o.id === vr.sourceId);
            if (ord) {
              ord.voidStatus = 'Voided';
              ord.voidReason = vr.flagReason;
              ord.voidAdminNote = cleanNote;
              ord.voidedByName = actor.name;
              ord.voidedAt = nowIso;
              origStaffId = ord.staffId;
              origCreatedAt = ord.createdAt;
              origTerminalId = ord.terminalPayment?.terminalId;

              for (const line of ord.items) {
                const menu = db.menuItems.find((m) => m.id === line.itemId);
                if (menu?.linkedInventoryId && menu.linkedInventoryQty > 0) {
                  const inv = db.inventoryItems.find((i) => i.id === menu.linkedInventoryId);
                  if (inv) {
                    const restoreQty = menu.linkedInventoryQty * line.qty;
                    const prevDept = inv.departmentStock ?? 0;
                    inv.departmentStock = prevDept + restoreQty;
                    db.inventoryMovements.unshift({
                      id: `imv_${Date.now()}_void_${inv.id}`,
                      branchId: inv.branchId || actor.branchId || 'br_vi',
                      itemId: inv.id,
                      itemName: inv.name,
                      department: inv.department,
                      location: 'Department',
                      movementType: 'Adjustment',
                      quantityDelta: restoreQty,
                      previousStock: prevDept,
                      newStock: inv.departmentStock,
                      reference: `${vr.voidRef} (${ord.orderRef})`,
                      staffName: actor.name,
                      ...resolveMovementShiftMeta(db, actor, nowIso, ord.salesPoint),
                      createdAt: nowIso,
                    });
                  }
                }
              }
            }
          } else if (vr.sourceType === 'Laundry') {
            const lnd = db.laundryOrders.find((o) => o.id === vr.sourceId);
            if (lnd) {
              lnd.voidStatus = 'Voided';
              lnd.voidReason = vr.flagReason;
              lnd.voidAdminNote = cleanNote;
              lnd.voidedByName = actor.name;
              lnd.voidedAt = nowIso;
              origStaffId = lnd.staffId;
              origCreatedAt = lnd.createdAt;
              origTerminalId = lnd.terminalPayment?.terminalId;
            }
          } else {
            const fe = db.folioEntries.find((e) => e.id === vr.sourceId);
            if (fe) {
              fe.voidStatus = 'Voided';
              fe.voidReason = vr.flagReason;
              fe.voidAdminNote = cleanNote;
              origStaffId = fe.staffId;
              origCreatedAt = fe.createdAt;
              origTerminalId = fe.terminalPayment?.terminalId;
              recalculateFolio(db, fe.folioId);
            }
          }

          if (vr.sourceType === 'POS' || vr.sourceType === 'Laundry') {
            const pendingCharge = (db.pendingFolioCharges || []).find((c) => c.sourceOrderId === vr.sourceId);
            if (pendingCharge) {
              if (pendingCharge.status === 'Pending Front Desk Receipt') {
                pendingCharge.status = 'Rejected';
                pendingCharge.rejectionReason = `Voided (${vr.voidRef}): ${vr.flagReason}`;
                pendingCharge.reviewedByStaffId = actor.id;
                pendingCharge.reviewedByName = actor.name;
                pendingCharge.resolvedAt = nowIso;
              } else if (pendingCharge.status === 'Received & Posted') {
                for (const fe of db.folioEntries) {
                  if (fe.folioId === pendingCharge.folioId && fe.description.includes(vr.sourceRef) && fe.voidStatus !== 'Voided') {
                    fe.voidStatus = 'Voided';
                    fe.voidReason = vr.flagReason;
                    fe.voidAdminNote = cleanNote;
                  }
                }
                recalculateFolio(db, pendingCharge.folioId);
              }
            }
          }

          for (const tx of db.ledgerTransactions) {
            const matchesFrontDesk = vr.sourceType === 'Front Desk' && tx.txRef === vr.sourceRef;
            const matchesOrder =
              (vr.sourceType === 'POS' || vr.sourceType === 'Laundry') &&
              tx.txType === 'Revenue' &&
              !tx.voided &&
              tx.description.includes(vr.sourceRef);
            if (matchesFrontDesk || matchesOrder) {
              tx.voided = true;
              tx.voidRef = vr.voidRef;
            }
          }

          const voidTxNum = db.counters.tx++;
          db.ledgerTransactions.unshift({
            id: `ltx_${Date.now()}_${voidTxNum}`,
            branchId: vr.branchId || 'br_vi',
            txRef: `TX-2611-${voidTxNum}`,
            dateLagos: todayLagos,
            department: vr.department,
            salesPoint: vr.salesPoint,
            txType: 'Void',
            paymentMethod: vr.paymentMethod,
            amountNgn: vr.amountNgn,
            description: `FINANCE VOID ${vr.voidRef} (${vr.sourceRef}) — Dept: ${vr.flagReason}${cleanNote ? ` | Accountant Note: ${cleanNote}` : ''}`,
            folioId: null,
            reservationId: null,
            staffId: actor.id,
            staffName: actor.name,
            voidRef: vr.voidRef,
            createdAt: nowIso,
          });

          if (origStaffId) {
            const origShiftDate = getLagosShiftDateFromIso(origCreatedAt, todayLagos);
            const openShift = db.shiftReports.find(
              (s) => s.staffId === origStaffId && s.shiftDate === origShiftDate && s.status === 'Open'
            );
            if (openShift) {
              if (vr.paymentMethod === 'Cash') openShift.expectedCashNgn = Math.max(0, openShift.expectedCashNgn - vr.amountNgn);
              else if (vr.paymentMethod === 'POS') openShift.expectedPosNgn = Math.max(0, openShift.expectedPosNgn - vr.amountNgn);
              else if (vr.paymentMethod === 'Bank Transfer') openShift.expectedTransferNgn = Math.max(0, openShift.expectedTransferNgn - vr.amountNgn);
              else if (vr.paymentMethod === 'Corporate Account') openShift.expectedCorporateNgn = Math.max(0, (openShift.expectedCorporateNgn || 0) - vr.amountNgn);
            }
          }

          if (origTerminalId && getLagosShiftDateFromIso(origCreatedAt, todayLagos) === getLagosShiftDate()) {
            const term = (db.posTerminals || []).find((t) => t.terminalId === origTerminalId);
            if (term) {
              term.settledCountToday = Math.max(0, term.settledCountToday - 1);
              term.settledVolumeTodayNgn = Math.max(0, term.settledVolumeTodayNgn - vr.amountNgn);
            }
          }

          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            branchId: vr.branchId || 'br_vi',
            action: 'Finance Void Executed',
            department: vr.department,
            actorName: actor.name,
            actorRole: actor.role,
            details: `${vr.voidRef} finance-voided ${vr.sourceRef} (₦${vr.amountNgn.toLocaleString('en-NG')}) · Dept Reason: ${vr.flagReason}${cleanNote ? ` · Note: ${cleanNote}` : ''}`,
            createdAt: nowIso,
          });

          return vr;
        });

        res.json({ voidRequest: resolved });
      } catch (err) {
        const statusCode = (err as any)?.statusCode || 400;
        res.status(statusCode).json({ error: err instanceof Error ? err.message : 'Unable to resolve void request.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // COST CONTROL (RESTAURANT & BAR POS ONLY + 3-PARTY APPROVAL WORKFLOW)
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/cost-control/recipes',
    requireStaff(['Cost Control', 'Super Administrator', 'Administrator']),
    async (req: AuthedRequest, res) => {
      const {
        menuItemId,
        portionSizeLabel,
        yieldPortions,
        ingredients,
        overheadAndPrepNgn,
        proposedSellingPriceNgn,
        notes,
      } = req.body ?? {};

      if (!menuItemId || !String(portionSizeLabel || '').trim() || !Array.isArray(ingredients) || ingredients.length === 0) {
        res.status(400).json({ error: 'Select a Restaurant/Bar menu item, specify portion size, and add at least one ingredient measurement.' });
        return;
      }
      const proposedPrice = Math.round(Number(proposedSellingPriceNgn || 0));
      if (proposedPrice <= 0) {
        res.status(400).json({ error: 'Proposed selling price (NGN) must be greater than zero.' });
        return;
      }

      try {
        const costing = await withTransaction((db) => {
          if (!Array.isArray(db.recipeCostings)) db.recipeCostings = [];
          if (typeof db.counters.costing !== 'number') db.counters.costing = db.recipeCostings.length + 1;

          const menu = db.menuItems.find((m) => m.id === menuItemId);
          if (!menu) throw new Error('Selected menu item not found.');
          if (!['Main Restaurant', 'Sky Lounge Bar', 'Pool Bar'].includes(menu.salesPoint)) {
            throw new Error('Cost Control only establishes recipes and pricing for Restaurant and Bar POS items.');
          }

          const parsedYield = Math.max(1, Number(yieldPortions || 1));
          const parsedOverhead = Math.max(0, Math.round(Number(overheadAndPrepNgn || 0)));

          const resolvedIngredients: RecipeIngredientLine[] = ingredients.map((ing: any, idx: number) => {
            const ingName = String(ing.ingredientName || '').trim();
            const qty = Number(ing.measurementQty || 0);
            const unit = String(ing.measurementUnit || 'g').trim();
            const unitCost = Math.max(0, Number(ing.unitCostNgn || 0));
            if (!ingName || qty <= 0) {
              throw new Error(`Ingredient line #${idx + 1} requires a name and positive measurement quantity.`);
            }
            const lineCost = Math.round(qty * unitCost * 100) / 100;
            return {
              id: `ing_${Date.now()}_${idx}`,
              inventoryItemId: ing.inventoryItemId ? String(ing.inventoryItemId) : null,
              ingredientName: ingName,
              measurementQty: qty,
              measurementUnit: unit,
              unitCostNgn: unitCost,
              lineCostNgn: lineCost,
            };
          });

          const totalIngredientCostNgn = Math.round(
            resolvedIngredients.reduce((sum, item) => sum + item.lineCostNgn, 0)
          );
          const totalCostPerPortionNgn = Math.round((totalIngredientCostNgn + parsedOverhead) / parsedYield);
          const foodCostPct = Math.round((totalCostPerPortionNgn / proposedPrice) * 1000) / 10;
          const grossMarginNgn = proposedPrice - totalCostPerPortionNgn;
          const nowIso = new Date().toISOString();

          const blankApprovals = () => ({
            auditor: { approved: false, actorStaffId: null, actorName: null, approvedAt: null, note: '' },
            administrator: { approved: false, actorStaffId: null, actorName: null, approvedAt: null, note: '' },
            posSupervisor: { approved: false, actorStaffId: null, actorName: null, approvedAt: null, note: '' },
          });

          const existing = db.recipeCostings.find((c) => c.menuItemId === menu.id);
          if (existing) {
            existing.menuItemName = menu.name;
            existing.department = menu.department;
            existing.salesPoint = menu.salesPoint;
            existing.category = menu.category;
            existing.portionSizeLabel = String(portionSizeLabel).trim();
            existing.yieldPortions = parsedYield;
            existing.ingredients = resolvedIngredients;
            existing.totalIngredientCostNgn = totalIngredientCostNgn;
            existing.overheadAndPrepNgn = parsedOverhead;
            existing.totalCostPerPortionNgn = totalCostPerPortionNgn;
            existing.currentSellingPriceNgn = menu.priceNgn;
            existing.proposedSellingPriceNgn = proposedPrice;
            existing.foodCostPct = foodCostPct;
            existing.grossMarginNgn = grossMarginNgn;
            existing.notes = String(notes || '').trim();
            existing.approvals = blankApprovals();
            existing.status = 'Pending Approvals';
            existing.rejectionReason = '';
            existing.updatedAt = nowIso;
            existing.activatedAt = null;

            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              action: 'Cost Control Sheet Updated',
              department: menu.department,
              actorName: req.staffUser!.name,
              actorRole: req.staffUser!.role,
              details: `${existing.costRef} (${menu.name}) · Portion Cost ₦${totalCostPerPortionNgn.toLocaleString('en-NG')} → Proposed ₦${proposedPrice.toLocaleString('en-NG')} (${foodCostPct}% food cost)`,
              createdAt: nowIso,
            });
            return existing;
          }

          const seq = db.counters.costing++;
          const costRef = `CST-2611-${String(seq).padStart(2, '0')}`;
          const created: PosRecipeCosting = {
            id: `cst_${Date.now()}_${seq}`,
            costRef,
            menuItemId: menu.id,
            menuItemName: menu.name,
            department: menu.department,
            salesPoint: menu.salesPoint,
            category: menu.category,
            portionSizeLabel: String(portionSizeLabel).trim(),
            yieldPortions: parsedYield,
            ingredients: resolvedIngredients,
            totalIngredientCostNgn,
            overheadAndPrepNgn: parsedOverhead,
            totalCostPerPortionNgn,
            currentSellingPriceNgn: menu.priceNgn,
            proposedSellingPriceNgn: proposedPrice,
            foodCostPct,
            grossMarginNgn,
            notes: String(notes || '').trim(),
            approvals: blankApprovals(),
            status: 'Pending Approvals',
            rejectionReason: '',
            createdByStaffId: req.staffUser!.id,
            createdByName: req.staffUser!.name,
            updatedAt: nowIso,
            activatedAt: null,
          };

          db.recipeCostings.unshift(created);
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: 'Cost Control Sheet Submitted',
            department: menu.department,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `${costRef} (${menu.name}) · Portion Cost ₦${totalCostPerPortionNgn.toLocaleString('en-NG')} → Proposed ₦${proposedPrice.toLocaleString('en-NG')} (Awaiting Auditor, Admin & R&B POS Supervisor)`,
            createdAt: nowIso,
          });
          return created;
        });

        res.status(201).json({ costing });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save recipe costing.' });
      }
    }
  );

  router.post(
    '/staff/cost-control/recipes/:id/review',
    requireStaff(['Auditor', 'Administrator', 'Super Administrator', 'Supervisor']),
    async (req: AuthedRequest, res) => {
      const { decision, note, roleSlot } = req.body ?? {};
      if (decision !== 'Approve' && decision !== 'Reject') {
        res.status(400).json({ error: 'Decision must be Approve or Reject.' });
        return;
      }

      try {
        const costing = await withTransaction((db) => {
          if (!Array.isArray(db.recipeCostings)) db.recipeCostings = [];
          const target = db.recipeCostings.find((c) => c.id === req.params.id);
          if (!target) throw new Error('Recipe costing sheet not found.');
          if (target.status === 'Approved & Active') {
            throw new Error(`${target.costRef} has already been approved and activated.`);
          }

          let slot: 'auditor' | 'administrator' | 'posSupervisor';
          const user = req.staffUser!;
          if (user.role === 'Auditor') {
            slot = 'auditor';
          } else if (user.role === 'Supervisor') {
            if (user.supervisorUnit !== 'Restaurant & Bar POS') {
              throw new Error(
                `Only the Restaurant & Bar POS Supervisor can sign off menu pricing (your unit: ${user.supervisorUnit || 'Unassigned'}).`
              );
            }
            slot = 'posSupervisor';
          } else if (user.role === 'Administrator') {
            slot = 'administrator';
          } else {
            // Super Administrator signs Administrator slot by default (or explicit slot if needed)
            slot =
              roleSlot === 'auditor' || roleSlot === 'posSupervisor' || roleSlot === 'administrator'
                ? roleSlot
                : 'administrator';
          }

          const nowIso = new Date().toISOString();
          const cleanNote = String(note || '').trim();
          const slotLabel =
            slot === 'auditor'
              ? 'Auditor'
              : slot === 'posSupervisor'
                ? 'Restaurant & Bar POS Supervisor'
                : 'Administrator';

          if (decision === 'Reject') {
            const rejectText = cleanNote || `Rejected by ${slotLabel} (${user.name})`;
            target.approvals[slot] = {
              approved: false,
              rejected: true,
              actorStaffId: user.id,
              actorName: user.name,
              approvedAt: nowIso,
              note: rejectText,
            };
            target.status = 'Rejected';
            target.rejectionReason = rejectText;
            target.updatedAt = nowIso;

            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              action: 'Costing Proposal Rejected',
              department: target.department,
              actorName: user.name,
              actorRole: user.role,
              details: `${target.costRef} (${target.menuItemName}) rejected by ${slotLabel}: ${rejectText}`,
              createdAt: nowIso,
            });
            return target;
          }

          target.approvals[slot] = {
            approved: true,
            rejected: false,
            actorStaffId: user.id,
            actorName: user.name,
            approvedAt: nowIso,
            note: cleanNote || `Approved by ${slotLabel}`,
          };
          target.updatedAt = nowIso;

          const allApproved =
            target.approvals.auditor.approved &&
            target.approvals.administrator.approved &&
            target.approvals.posSupervisor.approved;

          if (allApproved) {
            target.status = 'Approved & Active';
            target.activatedAt = nowIso;
            target.rejectionReason = '';
            const menu = db.menuItems.find((m) => m.id === target.menuItemId);
            if (menu) {
              menu.priceNgn = target.proposedSellingPriceNgn;
            }
            target.currentSellingPriceNgn = target.proposedSellingPriceNgn;

            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              action: 'Menu Price Activated (3-Party Costing Approved)',
              department: target.department,
              actorName: user.name,
              actorRole: user.role,
              details: `${target.costRef}: "${target.menuItemName}" selling price updated to ₦${target.proposedSellingPriceNgn.toLocaleString('en-NG')} after Auditor, Admin & Restaurant/Bar POS Supervisor sign-off`,
              createdAt: nowIso,
            });
          } else {
            target.status = 'Pending Approvals';
            db.activityLogs.unshift({
              id: `act_${Date.now()}`,
              action: `Costing Sign-Off (${slotLabel})`,
              department: target.department,
              actorName: user.name,
              actorRole: user.role,
              details: `${target.costRef} (${target.menuItemName}) signed off by ${slotLabel}`,
              createdAt: nowIso,
            });
          }

          return target;
        });

        res.json({ costing });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to review recipe costing.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // STAFF DIRECTORY & USER GROUP ACCESS CONTROL
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/users',
    requireStaff(['Super Administrator', 'ICT']),
    async (req: AuthedRequest, res) => {
      const {
        name,
        username,
        email,
        password,
        role,
        department,
        supervisorUnit,
        salesPoint,
        shiftAssignment,
        branchId,
        assignedBranchIds,
        canReviewReports,
        mfaEnabled,
      } = req.body ?? {};
      const validGroups: StaffRole[] = [
        'Super Administrator',
        'Administrator',
        'Managing Director',
        'General Manager',
        'Operations Manager',
        'ICT',
        'Supervisor',
        'Auditor',
        'Cost Control',
        'Receptionist',
        'Waiter',
        'Inventory',
      ];
      if (!name || !username || !password || !validGroups.includes(role)) {
        res.status(400).json({ error: 'Name, username, password, and a valid User Group are required.' });
        return;
      }
      const usernameErr = validateUsername(username);
      if (usernameErr) {
        res.status(400).json({ error: usernameErr });
        return;
      }
      const normalizedEmail = email ? String(email).trim().toLowerCase() : '';
      if (normalizedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
        res.status(400).json({ error: 'Please enter a valid optional contact email address or leave it blank.' });
        return;
      }
      const pwdErr = validatePasswordPolicy(String(password));
      if (pwdErr) {
        res.status(400).json({ error: pwdErr });
        return;
      }
      if (role === 'Supervisor' && !VALID_SUPERVISOR_UNITS.includes(supervisorUnit)) {
        res.status(400).json({ error: 'Every Supervisor must be assigned to a specific operational unit.' });
        return;
      }
      if (
        ['Super Administrator', 'Managing Director', 'General Manager'].includes(role) &&
        req.staffUser!.role !== 'Super Administrator'
      ) {
        res.status(403).json({
          error: 'Only the Super Administrator can create or modify Super Administrator, Managing Director, or General Manager accounts.',
        });
        return;
      }

      try {
        const created = await withTransaction((db) => {
          const normalizedUsername = normalizeUsername(username);
          if (db.staff.some((s) => (s.username || '').toLowerCase() === normalizedUsername)) {
            throw new Error(`Username "${normalizedUsername}" is already taken.`);
          }
          if (
            normalizedEmail &&
            db.staff.some((s) => s.email && s.email.toLowerCase() === normalizedEmail)
          ) {
            throw new Error(`Contact email ${normalizedEmail} is already assigned to another staff account.`);
          }
          const prefixMap: Record<StaffRole, string> = {
            'Super Administrator': 'SA',
            Administrator: 'AD',
            'Managing Director': 'MD',
            'General Manager': 'GM',
            'Operations Manager': 'OM',
            ICT: 'IT',
            Supervisor: 'SV',
            Auditor: 'AU',
            'Cost Control': 'CC',
            Receptionist: 'RC',
            Waiter: 'WT',
            Inventory: 'IN',
          };
          const countInGroup = db.staff.filter((s) => s.role === role).length + 1;
          const staffCode = `GLM-${prefixMap[role as StaffRole]}-${String(countInGroup).padStart(2, '0')}`;
          const actorBranch = req.staffUser!.branchId || 'br_vi';
          const targetBranchId =
            req.staffUser!.role === 'ICT'
              ? actorBranch
              : branchId && db.branches.some((b) => b.id === branchId)
                ? String(branchId)
                : actorBranch;
          if (req.staffUser!.role === 'ICT' && branchId && String(branchId) !== actorBranch) {
            throw new Error('ICT can only create login accounts for their assigned branch.');
          }
          const enableMfa =
            typeof mfaEnabled === 'boolean' ? mfaEnabled : isPrivilegedRole(role as StaffRole);

          const resolvedDepartment = (department ||
            (role === 'Cost Control' || role === 'Managing Director'
              ? 'Finance'
              : role === 'General Manager'
                ? 'Accommodation'
                : role === 'Waiter'
                  ? 'Restaurant'
                  : 'Front Desk')) as DepartmentName;
          const resolvedSalesPoint: SalesPointName | undefined = salesPoint
            ? (salesPoint as SalesPointName)
            : role === 'Receptionist' && resolvedDepartment === 'Laundry'
              ? 'Laundry Desk'
              : role === 'Receptionist'
                ? 'Front Desk'
                : role === 'Waiter' && resolvedDepartment === 'Bar'
                  ? 'Sky Lounge Bar'
                  : role === 'Waiter'
                    ? 'Main Restaurant'
                    : undefined;
          const resolvedAssignedUnit: OperationalUnitName | undefined =
            resolvedSalesPoint === 'Pool Bar'
              ? 'Pool Bar'
              : resolvedSalesPoint === 'Sky Lounge Bar' || resolvedDepartment === 'Bar'
                ? 'Bar'
                : resolvedSalesPoint === 'Main Restaurant' || resolvedDepartment === 'Restaurant'
                  ? 'Main Restaurant'
                  : resolvedSalesPoint === 'Laundry Desk' || resolvedDepartment === 'Laundry'
                    ? 'Laundry Desk'
                    : resolvedDepartment === 'Housekeeping'
                      ? 'Housekeeping'
                      : resolvedDepartment === 'Inventory'
                        ? 'Inventory & Store'
                        : resolvedDepartment === 'Maintenance'
                          ? 'Maintenance & Utilities'
                          : resolvedDepartment === 'Finance'
                            ? 'Finance & Accounts'
                            : 'Front Desk';

          const newRecord = {
            id: `stf_${Date.now()}`,
            staffCode,
            username: normalizedUsername,
            name: sanitizePlainText(name, 100),
            email: normalizedEmail,
            role: role as StaffRole,
            department: resolvedDepartment,
            ...(role === 'Supervisor' ? { supervisorUnit: supervisorUnit as SupervisorUnit } : {}),
            assignedUnit: resolvedAssignedUnit,
            salesPoint: resolvedSalesPoint,
            shiftAssignment: sanitizePlainText(shiftAssignment || SHIFT_WINDOW_LABEL, 80),
            branchId: targetBranchId,
            ...(role === 'Managing Director' || role === 'General Manager'
              ? {
                  assignedBranchIds:
                    Array.isArray(assignedBranchIds) && assignedBranchIds.length > 0
                      ? assignedBranchIds.map(String)
                      : db.branches.map((b) => b.id),
                  canReviewReports: canReviewReports !== false,
                }
              : {}),
            mfaEnabled: enableMfa,
            ...(enableMfa ? { mfaSecretEncrypted: encryptSensitive(generateMfaSecretHex()) } : {}),
            active: true,
            passwordHash: hashPassword(String(password)),
            passwordUpdatedAt: new Date().toISOString(),
            mustChangePassword: true,
            onboardingEmailStatus: normalizedEmail ? ('Queued' as const) : ('Skipped' as const),
          };
          db.staff.push(newRecord);

          const emailJob = normalizedEmail
            ? enqueueStaffWelcomeEmail(db, {
                staffId: newRecord.id,
                staffCode: newRecord.staffCode,
                username: newRecord.username,
                name: newRecord.name,
                email: newRecord.email,
                role: newRecord.role,
                branchId: targetBranchId,
                appOrigin: resolveSafeAppOrigin(`${req.protocol}://${req.get('host')}`),
              })
            : null;

          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            branchId: targetBranchId,
            action: 'Staff User Provisioned',
            department: 'Finance',
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `Added ${newRecord.name} (${newRecord.staffCode}, username: ${newRecord.username}) to User Group "${newRecord.role}"${
              newRecord.supervisorUnit ? ` [${newRecord.supervisorUnit}]` : ''
            }.${emailJob ? ' Welcome email queued.' : ''}`,
            createdAt: new Date().toISOString(),
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: targetBranchId,
            action: 'Staff Account Provisioned',
            resourceType: 'StaffUser',
            resourceId: newRecord.staffCode,
            summary: `Created ${newRecord.name} (username: ${newRecord.username}) with role ${newRecord.role}, branch ${targetBranchId}, MFA=${enableMfa}.${
              emailJob ? ` Onboarding email job ${emailJob.id} queued.` : ''
            }`,
            ipAddress: req.ip,
          });
          return { user: sanitizeStaffUser(newRecord), emailJobId: emailJob?.id || null };
        });

        // Fire-and-forget async email dispatch after DB commit so HTTP 201 returns immediately
        if (created.emailJobId) {
          scheduleOutboxDispatch(created.emailJobId);
        }

        res.status(201).json({
          user: created.user,
          onboardingEmail: created.emailJobId
            ? { status: 'Queued', jobId: created.emailJobId }
            : { status: 'Skipped', jobId: null },
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create staff account.' });
      }
    }
  );

  // Admin endpoint to resend a fresh onboarding / password-reset email asynchronously
  router.post(
    '/staff/users/:id/resend-welcome-email',
    requireStaff(['Super Administrator', 'ICT']),
    async (req: AuthedRequest, res) => {
      try {
        const result = await withTransaction((db) => {
          const target = db.staff.find((s) => s.id === req.params.id);
          if (!target) throw new Error('Staff account not found.');
          if (
            req.staffUser!.role === 'ICT' &&
            (target.branchId || 'br_vi') !== (req.staffUser!.branchId || 'br_vi')
          ) {
            throw new Error('ICT can only manage accounts in their assigned branch.');
          }
          if (!target.active) throw new Error('Cannot send onboarding email to an inactive account.');
          if (!target.email) throw new Error('This staff account does not have a contact email configured.');

          const requestOrigin = `${req.protocol}://${req.get('host')}`;
          const emailJob = enqueueStaffWelcomeEmail(db, {
            staffId: target.id,
            staffCode: target.staffCode,
            username: target.username,
            name: target.name,
            email: target.email,
            role: target.role,
            branchId: target.branchId || 'br_vi',
            appOrigin: resolveSafeAppOrigin(requestOrigin),
          });
          target.onboardingEmailStatus = 'Queued';

          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: target.branchId || 'br_vi',
            action: 'Onboarding Email Re-Queued',
            resourceType: 'StaffUser',
            resourceId: target.staffCode,
            summary: `Re-queued welcome & password-reset email for ${target.username || target.staffCode} (job ${emailJob.id}).`,
            ipAddress: req.ip,
          });
          return { emailJobId: emailJob.id };
        });

        scheduleOutboxDispatch(result.emailJobId);
        res.status(202).json({ status: 'Queued', jobId: result.emailJobId });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to queue welcome email.',
        });
      }
    }
  );

  router.patch(
    '/staff/users/:id',
    requireStaff(['Super Administrator', 'ICT']),
    async (req: AuthedRequest, res) => {
      const {
        username,
        email,
        role,
        department,
        supervisorUnit,
        salesPoint,
        assignedUnit,
        shiftAssignment,
        active,
        branchId,
        assignedBranchIds,
        canReviewReports,
        mfaEnabled,
      } = req.body ?? {};
      const validGroups: StaffRole[] = [
        'Super Administrator',
        'Administrator',
        'Managing Director',
        'General Manager',
        'Operations Manager',
        'ICT',
        'Supervisor',
        'Auditor',
        'Cost Control',
        'Receptionist',
        'Waiter',
        'Inventory',
      ];
      try {
        const updated = await withTransaction((db) => {
          const target = db.staff.find((s) => s.id === req.params.id);
          if (!target) throw new Error('Staff account not found.');
          if (
            (['Super Administrator', 'Managing Director', 'General Manager'].includes(target.role) ||
              ['Super Administrator', 'Managing Director', 'General Manager'].includes(role)) &&
            req.staffUser!.role !== 'Super Administrator'
          ) {
            throw new Error(
              'Only the Super Administrator can modify Super Administrator, Managing Director, or General Manager accounts.'
            );
          }
          if (
            req.staffUser!.role === 'ICT' &&
            (target.branchId || 'br_vi') !== (req.staffUser!.branchId || 'br_vi')
          ) {
            throw new Error('ICT can only modify accounts belonging to their assigned branch.');
          }
          if (target.id === req.staffUser!.id && active === false) {
            throw new Error('You cannot deactivate your own active session account.');
          }

          if (username !== undefined) {
            const usernameErr = validateUsername(username);
            if (usernameErr) throw new Error(usernameErr);
            const normalizedUsername = normalizeUsername(username);
            if (
              db.staff.some(
                (s) => s.id !== target.id && (s.username || '').toLowerCase() === normalizedUsername
              )
            ) {
              throw new Error(`Username "${normalizedUsername}" is already taken.`);
            }
            target.username = normalizedUsername;
          }
          if (email !== undefined) {
            const normalizedEmail = String(email ?? '').trim().toLowerCase();
            if (normalizedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
              throw new Error('Please enter a valid contact email address or leave it blank.');
            }
            if (
              normalizedEmail &&
              db.staff.some(
                (s) => s.id !== target.id && s.email && s.email.toLowerCase() === normalizedEmail
              )
            ) {
              throw new Error(`Contact email ${normalizedEmail} is already assigned to another staff account.`);
            }
            target.email = normalizedEmail;
          }

          if (role !== undefined) {
            if (!validGroups.includes(role)) throw new Error('Invalid User Group.');
            target.role = role;
          }
          if (department !== undefined) target.department = department as DepartmentName;
          if (salesPoint !== undefined) target.salesPoint = salesPoint ? (salesPoint as SalesPointName) : undefined;
          if (assignedUnit !== undefined && VALID_OPERATIONAL_UNITS.includes(assignedUnit)) {
            applyStaffUnitAssignment(target, assignedUnit as OperationalUnitName, shiftAssignment);
          } else if (department !== undefined && (target.role === 'Waiter' || target.role === 'Receptionist')) {
            if (target.role === 'Receptionist' && target.department === 'Laundry') {
              applyStaffUnitAssignment(target, 'Laundry Desk');
            } else if (target.role === 'Receptionist') {
              applyStaffUnitAssignment(target, 'Front Desk');
            } else if (target.role === 'Waiter' && target.department === 'Bar') {
              applyStaffUnitAssignment(
                target,
                target.salesPoint === 'Pool Bar' ? 'Pool Bar' : 'Bar'
              );
            } else if (target.role === 'Waiter') {
              applyStaffUnitAssignment(target, 'Main Restaurant');
            }
          }
          if (supervisorUnit !== undefined) {
            if (supervisorUnit && !VALID_SUPERVISOR_UNITS.includes(supervisorUnit)) {
              throw new Error('Invalid Supervisor Unit.');
            }
            target.supervisorUnit = supervisorUnit || undefined;
          }
          if (target.role === 'Supervisor' && !target.supervisorUnit) {
            target.supervisorUnit = 'Front Desk & Rooms';
          }
          if (target.role !== 'Supervisor') {
            target.supervisorUnit = undefined;
          }
          if (branchId && db.branches.some((b) => b.id === branchId)) {
            if (
              req.staffUser!.role === 'ICT' &&
              String(branchId) !== (req.staffUser!.branchId || 'br_vi')
            ) {
              throw new Error('ICT cannot reassign staff accounts to another branch.');
            }
            target.branchId = String(branchId);
          }
          if (Array.isArray(assignedBranchIds)) {
            if (req.staffUser!.role === 'ICT') {
              target.assignedBranchIds = [req.staffUser!.branchId || 'br_vi'];
            } else {
              target.assignedBranchIds = assignedBranchIds.map(String);
            }
          }
          if (typeof canReviewReports === 'boolean') {
            target.canReviewReports = canReviewReports;
          }
          if (typeof mfaEnabled === 'boolean') {
            target.mfaEnabled = mfaEnabled;
            if (mfaEnabled && !target.mfaSecretEncrypted) {
              target.mfaSecretEncrypted = encryptSensitive(generateMfaSecretHex());
            }
          }
          if (shiftAssignment !== undefined) target.shiftAssignment = sanitizePlainText(shiftAssignment, 80);
          if (active !== undefined) target.active = Boolean(active);

          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            branchId: target.branchId || 'br_vi',
            action: 'Staff User Group Updated',
            department: 'Finance',
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `Updated ${target.name} (${target.staffCode}, username: ${target.username}): Group=${target.role}${
              target.supervisorUnit ? ` [${target.supervisorUnit}]` : ''
            }, Branch=${target.branchId}, Active=${target.active}`,
            createdAt: new Date().toISOString(),
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: target.branchId || 'br_vi',
            action: 'Staff Account Permissions Updated',
            resourceType: 'StaffUser',
            resourceId: target.staffCode,
            summary: `Updated ${target.name}: Role=${target.role}, Branch=${target.branchId}, Active=${target.active}, MFA=${target.mfaEnabled}.`,
            ipAddress: req.ip,
          });
          return sanitizeStaffUser(target);
        });
        res.json({ user: updated });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update staff account.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // DIGITAL SHIFT HANDOVER (OUTGOING REPORT & MANDATORY INCOMING ACKNOWLEDGMENT)
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/shift-handovers',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Waiter', 'Receptionist', 'Inventory']),
    async (req: AuthedRequest, res) => {
      const {
        moduleScope,
        unit,
        incomingStaffId,
        summaryReport,
        cashFloatNgn,
        stockAndEquipmentStatus,
        pendingTasks,
      } = req.body ?? {};

      const resolvedScope: HandoverModuleScope =
        moduleScope === 'Inventory' ? 'Inventory' : 'POS';
      const validUnits =
        resolvedScope === 'Inventory' ? HANDOVER_INVENTORY_UNITS : HANDOVER_POS_UNITS;

      if (!validUnits.includes(unit)) {
        res.status(400).json({
          error: `Select a valid operational unit for ${resolvedScope} handover (${validUnits.join(', ')}).`,
        });
        return;
      }

      const cleanSummary = String(summaryReport || '').trim();
      if (cleanSummary.length < 8) {
        res.status(400).json({
          error: 'Enter a clear outgoing shift summary report (at least 8 characters).',
        });
        return;
      }

      try {
        const handover = await withTransaction((db) => {
          const viewer = req.staffUser!;
          if (viewer.role === 'Supervisor') {
            const supScope = getSupervisorScope(viewer.supervisorUnit);
            if (!supScope.operationalUnits.includes(unit)) {
              throw new Error(
                `Supervisor (${supScope.unit}) can only submit handovers for ${supScope.operationalUnits.join(' / ')}.`
              );
            }
          }
          if (viewer.role === 'Receptionist') {
            if (!isLaundryReceptionist(viewer) || resolvedScope !== 'POS' || unit !== 'Laundry Desk') {
              throw new Error('Only Laundry Receptionists may submit Laundry Desk shift handovers.');
            }
          }
          if (viewer.role === 'Waiter') {
            const allowedWaiterUnits = getWaiterAllowedUnits(viewer);
            if (resolvedScope !== 'POS' || !allowedWaiterUnits.includes(unit)) {
              throw new Error(
                `Your waiter account may only submit shift handovers for ${allowedWaiterUnits.join(' / ')}.`
              );
            }
          }
          if (viewer.role === 'Inventory' && resolvedScope !== 'Inventory') {
            throw new Error('Inventory staff may only submit Inventory & Store shift handovers.');
          }

          let targetIncomingId: string | null = null;
          let targetIncomingName: string | null = null;
          if (incomingStaffId && String(incomingStaffId).trim()) {
            const incomingMember = db.staff.find(
              (s) => s.id === String(incomingStaffId).trim() && s.active
            );
            if (!incomingMember) {
              throw new Error('Selected incoming staff member was not found or is inactive.');
            }
            if (incomingMember.id === viewer.id) {
              throw new Error('Incoming staff member must be different from the outgoing submitter.');
            }
            targetIncomingId = incomingMember.id;
            targetIncomingName = incomingMember.name;
          }

          if (!Array.isArray(db.shiftHandovers)) db.shiftHandovers = [];
          if (typeof db.counters.handover !== 'number') {
            db.counters.handover = db.shiftHandovers.length + 1;
          }

          const seq = db.counters.handover++;
          const handoverRef = `HOV-2611-${String(seq).padStart(2, '0')}`;
          const nowIso = new Date().toISOString();
          const department = getDepartmentForHandoverUnit(unit);
          const cleanFloat = Math.max(0, Math.round(Number(cashFloatNgn || 0)));

          const created: ShiftHandover = {
            id: `hov_${Date.now()}_${seq}`,
            handoverRef,
            shiftDate: getLagosShiftDate(),
            shiftPeriod: SHIFT_WINDOW_LABEL,
            moduleScope: resolvedScope,
            department,
            unit,
            outgoingStaffId: viewer.id,
            outgoingStaffName: viewer.name,
            outgoingStaffRole: viewer.role,
            incomingStaffId: targetIncomingId,
            incomingStaffName: targetIncomingName,
            summaryReport: cleanSummary,
            cashFloatNgn: cleanFloat,
            stockAndEquipmentStatus: String(stockAndEquipmentStatus || '').trim(),
            pendingTasks: String(pendingTasks || '').trim(),
            status: 'Pending Acknowledgment',
            acknowledgedByStaffId: null,
            acknowledgedByName: null,
            acknowledgmentNote: '',
            discrepancyFlagged: false,
            submittedAt: nowIso,
            acknowledgedAt: null,
          };

          db.shiftHandovers.unshift(created);
          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: 'Digital Shift Handover Submitted',
            department,
            actorName: viewer.name,
            actorRole: viewer.role,
            details: `${handoverRef} (${resolvedScope} · ${unit}) handed over to ${
              targetIncomingName || 'Next Incoming Shift Staff'
            } with ₦${cleanFloat.toLocaleString('en-NG')} float`,
            createdAt: nowIso,
          });

          return created;
        });

        res.status(201).json({ handover });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to submit shift handover.',
        });
      }
    }
  );

  router.post(
    '/staff/shift-handovers/:id/acknowledge',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Waiter', 'Receptionist', 'Inventory']),
    async (req: AuthedRequest, res) => {
      const { acknowledgmentNote, discrepancyFlagged } = req.body ?? {};
      const flagged = Boolean(discrepancyFlagged);
      const cleanNote = String(acknowledgmentNote || '').trim();

      if (flagged && cleanNote.length < 4) {
        res.status(400).json({
          error: 'Describe the discrepancy in the acknowledgment note before flagging for audit.',
        });
        return;
      }

      try {
        const handover = await withTransaction((db) => {
          if (!Array.isArray(db.shiftHandovers)) db.shiftHandovers = [];
          const target = db.shiftHandovers.find((h) => h.id === req.params.id);
          if (!target) throw new Error('Shift handover record not found.');
          if (target.status === 'Acknowledged') {
            throw new Error(`Shift handover ${target.handoverRef} has already been acknowledged.`);
          }

          const viewer = req.staffUser!;
          if (viewer.role === 'Receptionist' && (!isLaundryReceptionist(viewer) || target.unit !== 'Laundry Desk')) {
            throw new Error('Only Laundry Receptionists may acknowledge Laundry Desk handovers.');
          }
          if (viewer.role === 'Waiter' && !getWaiterAllowedUnits(viewer).includes(target.unit)) {
            throw new Error(`You are not authorized to acknowledge ${target.unit} shift handovers.`);
          }
          if (target.outgoingStaffId === viewer.id) {
            throw new Error('Outgoing staff cannot acknowledge their own submitted shift handover.');
          }
          if (
            target.incomingStaffId &&
            target.incomingStaffId !== viewer.id &&
            viewer.role !== 'Super Administrator' &&
            viewer.role !== 'Administrator'
          ) {
            throw new Error(
              `This handover is designated for ${target.incomingStaffName || 'the assigned incoming staff member'}.`
            );
          }

          const nowIso = new Date().toISOString();
          target.status = 'Acknowledged';
          target.acknowledgedByStaffId = viewer.id;
          target.acknowledgedByName = viewer.name;
          target.acknowledgmentNote = cleanNote || 'Handover float, keys, and shift status verified.';
          target.discrepancyFlagged = flagged;
          target.acknowledgedAt = nowIso;

          if (flagged) {
            const auditSeq = db.counters.audit++;
            db.auditFindings.unshift({
              id: `aud_${Date.now()}_${auditSeq}`,
              auditRef: `AUD-2611-${String(auditSeq).padStart(2, '0')}`,
              shiftDate: target.shiftDate,
              category: 'Shift Variance',
              severity: 'Medium',
              targetRef: target.handoverRef,
              department: target.department,
              title: `Handover Discrepancy Flagged (${target.unit})`,
              notes: `${viewer.name} flagged discrepancy acknowledging ${target.handoverRef} from ${target.outgoingStaffName}: ${target.acknowledgmentNote}`,
              status: 'Open',
              auditorStaffId: viewer.id,
              auditorName: viewer.name,
              resolvedByName: null,
              createdAt: nowIso,
              resolvedAt: null,
            });
          }

          db.activityLogs.unshift({
            id: `act_${Date.now()}`,
            action: flagged
              ? 'Shift Handover Acknowledged (Discrepancy Flagged)'
              : 'Shift Handover Acknowledged',
            department: target.department,
            actorName: viewer.name,
            actorRole: viewer.role,
            details: `${target.handoverRef} (${target.moduleScope} · ${target.unit}) receipt acknowledged by ${viewer.name}${
              flagged ? ` — Discrepancy: ${target.acknowledgmentNote}` : ''
            }`,
            createdAt: nowIso,
          });

          return target;
        });

        res.json({ handover });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to acknowledge shift handover.',
        });
      }
    }
  );

  registerExtendedRoutes(router, requireStaff);
  registerDataProtectionRoutes(router, requireStaff);

  return router;
}
