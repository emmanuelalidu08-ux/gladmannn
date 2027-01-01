import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  BackupSnapshotRecord,
  Folio,
  GoodsReceivedNote,
  GoodsReceivedNoteLine,
  ManagementStateSnapshot,
  PublicHotelCatalog,
  RfidAccessLog,
  StaffNotification,
  StaffUser,
} from '../src/types/hotel.ts';
import {
  getSupervisorScope,
  getWaiterAllowedSalesPoints,
  getWaiterAllowedUnits,
  getWaiterDepartment,
  isLaundryReceptionist,
  isStaffInSupervisorScope,
} from '../src/lib/supervisorScope.ts';
import {
  decryptSensitive,
  deriveUsernameFromEmail,
  encryptSensitive,
  generateMfaSecretHex,
  isPrivilegedRole,
  maskSensitive,
  normalizeUsername,
  sanitizeStaffUser,
} from './auth.ts';
import { createSeedDatabase, type HotelDatabase } from './seed.ts';
import { buildScheduledCheckOutIso } from './seedExtensions.ts';
import { getLagosShiftDateFromIso, HOTEL_CURRENCY, HOTEL_TIMEZONE, SHIFT_WINDOW_LABEL } from './time.ts';
import {
  ALLOWED_MERGE_COLLECTIONS,
  buildAttachmentBackupEnvelope,
  buildFullDatabaseBackupEnvelope,
  deleteStagingSnapshotFile,
  ensureDataProtectionState,
  loadStagedDatabase,
  pushDataHealthAlert,
  recordImmutableAudit,
  replicateBackupToOffsite,
  stageBackupForReview,
} from './dataProtection.ts';

const DATA_DIR = process.env.GLADMANN_DATA_DIR
  ? path.resolve(process.env.GLADMANN_DATA_DIR)
  : path.resolve(process.cwd(), 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const DB_FILE = path.join(DATA_DIR, 'gladmann-db.json');

let memoryDb: HotelDatabase | null = null;
let writeQueue: Promise<void> = Promise.resolve();

export function generateNextGrnNumber(db: HotelDatabase): string {
  if (!db.counters) (db as any).counters = {};
  let maxSeq = Number(db.counters.grn || 1) - 1;
  for (const grn of db.goodsReceivedNotes || []) {
    const m = /^GRN-2611-(\d+)$/i.exec(grn.grnNumber || '');
    if (m) maxSeq = Math.max(maxSeq, Number(m[1]));
  }
  for (const mv of db.inventoryMovements || []) {
    const m = /^GRN-2611-(\d+)$/i.exec(mv.reference || '');
    if (m) maxSeq = Math.max(maxSeq, Number(m[1]));
  }
  const nextSeq = maxSeq + 1;
  db.counters.grn = nextSeq + 1;
  return `GRN-2611-${String(nextSeq).padStart(2, '0')}`;
}

export function recordSecurityAudit(
  db: HotelDatabase,
  params: {
    actorStaffId: string;
    actorName: string;
    actorRole: string;
    branchId: string;
    action: string;
    resourceType: string;
    resourceId: string;
    summary: string;
    ipAddress?: string;
  }
): void {
  if (!Array.isArray(db.securityAuditTrails)) db.securityAuditTrails = [];
  if (!db.counters) (db as any).counters = {};
  if (typeof db.counters.secAudit !== 'number') {
    db.counters.secAudit = db.securityAuditTrails.length + 1;
  }
  const seq = db.counters.secAudit++;
  db.securityAuditTrails.unshift({
    id: `saud_${Date.now()}_${seq}`,
    auditRef: `SEC-2611-${String(seq).padStart(3, '0')}`,
    actorStaffId: params.actorStaffId,
    actorName: params.actorName,
    actorRole: params.actorRole,
    branchId: params.branchId || 'br_vi',
    action: params.action,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    summary: params.summary,
    ipAddress: params.ipAddress || '127.0.0.1',
    createdAt: new Date().toISOString(),
  });
  if (db.securityAuditTrails.length > 1000) {
    db.securityAuditTrails = db.securityAuditTrails.slice(0, 1000);
  }
}

function ensureStaffUsernames(staff: HotelDatabase['staff']): boolean {
  let changed = false;
  const taken = new Set<string>();
  for (const s of staff) {
    if (s.username) {
      const normalized = normalizeUsername(s.username);
      if (normalized && !normalized.includes('@') && !taken.has(normalized)) {
        if (s.username !== normalized) {
          s.username = normalized;
          changed = true;
        }
        taken.add(normalized);
        continue;
      }
      // Clear invalid or colliding username so we re-derive a unique one
      s.username = undefined;
      changed = true;
    }
  }
  for (const s of staff) {
    if (s.username && taken.has(s.username)) continue;
    const base = deriveUsernameFromEmail(s.email, s.staffCode);
    let candidate = base;
    let suffix = 2;
    while (taken.has(candidate)) {
      candidate = `${base.slice(0, 36)}${suffix}`;
      suffix += 1;
    }
    s.username = candidate;
    taken.add(candidate);
    changed = true;
  }
  return changed;
}

function loadDb(): HotelDatabase {
  if (memoryDb) return memoryDb;
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (fs.existsSync(DB_FILE)) {
    try {
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      const parsed = JSON.parse(raw) as HotelDatabase;
      if (parsed && Array.isArray(parsed.rooms) && Array.isArray(parsed.staff)) {
        let mutated = false;
        const fresh = createSeedDatabase();

        const validRoles = new Set([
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
        ]);
        const hasAuditor = parsed.staff.some((s) => s.role === 'Auditor');
        const hasCostControl = parsed.staff.some((s) => s.role === 'Cost Control');
        const hasMd = parsed.staff.some((s) => s.role === 'Managing Director');
        const hasGm = parsed.staff.some((s) => s.role === 'General Manager');
        const hasIct = parsed.staff.some((s) => s.role === 'ICT');
        const hasOpsManager = parsed.staff.some((s) => s.role === 'Operations Manager');
        const hasMaintenanceSup = parsed.staff.some(
          (s) => s.role === 'Supervisor' && s.supervisorUnit === 'Maintenance & Utilities'
        );
        const hasLaundryReceptionist = parsed.staff.some((s) => isLaundryReceptionist(s));
        const needsStaffMigration =
          parsed.staff.some((s) => !validRoles.has(s.role) || !s.staffCode) ||
          parsed.staff.some((s) => s.role === 'Supervisor' && !s.supervisorUnit) ||
          !hasAuditor ||
          !hasCostControl ||
          !hasMd ||
          !hasGm ||
          !hasIct ||
          !hasOpsManager ||
          !hasMaintenanceSup ||
          !hasLaundryReceptionist;
        if (needsStaffMigration) {
          for (const freshMember of fresh.staff) {
            const existing = parsed.staff.find(
              (s) => s.id === freshMember.id || s.email === freshMember.email
            );
            if (!existing) {
              parsed.staff.push(freshMember);
            } else {
              if (!validRoles.has(existing.role) || !existing.staffCode) {
                Object.assign(existing, freshMember);
              } else if (existing.role === 'Supervisor' && !existing.supervisorUnit) {
                existing.supervisorUnit = freshMember.supervisorUnit || 'Housekeeping';
              }
            }
          }
          for (const s of parsed.staff) {
            if (s.role === 'Supervisor' && !s.supervisorUnit) {
              if (s.department === 'Front Desk' || s.department === 'Accommodation') {
                s.supervisorUnit = 'Front Desk & Rooms';
              } else if (s.department === 'Restaurant' || s.department === 'Bar') {
                s.supervisorUnit = 'Restaurant & Bar POS';
              } else if (s.department === 'Laundry') s.supervisorUnit = 'Laundry Desk';
              else if (s.department === 'Inventory') s.supervisorUnit = 'Inventory & Store';
              else if (s.department === 'Maintenance') s.supervisorUnit = 'Maintenance & Utilities';
              else if (s.department === 'Finance') s.supervisorUnit = 'Finance & Accounts';
              else s.supervisorUnit = 'Housekeeping';
            }
          }
          mutated = true;
        }

        // Security, MFA, branch & IP/LAN network restriction defaults for staff
        for (const s of parsed.staff) {
          if (!s.branchId) {
            s.branchId = 'br_vi';
            mutated = true;
          }
          if ((s.role === 'Managing Director' || s.role === 'General Manager') && !s.assignedBranchIds) {
            s.assignedBranchIds = ['br_vi', 'br_abj'];
            s.canReviewReports = true;
            mutated = true;
          }
          if (s.mfaEnabled === undefined) {
            s.mfaEnabled = isPrivilegedRole(s.role);
            mutated = true;
          }
          if (s.mfaEnabled && !s.mfaSecretEncrypted) {
            s.mfaSecretEncrypted = encryptSensitive(generateMfaSecretHex());
            mutated = true;
          }
          if (!s.networkRestrictionMode) {
            s.networkRestrictionMode = 'Unrestricted';
            s.allowedStaticIps = Array.isArray(s.allowedStaticIps) ? s.allowedStaticIps : [];
            s.allowedLanCidrs = Array.isArray(s.allowedLanCidrs) ? s.allowedLanCidrs : [];
            mutated = true;
          }
        }
        if (ensureStaffUsernames(parsed.staff)) {
          mutated = true;
        }

        if (!Array.isArray(parsed.branches) || parsed.branches.length === 0) {
          parsed.branches = fresh.branches;
          for (const r of fresh.rooms) {
            if (!parsed.rooms.some((x) => x.id === r.id)) parsed.rooms.push(r);
          }
          for (const r of fresh.reservations) {
            if (!parsed.reservations.some((x) => x.id === r.id)) parsed.reservations.push(r);
          }
          for (const f of fresh.folios) {
            if (!parsed.folios.some((x) => x.id === f.id)) parsed.folios.push(f);
          }
          for (const fe of fresh.folioEntries) {
            if (!parsed.folioEntries.some((x) => x.id === fe.id)) parsed.folioEntries.push(fe);
          }
          for (const rc of fresh.rfidCards) {
            if (!parsed.rfidCards.some((x) => x.id === rc.id)) parsed.rfidCards.push(rc);
          }
          for (const iv of fresh.inventoryItems) {
            if (!parsed.inventoryItems.some((x) => x.id === iv.id)) parsed.inventoryItems.push(iv);
          }
          for (const pt of fresh.posTerminals) {
            if (!parsed.posTerminals.some((x) => x.id === pt.id)) parsed.posTerminals.push(pt);
          }
          for (const po of fresh.posOrders) {
            if (!parsed.posOrders.some((x) => x.id === po.id)) parsed.posOrders.push(po);
          }
          for (const tx of fresh.ledgerTransactions) {
            if (!parsed.ledgerTransactions.some((x) => x.id === tx.id)) {
              parsed.ledgerTransactions.push(tx);
            }
          }
          for (const sh of fresh.shiftReports) {
            if (!parsed.shiftReports.some((x) => x.id === sh.id)) parsed.shiftReports.push(sh);
          }
          mutated = true;
        }

        if (!Array.isArray(parsed.corporateAccounts)) {
          parsed.corporateAccounts = fresh.corporateAccounts;
          parsed.corporatePayments = fresh.corporatePayments;
          mutated = true;
        }
        if (!Array.isArray(parsed.corporatePayments)) {
          parsed.corporatePayments = fresh.corporatePayments;
          mutated = true;
        }
        if (!Array.isArray(parsed.halls)) {
          parsed.halls = fresh.halls;
          mutated = true;
        }
        if (!Array.isArray(parsed.eventBookings)) {
          parsed.eventBookings = fresh.eventBookings;
          mutated = true;
        }
        if (!Array.isArray(parsed.damagedStockReports)) {
          parsed.damagedStockReports = fresh.damagedStockReports;
          mutated = true;
        }
        if (!Array.isArray(parsed.marketLists)) {
          parsed.marketLists = fresh.marketLists;
          mutated = true;
        }
        if (!Array.isArray(parsed.purchaseRequests)) {
          parsed.purchaseRequests = fresh.purchaseRequests;
          mutated = true;
        }
        if (!Array.isArray(parsed.utilityLogs)) {
          parsed.utilityLogs = fresh.utilityLogs;
          mutated = true;
        }
        if (!Array.isArray(parsed.maintenanceRepairs)) {
          parsed.maintenanceRepairs = fresh.maintenanceRepairs;
          mutated = true;
        }
        if (!Array.isArray(parsed.maintenancePurchaseRequests)) {
          parsed.maintenancePurchaseRequests = fresh.maintenancePurchaseRequests;
          mutated = true;
        }
        if (!Array.isArray(parsed.generators)) {
          parsed.generators = fresh.generators;
          mutated = true;
        }
        if (!Array.isArray(parsed.fuelLedger)) {
          parsed.fuelLedger = fresh.fuelLedger;
          mutated = true;
        }
        if (typeof parsed.centralFuelTankLiters !== 'number') {
          parsed.centralFuelTankLiters = fresh.centralFuelTankLiters ?? 1900;
          mutated = true;
        }
        if (!Array.isArray(parsed.maintenanceStoreItems)) {
          parsed.maintenanceStoreItems = fresh.maintenanceStoreItems;
          mutated = true;
        }
        if (!Array.isArray(parsed.maintenanceStoreMovements)) {
          parsed.maintenanceStoreMovements = fresh.maintenanceStoreMovements;
          mutated = true;
        }
        if (!Array.isArray(parsed.housekeepingInventoryItems)) {
          parsed.housekeepingInventoryItems = fresh.housekeepingInventoryItems;
          mutated = true;
        }
        if (!Array.isArray(parsed.housekeepingWriteOffs)) {
          parsed.housekeepingWriteOffs = fresh.housekeepingWriteOffs;
          mutated = true;
        }
        for (const br of parsed.branches || []) {
          if (Array.isArray(br.enabledDepartments) && !br.enabledDepartments.includes('Maintenance')) {
            br.enabledDepartments.push('Maintenance');
            mutated = true;
          }
        }
        if (!Array.isArray(parsed.notifications)) {
          parsed.notifications = fresh.notifications;
          mutated = true;
        } else {
          for (const n of fresh.notifications) {
            if (!parsed.notifications.some((x) => x.id === n.id)) {
              parsed.notifications.push(n);
              mutated = true;
            }
          }
        }
        // Ensure corporate surcharge type defaults & City Ledger sample records exist on older DBs
        for (const corp of parsed.corporateAccounts || []) {
          if (!corp.surchargeType) {
            if (corp.id === 'corp_abc') {
              corp.surchargeType = 'Both';
              corp.surchargePct = 5;
              corp.surchargeFixedNgn = corp.surchargeNgn || 25000;
            } else {
              corp.surchargeType = (corp.surchargeNgn || 0) > 0 ? 'Fixed' : 'None';
              corp.surchargePct = 0;
              corp.surchargeFixedNgn = corp.surchargeNgn || 0;
            }
            mutated = true;
          }
        }
        if (!parsed.folios.some((f) => f.id === 'fol_cl_credit' || f.id === 'fol_cl_debit')) {
          for (const res of fresh.reservations.filter((r) => r.id.startsWith('res_cl_'))) {
            if (!parsed.reservations.some((x) => x.id === res.id)) parsed.reservations.push(res);
          }
          for (const fol of fresh.folios.filter((f) => f.id.startsWith('fol_cl_'))) {
            if (!parsed.folios.some((x) => x.id === fol.id)) parsed.folios.push(fol);
          }
          for (const fe of fresh.folioEntries.filter((e) => e.id.startsWith('fe_cl_'))) {
            if (!parsed.folioEntries.some((x) => x.id === fe.id)) parsed.folioEntries.push(fe);
          }
          mutated = true;
        }
        if (!Array.isArray(parsed.branchTransfers)) {
          parsed.branchTransfers = fresh.branchTransfers;
          mutated = true;
        }
        if (!Array.isArray(parsed.executiveReviews)) {
          parsed.executiveReviews = fresh.executiveReviews;
          mutated = true;
        }
        if (!Array.isArray(parsed.sessions)) {
          parsed.sessions = [];
          mutated = true;
        }
        if (!Array.isArray(parsed.loginAttempts)) {
          parsed.loginAttempts = fresh.loginAttempts;
          mutated = true;
        }
        if (!Array.isArray(parsed.securityAuditTrails)) {
          parsed.securityAuditTrails = fresh.securityAuditTrails;
          mutated = true;
        }
        if (!Array.isArray(parsed.backups)) {
          parsed.backups = [];
          mutated = true;
        }
        if (!parsed.securityPolicy) {
          parsed.securityPolicy = fresh.securityPolicy;
          mutated = true;
        }

        // Backfill branchId, encrypted guest IDs, and 2:00 PM scheduled checkout
        const tagBranch = (arr: any[] | undefined) => {
          if (!Array.isArray(arr)) return;
          for (const item of arr) {
            if (item && !item.branchId) {
              item.branchId = 'br_vi';
              mutated = true;
            }
          }
        };
        tagBranch(parsed.rooms);
        tagBranch(parsed.reservations);
        tagBranch(parsed.folios);
        tagBranch(parsed.folioEntries);
        tagBranch(parsed.pendingFolioCharges);
        tagBranch(parsed.posOrders);
        tagBranch(parsed.laundryOrders);
        tagBranch(parsed.inventoryItems);
        tagBranch(parsed.stockRequisitions);
        tagBranch(parsed.purchaseCommitments);
        tagBranch(parsed.purchaseRequests);
        tagBranch(parsed.inventoryMovements);
        tagBranch(parsed.ledgerTransactions);
        tagBranch(parsed.expenses);
        tagBranch(parsed.approvals);
        tagBranch(parsed.shiftReports);
        tagBranch(parsed.shiftLogs);
        tagBranch(parsed.shiftHandovers);
        tagBranch(parsed.auditFindings);
        tagBranch(parsed.posTerminals);
        tagBranch(parsed.voidRequests);
        tagBranch(parsed.rfidCards);
        tagBranch(parsed.rfidAccessLogs);
        tagBranch(parsed.activityLogs);
        tagBranch(parsed.notifications);

        for (const res of parsed.reservations) {
          if (!res.scheduledCheckOutAt && res.checkOutDate) {
            res.scheduledCheckOutAt = buildScheduledCheckOutIso(res.checkOutDate);
            mutated = true;
          }
          if (res.idNumber && !res.idNumberEncrypted) {
            res.idNumberEncrypted = encryptSensitive(res.idNumber);
            res.idNumber = maskSensitive(res.idNumber);
            mutated = true;
          }
        }
        for (const rc of parsed.rfidCards) {
          if (rc.status === 'Active' && rc.reservationId && !rc.expiresAt) {
            const linked = parsed.reservations.find((r) => r.id === rc.reservationId);
            if (linked) {
              rc.expiresAt = linked.scheduledCheckOutAt || buildScheduledCheckOutIso(linked.checkOutDate);
              mutated = true;
            }
          }
          if (rc.status === 'Active' && rc.roomId && rc.boundRoomId === undefined) {
            rc.boundRoomId = rc.roomId;
            rc.boundRoomNumber = rc.roomNumber;
            rc.boundByName = rc.issuedByName || 'ICT Officer';
            rc.boundAt = rc.issuedAt || new Date().toISOString();
            rc.lockSyncStatus = 'Synced';
            mutated = true;
          }
          if (rc.lockSyncStatus === undefined) {
            rc.lockSyncStatus =
              rc.status === 'Active'
                ? 'Synced'
                : rc.status === 'Standby'
                  ? 'Standby'
                  : 'Deactivated';
            mutated = true;
          }
        }
        if (Array.isArray(parsed.rfidAccessLogs)) {
          for (const rl of parsed.rfidAccessLogs) {
            if (!rl.eventType) {
              const r = String(rl.reason || '').toLowerCase();
              rl.eventType = r.includes('auto') || r.includes('2:00 pm') ? 'Auto-Expired' : 'Door Scan';
              mutated = true;
            }
            if (rl.staffName === undefined) {
              const linkedCard = parsed.rfidCards?.find((c) => c.cardUid === rl.cardUid);
              const issuerName = linkedCard?.issuedByName || (rl.eventType === 'Auto-Expired' ? 'Automated 2:00 PM Scheduler' : 'Chinedu Eze');
              const issuerStaff = parsed.staff?.find((s) => s.name === issuerName);
              rl.staffId = issuerStaff?.id || (rl.eventType === 'Auto-Expired' ? 'system_scheduler' : null);
              rl.staffName = issuerName;
              rl.staffRole = issuerStaff?.role || (rl.eventType === 'Auto-Expired' ? 'System' : 'Receptionist');
              mutated = true;
            }
          }
        }
        if (Array.isArray(parsed.inventoryMovements)) {
          for (const mv of parsed.inventoryMovements) {
            if (!mv.shiftDate && mv.createdAt) {
              mv.shiftDate = getLagosShiftDateFromIso(mv.createdAt);
              mutated = true;
            }
          }
        }

        if (!Array.isArray(parsed.roomChanges)) {
          parsed.roomChanges = [];
          mutated = true;
        }
        if (!Array.isArray(parsed.goodsReceivedNotes)) {
          parsed.goodsReceivedNotes = [];
          mutated = true;
        }
        // Backfill legacy Restock movements into first-class immutable GRN records once
        if (parsed.goodsReceivedNotes.length === 0 && Array.isArray(parsed.inventoryMovements)) {
          const restockGroups = new Map<string, typeof parsed.inventoryMovements>();
          for (const mv of parsed.inventoryMovements) {
            if (mv.movementType === 'Restock' && mv.reference) {
              const list = restockGroups.get(mv.reference) || [];
              list.push(mv);
              restockGroups.set(mv.reference, list);
            }
          }
          if (restockGroups.size > 0) {
            for (const [ref, mvs] of restockGroups.entries()) {
              const first = mvs[0];
              const items: GoodsReceivedNoteLine[] = mvs.map((mv) => {
                const inv = parsed.inventoryItems?.find((i) => i.id === mv.itemId);
                const qty = Math.abs(mv.quantityDelta);
                const unitCost = mv.unitCostNgn ?? inv?.unitCostNgn ?? 0;
                return {
                  itemId: mv.itemId,
                  sku: inv?.sku || mv.itemId,
                  itemName: mv.itemName,
                  department: mv.department,
                  unit: inv?.unit || 'units',
                  quantity: qty,
                  unitCostNgn: unitCost,
                  lineTotalNgn: qty * unitCost,
                  previousStoreStock: mv.previousStock,
                  newStoreStock: mv.newStock,
                };
              });
              const totalUnits = items.reduce((s, l) => s + l.quantity, 0);
              const totalValueNgn = items.reduce((s, l) => s + l.lineTotalNgn, 0);
              parsed.goodsReceivedNotes.push({
                id: `grn_legacy_${ref.replace(/[^a-zA-Z0-9]/g, '_')}`,
                grnNumber: ref,
                branchId: first.branchId || 'br_vi',
                source: 'Direct Receipt',
                supplierName: first.supplierName || 'Approved Vendor',
                receivedDate: (first.createdAt || '').slice(0, 10),
                notes: first.notes || '',
                items,
                totalUnits,
                totalValueNgn,
                status: 'Issued',
                createdByStaffId: first.staffId || 'staff_inv',
                createdByName: first.staffName,
                createdAt: first.createdAt,
                voidRequest: null,
                voidResolution: null,
                auditTrail: [
                  {
                    id: `grna_${ref}`,
                    action: 'Issued',
                    actorStaffId: first.staffId || 'staff_inv',
                    actorName: first.staffName,
                    actorRole: 'Inventory',
                    note: `GRN ${ref} issued for ${totalUnits} unit(s).`,
                    createdAt: first.createdAt,
                  },
                ],
              });
            }
            parsed.goodsReceivedNotes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
            mutated = true;
          }
        }
        if (!Array.isArray(parsed.pendingFolioCharges)) {
          parsed.pendingFolioCharges = fresh.pendingFolioCharges;
          mutated = true;
        }
        if (!Array.isArray(parsed.shiftLogs)) {
          parsed.shiftLogs = fresh.shiftLogs;
          mutated = true;
        }
        if (!Array.isArray(parsed.auditFindings)) {
          parsed.auditFindings = fresh.auditFindings;
          mutated = true;
        }
        if (!Array.isArray(parsed.posTerminals)) {
          parsed.posTerminals = fresh.posTerminals;
          mutated = true;
        }
        if (!Array.isArray(parsed.posCatalogLogs)) {
          parsed.posCatalogLogs = fresh.posCatalogLogs;
          mutated = true;
        }
        if (!Array.isArray(parsed.voidRequests)) {
          parsed.voidRequests = fresh.voidRequests;
          mutated = true;
        }
        if (!Array.isArray(parsed.recipeCostings)) {
          parsed.recipeCostings = fresh.recipeCostings;
          mutated = true;
        }
        if (!Array.isArray(parsed.shiftHandovers)) {
          parsed.shiftHandovers = fresh.shiftHandovers;
          mutated = true;
        }

        if (parsed.counters) {
          const counterKeys = Object.keys(fresh.counters) as Array<keyof typeof fresh.counters>;
          for (const key of counterKeys) {
            if (typeof parsed.counters[key] !== 'number') {
              (parsed.counters as Record<string, number>)[key] = Number(fresh.counters[key] ?? 1);
              mutated = true;
            }
          }
          // Guarantee sequential GRN counter stays strictly above any existing GRN number
          let maxGrn = Number(parsed.counters.grn || 1) - 1;
          for (const grn of parsed.goodsReceivedNotes || []) {
            const m = /^GRN-2611-(\d+)$/i.exec(grn.grnNumber || '');
            if (m) maxGrn = Math.max(maxGrn, Number(m[1]));
          }
          for (const mv of parsed.inventoryMovements || []) {
            const m = /^GRN-2611-(\d+)$/i.exec(mv.reference || '');
            if (m) maxGrn = Math.max(maxGrn, Number(m[1]));
          }
          if ((parsed.counters.grn || 1) <= maxGrn) {
            parsed.counters.grn = maxGrn + 1;
            mutated = true;
          }
        }

        if (Array.isArray(parsed.inventoryItems)) {
          for (const item of parsed.inventoryItems) {
            if (typeof item.storeStock !== 'number' || typeof item.departmentStock !== 'number') {
              const seedMatch = fresh.inventoryItems.find((fi) => fi.id === item.id);
              item.storeStock = seedMatch ? seedMatch.storeStock : Math.max(20, item.currentStock || 20);
              item.departmentStock = seedMatch ? seedMatch.departmentStock : Math.max(0, item.currentStock || 5);
              item.departmentReorderLevel =
                seedMatch?.departmentReorderLevel ?? Math.max(4, Math.floor(item.reorderLevel / 2));
              item.currentStock = item.storeStock;
              mutated = true;
            }
          }
        }

        const legacyShifts = new Set([
          'All Shifts',
          'Day (08:00 - 17:00)',
          'Morning (07:00 - 15:00)',
          'Evening (15:00 - 23:00)',
          'Afternoon (15:00 - 23:00)',
          'Night (23:00 - 07:00)',
          'Morning (06:30 - 14:30)',
          'Evening (16:00 - 00:00)',
        ]);
        for (const s of parsed.staff) {
          if (!s.shiftAssignment || legacyShifts.has(s.shiftAssignment)) {
            s.shiftAssignment = SHIFT_WINDOW_LABEL;
            mutated = true;
          }
          if (!s.assignedUnit) {
            const match = fresh.staff.find((fsMember) => fsMember.id === s.id);
            if (match?.assignedUnit) s.assignedUnit = match.assignedUnit;
            else if (s.salesPoint === 'Sky Lounge Bar') s.assignedUnit = 'Bar';
            else if (s.salesPoint === 'Pool Bar') s.assignedUnit = 'Pool Bar';
            else if (s.salesPoint === 'Main Restaurant' || s.department === 'Restaurant') {
              s.assignedUnit = 'Main Restaurant';
            } else if (s.department === 'Bar') s.assignedUnit = 'Bar';
            else if (s.department === 'Laundry') s.assignedUnit = 'Laundry Desk';
            else if (s.department === 'Housekeeping') s.assignedUnit = 'Housekeeping';
            else if (s.department === 'Inventory') s.assignedUnit = 'Inventory & Store';
            else if (s.department === 'Maintenance') s.assignedUnit = 'Maintenance & Utilities';
            else if (s.department === 'Finance') s.assignedUnit = 'Finance & Accounts';
            else s.assignedUnit = 'Front Desk';
            mutated = true;
          }
        }

        const prevAuditLen = Array.isArray(parsed.immutableAuditLogs) ? parsed.immutableAuditLogs.length : -1;
        ensureDataProtectionState(parsed);
        if (prevAuditLen === -1) mutated = true;

        if (mutated) {
          persistSync(parsed);
        }
        memoryDb = parsed;
        return memoryDb;
      }
    } catch {
      // Fallback to fresh seed if file is corrupted
    }
  }
  memoryDb = createSeedDatabase();
  ensureStaffUsernames(memoryDb.staff);
  ensureDataProtectionState(memoryDb);
  persistSync(memoryDb);
  return memoryDb;
}

function persistSync(db: HotelDatabase): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tmpFile = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmpFile, DB_FILE);
}

export function getDbSnapshot(): HotelDatabase {
  return loadDb();
}

export async function withTransaction<T>(fn: (db: HotelDatabase) => Promise<T> | T): Promise<T> {
  let result!: T;
  let dbVersion = 1;
  const task = writeQueue.then(async () => {
    const db = loadDb();
    const clone = structuredClone(db);
    ensureDataProtectionState(clone);
    result = await fn(clone);
    clone.syncMeta!.dbVersion = (clone.syncMeta!.dbVersion || 1) + 1;
    dbVersion = clone.syncMeta!.dbVersion;
    memoryDb = clone;
    persistSync(clone);
  });
  writeQueue = task.then(
    () => undefined,
    () => undefined
  );
  await task;
  broadcastStateUpdate(dbVersion);
  return result;
}

export function applyAutomatedCheckoutSweepOnDb(db: HotelDatabase, now = new Date()): number {
  let processed = 0;
  const nowMs = now.getTime();
  const nowIso = now.toISOString();

  for (const res of db.reservations) {
    if (res.status !== 'Checked In') continue;
    const cutoffIso = res.scheduledCheckOutAt || buildScheduledCheckOutIso(res.checkOutDate);
    const cutoffMs = new Date(cutoffIso).getTime();
    if (Number.isNaN(cutoffMs) || nowMs < cutoffMs) continue;

    const branch = db.branches.find((b) => b.id === (res.branchId || 'br_vi'));
    const pendingRule = branch?.pendingExtensionRule || 'Enforce 2PM Cutoff Until Approved';
    if (res.extensionStatus === 'Pending Approval' && pendingRule === 'Hold Keycard Until Reviewed') {
      continue;
    }

    res.status = 'Checked Out';
    res.checkedOutAt = nowIso;
    res.autoCheckedOut = true;

    const room = db.rooms.find((r) => r.id === res.roomId);
    if (room) {
      room.status = 'Awaiting Cleaning';
      room.activeReservationId = null;
      room.activeFolioId = null;
      room.activeRfidCardId = null;
      room.notes = `Auto-checked out at 2:00 PM WAT (${res.checkOutDate}). Ready for housekeeping inspection.`;
    }

    for (const card of db.rfidCards) {
      if (card.reservationId === res.id && card.status === 'Active') {
        card.status = 'Expired';
        card.autoExpired = true;
        card.lockSyncStatus = 'Deactivated';
        card.revokedAt = nowIso;
        db.rfidAccessLogs.unshift({
          id: `rflog_${Date.now()}_${processed}`,
          branchId: res.branchId || 'br_vi',
          cardUid: card.cardUid,
          roomNumber: res.roomNumber,
          guestName: res.guestName,
          eventType: 'Auto-Expired',
          staffId: 'system_scheduler',
          staffName: 'Automated 2:00 PM Scheduler',
          staffRole: 'System',
          result: 'Denied',
          reason: 'Automated 2:00 PM checkout expiration completed',
          scannedAt: nowIso,
        });
      }
    }

    const folio = res.folioId ? db.folios.find((f) => f.id === res.folioId) : null;
    if (folio && folio.balanceNgn <= 0) {
      folio.status = 'Closed';
      folio.closedAt = nowIso;
    }

    db.activityLogs.unshift({
      id: `act_auto_${Date.now()}_${processed}`,
      branchId: res.branchId || 'br_vi',
      action: 'Automated 2:00 PM Checkout & RFID Deactivation',
      department: 'Front Desk',
      actorName: 'Automated 2:00 PM Scheduler',
      actorRole: 'System',
      details: `${res.bookingRef} (${res.guestName} · Rm ${res.roomNumber}) checked out at 2:00 PM cutoff; RFID expired and room set to Awaiting Cleaning.`,
      createdAt: nowIso,
    });

    recordSecurityAudit(db, {
      actorStaffId: 'system_2pm',
      actorName: 'Automated 2:00 PM Checkout Engine',
      actorRole: 'System',
      branchId: res.branchId || 'br_vi',
      action: 'Auto Checkout & RFID Keycard Expired',
      resourceType: 'Reservation',
      resourceId: res.bookingRef,
      summary: `Room ${res.roomNumber} (${res.guestName}) processed at 2:00 PM cutoff; RFID deactivated.`,
    });

    processed += 1;
  }

  return processed;
}

export async function runAutomatedCheckoutSweep(): Promise<number> {
  const db = loadDb();
  const nowMs = Date.now();
  const hasDue = db.reservations.some((res) => {
    if (res.status !== 'Checked In') return false;
    const cutoffMs = new Date(res.scheduledCheckOutAt || buildScheduledCheckOutIso(res.checkOutDate)).getTime();
    return !Number.isNaN(cutoffMs) && nowMs >= cutoffMs;
  });
  if (!hasDue) return 0;
  return withTransaction((draft) => applyAutomatedCheckoutSweepOnDb(draft));
}

export async function createEncryptedBackup(
  actor: Pick<StaffUser, 'id' | 'name' | 'role' | 'branchId'>,
  notes: string,
  options?: {
    backupType?: 'database' | 'attachments';
    triggerMode?: 'Manual' | 'Scheduled' | 'Pre-Restore Safety';
  }
): Promise<BackupSnapshotRecord> {
  const backupType = options?.backupType || 'database';
  const triggerMode = options?.triggerMode || 'Manual';
  let encryptedContent = '';
  let record!: BackupSnapshotRecord;

  try {
    record = await withTransaction((db) => {
      ensureDataProtectionState(db);
      if (!fs.existsSync(BACKUP_DIR)) {
        fs.mkdirSync(BACKUP_DIR, { recursive: true });
      }
      if (typeof db.counters.backup !== 'number') db.counters.backup = db.backups.length + 1;
      const seq = db.counters.backup++;
      const prefix = backupType === 'attachments' ? 'ATT-2701' : 'BKP-2701';
      const backupRef = `${prefix}-${String(seq).padStart(3, '0')}`;
      const filename = `${backupRef.toLowerCase()}_${Date.now()}.gladmann.enc`;
      const fullPath = path.join(BACKUP_DIR, filename);

      let checksumSha256 = '';
      let attachmentCount = 0;

      if (backupType === 'attachments') {
        const env = buildAttachmentBackupEnvelope(db);
        checksumSha256 = env.checksumSha256;
        encryptedContent = env.encryptedEnvelope;
        attachmentCount = env.count;
      } else {
        const env = buildFullDatabaseBackupEnvelope(db);
        checksumSha256 = env.checksumSha256;
        encryptedContent = env.encryptedEnvelope;
        attachmentCount = (db.departmentAttachments || []).length;
      }

      fs.writeFileSync(fullPath, encryptedContent, 'utf8');
      const nowIso = new Date().toISOString();

      const snap: BackupSnapshotRecord = {
        id: `bkp_${Date.now()}_${seq}`,
        backupRef,
        filename,
        backupType,
        triggerMode,
        schemaVersion: '2027.01',
        includesConfig: true,
        offsiteSynced: false,
        offsiteBucket: backupType === 'attachments' ? 'hms-attachment-backups' : 'hms-backups',
        offsitePath: null,
        offsiteError: null,
        status: 'Succeeded',
        errorMessage: null,
        createdByStaffId: actor.id,
        createdByName: actor.name,
        checksumSha256,
        encrypted: true,
        sizeBytes: Buffer.byteLength(encryptedContent, 'utf8'),
        recordCounts: {
          branches: db.branches.length,
          reservations: db.reservations.length,
          folios: db.folios.length,
          ledgerTransactions: db.ledgerTransactions.length,
          inventoryItems: db.inventoryItems.length,
          auditEntries: db.securityAuditTrails.length,
          attachments: attachmentCount,
        },
        notes:
          notes ||
          (backupType === 'attachments'
            ? 'Encrypted file & document backup bundle'
            : 'Encrypted database, schema & redacted configuration snapshot'),
        createdAt: nowIso,
      };
      db.backups.unshift(snap);

      // Update schedule timestamps
      const sched = db.backupSchedule!;
      sched.lastRunAt = nowIso;
      sched.lastError = null;
      if (backupType === 'attachments') {
        sched.lastSuccessfulAttachmentBackupAt = nowIso;
        sched.nextScheduledAttachmentBackupAt = new Date(
          Date.now() + sched.attachmentIntervalMinutes * 60_000
        ).toISOString();
      } else {
        sched.lastSuccessfulBackupAt = nowIso;
        sched.nextScheduledBackupAt = new Date(
          Date.now() + sched.intervalMinutes * 60_000
        ).toISOString();
      }

      // Enforce retention limit on matching backup type (never prune Pre-Restore Safety backups below latest 3)
      const maxKeep = Math.max(5, Math.min(200, sched.retentionCount || 20));
      const sameType = db.backups.filter((b) => (b.backupType || 'database') === backupType);
      if (sameType.length > maxKeep) {
        const toDrop = new Set(sameType.slice(maxKeep).map((b) => b.id));
        for (const old of sameType.slice(maxKeep)) {
          try {
            const p = path.join(BACKUP_DIR, path.basename(old.filename));
            if (fs.existsSync(p)) fs.unlinkSync(p);
          } catch {
            // Ignore unlink error during retention prune
          }
        }
        db.backups = db.backups.filter((b) => !toDrop.has(b.id));
      }

      recordSecurityAudit(db, {
        actorStaffId: actor.id,
        actorName: actor.name,
        actorRole: actor.role,
        branchId: actor.branchId || 'br_vi',
        action:
          backupType === 'attachments'
            ? 'Encrypted Attachment Backup Created'
            : 'Encrypted Database Backup Created',
        resourceType: 'BackupSnapshot',
        resourceId: backupRef,
        summary: `Created ${triggerMode.toLowerCase()} ${backupType} backup ${filename} (SHA-256: ${checksumSha256.slice(0, 16)}...)`,
      });

      recordImmutableAudit(db, {
        entityType: 'BackupSnapshot',
        entityId: backupRef,
        action: `${triggerMode} ${backupType === 'attachments' ? 'Attachment' : 'Database'} Backup`,
        actor,
        originalValue: null,
        modifiedValue: {
          backupRef,
          backupType,
          triggerMode,
          sizeBytes: snap.sizeBytes,
          checksumPrefix: checksumSha256.slice(0, 16),
          recordCounts: snap.recordCounts,
        },
        reason: snap.notes,
      });

      return snap;
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Unexpected backup creation failure.';
    await withTransaction((db) => {
      ensureDataProtectionState(db);
      db.backupSchedule!.lastRunAt = new Date().toISOString();
      db.backupSchedule!.lastError = errMsg;
      pushDataHealthAlert(db, {
        severity: 'critical',
        category: 'backup',
        title: `${backupType === 'attachments' ? 'Attachment' : 'Database'} Backup Failed`,
        detail: `${triggerMode} backup failed: ${errMsg}`,
        notifySuperAdmin: true,
      });
    }).catch(() => undefined);
    throw err;
  }

  // Attempt independent off-site replication to Supabase Storage (private backup buckets)
  const scheduleCfg = loadDb().backupSchedule;
  if (scheduleCfg?.offsiteReplicationEnabled !== false) {
    const offsite = await replicateBackupToOffsite({ record, encryptedContent });
    await withTransaction((db) => {
      const target = db.backups.find((b) => b.id === record.id);
      if (target) {
        target.offsiteSynced = offsite.synced;
        target.offsiteBucket = offsite.bucket;
        target.offsitePath = offsite.path;
        target.offsiteError = offsite.error;
        record = { ...target };
      }
      if (!offsite.synced && offsite.error && offsite.error !== 'Supabase not configured.') {
        pushDataHealthAlert(db, {
          severity: 'warning',
          category: 'backup',
          title: 'Off-Site Backup Replication Failed',
          detail: `Local backup ${record.backupRef} succeeded, but off-site upload to "${offsite.bucket}" failed: ${offsite.error}`,
          notifySuperAdmin: true,
        });
      }
    }).catch(() => undefined);
  }

  return record;
}

export async function stageBackupRestore(params: {
  backupId: string;
  actor: StaffUser;
  pitrTargetTimestamp?: string | null;
  notes?: string;
}) {
  return withTransaction((db) => stageBackupForReview(db, params));
}

export async function discardStagingRestore(stagingId: string, actor: StaffUser) {
  return withTransaction((db) => {
    ensureDataProtectionState(db);
    const session = db.stagingRestores!.find((s) => s.id === stagingId);
    if (!session) throw new Error('Staging restore session was not found.');
    if (session.status === 'Applied') {
      throw new Error('Cannot discard a session that has already been applied.');
    }
    session.status = 'Discarded';
    deleteStagingSnapshotFile(session.filename);
    recordImmutableAudit(db, {
      entityType: 'StagingRestore',
      entityId: session.stagingRef,
      action: 'Discarded Staging Restore Session',
      actor,
      originalValue: { status: 'Ready for Review', sourceBackupRef: session.sourceBackupRef },
      modifiedValue: { status: 'Discarded' },
      reason: 'Administrator discarded isolated staging session; live production untouched.',
    });
    return session;
  });
}

export async function applyStagingRestore(params: {
  stagingId: string;
  actor: StaffUser;
  mode: 'selective' | 'full';
  collections?: string[];
  reason: string;
  confirmation: string;
}): Promise<{ restoredRef: string; safetyBackupRef: string; mode: string; mergedCollections: string[] }> {
  if (String(params.confirmation || '').trim().toUpperCase() !== 'RESTORE-GLADMANN') {
    throw new Error('Confirmation code must be exactly RESTORE-GLADMANN to apply a staged restore.');
  }
  const cleanReason = String(params.reason || '').trim();
  if (cleanReason.length < 10) {
    throw new Error('Provide a clear recovery justification (at least 10 characters).');
  }

  // Always capture a fresh pre-restore safety snapshot before modifying live production
  const safety = await createEncryptedBackup(
    params.actor,
    `Pre-restore safety snapshot before applying staging session ${params.stagingId}`,
    { backupType: 'database', triggerMode: 'Pre-Restore Safety' }
  );

  let restoredRef = '';
  let mergedCollections: string[] = [];

  await withTransaction((currentDb) => {
    ensureDataProtectionState(currentDb);
    const session = currentDb.stagingRestores!.find((s) => s.id === params.stagingId);
    if (!session) throw new Error('Staging restore session was not found.');
    if (session.status !== 'Ready for Review') {
      throw new Error(`Staging session is "${session.status}" and cannot be applied.`);
    }

    const stagedDb = loadStagedDatabase(session);
    const nowIso = new Date().toISOString();

    if (params.mode === 'selective') {
      const requested = Array.isArray(params.collections) ? params.collections : [];
      const validCols = requested.filter((c) => ALLOWED_MERGE_COLLECTIONS.has(c));
      if (validCols.length === 0) {
        throw new Error('Select at least one collection to merge from staging.');
      }
      for (const col of validCols) {
        const key = col as keyof HotelDatabase;
        const liveArr = Array.isArray(currentDb[key]) ? (currentDb[key] as Array<{ id?: string }>) : [];
        const stagArr = Array.isArray(stagedDb[key]) ? (stagedDb[key] as Array<{ id?: string }>) : [];
        const existingIds = new Set(liveArr.filter((i) => i?.id).map((i) => String(i.id)));
        const restoredMissing = stagArr.filter((i) => i?.id && !existingIds.has(String(i.id)));
        (currentDb as any)[key] = [...restoredMissing, ...liveArr];
      }
      mergedCollections = validCols;
    } else {
      // Controlled full restore while preserving live backups, active sessions, immutable audit log, staging history & idempotency keys
      const preservedBackups = currentDb.backups;
      const preservedSessions = currentDb.sessions;
      const preservedImmutable = currentDb.immutableAuditLogs;
      const preservedStaging = currentDb.stagingRestores;
      const preservedAlerts = currentDb.healthAlerts;
      const preservedIdempotency = currentDb.processedIdempotencyKeys;
      const preservedSchedule = currentDb.backupSchedule;
      const preservedVersion = currentDb.syncMeta?.dbVersion || 1;

      for (const k of Object.keys(currentDb) as Array<keyof HotelDatabase>) {
        delete (currentDb as any)[k];
      }
      Object.assign(currentDb, stagedDb);
      currentDb.backups = preservedBackups;
      currentDb.sessions = preservedSessions;
      currentDb.immutableAuditLogs = preservedImmutable;
      currentDb.stagingRestores = preservedStaging;
      currentDb.healthAlerts = preservedAlerts;
      currentDb.processedIdempotencyKeys = preservedIdempotency;
      currentDb.backupSchedule = preservedSchedule;
      ensureDataProtectionState(currentDb);
      currentDb.syncMeta!.dbVersion = preservedVersion + 1;
      mergedCollections = ['ALL'];
    }

    const updatedSession = currentDb.stagingRestores!.find((s) => s.id === params.stagingId);
    if (updatedSession) {
      updatedSession.status = 'Applied';
      updatedSession.appliedByName = params.actor.name;
      updatedSession.appliedAt = nowIso;
    }
    deleteStagingSnapshotFile(session.filename);
    restoredRef = session.stagingRef;

    recordSecurityAudit(currentDb, {
      actorStaffId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      branchId: params.actor.branchId || 'br_vi',
      action: `Staged Recovery Applied (${params.mode === 'selective' ? 'Selective Merge' : 'Controlled Full Restore'})`,
      resourceType: 'StagingRestore',
      resourceId: session.stagingRef,
      summary: `Applied ${session.stagingRef} from ${session.sourceBackupRef} (Safety: ${safety.backupRef}). Collections: ${mergedCollections.join(', ')}.`,
    });

    recordImmutableAudit(currentDb, {
      entityType: 'StagingRestore',
      entityId: session.stagingRef,
      action: params.mode === 'selective' ? 'Selective Merge from Staging' : 'Controlled Full Restore from Staging',
      actor: params.actor,
      originalValue: { safetyBackupRef: safety.backupRef },
      modifiedValue: {
        sourceBackupRef: session.sourceBackupRef,
        mode: params.mode,
        mergedCollections,
      },
      reason: cleanReason,
    });
  });

  return { restoredRef, safetyBackupRef: safety.backupRef, mode: params.mode, mergedCollections };
}

export async function restoreEncryptedBackup(
  backupId: string,
  actor: StaffUser
): Promise<{ restoredRef: string; safetyBackupRef: string }> {
  // Always route legacy direct-restore requests through isolated staging + safety snapshot first
  const staged = await stageBackupRestore({
    backupId,
    actor,
    notes: 'Staged via administrator recovery workflow',
  });
  const applied = await applyStagingRestore({
    stagingId: staged.id,
    actor,
    mode: 'full',
    reason: `Administrator-controlled restore of ${staged.sourceBackupRef} via staging ${staged.stagingRef}`,
    confirmation: 'RESTORE-GLADMANN',
  });
  return { restoredRef: applied.restoredRef, safetyBackupRef: applied.safetyBackupRef };
}

let backupSchedulerTimer: ReturnType<typeof setInterval> | null = null;
const SCHEDULER_ACTOR: Pick<StaffUser, 'id' | 'name' | 'role' | 'branchId'> = {
  id: 'system_backup_scheduler',
  name: 'Automated Backup Scheduler',
  role: 'System' as any,
  branchId: 'br_vi',
};

export function startBackupScheduler(): void {
  if (backupSchedulerTimer) return;
  const tick = async () => {
    try {
      const db = loadDb();
      ensureDataProtectionState(db);
      const sched = db.backupSchedule!;
      if (!sched.enabled) return;
      const nowMs = Date.now();
      const dbDue =
        !sched.nextScheduledBackupAt || new Date(sched.nextScheduledBackupAt).getTime() <= nowMs;
      if (dbDue) {
        await createEncryptedBackup(
          SCHEDULER_ACTOR,
          'Scheduled automated database, schema & redacted configuration backup',
          { backupType: 'database', triggerMode: 'Scheduled' }
        );
      }
      const attDue =
        !sched.nextScheduledAttachmentBackupAt ||
        new Date(sched.nextScheduledAttachmentBackupAt).getTime() <= nowMs;
      if (attDue) {
        await createEncryptedBackup(
          SCHEDULER_ACTOR,
          'Scheduled automated file & attachment backup bundle',
          { backupType: 'attachments', triggerMode: 'Scheduled' }
        );
      }
    } catch (err) {
      console.error('Automated backup scheduler error:', err);
    }
  };
  // Check every 5 minutes without keeping the Node event loop alive on shutdown
  backupSchedulerTimer = setInterval(() => {
    void tick();
  }, 5 * 60_000);
  backupSchedulerTimer.unref?.();
}

export function touchActiveSession(sessionId: string, idleMinutes = 30): void {
  const db = loadDb();
  const sess = db.sessions.find((s) => s.id === sessionId);
  if (sess && !sess.revoked) {
    const now = Date.now();
    sess.lastActivityAt = new Date(now).toISOString();
    sess.idleExpiresAt = new Date(now + idleMinutes * 60_000).toISOString();
  }
}

export function recalculateFolio(db: HotelDatabase, folioId: string): Folio | null {
  const folio = db.folios.find((f) => f.id === folioId);
  if (!folio) return null;

  const entries = db.folioEntries.filter((e) => e.folioId === folioId && e.voidStatus !== 'Voided');
  let charges = 0;
  let payments = 0;
  let discounts = 0;
  let adjustments = 0;

  for (const entry of entries) {
    if (entry.entryType === 'Charge') charges += entry.amountNgn;
    else if (entry.entryType === 'Payment') payments += entry.amountNgn;
    else if (entry.entryType === 'Discount') discounts += entry.amountNgn;
    else if (entry.entryType === 'Adjustment') adjustments += entry.amountNgn;
    else if (entry.entryType === 'Refund') payments -= entry.amountNgn;
  }

  folio.totalChargesNgn = Math.round(charges);
  folio.totalPaymentsNgn = Math.round(payments);
  folio.totalDiscountsNgn = Math.round(discounts);
  folio.totalAdjustmentsNgn = Math.round(adjustments);
  folio.balanceNgn = Math.round(charges + adjustments - discounts - payments);
  return folio;
}

export function getPublicCatalog(): PublicHotelCatalog {
  const db = loadDb();
  const activeBranches = db.branches.filter((b) => b.active);
  const availabilitySummary = db.categories.map((cat) => {
    const catRooms = db.rooms.filter((r) => r.categoryId === cat.id);
    const availableNow = catRooms.filter((r) => r.status === 'Available' || r.status === 'Inspected').length;
    return {
      categoryId: cat.id,
      totalRooms: catRooms.length,
      availableNow,
    };
  });

  return {
    hotelName: 'Gladmann Hotel',
    timezone: HOTEL_TIMEZONE,
    currency: HOTEL_CURRENCY,
    branches: activeBranches.map((b) => ({ id: b.id, code: b.code, name: b.name, city: b.city })),
    categories: db.categories,
    availabilitySummary,
    menuHighlights: db.menuItems.filter((m) => m.active).slice(0, 6),
  };
}

export function getAllowedBranchIdsForUser(db: HotelDatabase, viewer?: StaffUser): Set<string> | null {
  if (!viewer) return null;
  if (viewer.role === 'Super Administrator' || viewer.role === 'Auditor') {
    return null; // Group-wide access
  }
  if (
    viewer.role === 'Managing Director' ||
    viewer.role === 'General Manager' ||
    viewer.role === 'Operations Manager'
  ) {
    const ids = viewer.assignedBranchIds && viewer.assignedBranchIds.length > 0
      ? viewer.assignedBranchIds
      : [viewer.branchId || 'br_vi'];
    const activeIds = ids.filter((id) =>
      db.branches.some((b) => b.id === id && b.active !== false)
    );
    return new Set(activeIds);
  }
  if (viewer.role === 'Supervisor') {
    return new Set([viewer.branchId || 'br_vi']);
  }
  return new Set([viewer.branchId || 'br_vi']);
}

export function getManagementSnapshot(viewer?: StaffUser): ManagementStateSnapshot {
  const db = loadDb();
  const allowedBranches = getAllowedBranchIdsForUser(db, viewer);
  const inBranch = <T extends { branchId?: string }>(arr: T[]): T[] => {
    if (!allowedBranches) return arr;
    return arr.filter((item) => allowedBranches.has(item.branchId || 'br_vi'));
  };

  const canViewSecurityAdmin =
    !viewer || viewer.role === 'Super Administrator' || viewer.role === 'Auditor';
  const canViewOwnSessions = Boolean(viewer);

  // Mask guest ID numbers except for authorized Front Desk / Audit / Super Admin staff
  const canSeeMaskedReservation = (res: HotelDatabase['reservations'][number]) => ({
    ...res,
    idNumberEncrypted: undefined,
    idNumber: res.idNumber || maskSensitive(decryptSensitive(res.idNumberEncrypted)),
  });

  const filterNotificationsForViewer = (list: StaffNotification[]) => {
    if (!viewer) return [];
    return inBranch(list).filter((n) => {
      if (viewer.role === 'Super Administrator') return true;
      return n.targetRoles.includes(viewer.role);
    });
  };

  const branchFiltered: ManagementStateSnapshot = {
    branches: allowedBranches ? db.branches.filter((b) => allowedBranches.has(b.id)) : db.branches,
    branchTransfers:
      !allowedBranches ||
      viewer?.role === 'Super Administrator' ||
      viewer?.role === 'Auditor' ||
      viewer?.role === 'Supervisor'
        ? db.branchTransfers
        : db.branchTransfers.filter(
            (t) => allowedBranches.has(t.fromBranchId) || allowedBranches.has(t.toBranchId)
          ),
    executiveReviews: allowedBranches
      ? db.executiveReviews.filter((r) => allowedBranches.has(r.branchId))
      : db.executiveReviews,
    categories: db.categories,
    rooms: inBranch(db.rooms),
    reservations: inBranch(db.reservations).map(canSeeMaskedReservation),
    roomChanges: inBranch(db.roomChanges || []),
    folios: inBranch(db.folios),
    folioEntries: inBranch(db.folioEntries),
    pendingFolioCharges: inBranch(db.pendingFolioCharges || []),
    corporateAccounts: inBranch(db.corporateAccounts || []),
    corporatePayments: inBranch(db.corporatePayments || []),
    halls: inBranch(db.halls || []),
    eventBookings: inBranch(db.eventBookings || []),
    menuItems: db.menuItems,
    posOrders: inBranch(db.posOrders),
    laundryServices: db.laundryServices,
    laundryOrders: inBranch(db.laundryOrders),
    inventoryItems: inBranch(db.inventoryItems),
    stockRequisitions: inBranch(db.stockRequisitions),
    damagedStockReports: inBranch(db.damagedStockReports || []),
    marketLists: inBranch(db.marketLists || []),
    purchaseCommitments: inBranch(db.purchaseCommitments),
    purchaseRequests: inBranch(db.purchaseRequests || []),
    goodsReceivedNotes: inBranch(db.goodsReceivedNotes || []),
    inventoryMovements: inBranch(db.inventoryMovements),
    utilityLogs: inBranch(db.utilityLogs || []),
    generators: inBranch(db.generators || []),
    fuelLedger: inBranch(db.fuelLedger || []),
    centralFuelTankLiters: db.centralFuelTankLiters ?? 0,
    maintenanceRepairs: inBranch(db.maintenanceRepairs || []),
    maintenancePurchaseRequests: inBranch(db.maintenancePurchaseRequests || []),
    maintenanceStoreItems: inBranch(db.maintenanceStoreItems || []),
    maintenanceStoreMovements: inBranch(db.maintenanceStoreMovements || []),
    housekeepingInventoryItems: inBranch(db.housekeepingInventoryItems || []),
    housekeepingWriteOffs: inBranch(db.housekeepingWriteOffs || []),
    departmentAttachments:
      !viewer ||
      viewer.role === 'Super Administrator' ||
      viewer.role === 'Managing Director' ||
      viewer.role === 'General Manager' ||
      viewer.role === 'Operations Manager' ||
      viewer.role === 'Auditor' ||
      viewer.role === 'Administrator' ||
      (viewer.role === 'Supervisor' && viewer.supervisorUnit === 'Finance & Accounts')
        ? inBranch(db.departmentAttachments || [])
        : [],
    ledgerTransactions: inBranch(db.ledgerTransactions),
    expenses: inBranch(db.expenses),
    approvals: inBranch(db.approvals),
    shiftReports: inBranch(db.shiftReports),
    shiftLogs: inBranch(db.shiftLogs || []),
    shiftHandovers: inBranch(db.shiftHandovers || []),
    auditFindings: inBranch(db.auditFindings || []),
    posTerminals: inBranch(db.posTerminals || []),
    posCatalogLogs: db.posCatalogLogs || [],
    voidRequests: inBranch(db.voidRequests || []),
    recipeCostings: db.recipeCostings || [],
    // RFID Keycard Control strictly restricted to ICT alone
    rfidCards:
      !viewer || viewer.role === 'ICT'
        ? inBranch(db.rfidCards)
        : [],
    rfidAccessLogs:
      !viewer || viewer.role === 'ICT'
        ? inBranch(db.rfidAccessLogs)
        : [],
    activityLogs: inBranch(db.activityLogs),
    notifications: filterNotificationsForViewer(db.notifications || []),
    staffUsers:
      viewer?.role === 'Super Administrator' || viewer?.role === 'Supervisor'
        ? db.staff.map(sanitizeStaffUser)
        : viewer?.role === 'ICT'
          ? db.staff
              .filter((s) => (s.branchId || 'br_vi') === (viewer.branchId || 'br_vi'))
              .map(sanitizeStaffUser)
          : db.staff
            .filter((s) => !allowedBranches || allowedBranches.has(s.branchId || 'br_vi'))
            .map(sanitizeStaffUser),
    sessions: canViewSecurityAdmin
      ? db.sessions
      : canViewOwnSessions && viewer
        ? db.sessions.filter((s) => s.staffId === viewer.id)
        : [],
    loginAttempts: canViewSecurityAdmin ? db.loginAttempts : [],
    securityAuditTrails: canViewSecurityAdmin
      ? db.securityAuditTrails
      : viewer?.role === 'Managing Director' || viewer?.role === 'General Manager'
        ? db.securityAuditTrails.filter((t) => !allowedBranches || allowedBranches.has(t.branchId))
        : [],
    backups: viewer?.role === 'Super Administrator' ? db.backups : [],
    securityPolicy: db.securityPolicy,
    integrationStatus: {
      firebaseConfigured: false,
      storageMode: 'Node.js Atomic JSON Ledger + AES-256-GCM Encrypted Vault',
      timezone: HOTEL_TIMEZONE,
      currency: HOTEL_CURRENCY,
      encryptionAlgorithm: 'AES-256-GCM + scrypt + RFC-6238 TOTP',
    },
  };

  // Laundry Receptionist RBAC sanitization: Laundry Desk intake, queue, terminals, voids & handovers only
  if (viewer && isLaundryReceptionist(viewer)) {
    return {
      ...branchFiltered,
      categories: [],
      rooms: branchFiltered.rooms.filter((r) => r.status === 'Occupied' && Boolean(r.activeFolioId)),
      reservations: [],
      roomChanges: [],
      folios: branchFiltered.folios.filter((f) => f.status === 'Open'),
      folioEntries: [],
      pendingFolioCharges: [],
      corporateAccounts: [],
      corporatePayments: [],
      halls: [],
      eventBookings: [],
      menuItems: [],
      posOrders: [],
      inventoryItems: [],
      stockRequisitions: [],
      damagedStockReports: [],
      marketLists: [],
      purchaseCommitments: [],
      purchaseRequests: [],
      goodsReceivedNotes: [],
      inventoryMovements: [],
      utilityLogs: [],
      maintenanceRepairs: [],
      maintenancePurchaseRequests: [],
      departmentAttachments: [],
      recipeCostings: [],
      rfidCards: [],
      rfidAccessLogs: [],
      ledgerTransactions: branchFiltered.ledgerTransactions.filter(
        (tx) => tx.department === 'Laundry'
      ),
      expenses: [],
      approvals: [],
      shiftReports: branchFiltered.shiftReports.filter((sh) => sh.department === 'Laundry'),
      shiftLogs: branchFiltered.shiftLogs.filter((sl) => sl.unit === 'Laundry Desk'),
      shiftHandovers: branchFiltered.shiftHandovers.filter(
        (hv) => hv.moduleScope === 'POS' && hv.unit === 'Laundry Desk'
      ),
      auditFindings: [],
      posTerminals: branchFiltered.posTerminals.filter((t) => t.salesPoint === 'Laundry Desk'),
      posCatalogLogs: [],
      voidRequests: branchFiltered.voidRequests.filter((vr) => vr.department === 'Laundry'),
      activityLogs: branchFiltered.activityLogs.filter((a) => a.department === 'Laundry'),
    };
  }

  // Front Desk Receptionist RBAC sanitization: strip Laundry Desk, Housekeeping logs/controls, Inventory, Maintenance, and Store data
  if (viewer?.role === 'Receptionist') {
    return {
      ...branchFiltered,
      laundryServices: [],
      laundryOrders: [],
      inventoryItems: [],
      stockRequisitions: [],
      damagedStockReports: [],
      marketLists: [],
      purchaseCommitments: [],
      purchaseRequests: [],
      goodsReceivedNotes: [],
      inventoryMovements: [],
      utilityLogs: [],
      maintenanceRepairs: [],
      maintenancePurchaseRequests: [],
      departmentAttachments: [],
      recipeCostings: [],
      rfidCards: [],
      rfidAccessLogs: [],
      shiftLogs: branchFiltered.shiftLogs.filter(
        (sl) => sl.unit === 'Front Desk' || sl.unit === 'Finance & Accounts'
      ),
      shiftHandovers: branchFiltered.shiftHandovers.filter(
        (hv) => hv.unit === 'Front Desk' || hv.unit === 'Finance & Accounts'
      ),
    };
  }

  // Waiter RBAC sanitization: strictly separate Restaurant Waiters from Bar Waiters
  if (viewer?.role === 'Waiter') {
    const waiterDept = getWaiterDepartment(viewer);
    const allowedPoints = getWaiterAllowedSalesPoints(viewer);
    const allowedUnits = getWaiterAllowedUnits(viewer);
    return {
      ...branchFiltered,
      categories: [],
      rooms: branchFiltered.rooms.filter((r) => r.status === 'Occupied' && Boolean(r.activeFolioId)),
      reservations: [],
      roomChanges: [],
      folios: branchFiltered.folios.filter((f) => f.status === 'Open'),
      folioEntries: [],
      pendingFolioCharges: [],
      corporateAccounts: [],
      corporatePayments: [],
      halls: [],
      eventBookings: [],
      menuItems: branchFiltered.menuItems.filter((m) => allowedPoints.includes(m.salesPoint)),
      posOrders: branchFiltered.posOrders.filter(
        (o) => o.department === waiterDept && allowedPoints.includes(o.salesPoint)
      ),
      laundryServices: [],
      laundryOrders: [],
      inventoryItems: branchFiltered.inventoryItems.filter((item) => item.department === waiterDept),
      stockRequisitions: branchFiltered.stockRequisitions.filter(
        (req) => req.department === waiterDept
      ),
      damagedStockReports: branchFiltered.damagedStockReports.filter(
        (d) => d.department === waiterDept
      ),
      marketLists: [],
      purchaseCommitments: [],
      purchaseRequests: branchFiltered.purchaseRequests.filter(
        (pr) => pr.department === waiterDept
      ),
      goodsReceivedNotes: [],
      inventoryMovements: branchFiltered.inventoryMovements.filter(
        (mv) => mv.department === waiterDept
      ),
      utilityLogs: [],
      maintenanceRepairs: [],
      maintenancePurchaseRequests: [],
      departmentAttachments: [],
      recipeCostings: [],
      rfidCards: [],
      rfidAccessLogs: [],
      ledgerTransactions: branchFiltered.ledgerTransactions.filter(
        (tx) => tx.department === waiterDept
      ),
      expenses: [],
      approvals: [],
      shiftReports: branchFiltered.shiftReports.filter((sh) => sh.department === waiterDept),
      shiftLogs: branchFiltered.shiftLogs.filter((sl) => allowedUnits.includes(sl.unit)),
      shiftHandovers: branchFiltered.shiftHandovers.filter(
        (hv) => hv.moduleScope === 'POS' && allowedUnits.includes(hv.unit)
      ),
      auditFindings: [],
      posTerminals: branchFiltered.posTerminals.filter((t) => allowedPoints.includes(t.salesPoint)),
      posCatalogLogs: [],
      voidRequests: branchFiltered.voidRequests.filter(
        (vr) =>
          vr.department === waiterDept &&
          vr.salesPoint !== 'Central Store' &&
          allowedPoints.includes(vr.salesPoint)
      ),
      activityLogs: branchFiltered.activityLogs.filter((a) => a.department === waiterDept),
    };
  }

  if (!viewer || viewer.role !== 'Supervisor') {
    return branchFiltered;
  }

  const scope = getSupervisorScope(viewer.supervisorUnit);
  const hasDept = (dept: string) => scope.departments.includes(dept as any);
  const hasInvDept = (dept: string) =>
    scope.canAccessCentralStoreAll || scope.inventoryDepartments.includes(dept as any);
  const hasSalesPoint = (sp: string) => scope.salesPoints.includes(sp as any);

  const isFrontDeskSup = scope.unit === 'Front Desk & Rooms';
  const isPosSup = scope.unit === 'Restaurant & Bar POS';
  const isLaundrySup = scope.unit === 'Laundry Desk';
  const isHousekeepingSup = scope.unit === 'Housekeeping';
  const isFinanceSup = scope.unit === 'Finance & Accounts';
  const isMaintenanceSup = scope.unit === 'Maintenance & Utilities';

  return {
    ...branchFiltered,
    // Supervisors have exclusive branch transfer authority across all branches for staff/guests
    branches: db.branches,
    categories: isFrontDeskSup || isFinanceSup ? branchFiltered.categories : [],
    rooms:
      isFrontDeskSup || isHousekeepingSup || isFinanceSup
        ? branchFiltered.rooms
        : isPosSup || isLaundrySup
          ? branchFiltered.rooms.filter((r) => r.status === 'Occupied' && Boolean(r.activeFolioId))
          : [],
    reservations: isFrontDeskSup || isFinanceSup ? branchFiltered.reservations : [],
    roomChanges: isFrontDeskSup || isFinanceSup ? branchFiltered.roomChanges : [],
    folios:
      isFrontDeskSup || isFinanceSup
        ? branchFiltered.folios
        : isPosSup || isLaundrySup
          ? branchFiltered.folios.filter((f) => f.status === 'Open')
          : [],
    folioEntries: isFrontDeskSup || isFinanceSup ? branchFiltered.folioEntries : [],
    pendingFolioCharges: isFrontDeskSup ? branchFiltered.pendingFolioCharges : [],
    corporateAccounts: isFrontDeskSup || isFinanceSup ? branchFiltered.corporateAccounts : [],
    corporatePayments: isFrontDeskSup || isFinanceSup ? branchFiltered.corporatePayments : [],
    halls: isFrontDeskSup || isFinanceSup ? branchFiltered.halls : [],
    eventBookings: isFrontDeskSup || isFinanceSup ? branchFiltered.eventBookings : [],
    menuItems: isPosSup ? branchFiltered.menuItems : [],
    posOrders: isPosSup || isFinanceSup ? branchFiltered.posOrders : [],
    laundryServices: isLaundrySup ? branchFiltered.laundryServices : [],
    laundryOrders: isLaundrySup || isFinanceSup ? branchFiltered.laundryOrders : [],
    inventoryItems: isFinanceSup
      ? branchFiltered.inventoryItems
      : branchFiltered.inventoryItems.filter((item) => hasInvDept(item.department)),
    stockRequisitions: isFinanceSup
      ? branchFiltered.stockRequisitions
      : branchFiltered.stockRequisitions.filter((req) => hasInvDept(req.department)),
    damagedStockReports: isFinanceSup
      ? branchFiltered.damagedStockReports
      : branchFiltered.damagedStockReports.filter((d) => hasInvDept(d.department)),
    purchaseCommitments:
      scope.canAccessCentralStoreAll || isFinanceSup
        ? branchFiltered.purchaseCommitments
        : branchFiltered.purchaseCommitments.filter((po) => hasDept(po.department)),
    purchaseRequests:
      scope.canAccessCentralStoreAll || isFinanceSup
        ? branchFiltered.purchaseRequests
        : branchFiltered.purchaseRequests.filter((pr) => hasInvDept(pr.department)),
    goodsReceivedNotes:
      scope.canAccessCentralStoreAll || isFinanceSup ? branchFiltered.goodsReceivedNotes : [],
    inventoryMovements: isFinanceSup
      ? branchFiltered.inventoryMovements
      : branchFiltered.inventoryMovements.filter((mv) => hasInvDept(mv.department)),
    utilityLogs:
      isMaintenanceSup || isFinanceSup ? branchFiltered.utilityLogs : [],
    maintenanceRepairs:
      isMaintenanceSup || isFinanceSup ? branchFiltered.maintenanceRepairs : [],
    maintenancePurchaseRequests:
      isMaintenanceSup || isFinanceSup ? branchFiltered.maintenancePurchaseRequests : [],
    departmentAttachments: isFinanceSup ? branchFiltered.departmentAttachments : [],
    ledgerTransactions: isFinanceSup
      ? branchFiltered.ledgerTransactions
      : branchFiltered.ledgerTransactions.filter((tx) => hasDept(tx.department)),
    expenses: isFinanceSup
      ? branchFiltered.expenses
      : branchFiltered.expenses.filter((exp) => hasDept(exp.department)),
    approvals: isFinanceSup
      ? branchFiltered.approvals
      : branchFiltered.approvals.filter((apr) => hasDept(apr.department)),
    shiftReports: isFinanceSup
      ? branchFiltered.shiftReports
      : branchFiltered.shiftReports.filter((sh) => hasDept(sh.department)),
    shiftLogs: branchFiltered.shiftLogs.filter((log) => scope.operationalUnits.includes(log.unit)),
    shiftHandovers: isFinanceSup
      ? branchFiltered.shiftHandovers
      : branchFiltered.shiftHandovers.filter(
          (hov) => scope.operationalUnits.includes(hov.unit) || hasDept(hov.department)
        ),
    auditFindings: isFinanceSup
      ? branchFiltered.auditFindings
      : branchFiltered.auditFindings.filter((af) => hasDept(af.department)),
    posTerminals: isFinanceSup
      ? branchFiltered.posTerminals
      : branchFiltered.posTerminals.filter((t) => hasSalesPoint(t.salesPoint)),
    posCatalogLogs: isPosSup ? branchFiltered.posCatalogLogs : [],
    voidRequests: isFinanceSup
      ? branchFiltered.voidRequests
      : branchFiltered.voidRequests.filter((vr) => hasDept(vr.department)),
    recipeCostings: isPosSup ? branchFiltered.recipeCostings : [],
    // RFID Keycard Control is strictly removed from Front Desk Supervisor dashboard
    rfidCards: [],
    rfidAccessLogs: [],
    activityLogs: isFinanceSup
      ? branchFiltered.activityLogs
      : branchFiltered.activityLogs.filter((al) => hasDept(al.department)),
    staffUsers: branchFiltered.staffUsers.filter(
      (s) => s.id === viewer.id || isStaffInSupervisorScope(s, scope)
    ),
  };
}

// SSE subscriber registry for real-time updates across connected management & public views
type SseListener = (event: string, data: unknown) => void;
const sseListeners = new Set<SseListener>();

export function subscribeSse(listener: SseListener): () => void {
  sseListeners.add(listener);
  return () => {
    sseListeners.delete(listener);
  };
}

export function broadcastStateUpdate(dbVersion?: number): void {
  const payload = { updatedAt: new Date().toISOString(), dbVersion: dbVersion ?? loadDb().syncMeta?.dbVersion ?? 1 };
  for (const listener of sseListeners) {
    try {
      listener('hotel_sync', payload);
    } catch {
      // Ignore closed stream errors
    }
  }
}

export function broadcastRfidEvent(log: RfidAccessLog): void {
  for (const listener of sseListeners) {
    try {
      listener('rfid_access', log);
    } catch {
      // Ignore closed stream errors
    }
  }
}
