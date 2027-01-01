import type express from 'express';
import type {
  AllowedStorageMimeType,
  BranchTransferRecord,
  CorporateAccount,
  CustomEnvVarDefinition,
  CustomSettingRecord,
  CustomSettingSection,
  CustomSettingValueType,
  DepartmentAttachmentRecord,
  DepartmentName,
  EmailSenderProfile,
  EnvVarStatusItem,
  EventBooking,
  EventServiceLine,
  ExternalSiteCategory,
  ExternalSiteIntegration,
  Folio,
  GoodsReceivedNote,
  ImageAttachment,
  MaintenancePurchaseRequest,
  MaintenancePurchaseStage,
  MaintenanceRepairRecord,
  NetworkRestrictionMode,
  PaymentGatewaySetting,
  PaymentMethod,
  PurchaseRequest,
  PurchaseRequestStage,
  ReturningGuestProfile,
  StaffNotification,
  StaffRole,
  StaffUser,
  StayExtensionRecord,
  StorageBucketProfile,
  SurchargeType,
  SystemSettingsConfig,
  UnifiedDepartmentAttachment,
  UtilityCategory,
  UtilityLogEntry,
  WebhookEventType,
} from '../src/types/hotel.ts';
import {
  decryptSensitive,
  evaluateStaffNetworkAccess,
  extractDeviceMetadata,
  generateMfaSecretHex,
  generateTotpCode,
  isValidLanCidr,
  isValidStaticIp,
  maskSensitive,
  normalizeClientIp,
  sanitizePlainText,
  sanitizeStaffUser,
  type AuthedRequest,
} from './auth.ts';
import {
  applyAutomatedCheckoutSweepOnDb,
  createEncryptedBackup,
  generateNextGrnNumber,
  getAllowedBranchIdsForUser,
  getDbSnapshot,
  recalculateFolio,
  recordSecurityAudit,
  restoreEncryptedBackup,
  withTransaction,
} from './db.ts';
import { buildScheduledCheckOutIso } from './seedExtensions.ts';
import { getSupabaseClient, getSupabaseConfig, SupabaseConfigError } from './supabaseClient.ts';
import {
  provisionSupabaseStorage,
  type SupabaseProvisionMode,
} from './supabaseProvision.ts';
import { handleSupabaseFileUpload } from './supabaseUpload.ts';
import { resolveSafeAppOrigin } from './emailNotifications.ts';
import {
  bootstrapRuntimeConfig,
  buildRuntimeCredentialsPayload,
  getRuntimeEnv,
  setEncryptedSecretOnDb,
  syncRuntimeConfigFromDb,
  validateRuntimeCredentialKey,
} from './runtimeConfig.ts';
import {
  ALLOWED_CUSTOM_SECTIONS,
  ALLOWED_CUSTOM_VALUE_TYPES,
  ALLOWED_ENV_CATEGORIES,
  ALLOWED_EXTERNAL_SITE_CATEGORIES,
  ALLOWED_STORAGE_MIMES,
  assertSafePublicWebhookTarget,
  coerceCustomSettingValue,
  DEFAULT_WEBHOOK_EVENTS,
  ensureSystemSettings,
  getEnvironmentIntegrationChecklist,
  normalizeWebhookEventName,
  validateCustomSettingKey,
  validateEnvVarName,
  validateSafeExternalUrl,
} from './systemSettings.ts';
import { addDaysToDateString, getLagosDateString, getLagosShiftDate, getLagosShiftDateFromIso } from './time.ts';
import type { HotelDatabase } from './seed.ts';
import { registerModuleRoutes } from './routesModules.ts';

function computeCorporateSurcharge(
  subtotalNgn: number,
  surchargeType: SurchargeType,
  surchargePct: number,
  surchargeFixedNgn: number
): { pctAmountNgn: number; fixedAmountNgn: number; totalAmountNgn: number } {
  const cleanSub = Math.max(0, Math.round(subtotalNgn));
  const pct = Math.max(0, Math.min(100, Number(surchargePct || 0)));
  const fixed = Math.max(0, Math.round(Number(surchargeFixedNgn || 0)));
  if (surchargeType === 'None') {
    return { pctAmountNgn: 0, fixedAmountNgn: 0, totalAmountNgn: 0 };
  }
  const pctAmountNgn =
    surchargeType === 'Percentage' || surchargeType === 'Both'
      ? Math.round((cleanSub * pct) / 100)
      : 0;
  const fixedAmountNgn =
    surchargeType === 'Fixed' || surchargeType === 'Both' ? fixed : 0;
  return {
    pctAmountNgn,
    fixedAmountNgn,
    totalAmountNgn: pctAmountNgn + fixedAmountNgn,
  };
}

function formatSurchargeRateLabel(
  surchargeType: SurchargeType,
  pct: number,
  fixedNgn: number,
  pctAmt: number
): string {
  if (surchargeType === 'Percentage') {
    return `Percentage ${pct}%`;
  }
  if (surchargeType === 'Fixed') {
    return `Fixed ₦${Math.round(fixedNgn).toLocaleString('en-NG')}`;
  }
  if (surchargeType === 'Both') {
    return `Both: ${pct}% (₦${pctAmt.toLocaleString('en-NG')}) + Fixed ₦${Math.round(fixedNgn).toLocaleString('en-NG')}`;
  }
  return 'None';
}

export function pushStaffNotification(
  db: HotelDatabase,
  params: {
    branchId: string;
    category: StaffNotification['category'];
    title: string;
    message: string;
    targetRoles: StaffRole[];
    targetDepartment?: DepartmentName;
    targetTab?: string;
    resourceType?: string;
    resourceId?: string;
  }
): void {
  if (!Array.isArray(db.notifications)) db.notifications = [];
  if (typeof db.counters.notification !== 'number') {
    db.counters.notification = db.notifications.length + 1;
  }
  const seq = db.counters.notification++;
  db.notifications.unshift({
    id: `ntf_${Date.now()}_${seq}`,
    notifRef: `NTF-2611-${String(seq).padStart(2, '0')}`,
    branchId: params.branchId || 'br_vi',
    category: params.category,
    title: params.title,
    message: params.message,
    targetRoles: params.targetRoles,
    targetDepartment: params.targetDepartment,
    targetTab: params.targetTab,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    readByStaffIds: [],
    createdAt: new Date().toISOString(),
  });
  if (db.notifications.length > 200) {
    db.notifications = db.notifications.slice(0, 200);
  }
}

type RequireStaffFn = (
  allowedRoles?: StaffRole[]
) => (req: AuthedRequest, res: express.Response, next: express.NextFunction) => void;

export function registerExtendedRoutes(router: express.Router, requireStaff: RequireStaffFn): void {
  // ---------------------------------------------------------------------------
  // SECURITY, SESSIONS, MFA SETUP, ACCOUNT UNLOCK & ENCRYPTED BACKUPS
  // ---------------------------------------------------------------------------
  router.get('/staff/security/mfa-setup', requireStaff(), (req: AuthedRequest, res) => {
    const db = getDbSnapshot();
    const record = db.staff.find((s) => s.id === req.staffUser!.id);
    if (!record) {
      res.status(404).json({ error: 'Staff record not found.' });
      return;
    }
    const secretHex = record.mfaSecretEncrypted ? decryptSensitive(record.mfaSecretEncrypted) : '';
    const currentTotp = secretHex ? generateTotpCode(secretHex) : '';
    res.json({
      mfaEnabled: Boolean(record.mfaEnabled),
      secretPreview: secretHex ? `${secretHex.slice(0, 8)}...${secretHex.slice(-6)}` : '',
      currentTotp,
    });
  });

  router.post(
    '/staff/security/sessions/:id/revoke',
    requireStaff(),
    async (req: AuthedRequest, res) => {
      try {
        const revoked = await withTransaction((db) => {
          const target = db.sessions.find((s) => s.id === req.params.id);
          if (!target) throw new Error('Session not found.');
          if (
            target.staffId !== req.staffUser!.id &&
            req.staffUser!.role !== 'Super Administrator'
          ) {
            throw new Error('Only Super Administrator may revoke another user workstation session.');
          }
          target.revoked = true;
          target.revokedByName = req.staffUser!.name;
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: req.staffUser!.branchId,
            action: 'Workstation Session Revoked',
            resourceType: 'StaffSession',
            resourceId: target.id,
            summary: `Revoked ${target.deviceLabel} session belonging to ${target.staffName}`,
            ipAddress: req.ip,
          });
          return target;
        });
        res.json({ session: revoked });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to revoke session.' });
      }
    }
  );

  router.post(
    '/staff/security/unlock-user',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const { userId } = req.body ?? {};
      if (!userId) {
        res.status(400).json({ error: 'userId is required.' });
        return;
      }
      try {
        const unlocked = await withTransaction((db) => {
          const target = db.staff.find((s) => s.id === userId);
          if (!target) throw new Error('Staff account not found.');
          target.lockedUntil = null;
          target.failedLoginCount = 0;
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: target.branchId || 'br_vi',
            action: 'Locked Account Unlocked',
            resourceType: 'StaffUser',
            resourceId: target.staffCode,
            summary: `Unlocked ${target.name} (${target.email}) after security lockout review.`,
            ipAddress: req.ip,
          });
          return target.email;
        });
        res.json({ ok: true, email: unlocked });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to unlock user.' });
      }
    }
  );

  router.post(
    '/staff/security/policy',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const {
        mfaRequiredForPrivileged,
        sessionIdleTimeoutMinutes,
        sessionAbsoluteHours,
        maxFailedLoginAttempts,
        lockoutDurationMinutes,
      } = req.body ?? {};
      try {
        const policy = await withTransaction((db) => {
          if (typeof mfaRequiredForPrivileged === 'boolean') {
            db.securityPolicy.mfaRequiredForPrivileged = mfaRequiredForPrivileged;
          }
          if (sessionIdleTimeoutMinutes) {
            db.securityPolicy.sessionIdleTimeoutMinutes = Math.max(5, Math.min(240, Number(sessionIdleTimeoutMinutes)));
          }
          if (sessionAbsoluteHours) {
            db.securityPolicy.sessionAbsoluteHours = Math.max(1, Math.min(24, Number(sessionAbsoluteHours)));
          }
          if (maxFailedLoginAttempts) {
            db.securityPolicy.maxFailedLoginAttempts = Math.max(3, Math.min(10, Number(maxFailedLoginAttempts)));
          }
          if (lockoutDurationMinutes) {
            db.securityPolicy.lockoutDurationMinutes = Math.max(5, Math.min(120, Number(lockoutDurationMinutes)));
          }
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: req.staffUser!.branchId,
            action: 'Security Policy Updated',
            resourceType: 'SecurityPolicy',
            resourceId: 'pol_default',
            summary: `Updated MFA/Session/Lockout controls (Idle: ${db.securityPolicy.sessionIdleTimeoutMinutes}m, Lockout: ${db.securityPolicy.maxFailedLoginAttempts} tries).`,
            ipAddress: req.ip,
          });
          return db.securityPolicy;
        });
        res.json({ securityPolicy: policy });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update policy.' });
      }
    }
  );

  router.post(
    '/staff/security/backups',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const notes = sanitizePlainText(req.body?.notes || 'Manual encrypted vault snapshot', 240);
      try {
        const backup = await createEncryptedBackup(req.staffUser!, notes);
        res.status(201).json({ backup });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Backup creation failed.' });
      }
    }
  );

  router.post(
    '/staff/security/backups/:id/restore',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const confirmation = String(req.body?.confirmation || '').trim();
      if (confirmation !== 'RESTORE-GLADMANN') {
        res.status(400).json({
          error: 'Enter confirmation phrase RESTORE-GLADMANN to restore encrypted database backup.',
        });
        return;
      }
      try {
        const outcome = await restoreEncryptedBackup(req.params.id, req.staffUser!);
        res.json(outcome);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Restore failed.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // MULTI-BRANCH MANAGEMENT (SUPER ADMIN) & EXECUTIVE REPORT REVIEWS (MD / GM)
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/branches',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const { code, name, city, address, phone, email, enabledDepartments, hallCount, pendingExtensionRule } =
        req.body ?? {};
      const cleanName = sanitizePlainText(name, 120);
      const cleanCode = sanitizePlainText(code, 20).toUpperCase();
      const cleanCity = sanitizePlainText(city, 60);
      if (!cleanName || !cleanCode || !cleanCity) {
        res.status(400).json({ error: 'Branch code, name, and city are required.' });
        return;
      }
      try {
        const branch = await withTransaction((db) => {
          if (db.branches.some((b) => b.code === cleanCode)) {
            throw new Error(`Branch code ${cleanCode} already exists.`);
          }
          const created = {
            id: `br_${cleanCode.toLowerCase().replace(/[^a-z0-9]/g, '_')}_${Date.now().toString().slice(-4)}`,
            code: cleanCode,
            name: cleanName,
            city: cleanCity,
            address: sanitizePlainText(address || `${cleanCity}, Nigeria`, 200),
            phone: sanitizePlainText(phone || '+234 800 452 3626', 40),
            email: sanitizePlainText(email || `${cleanCode.toLowerCase()}@gladmannhotel.ng`, 120),
            active: true,
            enabledDepartments: (Array.isArray(enabledDepartments) && enabledDepartments.length > 0
              ? enabledDepartments
              : [
                  'Accommodation',
                  'Front Desk',
                  'Restaurant',
                  'Bar',
                  'Laundry',
                  'Housekeeping',
                  'Inventory',
                  'Finance',
                  'Events/Hall',
                ]) as DepartmentName[],
            hallCount: Math.max(0, Number(hallCount || 1)),
            pendingExtensionRule:
              pendingExtensionRule === 'Hold Keycard Until Reviewed'
                ? ('Hold Keycard Until Reviewed' as const)
                : ('Enforce 2PM Cutoff Until Approved' as const),
            createdAt: new Date().toISOString(),
          };
          db.branches.push(created);
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: created.id,
            action: 'Hotel Branch Created',
            resourceType: 'HotelBranch',
            resourceId: created.code,
            summary: `Established branch ${created.name} (${created.code}) in ${created.city}.`,
            ipAddress: req.ip,
          });
          return created;
        });
        res.status(201).json({ branch });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create branch.' });
      }
    }
  );

  router.patch(
    '/staff/branches/:id',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const { name, city, address, phone, email, active, enabledDepartments, pendingExtensionRule } =
        req.body ?? {};
      try {
        const branch = await withTransaction((db) => {
          const target = db.branches.find((b) => b.id === req.params.id);
          if (!target) throw new Error('Branch not found.');
          if (name) target.name = sanitizePlainText(name, 120);
          if (city) target.city = sanitizePlainText(city, 60);
          if (address !== undefined) target.address = sanitizePlainText(address, 200);
          if (phone !== undefined) target.phone = sanitizePlainText(phone, 40);
          if (email !== undefined) target.email = sanitizePlainText(email, 120);
          if (typeof active === 'boolean') target.active = active;
          if (Array.isArray(enabledDepartments) && enabledDepartments.length > 0) {
            target.enabledDepartments = enabledDepartments as DepartmentName[];
          }
          if (
            pendingExtensionRule === 'Enforce 2PM Cutoff Until Approved' ||
            pendingExtensionRule === 'Hold Keycard Until Reviewed'
          ) {
            target.pendingExtensionRule = pendingExtensionRule;
          }
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: target.id,
            action: 'Hotel Branch Updated',
            resourceType: 'HotelBranch',
            resourceId: target.code,
            summary: `Updated branch ${target.name} (Active: ${target.active}, Rule: ${target.pendingExtensionRule}).`,
            ipAddress: req.ip,
          });
          return target;
        });
        res.json({ branch });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update branch.' });
      }
    }
  );

  router.post(
    '/staff/branches/assign-executive',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const { staffId, assignedBranchIds, canReviewReports } = req.body ?? {};
      if (!staffId || !Array.isArray(assignedBranchIds)) {
        res.status(400).json({ error: 'staffId and assignedBranchIds array are required.' });
        return;
      }
      try {
        const updated = await withTransaction((db) => {
          const member = db.staff.find((s) => s.id === staffId);
          if (!member) throw new Error('Executive staff account not found.');
          if (member.role !== 'Managing Director' && member.role !== 'General Manager') {
            throw new Error('Executive branch access configuration applies to Managing Director or General Manager accounts.');
          }
          member.assignedBranchIds = assignedBranchIds.filter((bid) =>
            db.branches.some((b) => b.id === bid)
          );
          if (member.assignedBranchIds.length > 0) {
            member.branchId = member.assignedBranchIds[0];
          }
          if (typeof canReviewReports === 'boolean') {
            member.canReviewReports = canReviewReports;
          }
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: member.branchId,
            action: 'Executive Branch Access Configured',
            resourceType: 'StaffUser',
            resourceId: member.staffCode,
            summary: `Configured ${member.name} (${member.role}) access to [${member.assignedBranchIds.join(', ')}], Review Permission: ${member.canReviewReports}.`,
            ipAddress: req.ip,
          });
          return member;
        });
        res.json({ ok: true, assignedBranchIds: updated.assignedBranchIds, canReviewReports: updated.canReviewReports });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to assign branches.' });
      }
    }
  );

  router.post(
    '/staff/executive-reviews',
    requireStaff(['General Manager', 'Super Administrator']),
    async (req: AuthedRequest, res) => {
      const { branchId, reportScope, decision, comment } = req.body ?? {};
      const cleanComment = sanitizePlainText(comment, 400);
      if (!cleanComment) {
        res.status(400).json({ error: 'Enter a review comment or observation.' });
        return;
      }
      try {
        const review = await withTransaction((db) => {
          const actorRecord = db.staff.find((s) => s.id === req.staffUser!.id);
          if (
            (req.staffUser!.role === 'Managing Director' || req.staffUser!.role === 'General Manager') &&
            actorRecord?.canReviewReports === false
          ) {
            throw new Error('Your executive account is currently configured as View-Only without report-review permission.');
          }
          const targetBranchId = branchId || req.staffUser!.branchId || 'br_vi';
          const targetBranchObj =
            targetBranchId === 'ALL' ? null : db.branches.find((b) => b.id === targetBranchId);
          const branchName =
            targetBranchId === 'ALL'
              ? 'Consolidated Group (All Assigned Branches)'
              : targetBranchObj?.name || targetBranchId;

          if (
            targetBranchId !== 'ALL' &&
            (req.staffUser!.role === 'Managing Director' || req.staffUser!.role === 'General Manager') &&
            ((actorRecord?.assignedBranchIds && !actorRecord.assignedBranchIds.includes(targetBranchId)) ||
              !targetBranchObj ||
              targetBranchObj.active === false)
          ) {
            throw new Error('This branch is either deactivated or not assigned to your executive dashboard.');
          }

          if (typeof db.counters.execReview !== 'number') {
            db.counters.execReview = db.executiveReviews.length + 1;
          }
          const seq = db.counters.execReview++;
          const reviewRef = `EXR-2611-${String(seq).padStart(2, '0')}`;
          const created = {
            id: `exr_${Date.now()}_${seq}`,
            reviewRef,
            executiveStaffId: req.staffUser!.id,
            executiveName: req.staffUser!.name,
            executiveRole: req.staffUser!.role as 'Managing Director' | 'General Manager' | 'Super Administrator',
            branchId: targetBranchId,
            branchName,
            reportScope: sanitizePlainText(reportScope || 'Executive Financial & Operations Report', 120),
            decision: (['Acknowledged', 'Flagged for Action', 'Approved'].includes(decision)
              ? decision
              : 'Acknowledged') as 'Acknowledged' | 'Flagged for Action' | 'Approved',
            comment: cleanComment,
            createdAt: new Date().toISOString(),
          };
          db.executiveReviews.unshift(created);
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: targetBranchId === 'ALL' ? req.staffUser!.branchId : targetBranchId,
            action: `Executive Report ${created.decision}`,
            resourceType: 'ExecutiveReportReview',
            resourceId: reviewRef,
            summary: `${req.staffUser!.role} ${req.staffUser!.name} ${created.decision.toLowerCase()} ${created.reportScope} (${branchName}): ${cleanComment}`,
            ipAddress: req.ip,
          });
          return created;
        });
        res.status(201).json({ review });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to submit executive review.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // BRANCH TRANSFERS (SUPERVISOR EXCLUSIVE AUTHORITY)
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/transfers/staff',
    requireStaff(['Supervisor']),
    async (req: AuthedRequest, res) => {
      const { staffId, toBranchId, effectiveDate, reason } = req.body ?? {};
      const cleanReason = sanitizePlainText(reason, 280);
      if (!staffId || !toBranchId || cleanReason.length < 4) {
        res.status(400).json({ error: 'Select staff member, receiving branch, and transfer reason.' });
        return;
      }
      try {
        const transfer = await withTransaction((db) => {
          const member = db.staff.find((s) => s.id === staffId);
          if (!member) throw new Error('Staff member not found.');
          if (member.role === 'Managing Director' || member.role === 'General Manager') {
            throw new Error('Executive MD/GM branch assignments can only be modified by the Super Administrator.');
          }
          const toBranch = db.branches.find((b) => b.id === toBranchId && b.active);
          if (!toBranch) throw new Error('Receiving branch is not found or inactive.');
          const fromBranchId = member.branchId || 'br_vi';
          if (fromBranchId === toBranchId) {
            throw new Error('Staff member is already assigned to the selected receiving branch.');
          }
          const fromBranch = db.branches.find((b) => b.id === fromBranchId);

          if (typeof db.counters.transfer !== 'number') {
            db.counters.transfer = db.branchTransfers.length + 1;
          }
          const seq = db.counters.transfer++;
          const nowIso = new Date().toISOString();
          const trf: BranchTransferRecord = {
            id: `trf_${Date.now()}_${seq}`,
            transferRef: `TRF-2611-${String(seq).padStart(2, '0')}`,
            transferType: 'Staff',
            subjectId: member.id,
            subjectName: member.name,
            fromBranchId,
            fromBranchName: fromBranch?.name || fromBranchId,
            toBranchId: toBranch.id,
            toBranchName: toBranch.name,
            effectiveDate: effectiveDate || getLagosDateString(),
            reason: cleanReason,
            status: 'Approved & Completed',
            initiatedByStaffId: req.staffUser!.id,
            initiatedByName: req.staffUser!.name,
            approvedByStaffId: req.staffUser!.id,
            approvedByName: req.staffUser!.name,
            createdAt: nowIso,
            resolvedAt: nowIso,
          };

          // Update branch assignment while preserving historical transaction & ledger records
          member.branchId = toBranch.id;
          db.branchTransfers.unshift(trf);

          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: fromBranchId,
            action: 'Staff Branch Transfer Approved',
            resourceType: 'BranchTransfer',
            resourceId: trf.transferRef,
            summary: `Supervisor ${req.staffUser!.name} transferred ${member.name} (${member.staffCode}) from ${trf.fromBranchName} to ${trf.toBranchName}. Reason: ${cleanReason}`,
            ipAddress: req.ip,
          });
          return trf;
        });
        res.status(201).json({ transfer });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Staff branch transfer failed.' });
      }
    }
  );

  router.post(
    '/staff/transfers/guest',
    requireStaff(['Supervisor']),
    async (req: AuthedRequest, res) => {
      const { reservationId, toBranchId, targetRoomId, reason } = req.body ?? {};
      const cleanReason = sanitizePlainText(reason, 280);
      if (!reservationId || !toBranchId || cleanReason.length < 4) {
        res.status(400).json({ error: 'Select guest reservation, receiving branch, and transfer reason.' });
        return;
      }
      try {
        const transfer = await withTransaction((db) => {
          const reservation = db.reservations.find((r) => r.id === reservationId);
          if (!reservation) throw new Error('Guest reservation not found.');
          if (reservation.status !== 'Checked In' && reservation.status !== 'Confirmed') {
            throw new Error('Only active Confirmed or Checked-In guests can be transferred between branches.');
          }
          const toBranch = db.branches.find((b) => b.id === toBranchId && b.active);
          if (!toBranch) throw new Error('Receiving branch is not found or inactive.');
          const fromBranchId = reservation.branchId || 'br_vi';
          if (fromBranchId === toBranchId) {
            throw new Error('Guest is already registered at the selected receiving branch.');
          }
          const fromBranch = db.branches.find((b) => b.id === fromBranchId);

          const receivingRoom = targetRoomId
            ? db.rooms.find(
                (r) =>
                  r.id === targetRoomId &&
                  r.branchId === toBranch.id &&
                  (r.status === 'Available' || r.status === 'Inspected')
              )
            : db.rooms.find(
                (r) =>
                  r.branchId === toBranch.id &&
                  (r.status === 'Available' || r.status === 'Inspected')
              );

          if (!receivingRoom) {
            throw new Error(`No available room found at ${toBranch.name} to receive this guest.`);
          }

          const nowIso = new Date().toISOString();
          const oldRoom = db.rooms.find((r) => r.id === reservation.roomId);
          if (oldRoom && oldRoom.activeReservationId === reservation.id) {
            oldRoom.status = reservation.status === 'Checked In' ? 'Awaiting Cleaning' : 'Available';
            oldRoom.activeReservationId = null;
            oldRoom.activeFolioId = null;
            oldRoom.activeRfidCardId = null;
            oldRoom.notes = `Guest transferred to ${toBranch.name} (${receivingRoom.roomNumber}).`;
          }

          // Revoke old branch RFID keycards (historical log preserved)
          for (const card of db.rfidCards) {
            if (card.reservationId === reservation.id && card.status === 'Active') {
              card.status = card.boundRoomId === oldRoom?.id ? 'Standby' : 'Revoked';
              card.lockSyncStatus = 'Deactivated';
              card.revokedAt = nowIso;
              card.roomId = null;
              card.roomNumber = null;
              card.reservationId = null;
              card.guestName = null;
              card.expiresAt = null;
            }
          }

          // Move active reservation & folio continuity to receiving branch while keeping old branch ledger history untouched
          reservation.branchId = toBranch.id;
          reservation.roomId = receivingRoom.id;
          reservation.roomNumber = receivingRoom.roomNumber;

          receivingRoom.status = reservation.status === 'Checked In' ? 'Occupied' : 'Reserved';
          receivingRoom.activeReservationId = reservation.id;
          receivingRoom.activeFolioId = reservation.folioId;
          receivingRoom.notes = `Transferred from ${fromBranch?.name || fromBranchId} · ${cleanReason}`;

          let balanceNgn = 0;
          if (reservation.folioId) {
            const folio = db.folios.find((f) => f.id === reservation.folioId);
            if (folio) {
              folio.branchId = toBranch.id;
              folio.roomId = receivingRoom.id;
              folio.roomNumber = receivingRoom.roomNumber;
              balanceNgn = folio.balanceNgn;
            }
          }

          if (typeof db.counters.transfer !== 'number') {
            db.counters.transfer = db.branchTransfers.length + 1;
          }
          const seq = db.counters.transfer++;
          const trf: BranchTransferRecord = {
            id: `trf_${Date.now()}_${seq}`,
            transferRef: `TRF-2611-${String(seq).padStart(2, '0')}`,
            transferType: 'Guest',
            subjectId: reservation.id,
            subjectName: reservation.guestName,
            fromBranchId,
            fromBranchName: fromBranch?.name || fromBranchId,
            toBranchId: toBranch.id,
            toBranchName: toBranch.name,
            effectiveDate: getLagosDateString(),
            reason: cleanReason,
            folioId: reservation.folioId,
            reservationId: reservation.id,
            transferredBalanceNgn: balanceNgn,
            newRoomNumber: receivingRoom.roomNumber,
            status: 'Approved & Completed',
            initiatedByStaffId: req.staffUser!.id,
            initiatedByName: req.staffUser!.name,
            approvedByStaffId: req.staffUser!.id,
            approvedByName: req.staffUser!.name,
            createdAt: nowIso,
            resolvedAt: nowIso,
          };
          db.branchTransfers.unshift(trf);

          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: fromBranchId,
            action: 'Guest Branch Transfer Approved',
            resourceType: 'BranchTransfer',
            resourceId: trf.transferRef,
            summary: `Supervisor ${req.staffUser!.name} transferred guest ${reservation.guestName} (${reservation.bookingRef}) to ${toBranch.name} Rm ${receivingRoom.roomNumber} with ₦${balanceNgn.toLocaleString('en-NG')} carried balance.`,
            ipAddress: req.ip,
          });
          return trf;
        });
        res.status(201).json({ transfer });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Guest transfer failed.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // AUTOMATED 2:00 PM CHECKOUT & STAY EXTENSION WORKFLOW
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/reservations/run-auto-checkout',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist']),
    async (req: AuthedRequest, res) => {
      try {
        const count = await withTransaction((db) => applyAutomatedCheckoutSweepOnDb(db));
        res.json({ processedCount: count });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Auto-checkout sweep failed.' });
      }
    }
  );

  router.post(
    '/staff/reservations/:id/extend',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist']),
    async (req: AuthedRequest, res) => {
      const { additionalDays, reason } = req.body ?? {};
      const days = Math.round(Number(additionalDays || 0));
      const cleanReason = sanitizePlainText(reason || 'Guest stay extension requested at reception', 240);
      if (days < 1 || days > 30) {
        res.status(400).json({ error: 'Additional days must be between 1 and 30.' });
        return;
      }

      try {
        const outcome = await withTransaction((db) => {
          const reservation = db.reservations.find((r) => r.id === req.params.id);
          if (!reservation) throw new Error('Reservation not found.');
          if (reservation.status !== 'Checked In' && reservation.status !== 'Confirmed') {
            throw new Error('Only Confirmed or Checked-In stays can be extended.');
          }

          const prevDate = reservation.checkOutDate;
          const prevCutoff = reservation.scheduledCheckOutAt || buildScheduledCheckOutIso(prevDate);
          const newDate = addDaysToDateString(prevDate, days);
          const newCutoff = buildScheduledCheckOutIso(newDate);
          const extraCharge = days * reservation.nightlyRateNgn;
          const nowIso = new Date().toISOString();
          const requiresApproval = days > 3 && req.staffUser!.role === 'Receptionist';

          if (!Array.isArray(reservation.extensions)) reservation.extensions = [];
          const extRec: StayExtensionRecord = {
            id: `ext_${Date.now()}`,
            extensionRef: `EXT-${reservation.bookingRef}-${reservation.extensions.length + 1}`,
            additionalDays: days,
            previousCheckOutDate: prevDate,
            newCheckOutDate: newDate,
            previousScheduledCheckOutAt: prevCutoff,
            newScheduledCheckOutAt: newCutoff,
            additionalChargeNgn: extraCharge,
            reason: cleanReason,
            status: requiresApproval ? 'Pending Approval' : 'Approved & Applied',
            requestedByStaffId: req.staffUser!.id,
            requestedByName: req.staffUser!.name,
            authorizedByName: requiresApproval ? null : req.staffUser!.name,
            createdAt: nowIso,
            resolvedAt: requiresApproval ? null : nowIso,
          };
          reservation.extensions.unshift(extRec);

          if (requiresApproval) {
            // Do NOT silently extend checkout date or RFID keycard when approval is pending!
            reservation.extensionStatus = 'Pending Approval';
            const aprSeq = db.counters.approval++;
            db.approvals.unshift({
              id: `apr_${Date.now()}_${aprSeq}`,
              branchId: reservation.branchId || 'br_vi',
              reqRef: `APR-2611-${String(aprSeq).padStart(2, '0')}`,
              requestType: 'Stay Extension',
              department: 'Front Desk',
              title: `Stay Extension +${days} days (${reservation.guestName} · Rm ${reservation.roomNumber})`,
              description: `Extend ${reservation.bookingRef} from ${prevDate} to ${newDate} (+₦${extraCharge.toLocaleString('en-NG')}). Reason: ${cleanReason}`,
              amountNgn: extraCharge,
              targetId: `${reservation.id}:${extRec.id}`,
              requestedByStaffId: req.staffUser!.id,
              requestedByName: req.staffUser!.name,
              status: 'Pending',
              reviewedByName: null,
              reviewNotes: '',
              createdAt: nowIso,
              resolvedAt: null,
            });
            recordSecurityAudit(db, {
              actorStaffId: req.staffUser!.id,
              actorName: req.staffUser!.name,
              actorRole: req.staffUser!.role,
              branchId: reservation.branchId || 'br_vi',
              action: 'Stay Extension Queued for Approval',
              resourceType: 'Reservation',
              resourceId: reservation.bookingRef,
              summary: `Requested +${days} day extension awaiting authorization; RFID cutoff remains ${prevCutoff}.`,
              ipAddress: req.ip,
            });
            return { reservation, extension: extRec, pendingApproval: true };
          }

          // Approved / Direct Reception Extension (<= 3 days or Supervisor/Admin)
          reservation.checkOutDate = newDate;
          reservation.scheduledCheckOutAt = newCutoff;
          reservation.nights += days;
          reservation.roomSubtotalNgn += extraCharge;
          reservation.extensionStatus = 'Extended';

          // Update RFID keycard expiration (do not deactivate when valid extension exists)
          for (const card of db.rfidCards) {
            if (card.reservationId === reservation.id && (card.status === 'Active' || card.status === 'Expired')) {
              card.status = 'Active';
              card.autoExpired = false;
              card.revokedAt = null;
              card.expiresAt = newCutoff;
            }
          }

          if (reservation.folioId) {
            const txSeq = db.counters.tx++;
            const txRef = `TX-${String(txSeq).padStart(4, '0')}`;
            db.folioEntries.unshift({
              id: `fe_${Date.now()}_${txSeq}`,
              branchId: reservation.branchId || 'br_vi',
              folioId: reservation.folioId,
              entryType: 'Charge',
              department: 'Accommodation',
              salesPoint: 'Front Desk',
              description: `Stay Extension (+${days} nights to ${newDate} 2:00 PM WAT)`,
              amountNgn: extraCharge,
              paymentMethod: 'N/A',
              transactionRef: txRef,
              staffId: req.staffUser!.id,
              staffName: req.staffUser!.name,
              createdAt: nowIso,
            });
            recalculateFolio(db, reservation.folioId);
          }

          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: reservation.branchId || 'br_vi',
            action: 'Stay Extension Applied & RFID Extended',
            resourceType: 'Reservation',
            resourceId: reservation.bookingRef,
            summary: `Extended ${reservation.guestName} (Rm ${reservation.roomNumber}) by +${days} day(s) to ${newDate} 14:00 WAT (+₦${extraCharge.toLocaleString('en-NG')}).`,
            ipAddress: req.ip,
          });
          return { reservation, extension: extRec, pendingApproval: false };
        });

        res.json(outcome);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to extend stay.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // DAMAGED, EXPIRED & UNUSABLE STOCK (AUDITOR EXCLUSIVE WRITE-OFF APPROVAL)
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/inventory/damaged',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Inventory', 'Cost Control', 'Waiter']),
    async (req: AuthedRequest, res) => {
      const { itemId, category, quantity, location, dateIdentified, reason, evidenceName, evidenceDataUrl } =
        req.body ?? {};
      const qty = Math.max(0, Number(quantity || 0));
      const cleanReason = sanitizePlainText(reason, 320);
      if (!itemId || qty <= 0 || cleanReason.length < 4) {
        res.status(400).json({ error: 'Select stock item, positive quantity, and detailed reason.' });
        return;
      }
      try {
        const report = await withTransaction((db) => {
          const item = db.inventoryItems.find((i) => i.id === itemId);
          if (!item) throw new Error('Inventory item not found.');
          const loc = location === 'Department' ? 'Department' : 'Central Store';
          const available = loc === 'Department' ? item.departmentStock : item.storeStock;
          if (qty > available) {
            throw new Error(`Reported quantity (${qty}) exceeds current ${loc} stock (${available} ${item.unit}).`);
          }
          if (typeof db.counters.damaged !== 'number') {
            db.counters.damaged = db.damagedStockReports.length + 1;
          }
          const seq = db.counters.damaged++;
          const created = {
            id: `dmg_${Date.now()}_${seq}`,
            reportRef: `DMG-2611-${String(seq).padStart(2, '0')}`,
            branchId: item.branchId || req.staffUser!.branchId || 'br_vi',
            itemId: item.id,
            itemName: item.name,
            sku: item.sku,
            category: (['Damaged', 'Expired', 'Spoiled', 'Missing / Unaccounted', 'Unusable'].includes(category)
              ? category
              : 'Damaged') as 'Damaged' | 'Expired' | 'Spoiled' | 'Missing / Unaccounted' | 'Unusable',
            quantity: qty,
            unit: item.unit,
            location: loc as 'Central Store' | 'Department',
            department: item.department,
            dateIdentified: dateIdentified || getLagosDateString(),
            reason: cleanReason,
            reportedByStaffId: req.staffUser!.id,
            reportedByName: req.staffUser!.name,
            evidenceName: sanitizePlainText(evidenceName || 'Inspection Evidence Attached', 140),
            evidenceDataUrl: typeof evidenceDataUrl === 'string' && evidenceDataUrl.startsWith('data:image/')
              ? evidenceDataUrl.slice(0, 250000)
              : '',
            estimatedValueNgn: Math.round(qty * item.unitCostNgn),
            status: 'Pending Audit Approval' as const,
            reviewedByStaffId: null,
            reviewedByName: null,
            reviewNote: '',
            rejectionReason: '',
            createdAt: new Date().toISOString(),
            resolvedAt: null,
          };
          // Do NOT deduct inventory automatically; waits for Auditor write-off approval
          db.damagedStockReports.unshift(created);
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: created.branchId,
            action: 'Damaged/Expired Stock Reported',
            resourceType: 'DamagedStockReport',
            resourceId: created.reportRef,
            summary: `Flagged ${qty} ${item.unit} of ${item.name} (${created.category}) worth ₦${created.estimatedValueNgn.toLocaleString('en-NG')} for Auditor approval.`,
            ipAddress: req.ip,
          });
          return created;
        });
        res.status(201).json({ report });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to submit damaged stock report.' });
      }
    }
  );

  router.post(
    '/staff/inventory/damaged/:id/review',
    requireStaff(['Auditor']),
    async (req: AuthedRequest, res) => {
      const { decision, reviewNote, rejectionReason } = req.body ?? {};
      if (decision !== 'Approve' && decision !== 'Reject') {
        res.status(400).json({ error: 'Decision must be Approve or Reject.' });
        return;
      }
      if (decision === 'Reject' && sanitizePlainText(rejectionReason, 240).length < 4) {
        res.status(400).json({ error: 'Provide a clear reason when rejecting a stock write-off.' });
        return;
      }
      try {
        const report = await withTransaction((db) => {
          const target = db.damagedStockReports.find((d) => d.id === req.params.id);
          if (!target) throw new Error('Damaged stock report not found.');
          if (target.status !== 'Pending Audit Approval') {
            throw new Error(`Report ${target.reportRef} has already been resolved.`);
          }
          const nowIso = new Date().toISOString();
          target.reviewedByStaffId = req.staffUser!.id;
          target.reviewedByName = req.staffUser!.name;
          target.reviewNote = sanitizePlainText(reviewNote || '', 280);
          target.resolvedAt = nowIso;

          if (decision === 'Reject') {
            target.status = 'Rejected';
            target.rejectionReason = sanitizePlainText(rejectionReason, 280);
            recordSecurityAudit(db, {
              actorStaffId: req.staffUser!.id,
              actorName: req.staffUser!.name,
              actorRole: req.staffUser!.role,
              branchId: target.branchId,
              action: 'Damaged Stock Write-Off Rejected',
              resourceType: 'DamagedStockReport',
              resourceId: target.reportRef,
              summary: `Auditor rejected write-off ${target.reportRef} (${target.itemName}): ${target.rejectionReason}`,
              ipAddress: req.ip,
            });
            return target;
          }

          // Auditor Approval -> deduct stock and log Write-Off movement + audit trail
          const item = db.inventoryItems.find((i) => i.id === target.itemId);
          if (!item) throw new Error('Linked inventory item not found.');
          const prevStock = target.location === 'Department' ? item.departmentStock : item.storeStock;
          if (target.quantity > prevStock) {
            throw new Error(`Insufficient ${target.location} balance to write off ${target.quantity} ${item.unit}.`);
          }
          const nextStock = prevStock - target.quantity;
          if (target.location === 'Department') {
            item.departmentStock = nextStock;
          } else {
            item.storeStock = nextStock;
            item.currentStock = nextStock;
          }
          target.status = 'Approved & Written Off';

          const dmgShiftDate = getLagosShiftDateFromIso(nowIso);
          const dmgOpenShift = db.shiftReports.find(
            (s) => s.staffId === req.staffUser!.id && s.shiftDate === dmgShiftDate && s.status === 'Open'
          );
          db.inventoryMovements.unshift({
            id: `imv_dmg_${Date.now()}`,
            branchId: target.branchId,
            itemId: item.id,
            itemName: item.name,
            department: target.department,
            location: target.location,
            movementType: 'Write-Off',
            quantityDelta: -target.quantity,
            previousStock: prevStock,
            newStock: nextStock,
            reference: target.reportRef,
            unitCostNgn: item.unitCostNgn,
            notes: `Auditor approved ${target.category} write-off: ${target.reason}`,
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            shiftDate: dmgShiftDate,
            shiftRef: dmgOpenShift?.shiftRef || `24H-${dmgShiftDate}`,
            issuedTo: `${target.department} (${target.location})`,
            createdAt: nowIso,
          });

          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: target.branchId,
            action: 'Damaged Stock Write-Off Approved',
            resourceType: 'DamagedStockReport',
            resourceId: target.reportRef,
            summary: `Auditor ${req.staffUser!.name} approved write-off of ${target.quantity} ${target.unit} ${target.itemName} (₦${target.estimatedValueNgn.toLocaleString('en-NG')}) from ${target.location}.`,
            ipAddress: req.ip,
          });

          return target;
        });
        res.json({ report });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to review damaged stock report.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // MARKET LISTS (COST CONTROL & STORE)
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/cost-control/market-lists',
    requireStaff(['Cost Control', 'Inventory', 'Supervisor', 'Administrator', 'Super Administrator']),
    async (req: AuthedRequest, res) => {
      const { title, department, listDate, items } = req.body ?? {};
      if (!title || !Array.isArray(items) || items.length === 0) {
        res.status(400).json({ error: 'Market list title and at least one item line are required.' });
        return;
      }
      try {
        const list = await withTransaction((db) => {
          if (typeof db.counters.marketList !== 'number') {
            db.counters.marketList = db.marketLists.length + 1;
          }
          const seq = db.counters.marketList++;
          const normalized = items.map((line: any) => ({
            itemName: sanitizePlainText(line.itemName, 120),
            inventoryItemId: line.inventoryItemId || null,
            unit: sanitizePlainText(line.unit || 'units', 30),
            qty: Math.max(0.1, Number(line.qty || 1)),
            marketPriceNgn: Math.max(0, Math.round(Number(line.marketPriceNgn || 0))),
            actualPaidPriceNgn: Math.max(0, Math.round(Number(line.actualPaidPriceNgn || line.marketPriceNgn || 0))),
            supplierName: sanitizePlainText(line.supplierName || 'Local Wholesale Market', 100),
          }));
          const totalEstimatedNgn = Math.round(
            normalized.reduce((s, i) => s + i.qty * i.marketPriceNgn, 0)
          );
          const totalActualNgn = Math.round(
            normalized.reduce((s, i) => s + i.qty * i.actualPaidPriceNgn, 0)
          );
          const created = {
            id: `mkt_${Date.now()}_${seq}`,
            listRef: `MKT-2611-${String(seq).padStart(2, '0')}`,
            branchId: req.staffUser!.branchId || 'br_vi',
            title: sanitizePlainText(title, 140),
            department: (department || 'Restaurant') as DepartmentName,
            listDate: listDate || getLagosDateString(),
            items: normalized,
            totalEstimatedNgn,
            totalActualNgn,
            varianceNgn: totalActualNgn - totalEstimatedNgn,
            status:
              req.staffUser!.role === 'Cost Control'
                ? ('Verified by Cost Control' as const)
                : ('Draft' as const),
            createdByName: req.staffUser!.name,
            verifiedByName: req.staffUser!.role === 'Cost Control' ? req.staffUser!.name : null,
            createdAt: new Date().toISOString(),
          };
          db.marketLists.unshift(created);
          return created;
        });
        res.status(201).json({ marketList: list });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save market list.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // CORPORATE & GROUP ACCOUNTS
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/corporate-accounts',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist']),
    async (req: AuthedRequest, res) => {
      const {
        organizationName,
        contactPerson,
        contactEmail,
        contactPhone,
        agreedRateDiscountPct,
        creditLimitNgn,
        paymentTerms,
        surchargeType,
        surchargePct,
        surchargeFixedNgn,
        surchargeNgn,
        surchargeDescription,
        notes,
      } = req.body ?? {};
      const cleanOrg = sanitizePlainText(organizationName, 140);
      if (!cleanOrg) {
        res.status(400).json({ error: 'Corporate organization name is required.' });
        return;
      }
      try {
        const account = await withTransaction((db) => {
          if (typeof db.counters.corporate !== 'number') {
            db.counters.corporate = 1002;
          }
          const seq = db.counters.corporate++;
          const resolvedType: SurchargeType =
            ['None', 'Percentage', 'Fixed', 'Both'].includes(surchargeType)
              ? surchargeType
              : Number(surchargeNgn || surchargeFixedNgn || 0) > 0
                ? 'Fixed'
                : 'None';
          const cleanPct =
            resolvedType === 'Percentage' || resolvedType === 'Both'
              ? Math.max(0, Math.min(100, Number(surchargePct || 0)))
              : 0;
          const cleanFixed =
            resolvedType === 'Fixed' || resolvedType === 'Both'
              ? Math.max(0, Math.round(Number(surchargeFixedNgn ?? surchargeNgn ?? 0)))
              : 0;
          const nowIso = new Date().toISOString();

          const created: CorporateAccount = {
            id: `corp_${Date.now()}_${seq}`,
            accountNumber: `CORP-${seq}`,
            branchId: req.staffUser!.branchId || 'br_vi',
            organizationName: cleanOrg,
            contactPerson: sanitizePlainText(contactPerson || 'Corporate Admin', 100),
            contactEmail: sanitizePlainText(contactEmail || '', 120),
            contactPhone: sanitizePlainText(contactPhone || '', 40),
            agreedRateDiscountPct: Math.max(0, Math.min(50, Number(agreedRateDiscountPct || 0))),
            creditLimitNgn: Math.max(0, Math.round(Number(creditLimitNgn || 2000000))),
            paymentTerms: (['Net 15', 'Net 30', 'Prepaid', 'On Checkout'].includes(paymentTerms)
              ? paymentTerms
              : 'Net 15') as CorporateAccount['paymentTerms'],
            surchargeType: resolvedType,
            surchargePct: cleanPct,
            surchargeFixedNgn: cleanFixed,
            surchargeNgn: cleanFixed,
            surchargeDescription: sanitizePlainText(surchargeDescription || '', 160),
            surchargeUpdatedByName: req.staffUser!.name,
            surchargeUpdatedAt: nowIso,
            status: 'Active',
            notes: sanitizePlainText(notes || '', 280),
            createdByName: req.staffUser!.name,
            createdAt: nowIso,
          };
          db.corporateAccounts.unshift(created);
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: created.branchId,
            action: 'Corporate Account Created',
            resourceType: 'CorporateAccount',
            resourceId: created.accountNumber,
            summary: `Registered corporate account ${created.organizationName} (${created.accountNumber}, surcharge: ${resolvedType} ${cleanPct}% / ₦${cleanFixed.toLocaleString('en-NG')}).`,
            ipAddress: req.ip,
          });
          return created;
        });
        res.status(201).json({ account });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create corporate account.' });
      }
    }
  );

  router.patch(
    '/staff/corporate-accounts/:id',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor']),
    async (req: AuthedRequest, res) => {
      if (
        req.staffUser!.role === 'Supervisor' &&
        req.staffUser!.supervisorUnit !== 'Front Desk & Rooms' &&
        req.staffUser!.supervisorUnit !== 'Finance & Accounts'
      ) {
        res.status(403).json({ error: 'Only authorized Front Desk / Finance / Admin staff can modify corporate surcharge terms.' });
        return;
      }
      const {
        agreedRateDiscountPct,
        creditLimitNgn,
        paymentTerms,
        surchargeType,
        surchargePct,
        surchargeFixedNgn,
        surchargeDescription,
        status,
        notes,
      } = req.body ?? {};
      try {
        const account = await withTransaction((db) => {
          const corp = db.corporateAccounts.find((c) => c.id === req.params.id);
          if (!corp) throw new Error('Corporate account not found.');
          const nowIso = new Date().toISOString();

          if (agreedRateDiscountPct !== undefined) {
            corp.agreedRateDiscountPct = Math.max(0, Math.min(50, Number(agreedRateDiscountPct || 0)));
          }
          if (creditLimitNgn !== undefined) {
            corp.creditLimitNgn = Math.max(0, Math.round(Number(creditLimitNgn || 0)));
          }
          if (['Net 15', 'Net 30', 'Prepaid', 'On Checkout'].includes(paymentTerms)) {
            corp.paymentTerms = paymentTerms;
          }
          if (['Active', 'Suspended'].includes(status)) {
            corp.status = status;
          }
          if (notes !== undefined) corp.notes = sanitizePlainText(notes, 280);

          if (surchargeType !== undefined || surchargePct !== undefined || surchargeFixedNgn !== undefined) {
            const resolvedType: SurchargeType = ['None', 'Percentage', 'Fixed', 'Both'].includes(surchargeType)
              ? surchargeType
              : corp.surchargeType || 'None';
            const cleanPct =
              resolvedType === 'Percentage' || resolvedType === 'Both'
                ? Math.max(0, Math.min(100, Number(surchargePct ?? corp.surchargePct ?? 0)))
                : 0;
            const cleanFixed =
              resolvedType === 'Fixed' || resolvedType === 'Both'
                ? Math.max(0, Math.round(Number(surchargeFixedNgn ?? corp.surchargeFixedNgn ?? 0)))
                : 0;
            corp.surchargeType = resolvedType;
            corp.surchargePct = cleanPct;
            corp.surchargeFixedNgn = cleanFixed;
            corp.surchargeNgn = cleanFixed;
            if (surchargeDescription !== undefined) {
              corp.surchargeDescription = sanitizePlainText(surchargeDescription, 160);
            }
            corp.surchargeUpdatedByName = req.staffUser!.name;
            corp.surchargeUpdatedAt = nowIso;

            db.activityLogs.unshift({
              id: `act_cs_${Date.now()}`,
              branchId: corp.branchId,
              action: 'Corporate Account Surcharge Updated',
              department: 'Finance',
              actorName: req.staffUser!.name,
              actorRole: req.staffUser!.role,
              details: `${corp.organizationName} (${corp.accountNumber}): Surcharge set to ${resolvedType} (${cleanPct}% + ₦${cleanFixed.toLocaleString('en-NG')})`,
              createdAt: nowIso,
            });
            recordSecurityAudit(db, {
              actorStaffId: req.staffUser!.id,
              actorName: req.staffUser!.name,
              actorRole: req.staffUser!.role,
              branchId: corp.branchId,
              action: 'Corporate Surcharge Policy Configured',
              resourceType: 'CorporateAccount',
              resourceId: corp.accountNumber,
              summary: `Updated surcharge terms on ${corp.organizationName}: ${resolvedType} (${cleanPct}% + ₦${cleanFixed.toLocaleString('en-NG')}).`,
              ipAddress: req.ip,
            });
          }
          return corp;
        });
        res.json({ account });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update corporate account.' });
      }
    }
  );

  function applySurchargeToFolioRecord(
    db: HotelDatabase,
    folio: Folio,
    params: {
      surchargeType: SurchargeType;
      surchargePct: number;
      surchargeFixedNgn: number;
      description?: string;
      note?: string;
    },
    actor: StaffUser,
    ipAddress?: string
  ): Folio {
    const nowIso = new Date().toISOString();
    const prevType: SurchargeType = folio.surchargeType || 'None';
    const prevPct = folio.surchargePct || 0;
    const prevFixed = folio.surchargeFixedNgn || 0;

    // Remove existing active corporate surcharge line(s) from this folio before recomputing on base subtotal
    db.folioEntries = db.folioEntries.filter(
      (e) => !(e.folioId === folio.id && e.isCorporateSurcharge)
    );

    const baseSubtotalNgn = db.folioEntries
      .filter((e) => e.folioId === folio.id && e.voidStatus !== 'Voided' && e.entryType === 'Charge')
      .reduce((sum, e) => sum + e.amountNgn, 0);

    const calc = computeCorporateSurcharge(
      baseSubtotalNgn,
      params.surchargeType,
      params.surchargePct,
      params.surchargeFixedNgn
    );
    const cleanDesc =
      sanitizePlainText(params.description || folio.surchargeDescription || 'Corporate Folio Surcharge', 140) ||
      'Corporate Folio Surcharge';

    folio.surchargeType = params.surchargeType;
    folio.surchargePct = params.surchargeType === 'Percentage' || params.surchargeType === 'Both' ? params.surchargePct : 0;
    folio.surchargeFixedNgn = params.surchargeType === 'Fixed' || params.surchargeType === 'Both' ? params.surchargeFixedNgn : 0;
    folio.surchargeAmountNgn = calc.totalAmountNgn;
    folio.surchargeDescription = cleanDesc;
    folio.surchargeUpdatedByName = actor.name;
    folio.surchargeUpdatedAt = nowIso;

    if (!Array.isArray(folio.surchargeAuditLog)) folio.surchargeAuditLog = [];
    folio.surchargeAuditLog.unshift({
      id: `slog_${Date.now()}`,
      previousType: prevType,
      previousPct: prevPct,
      previousFixedNgn: prevFixed,
      newType: folio.surchargeType,
      newPct: folio.surchargePct,
      newFixedNgn: folio.surchargeFixedNgn,
      calculatedAmountNgn: calc.totalAmountNgn,
      subtotalNgn: baseSubtotalNgn,
      note: sanitizePlainText(params.note || '', 180),
      actorStaffId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      createdAt: nowIso,
    });

    if (params.surchargeType !== 'None' && calc.totalAmountNgn > 0) {
      const rateLabel = formatSurchargeRateLabel(
        folio.surchargeType,
        folio.surchargePct,
        folio.surchargeFixedNgn,
        calc.pctAmountNgn
      );
      db.folioEntries.push({
        id: `fe_cs_${Date.now()}`,
        branchId: folio.branchId || 'br_vi',
        folioId: folio.id,
        entryType: 'Charge',
        department: 'Other Services',
        salesPoint: 'Front Desk',
        description: `Corporate Surcharge [${rateLabel}]: ${cleanDesc}`,
        amountNgn: calc.totalAmountNgn,
        paymentMethod: 'Corporate Account',
        transactionRef: `${folio.corporateAccountNumber || folio.folioNumber}-SUR`,
        staffId: actor.id,
        staffName: actor.name,
        isCorporateSurcharge: true,
        surchargeMeta: {
          type: folio.surchargeType,
          pct: folio.surchargePct,
          fixedNgn: folio.surchargeFixedNgn,
          subtotalNgn: baseSubtotalNgn,
        },
        createdAt: nowIso,
      });
    }

    recalculateFolio(db, folio.id);

    db.activityLogs.unshift({
      id: `act_fsur_${Date.now()}`,
      branchId: folio.branchId || 'br_vi',
      action: 'Corporate Folio Surcharge Updated',
      department: 'Front Desk',
      actorName: actor.name,
      actorRole: actor.role,
      details: `${folio.folioNumber} (${folio.guestName}): ${params.surchargeType} (${folio.surchargePct}% on ₦${baseSubtotalNgn.toLocaleString('en-NG')} + ₦${folio.surchargeFixedNgn.toLocaleString('en-NG')}) = ₦${calc.totalAmountNgn.toLocaleString('en-NG')}`,
      createdAt: nowIso,
    });

    recordSecurityAudit(db, {
      actorStaffId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      branchId: folio.branchId || 'br_vi',
      action: 'Folio Corporate Surcharge Modified',
      resourceType: 'Folio',
      resourceId: folio.folioNumber,
      summary: `Applied ${params.surchargeType} surcharge (₦${calc.totalAmountNgn.toLocaleString('en-NG')}) on ${folio.folioNumber}.`,
      ipAddress,
    });

    return folio;
  }

  router.patch(
    '/staff/folios/:id/surcharge',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor']),
    async (req: AuthedRequest, res) => {
      if (
        req.staffUser!.role === 'Supervisor' &&
        req.staffUser!.supervisorUnit !== 'Front Desk & Rooms' &&
        req.staffUser!.supervisorUnit !== 'Finance & Accounts'
      ) {
        res.status(403).json({
          error: 'Only authorized Administrators or Front Desk/Finance Supervisors may configure folio surcharges.',
        });
        return;
      }
      const { surchargeType, surchargePct, surchargeFixedNgn, surchargeDescription, note } = req.body ?? {};
      const resolvedType: SurchargeType = ['None', 'Percentage', 'Fixed', 'Both'].includes(surchargeType)
        ? surchargeType
        : 'Fixed';
      try {
        const folio = await withTransaction((db) => {
          const target = db.folios.find((f) => f.id === req.params.id);
          if (!target) throw new Error('Guest folio not found.');
          if (target.status === 'Closed') throw new Error('Cannot alter surcharge on a closed folio.');
          return applySurchargeToFolioRecord(
            db,
            target,
            {
              surchargeType: resolvedType,
              surchargePct: Math.max(0, Math.min(100, Number(surchargePct || 0))),
              surchargeFixedNgn: Math.max(0, Math.round(Number(surchargeFixedNgn || 0))),
              description: surchargeDescription,
              note,
            },
            req.staffUser!,
            req.ip
          );
        });
        res.json({ folio });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update folio surcharge.' });
      }
    }
  );

  router.post(
    '/staff/corporate-accounts/:id/link-folio',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist']),
    async (req: AuthedRequest, res) => {
      const { folioId, applyAgreedDiscount, applySurcharge } = req.body ?? {};
      if (!folioId) {
        res.status(400).json({ error: 'folioId is required.' });
        return;
      }
      try {
        const result = await withTransaction((db) => {
          const corp = db.corporateAccounts.find((c) => c.id === req.params.id);
          if (!corp) throw new Error('Corporate account not found.');
          const folio = db.folios.find((f) => f.id === folioId);
          if (!folio) throw new Error('Guest folio not found.');
          if (folio.status === 'Closed') throw new Error('Cannot link a closed folio.');

          folio.corporateAccountId = corp.id;
          folio.corporateAccountNumber = corp.accountNumber;
          folio.corporateOrganizationName = corp.organizationName;
          const reservation = db.reservations.find((r) => r.id === folio.reservationId);
          if (reservation) {
            reservation.corporateAccountId = corp.id;
            reservation.corporateAccountNumber = corp.accountNumber;
            reservation.corporateOrganizationName = corp.organizationName;
          }

          const nowIso = new Date().toISOString();
          if (applyAgreedDiscount && corp.agreedRateDiscountPct > 0 && folio.totalChargesNgn > 0) {
            const discAmt = Math.round((folio.totalChargesNgn * corp.agreedRateDiscountPct) / 100);
            db.folioEntries.unshift({
              id: `fe_cd_${Date.now()}`,
              branchId: folio.branchId || corp.branchId,
              folioId: folio.id,
              entryType: 'Discount',
              department: 'Accommodation',
              salesPoint: 'Front Desk',
              description: `Corporate Agreed Discount (${corp.agreedRateDiscountPct}% · ${corp.accountNumber})`,
              amountNgn: discAmt,
              paymentMethod: 'Corporate Account',
              transactionRef: `${corp.accountNumber}-DISC`,
              staffId: req.staffUser!.id,
              staffName: req.staffUser!.name,
              createdAt: nowIso,
            });
          }

          if (applySurcharge) {
            const corpType: SurchargeType =
              corp.surchargeType || ((corp.surchargeNgn || 0) > 0 ? 'Fixed' : 'None');
            const corpPct = corp.surchargePct || 0;
            const corpFixed = corp.surchargeFixedNgn ?? corp.surchargeNgn ?? 0;
            if (corpType !== 'None' && (corpPct > 0 || corpFixed > 0)) {
              applySurchargeToFolioRecord(
                db,
                folio,
                {
                  surchargeType: corpType,
                  surchargePct: corpPct,
                  surchargeFixedNgn: corpFixed,
                  description: corp.surchargeDescription || `Corporate Surcharge (${corp.accountNumber})`,
                  note: `Inherited corporate terms from ${corp.accountNumber}`,
                },
                req.staffUser!,
                req.ip
              );
            }
          }

          recalculateFolio(db, folio.id);
          return folio;
        });
        res.json({ folio: result });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to link folio.' });
      }
    }
  );

  router.post(
    '/staff/corporate-accounts/:id/group-payment',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist']),
    async (req: AuthedRequest, res) => {
      const { paymentMethod, referenceNote, allocations, terminalPayment } = req.body ?? {};
      if (!Array.isArray(allocations) || allocations.length === 0) {
        res.status(400).json({ error: 'Specify at least one guest folio allocation.' });
        return;
      }
      try {
        const payment = await withTransaction((db) => {
          const corp = db.corporateAccounts.find((c) => c.id === req.params.id);
          if (!corp) throw new Error('Corporate account not found.');
          const cleanNote = sanitizePlainText(referenceNote || '', 220);

          if (typeof db.counters.corpPay !== 'number') db.counters.corpPay = 1002;
          const seq = db.counters.corpPay++;
          const paymentRef = `CORP-PAY-${seq}`;
          const nowIso = new Date().toISOString();
          const method = (['Cash', 'POS', 'Bank Transfer', 'Corporate Account', 'Complimentary', 'Other'].includes(paymentMethod)
            ? paymentMethod
            : 'Bank Transfer') as PaymentMethod;

          const normalizedAllocations: Array<{
            folioId: string;
            folioNumber: string;
            guestName: string;
            roomNumber: string;
            allocatedNgn: number;
          }> = [];
          let totalAmountNgn = 0;

          for (const alloc of allocations) {
            const amt = Math.round(Number(alloc.amountNgn || 0));
            if (amt <= 0) continue;
            const folio = db.folios.find(
              (f) => f.id === alloc.folioId && f.corporateAccountId === corp.id
            );
            if (!folio) throw new Error(`Folio ${alloc.folioId} is not linked to ${corp.organizationName}.`);
            if (folio.status === 'Closed') {
              throw new Error(`Folio ${folio.folioNumber} is already closed and cannot accept new postings.`);
            }
            if (amt > folio.balanceNgn) {
              throw new Error(
                `Allocation ₦${amt.toLocaleString('en-NG')} exceeds outstanding balance (₦${folio.balanceNgn.toLocaleString('en-NG')}) on ${folio.folioNumber}.`
              );
            }

            db.folioEntries.unshift({
              id: `fe_cp_${Date.now()}_${folio.id}`,
              branchId: folio.branchId || corp.branchId,
              folioId: folio.id,
              entryType: 'Payment',
              department: 'Front Desk',
              salesPoint: 'Front Desk',
              description: `Corporate Group Settlement (${corp.organizationName} · ${paymentRef})`,
              amountNgn: amt,
              paymentMethod: method,
              transactionRef: paymentRef,
              corporatePaymentRef: paymentRef,
              terminalPayment: method === 'POS' ? terminalPayment : undefined,
              staffId: req.staffUser!.id,
              staffName: req.staffUser!.name,
              createdAt: nowIso,
            });
            recalculateFolio(db, folio.id);

            normalizedAllocations.push({
              folioId: folio.id,
              folioNumber: folio.folioNumber,
              guestName: folio.guestName,
              roomNumber: folio.roomNumber,
              allocatedNgn: amt,
            });
            totalAmountNgn += amt;
          }

          if (totalAmountNgn <= 0 || normalizedAllocations.length === 0) {
            throw new Error('Enter positive allocation amounts for at least one folio.');
          }

          const created = {
            id: `cpay_${Date.now()}_${seq}`,
            paymentRef,
            branchId: corp.branchId,
            corporateAccountId: corp.id,
            corporateAccountNumber: corp.accountNumber,
            organizationName: corp.organizationName,
            totalAmountNgn,
            paymentMethod: method,
            terminalPayment: method === 'POS' ? terminalPayment : undefined,
            referenceNote: cleanNote || `Consolidated group settlement across ${normalizedAllocations.length} folios`,
            allocations: normalizedAllocations,
            postedByStaffId: req.staffUser!.id,
            postedByName: req.staffUser!.name,
            createdAt: nowIso,
          };
          db.corporatePayments.unshift(created);

          const txSeq = db.counters.tx++;
          db.ledgerTransactions.unshift({
            id: `tx_cp_${Date.now()}_${txSeq}`,
            branchId: corp.branchId,
            txRef: paymentRef,
            dateLagos: getLagosDateString(),
            department: 'Front Desk',
            salesPoint: 'Front Desk',
            txType: 'Revenue',
            paymentMethod: method,
            amountNgn: totalAmountNgn,
            description: `Corporate Group Payment (${corp.organizationName} · ${normalizedAllocations.length} folios)`,
            folioId: null,
            reservationId: null,
            corporateAccountId: corp.id,
            terminalPayment: method === 'POS' ? terminalPayment : undefined,
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            createdAt: nowIso,
          });

          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: corp.branchId,
            action: 'Corporate Group Payment Allocated',
            resourceType: 'CorporatePayment',
            resourceId: paymentRef,
            summary: `Posted ₦${totalAmountNgn.toLocaleString('en-NG')} (${method}) for ${corp.organizationName} across ${normalizedAllocations.length} guest folios.`,
            ipAddress: req.ip,
          });
          return created;
        });
        res.status(201).json({ payment });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to post corporate payment.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // EVENTS & HALL MANAGEMENT (FRONT DESK SUPERVISOR / ADMIN)
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/events',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor']),
    async (req: AuthedRequest, res) => {
      const {
        hallId,
        clientName,
        clientPhone,
        clientEmail,
        organizationName,
        eventType,
        eventDate,
        startTime,
        endTime,
        durationHours,
        guestCount,
        serviceLines,
        notes,
      } = req.body ?? {};
      if (!hallId || !clientName || !eventDate || !Array.isArray(serviceLines) || serviceLines.length === 0) {
        res.status(400).json({ error: 'Hall, client name, event date, and at least one service line are required.' });
        return;
      }
      try {
        const booking = await withTransaction((db) => {
          const hall = db.halls.find((h) => h.id === hallId);
          if (!hall) throw new Error('Selected event hall not found.');
          const conflict = db.eventBookings.find(
            (eb) =>
              eb.hallId === hall.id &&
              eb.eventDate === eventDate &&
              eb.status !== 'Cancelled'
          );
          if (conflict) {
            throw new Error(`${hall.name} already has booking ${conflict.eventRef} on ${eventDate}.`);
          }
          if (typeof db.counters.event !== 'number') db.counters.event = db.eventBookings.length + 1;
          const seq = db.counters.event++;
          const normalizedLines: EventServiceLine[] = serviceLines.map((l: any, idx: number) => ({
            id: `esl_${Date.now()}_${idx}`,
            category: l.category || 'Hall Rental',
            department: (l.category === 'Food & Catering'
              ? 'Restaurant'
              : l.category === 'Drinks & Beverages'
                ? 'Bar'
                : l.category === 'Accommodation'
                  ? 'Accommodation'
                  : l.category === 'Laundry'
                    ? 'Laundry'
                    : l.category === 'Hall Rental'
                      ? 'Events/Hall'
                      : 'Other Services') as DepartmentName,
            description: sanitizePlainText(l.description || l.category, 160),
            amountNgn: Math.max(0, Math.round(Number(l.amountNgn || 0))),
            paidNgn: 0,
          }));
          const totalCostNgn = normalizedLines.reduce((s, l) => s + l.amountNgn, 0);
          const created: EventBooking = {
            id: `evt_${Date.now()}_${seq}`,
            eventRef: `EVT-2611-${String(seq).padStart(2, '0')}`,
            branchId: hall.branchId,
            hallId: hall.id,
            hallName: hall.name,
            hallCapacity: hall.capacity,
            clientName: sanitizePlainText(clientName, 120),
            clientPhone: sanitizePlainText(clientPhone || '', 40),
            clientEmail: sanitizePlainText(clientEmail || '', 120),
            organizationName: sanitizePlainText(organizationName || '', 120),
            eventType: sanitizePlainText(eventType || 'Corporate Event', 100),
            eventDate,
            startTime: startTime || '09:00',
            endTime: endTime || '18:00',
            durationHours: Math.max(1, Number(durationHours || 8)),
            guestCount: Math.max(1, Number(guestCount || 50)),
            status: 'Confirmed',
            serviceLines: normalizedLines,
            totalCostNgn,
            amountPaidNgn: 0,
            outstandingBalanceNgn: totalCostNgn,
            payments: [],
            notes: sanitizePlainText(notes || '', 280),
            createdByStaffId: req.staffUser!.id,
            createdByName: req.staffUser!.name,
            createdAt: new Date().toISOString(),
          };
          db.eventBookings.unshift(created);
          return created;
        });
        res.status(201).json({ booking });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create event booking.' });
      }
    }
  );

  router.post(
    '/staff/events/:id/payments',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor']),
    async (req: AuthedRequest, res) => {
      const { paymentMethod, allocations, terminalPayment } = req.body ?? {};
      if (!Array.isArray(allocations) || allocations.length === 0) {
        res.status(400).json({ error: 'Specify payment allocations for one or more event service lines.' });
        return;
      }
      try {
        const booking = await withTransaction((db) => {
          const target = db.eventBookings.find((e) => e.id === req.params.id);
          if (!target) throw new Error('Event booking not found.');
          const method = (['Cash', 'POS', 'Bank Transfer', 'Corporate Account', 'Complimentary', 'Other'].includes(paymentMethod)
            ? paymentMethod
            : 'Bank Transfer') as PaymentMethod;
          const nowIso = new Date().toISOString();
          const receiptRef = `EVT-RCP-${Date.now().toString().slice(-4)}`;

          const applied: Array<{
            serviceLineId: string;
            category: string;
            department: DepartmentName;
            amountNgn: number;
          }> = [];
          let paymentTotal = 0;

          for (const alloc of allocations) {
            const amt = Math.round(Number(alloc.amountNgn || 0));
            if (amt <= 0) continue;
            const line = target.serviceLines.find((s) => s.id === alloc.serviceLineId);
            if (!line) throw new Error('Event service line not found.');
            const remaining = line.amountNgn - line.paidNgn;
            if (amt > remaining) {
              throw new Error(
                `Payment ₦${amt.toLocaleString('en-NG')} exceeds remaining balance (₦${remaining.toLocaleString('en-NG')}) on ${line.category}.`
              );
            }
            line.paidNgn += amt;
            paymentTotal += amt;
            applied.push({
              serviceLineId: line.id,
              category: line.category,
              department: line.department,
              amountNgn: amt,
            });

            // Post ONE departmental revenue transaction per service line so revenue is allocated cleanly without duplication
            const txSeq = db.counters.tx++;
            db.ledgerTransactions.unshift({
              id: `tx_evt_${Date.now()}_${txSeq}`,
              branchId: target.branchId,
              txRef: `${receiptRef}-${line.department.slice(0, 3).toUpperCase()}`,
              dateLagos: getLagosDateString(),
              department: line.department,
              salesPoint: 'Events & Hall',
              txType: 'Revenue',
              paymentMethod: method,
              amountNgn: amt,
              description: `${target.eventRef} (${target.clientName}) — ${line.category} Allocation`,
              folioId: null,
              reservationId: null,
              sourceEventId: target.id,
              terminalPayment: method === 'POS' ? terminalPayment : undefined,
              staffId: req.staffUser!.id,
              staffName: req.staffUser!.name,
              createdAt: nowIso,
            });
          }

          if (paymentTotal <= 0) throw new Error('Total payment allocation must be greater than zero.');

          target.payments.unshift({
            id: `evpay_${Date.now()}`,
            receiptRef,
            amountNgn: paymentTotal,
            paymentMethod: method,
            terminalPayment: method === 'POS' ? terminalPayment : undefined,
            allocations: applied,
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            createdAt: nowIso,
          });
          target.amountPaidNgn = target.serviceLines.reduce((s, l) => s + l.paidNgn, 0);
          target.outstandingBalanceNgn = Math.max(0, target.totalCostNgn - target.amountPaidNgn);
          if (target.outstandingBalanceNgn === 0) target.status = 'Completed';
          else target.status = 'Deposit Paid';

          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: target.branchId,
            action: 'Event Payment Allocated to Departments',
            resourceType: 'EventBooking',
            resourceId: target.eventRef,
            summary: `Posted ₦${paymentTotal.toLocaleString('en-NG')} (${method}) on ${target.eventRef} allocated across ${applied.length} department(s).`,
            ipAddress: req.ip,
          });
          return target;
        });
        res.json({ booking });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to post event payment.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // REDESIGNED SHIFT REVIEW, TRANSACTION FLAGGING & AUTHORIZED ADJUSTMENTS
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/shifts/:id/review',
    requireStaff(['Auditor', 'Supervisor', 'Super Administrator', 'Administrator']),
    async (req: AuthedRequest, res) => {
      const { decision, comment, flaggedTransactionRefs } = req.body ?? {};
      const cleanComment = sanitizePlainText(comment || '', 320);
      try {
        const shift = await withTransaction((db) => {
          const target = db.shiftReports.find((s) => s.id === req.params.id);
          if (!target) throw new Error('Shift record not found.');
          target.status =
            decision === 'Clarification Requested' ? 'Clarification Requested' : 'Reviewed';
          target.reviewedByStaffId = req.staffUser!.id;
          target.reviewedByName = req.staffUser!.name;
          target.reviewedAt = new Date().toISOString();
          target.reviewComment = cleanComment || 'Shift reconciliation & channel receipts reviewed.';
          if (Array.isArray(flaggedTransactionRefs)) {
            target.flaggedTransactionRefs = flaggedTransactionRefs.map(String);
          }
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: target.branchId || 'br_vi',
            action: `Shift Record ${target.status}`,
            resourceType: 'ShiftReport',
            resourceId: target.shiftRef,
            summary: `${req.staffUser!.name} (${req.staffUser!.role}) marked ${target.shiftRef} as ${target.status}. ${cleanComment}`,
            ipAddress: req.ip,
          });
          return target;
        });
        res.json({ shift });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to review shift.' });
      }
    }
  );

  router.post(
    '/staff/shifts/:id/flag-tx',
    requireStaff(['Auditor', 'Supervisor', 'Super Administrator', 'Administrator']),
    async (req: AuthedRequest, res) => {
      const { txRef, comment } = req.body ?? {};
      const cleanComment = sanitizePlainText(comment || '', 260);
      if (!txRef || cleanComment.length < 4) {
        res.status(400).json({ error: 'Transaction reference and flagging comment are required.' });
        return;
      }
      try {
        const result = await withTransaction((db) => {
          const shift = db.shiftReports.find((s) => s.id === req.params.id);
          if (!shift) throw new Error('Shift record not found.');
          const tx = db.ledgerTransactions.find((t) => t.txRef === txRef || t.id === txRef);
          if (tx) {
            tx.flaggedForAudit = true;
            tx.flagComment = `${req.staffUser!.name}: ${cleanComment}`;
          }
          if (!Array.isArray(shift.flaggedTransactionRefs)) shift.flaggedTransactionRefs = [];
          if (!shift.flaggedTransactionRefs.includes(txRef)) {
            shift.flaggedTransactionRefs.push(txRef);
          }

          const auditSeq = db.counters.audit++;
          db.auditFindings.unshift({
            id: `aud_tx_${Date.now()}_${auditSeq}`,
            branchId: shift.branchId || 'br_vi',
            auditRef: `AUD-2611-${String(auditSeq).padStart(2, '0')}`,
            shiftDate: shift.shiftDate,
            category: 'Shift Variance',
            severity: 'High',
            targetRef: txRef,
            department: shift.department,
            title: `Suspicious Shift Transaction Flagged (${txRef})`,
            notes: `${req.staffUser!.name} flagged receipt ${txRef} on shift ${shift.shiftRef}: ${cleanComment}`,
            status: 'Open',
            auditorStaffId: req.staffUser!.id,
            auditorName: req.staffUser!.name,
            resolvedByName: null,
            createdAt: new Date().toISOString(),
            resolvedAt: null,
          });
          return shift;
        });
        res.json({ shift: result });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to flag transaction.' });
      }
    }
  );

  router.post(
    '/staff/shifts/:id/adjust',
    requireStaff(['Auditor', 'Supervisor', 'Super Administrator']),
    async (req: AuthedRequest, res) => {
      const { field, newValueNgn, reason } = req.body ?? {};
      const cleanReason = sanitizePlainText(reason, 260);
      if (
        !['declaredCashNgn', 'declaredPosNgn', 'declaredTransferNgn', 'declaredOtherNgn'].includes(field) ||
        cleanReason.length < 4
      ) {
        res.status(400).json({ error: 'Valid collection field and adjustment reason are required.' });
        return;
      }
      try {
        const shift = await withTransaction((db) => {
          const target = db.shiftReports.find((s) => s.id === req.params.id);
          if (!target) throw new Error('Shift record not found.');
          const prevVal = Number((target as any)[field] || 0);
          const nextVal = Math.max(0, Math.round(Number(newValueNgn || 0)));
          (target as any)[field] = nextVal;

          const expectedCollections =
            target.expectedCashNgn +
            target.expectedPosNgn +
            target.expectedTransferNgn +
            (target.expectedOtherNgn || 0);
          const declaredCollections =
            target.declaredCashNgn +
            target.declaredPosNgn +
            target.declaredTransferNgn +
            (target.declaredOtherNgn || 0);
          target.varianceNgn = declaredCollections - expectedCollections;

          if (!Array.isArray(target.adjustments)) target.adjustments = [];
          const adjRef = `SADJ-${Date.now().toString().slice(-5)}`;
          target.adjustments.unshift({
            id: `sadj_${Date.now()}`,
            adjustmentRef: adjRef,
            field,
            previousValueNgn: prevVal,
            newValueNgn: nextVal,
            reason: cleanReason,
            adjustedByStaffId: req.staffUser!.id,
            adjustedByName: req.staffUser!.name,
            adjustedByRole: req.staffUser!.role,
            createdAt: new Date().toISOString(),
          });

          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: target.branchId || 'br_vi',
            action: 'Authorized Shift Adjustment Applied',
            resourceType: 'ShiftReport',
            resourceId: target.shiftRef,
            summary: `Adjusted ${field} on ${target.shiftRef} from ₦${prevVal.toLocaleString('en-NG')} to ₦${nextVal.toLocaleString('en-NG')}. Reason: ${cleanReason}`,
            ipAddress: req.ip,
          });
          return target;
        });
        res.json({ shift });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to apply shift adjustment.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // INVENTORY PURCHASE REQUESTS (4-STAGE SEQUENTIAL APPROVAL + CONVERSION + NOTIFICATIONS)
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/inventory/purchase-requests',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Inventory', 'Cost Control']),
    async (req: AuthedRequest, res) => {
      const { itemId, itemName, unit, department, quantity, estimatedUnitCostNgn, supplierName, reason, dateNeeded } =
        req.body ?? {};
      const qty = Math.max(0, Math.round(Number(quantity || 0)));
      const unitCost = Math.max(0, Math.round(Number(estimatedUnitCostNgn || 0)));
      const cleanReason = sanitizePlainText(reason, 320);

      if ((!itemId && !sanitizePlainText(itemName, 120)) || qty <= 0 || unitCost <= 0 || cleanReason.length < 4) {
        res.status(400).json({
          error: 'Item, positive quantity, estimated unit cost, and detailed justification reason are required.',
        });
        return;
      }

      try {
        const purchaseRequest = await withTransaction((db) => {
          if (!Array.isArray(db.purchaseRequests)) db.purchaseRequests = [];
          if (typeof db.counters.purchaseReq !== 'number') {
            db.counters.purchaseReq = db.purchaseRequests.length + 1;
          }
          const linkedItem = itemId ? db.inventoryItems.find((i) => i.id === itemId) : undefined;
          const resolvedName = linkedItem ? linkedItem.name : sanitizePlainText(itemName, 120);
          const resolvedUnit = linkedItem ? linkedItem.unit : sanitizePlainText(unit || 'units', 30) || 'units';
          const resolvedDept = (linkedItem ? linkedItem.department : department || 'Inventory') as DepartmentName;
          const seq = db.counters.purchaseReq++;
          const prRef = `PR-2611-${String(seq).padStart(2, '0')}`;
          const nowIso = new Date().toISOString();
          const estimatedTotalNgn = Math.round(qty * unitCost);
          const branchId = linkedItem?.branchId || req.staffUser!.branchId || 'br_vi';

          const created: PurchaseRequest = {
            id: `pr_${Date.now()}_${seq}`,
            prRef,
            branchId,
            itemId: linkedItem ? linkedItem.id : null,
            itemName: resolvedName,
            sku: linkedItem?.sku,
            unit: resolvedUnit,
            department: resolvedDept,
            quantity: qty,
            estimatedUnitCostNgn: unitCost,
            estimatedTotalNgn,
            supplierName: sanitizePlainText(supplierName || '', 120),
            reason: cleanReason,
            dateNeeded: dateNeeded || getLagosDateString(),
            requestedByStaffId: req.staffUser!.id,
            requestedByName: req.staffUser!.name,
            status: 'Pending',
            currentStage: 'Auditor',
            auditTrail: [
              {
                id: `prat_${Date.now()}`,
                stage: 'Auditor',
                action: 'Submitted',
                actorStaffId: req.staffUser!.id,
                actorName: req.staffUser!.name,
                actorRole: req.staffUser!.role,
                comment: cleanReason,
                createdAt: nowIso,
              },
            ],
            createdAt: nowIso,
            updatedAt: nowIso,
          };

          db.purchaseRequests.unshift(created);
          pushStaffNotification(db, {
            branchId,
            category: 'Purchase Request',
            title: `Purchase Request ${prRef} Awaiting Auditor Review`,
            message: `${req.staffUser!.name} requested ${qty} ${resolvedUnit} of ${resolvedName} (₦${estimatedTotalNgn.toLocaleString('en-NG')}).`,
            targetRoles: ['Auditor'],
            targetDepartment: 'Inventory',
            targetTab: 'inventory',
            resourceType: 'PurchaseRequest',
            resourceId: created.id,
          });
          db.activityLogs.unshift({
            id: `act_pr_${Date.now()}`,
            branchId,
            action: 'Purchase Request Created',
            department: resolvedDept,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `${prRef}: ${qty} ${resolvedUnit} ${resolvedName} (₦${estimatedTotalNgn.toLocaleString('en-NG')}) queued for Auditor approval.`,
            createdAt: nowIso,
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId,
            action: 'Inventory Purchase Request Submitted',
            resourceType: 'PurchaseRequest',
            resourceId: prRef,
            summary: `Submitted ${prRef} (${qty} ${resolvedUnit} ${resolvedName}, ₦${estimatedTotalNgn.toLocaleString('en-NG')}) to sequential chain.`,
            ipAddress: req.ip,
          });
          return created;
        });
        res.status(201).json({ purchaseRequest });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create purchase request.' });
      }
    }
  );

  router.post(
    '/staff/inventory/purchase-requests/:id/review',
    requireStaff(['Auditor', 'Cost Control', 'Administrator', 'Supervisor', 'General Manager', 'Super Administrator']),
    async (req: AuthedRequest, res) => {
      const { decision, comment } = req.body ?? {};
      if (decision !== 'Approve' && decision !== 'Reject') {
        res.status(400).json({ error: 'Decision must be Approve or Reject.' });
        return;
      }
      const cleanComment = sanitizePlainText(comment || '', 300);
      if (decision === 'Reject' && cleanComment.length < 4) {
        res.status(400).json({ error: 'A mandatory comment (at least 4 characters) is required when rejecting a purchase request.' });
        return;
      }

      try {
        const purchaseRequest = await withTransaction((db) => {
          const target = (db.purchaseRequests || []).find((p) => p.id === req.params.id);
          if (!target) throw new Error('Purchase request not found.');
          if (target.status === 'Approved' || target.status === 'Rejected') {
            throw new Error(`Purchase request ${target.prRef} is already ${target.status}.`);
          }

          const actor = req.staffUser!;
          const stage = target.currentStage;
          let authorized = false;
          if (stage === 'Auditor') {
            authorized = actor.role === 'Auditor';
          } else if (stage === 'Cost Control') {
            authorized = actor.role === 'Cost Control';
          } else if (stage === 'Admin-Finance') {
            authorized =
              actor.role === 'Administrator' ||
              (actor.role === 'Supervisor' && actor.supervisorUnit === 'Finance & Accounts');
          } else if (stage === 'General Manager') {
            authorized = actor.role === 'General Manager';
          }
          if (!authorized) {
            throw new Error(
              `Stage "${stage}" requires ${stage} authorization. Current role (${actor.role}) cannot sign off on this stage.`
            );
          }

          const nowIso = new Date().toISOString();
          target.auditTrail.push({
            id: `prat_${Date.now()}_${target.auditTrail.length + 1}`,
            stage,
            action: decision === 'Approve' ? 'Approved' : 'Rejected',
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            comment: cleanComment || `Approved at ${stage} stage.`,
            createdAt: nowIso,
          });
          target.updatedAt = nowIso;

          if (decision === 'Reject') {
            target.status = 'Rejected';
            pushStaffNotification(db, {
              branchId: target.branchId,
              category: 'Purchase Request',
              title: `${target.prRef} Rejected at ${stage}`,
              message: `${actor.name} (${stage}) rejected ${target.itemName}: ${cleanComment}`,
              targetRoles: ['Inventory', 'Supervisor', 'Administrator'],
              targetDepartment: target.department,
              targetTab: 'inventory',
              resourceType: 'PurchaseRequest',
              resourceId: target.id,
            });
          } else {
            const stageOrder: PurchaseRequestStage[] = [
              'Auditor',
              'Cost Control',
              'Admin-Finance',
              'General Manager',
              'Completed',
            ];
            const idx = stageOrder.indexOf(stage);
            const nextStage = stageOrder[idx + 1] || 'Completed';
            target.currentStage = nextStage;

            if (nextStage === 'Completed') {
              target.status = 'Approved';
              pushStaffNotification(db, {
                branchId: target.branchId,
                category: 'Purchase Request',
                title: `${target.prRef} Fully Approved — Ready for PO / Store Receipt`,
                message: `General Manager gave final approval for ${target.quantity} ${target.unit} ${target.itemName}.`,
                targetRoles: ['Inventory', 'Supervisor', 'Administrator', 'Super Administrator'],
                targetDepartment: 'Inventory',
                targetTab: 'inventory',
                resourceType: 'PurchaseRequest',
                resourceId: target.id,
              });
            } else {
              target.status = 'Partially Approved';
              const nextRoles: StaffRole[] =
                nextStage === 'Cost Control'
                  ? ['Cost Control']
                  : nextStage === 'Admin-Finance'
                    ? ['Administrator', 'Supervisor']
                    : ['General Manager'];
              pushStaffNotification(db, {
                branchId: target.branchId,
                category: 'Purchase Request',
                title: `${target.prRef} Cleared ${stage} → Awaiting ${nextStage}`,
                message: `${target.quantity} ${target.unit} ${target.itemName} (₦${target.estimatedTotalNgn.toLocaleString('en-NG')}) requires ${nextStage} approval.`,
                targetRoles: nextRoles,
                targetDepartment: 'Inventory',
                targetTab: 'inventory',
                resourceType: 'PurchaseRequest',
                resourceId: target.id,
              });
            }
          }

          db.activityLogs.unshift({
            id: `act_prr_${Date.now()}`,
            branchId: target.branchId,
            action: `Purchase Request ${decision === 'Approve' ? 'Stage Approved' : 'Rejected'}`,
            department: target.department,
            actorName: actor.name,
            actorRole: actor.role,
            details: `${target.prRef} (${stage}): ${decision}${cleanComment ? ` — ${cleanComment}` : ''}`,
            createdAt: nowIso,
          });
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: target.branchId,
            action: `Purchase Request ${decision} (${stage})`,
            resourceType: 'PurchaseRequest',
            resourceId: target.prRef,
            summary: `${actor.name} (${actor.role}) recorded ${decision} at ${stage} on ${target.prRef}. Status: ${target.status}.`,
            ipAddress: req.ip,
          });

          return target;
        });
        res.json({ purchaseRequest });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to review purchase request.';
        const statusCode = msg.includes('requires ') || msg.includes('cannot sign off') ? 403 : 400;
        res.status(statusCode).json({ error: msg });
      }
    }
  );

  router.post(
    '/staff/inventory/purchase-requests/:id/convert-to-po',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Inventory']),
    async (req: AuthedRequest, res) => {
      try {
        const result = await withTransaction((db) => {
          const pr = (db.purchaseRequests || []).find((p) => p.id === req.params.id);
          if (!pr) throw new Error('Purchase request not found.');
          if (pr.status !== 'Approved') {
            throw new Error(
              `Purchase request ${pr.prRef} is ${pr.status} (Stage: ${pr.currentStage}). Final General Manager approval is required before PO conversion.`
            );
          }
          if (pr.convertedPoId) {
            throw new Error(`Purchase request ${pr.prRef} has already been converted to ${pr.convertedPoRef}.`);
          }
          const poSeq = db.counters.po++;
          const poRef = `PO-2611-${String(poSeq).padStart(2, '0')}`;
          const nowIso = new Date().toISOString();

          const po = {
            id: `po_${Date.now()}_${poSeq}`,
            branchId: pr.branchId,
            poRef,
            supplierName: pr.supplierName || 'Approved Hotel Vendor',
            department: pr.department,
            description: `From ${pr.prRef}: ${pr.quantity} ${pr.unit} ${pr.itemName} — ${pr.reason}`,
            amountNgn: pr.estimatedTotalNgn,
            status: 'Approved' as const,
            createdByName: req.staffUser!.name,
            approvedByName: 'General Manager (4-Stage PR)',
            createdAt: nowIso,
          };
          db.purchaseCommitments.unshift(po);
          pr.convertedPoId = po.id;
          pr.convertedPoRef = poRef;
          pr.updatedAt = nowIso;
          pr.auditTrail.push({
            id: `prat_${Date.now()}`,
            stage: 'Completed',
            action: 'Converted to PO',
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            comment: `Converted approved request to Purchase Commitment ${poRef} (₦${pr.estimatedTotalNgn.toLocaleString('en-NG')}).`,
            createdAt: nowIso,
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: pr.branchId,
            action: 'Purchase Request Converted to PO',
            resourceType: 'PurchaseRequest',
            resourceId: pr.prRef,
            summary: `Converted approved ${pr.prRef} to ${poRef} (₦${pr.estimatedTotalNgn.toLocaleString('en-NG')}).`,
            ipAddress: req.ip,
          });
          return { purchaseRequest: pr, purchaseCommitment: po };
        });
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to convert purchase request.' });
      }
    }
  );

  router.post(
    '/staff/inventory/purchase-requests/:id/receive',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Inventory']),
    async (req: AuthedRequest, res) => {
      if (
        req.staffUser!.role === 'Supervisor' &&
        req.staffUser!.supervisorUnit !== 'Inventory & Store'
      ) {
        res.status(403).json({ error: 'Only Central Store & Inventory staff can receive purchase requests into store.' });
        return;
      }
      const { actualUnitCostNgn, supplierName, notes } = req.body ?? {};
      try {
        const result = await withTransaction((db) => {
          const pr = (db.purchaseRequests || []).find((p) => p.id === req.params.id);
          if (!pr) throw new Error('Purchase request not found.');
          if (pr.status !== 'Approved') {
            throw new Error(
              `Purchase request ${pr.prRef} is ${pr.status} (Stage: ${pr.currentStage}). Only fully approved requests can be received into Central Store stock.`
            );
          }
          if (pr.receivedGrnRef) {
            throw new Error(`Purchase request ${pr.prRef} was already received under ${pr.receivedGrnRef}.`);
          }
          const nowIso = new Date().toISOString();
          const grnRef = generateNextGrnNumber(db);
          const finalCost = actualUnitCostNgn ? Math.max(1, Math.round(Number(actualUnitCostNgn))) : pr.estimatedUnitCostNgn;
          const vendor = sanitizePlainText(supplierName || pr.supplierName || 'Approved Vendor', 120);
          const cleanNotes = sanitizePlainText(notes || `Received from approved ${pr.prRef}`, 200);

          let inv = pr.itemId ? db.inventoryItems.find((i) => i.id === pr.itemId) : undefined;
          if (!inv) {
            inv = {
              id: `inv_${Date.now()}`,
              branchId: pr.branchId,
              sku: pr.sku || `SKU-${Date.now().toString().slice(-5)}`,
              name: pr.itemName,
              department: pr.department,
              unit: pr.unit,
              storeStock: 0,
              departmentStock: 0,
              currentStock: 0,
              reorderLevel: Math.max(5, Math.floor(pr.quantity / 2)),
              departmentReorderLevel: 3,
              unitCostNgn: finalCost,
            };
            db.inventoryItems.push(inv);
            pr.itemId = inv.id;
          }

          const prevStore = inv.storeStock ?? 0;
          inv.storeStock = prevStore + pr.quantity;
          inv.currentStock = inv.storeStock;
          inv.unitCostNgn = finalCost;

          const prShiftDate = getLagosShiftDateFromIso(nowIso);
          const prOpenShift = db.shiftReports.find(
            (s) => s.staffId === req.staffUser!.id && s.shiftDate === prShiftDate && s.status === 'Open'
          );
          const mvId = `imv_pr_${Date.now()}`;
          db.inventoryMovements.unshift({
            id: mvId,
            branchId: pr.branchId,
            itemId: inv.id,
            itemName: inv.name,
            department: inv.department,
            location: 'Central Store',
            movementType: 'Restock',
            quantityDelta: pr.quantity,
            previousStock: prevStore,
            newStock: inv.storeStock,
            reference: grnRef,
            supplierName: vendor,
            unitCostNgn: finalCost,
            notes: cleanNotes,
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            shiftDate: prShiftDate,
            shiftRef: prOpenShift?.shiftRef || `24H-${prShiftDate}`,
            issuedTo: 'Central Store',
            createdAt: nowIso,
          });

          const totalValueNgn = pr.quantity * finalCost;
          const grn: GoodsReceivedNote = {
            id: `grn_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
            grnNumber: grnRef,
            branchId: pr.branchId,
            supplierName: vendor,
            source: 'Purchase Request',
            purchaseRequestId: pr.id,
            purchaseRequestRef: pr.prRef,
            receivedDate: getLagosDateString(),
            items: [
              {
                itemId: inv.id,
                sku: inv.sku,
                itemName: inv.name,
                department: inv.department,
                unit: inv.unit,
                quantity: pr.quantity,
                unitCostNgn: finalCost,
                lineTotalNgn: totalValueNgn,
                previousStoreStock: prevStore,
                newStoreStock: inv.storeStock,
              },
            ],
            totalUnits: pr.quantity,
            totalValueNgn,
            notes: cleanNotes,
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
                note: `Received ${pr.quantity} ${inv.unit} ${inv.name} from ${vendor} via ${pr.prRef}.`,
                createdAt: nowIso,
              },
            ],
          };
          if (!Array.isArray(db.goodsReceivedNotes)) db.goodsReceivedNotes = [];
          db.goodsReceivedNotes.unshift(grn);

          pr.receivedGrnRef = grnRef;
          pr.updatedAt = nowIso;
          pr.auditTrail.push({
            id: `prat_${Date.now()}`,
            stage: 'Completed',
            action: 'Received to Store',
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            comment: `Received ${pr.quantity} ${pr.unit} into Central Store via ${grnRef} from ${vendor}.`,
            createdAt: nowIso,
          });

          db.activityLogs.unshift({
            id: `act_prrcv_${Date.now()}`,
            branchId: pr.branchId,
            action: 'Approved Purchase Request Received to Store',
            department: 'Inventory',
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `${pr.prRef} → ${grnRef}: +${pr.quantity} ${pr.unit} ${inv.name} added to Central Store`,
            createdAt: nowIso,
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: pr.branchId,
            action: 'GRN Issued from Purchase Request',
            resourceType: 'GoodsReceivedNote',
            resourceId: grnRef,
            summary: `Generated ${grnRef} from ${pr.prRef} (${pr.quantity} ${inv.unit} ${inv.name}, ₦${totalValueNgn.toLocaleString('en-NG')}).`,
            ipAddress: req.ip,
          });
          return { purchaseRequest: pr, grnRef, grn, item: inv };
        });
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to receive purchase request.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // GRN CONTROLLED VOIDING (REQUEST BY STOREKEEPER -> AUDITOR APPROVAL ONLY)
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/inventory/grn/:id/request-void',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Inventory']),
    async (req: AuthedRequest, res) => {
      if (
        req.staffUser!.role === 'Supervisor' &&
        req.staffUser!.supervisorUnit !== 'Inventory & Store'
      ) {
        res.status(403).json({ error: 'Only Central Store & Inventory staff can request a GRN void.' });
        return;
      }
      const cleanReason = sanitizePlainText(req.body?.reason || '', 260);
      if (cleanReason.length < 5) {
        res.status(400).json({ error: 'Provide a clear void request reason (minimum 5 characters) for Auditor review.' });
        return;
      }
      try {
        const grn = await withTransaction((db) => {
          const target = (db.goodsReceivedNotes || []).find((g) => g.id === req.params.id);
          if (!target) throw new Error('Goods Received Note not found.');
          if (target.status === 'Voided') {
            throw new Error(`${target.grnNumber} has already been permanently voided.`);
          }
          if (target.status === 'Void Requested') {
            throw new Error(`${target.grnNumber} already has a pending void request awaiting Auditor review.`);
          }
          const nowIso = new Date().toISOString();
          target.status = 'Void Requested';
          target.voidRequest = {
            reason: cleanReason,
            requestedByStaffId: req.staffUser!.id,
            requestedByName: req.staffUser!.name,
            requestedByRole: req.staffUser!.role,
            requestedAt: nowIso,
          };
          target.auditTrail.push({
            id: `grna_${Date.now()}`,
            action: 'Void Requested',
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            note: cleanReason,
            createdAt: nowIso,
          });

          pushStaffNotification(db, {
            branchId: target.branchId || 'br_vi',
            category: 'Inventory',
            title: `GRN Void Authorization Needed (${target.grnNumber})`,
            message: `${req.staffUser!.name} (${req.staffUser!.role}) requested to void ${target.grnNumber} (${target.supplierName}, ₦${target.totalValueNgn.toLocaleString('en-NG')}): "${cleanReason}".`,
            targetRoles: ['Auditor'],
            targetTab: 'audit',
            resourceType: 'GoodsReceivedNote',
            resourceId: target.grnNumber,
          });

          db.activityLogs.unshift({
            id: `act_grnvr_${Date.now()}`,
            branchId: target.branchId || 'br_vi',
            action: 'GRN Void Requested',
            department: 'Inventory',
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `${target.grnNumber} flagged for Auditor void review: ${cleanReason}`,
            createdAt: nowIso,
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: target.branchId || 'br_vi',
            action: 'GRN Void Requested',
            resourceType: 'GoodsReceivedNote',
            resourceId: target.grnNumber,
            summary: `Requested Auditor authorization to void ${target.grnNumber} (₦${target.totalValueNgn.toLocaleString('en-NG')}): ${cleanReason}`,
            ipAddress: req.ip,
          });
          return target;
        });
        res.json({ grn });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to submit GRN void request.' });
      }
    }
  );

  router.post(
    '/staff/inventory/grn/:id/resolve-void',
    requireStaff(['Auditor']),
    async (req: AuthedRequest, res) => {
      const { decision, comment } = req.body ?? {};
      if (!['Approve', 'Reject'].includes(decision)) {
        res.status(400).json({ error: 'Decision must be Approve or Reject.' });
        return;
      }
      const cleanComment = sanitizePlainText(comment || '', 260);
      if (decision === 'Reject' && cleanComment.length < 4) {
        res.status(400).json({ error: 'Auditor rejection requires a clear comment (minimum 4 characters).' });
        return;
      }
      try {
        const result = await withTransaction((db) => {
          const target = (db.goodsReceivedNotes || []).find((g) => g.id === req.params.id);
          if (!target) throw new Error('Goods Received Note not found.');
          if (target.status !== 'Void Requested') {
            throw new Error(`${target.grnNumber} is currently ${target.status} and has no pending void request.`);
          }
          const nowIso = new Date().toISOString();
          const reversalMovementIds: string[] = [];

          if (decision === 'Approve') {
            // Verify sufficient Central Store stock exists for every GRN item before reversing
            for (const line of target.items) {
              const inv = db.inventoryItems.find((i) => i.id === line.itemId);
              if (!inv) {
                throw new Error(`Cannot reverse ${target.grnNumber}: inventory item ${line.itemName} no longer exists.`);
              }
              const currentStore = inv.storeStock ?? 0;
              if (currentStore < line.quantity) {
                throw new Error(
                  `Cannot void ${target.grnNumber}: ${line.itemName} only has ${currentStore} ${inv.unit} remaining in Central Store, which is less than the ${line.quantity} ${inv.unit} received on this GRN.`
                );
              }
            }

            const shiftDate = getLagosShiftDateFromIso(nowIso);
            const openShift = db.shiftReports.find(
              (s) => s.staffId === req.staffUser!.id && s.shiftDate === shiftDate && s.status === 'Open'
            );

            target.items.forEach((line, idx) => {
              const inv = db.inventoryItems.find((i) => i.id === line.itemId)!;
              const prevStore = inv.storeStock ?? 0;
              inv.storeStock = prevStore - line.quantity;
              inv.currentStock = inv.storeStock;

              const revId = `imv_void_${Date.now()}_${idx}`;
              reversalMovementIds.push(revId);
              db.inventoryMovements.unshift({
                id: revId,
                branchId: target.branchId || 'br_vi',
                itemId: inv.id,
                itemName: inv.name,
                department: inv.department,
                location: 'Central Store',
                movementType: 'Adjustment',
                quantityDelta: -line.quantity,
                previousStock: prevStore,
                newStock: inv.storeStock,
                reference: `VOID-${target.grnNumber}`,
                supplierName: target.supplierName,
                unitCostNgn: line.unitCostNgn,
                notes: `Auditor-approved void of ${target.grnNumber}${cleanComment ? `: ${cleanComment}` : ` (${target.voidRequest?.reason || 'Voided'})`}`,
                staffId: req.staffUser!.id,
                staffName: req.staffUser!.name,
                shiftDate,
                shiftRef: openShift?.shiftRef || `24H-${shiftDate}`,
                issuedTo: 'Central Store (GRN Void Reversal)',
                createdAt: nowIso,
              });
            });

            target.status = 'Voided';
          } else {
            target.status = 'Issued';
          }

          target.voidResolution = {
            decision: decision === 'Approve' ? 'Approved' : 'Rejected',
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            comment:
              cleanComment ||
              (decision === 'Approve'
                ? 'Void approved and Central Store stock reversed.'
                : 'Void request rejected.'),
            resolvedAt: nowIso,
            reversalMovementRefs: decision === 'Approve' ? reversalMovementIds : undefined,
          };
          target.auditTrail.push({
            id: `grna_${Date.now()}`,
            action: decision === 'Approve' ? 'Void Approved' : 'Void Rejected',
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            note:
              cleanComment ||
              (decision === 'Approve'
                ? `Approved void and reversed ${target.totalUnits} units across ${target.items.length} item(s).`
                : 'Void request rejected.'),
            createdAt: nowIso,
          });

          pushStaffNotification(db, {
            branchId: target.branchId || 'br_vi',
            category: 'Inventory',
            title: `${target.grnNumber} Void ${decision === 'Approve' ? 'Approved & Reversed' : 'Rejected'}`,
            message:
              decision === 'Approve'
                ? `Auditor ${req.staffUser!.name} approved voiding ${target.grnNumber}. Central Store stock has been reversed automatically.${cleanComment ? ` Note: ${cleanComment}` : ''}`
                : `Auditor ${req.staffUser!.name} rejected the void request for ${target.grnNumber}: "${cleanComment}".`,
            targetRoles: ['Inventory', 'Administrator', 'Super Administrator'],
            targetDepartment: 'Inventory',
            targetTab: 'inventory',
            resourceType: 'GoodsReceivedNote',
            resourceId: target.grnNumber,
          });

          db.activityLogs.unshift({
            id: `act_grnva_${Date.now()}`,
            branchId: target.branchId || 'br_vi',
            action: decision === 'Approve' ? 'GRN Void Approved & Stock Reversed' : 'GRN Void Rejected',
            department: 'Inventory',
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details:
              decision === 'Approve'
                ? `${target.grnNumber} permanently marked Voided; ${target.items.length} Central Store item(s) reversed.`
                : `${target.grnNumber} void request rejected (${cleanComment}).`,
            createdAt: nowIso,
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: target.branchId || 'br_vi',
            action: decision === 'Approve' ? 'GRN Void Approved' : 'GRN Void Rejected',
            resourceType: 'GoodsReceivedNote',
            resourceId: target.grnNumber,
            summary:
              decision === 'Approve'
                ? `Auditor approved void of ${target.grnNumber} and executed Central Store stock reversal (${reversalMovementIds.join(', ')}).`
                : `Auditor rejected void of ${target.grnNumber}: ${cleanComment}`,
            ipAddress: req.ip,
          });
          return { grn: target, reversalMovementIds };
        });
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to resolve GRN void request.' });
      }
    }
  );

  router.post(
    '/staff/notifications/:id/read',
    requireStaff(),
    async (req: AuthedRequest, res) => {
      try {
        const notification = await withTransaction((db) => {
          const target = (db.notifications || []).find((n) => n.id === req.params.id);
          if (!target) throw new Error('Notification not found.');
          if (!target.readByStaffIds.includes(req.staffUser!.id)) {
            target.readByStaffIds.push(req.staffUser!.id);
          }
          return target;
        });
        res.json({ notification });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to mark notification read.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // CITY LEDGER SETTLEMENT & REFUND TRANSACTIONS
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/city-ledger/:folioId/transaction',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist']),
    async (req: AuthedRequest, res) => {
      if (
        req.staffUser!.role === 'Supervisor' &&
        req.staffUser!.supervisorUnit !== 'Front Desk & Rooms' &&
        req.staffUser!.supervisorUnit !== 'Finance & Accounts'
      ) {
        res.status(403).json({
          error: 'Only Front Desk, Finance, or Administrative staff can post City Ledger settlements or refunds.',
        });
        return;
      }
      const { actionType, amountNgn, paymentMethod, description } = req.body ?? {};
      const amt = Math.round(Number(amountNgn || 0));
      if (!['Payment', 'Refund'].includes(actionType) || amt <= 0) {
        res.status(400).json({ error: 'Specify actionType (Payment or Refund) and a positive NGN amount.' });
        return;
      }

      try {
        const result = await withTransaction((db) => {
          const folio = db.folios.find((f) => f.id === req.params.folioId);
          if (!folio) throw new Error('City Ledger folio not found.');
          const resv = db.reservations.find((r) => r.id === folio.reservationId);
          if (folio.status !== 'Closed' && resv?.status !== 'Checked Out') {
            throw new Error('Only checked-out guest or corporate folios belong to the City Ledger.');
          }
          if (actionType === 'Payment' && folio.balanceNgn <= 0) {
            throw new Error('This account has no Debit balance to settle.');
          }
          if (actionType === 'Refund' && folio.balanceNgn >= 0) {
            throw new Error('Refunds can only be issued against an unused Credit balance.');
          }
          if (actionType === 'Refund' && amt > Math.abs(folio.balanceNgn)) {
            throw new Error(
              `Refund ₦${amt.toLocaleString('en-NG')} exceeds available Credit balance of ₦${Math.abs(folio.balanceNgn).toLocaleString('en-NG')}.`
            );
          }

          const validMethod: PaymentMethod = (
            ['Cash', 'POS', 'Bank Transfer', 'Corporate Account', 'Complimentary', 'Other'].includes(paymentMethod)
              ? paymentMethod
              : 'Bank Transfer'
          ) as PaymentMethod;
          const seq = db.counters.tx++;
          const txRef = `CL-${seq}`;
          const nowIso = new Date().toISOString();
          const cleanDesc =
            sanitizePlainText(description || '', 200) ||
            (actionType === 'Payment'
              ? `City Ledger Debit Settlement (${validMethod})`
              : `City Ledger Credit Refund (${validMethod})`);

          const entry = {
            id: `fe_cl_${Date.now()}_${seq}`,
            branchId: folio.branchId || 'br_vi',
            folioId: folio.id,
            entryType: actionType as 'Payment' | 'Refund',
            department: 'Finance' as DepartmentName,
            salesPoint: 'Front Desk' as const,
            description: cleanDesc,
            amountNgn: amt,
            paymentMethod: validMethod,
            transactionRef: txRef,
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            createdAt: nowIso,
          };
          db.folioEntries.push(entry);

          db.ledgerTransactions.unshift({
            id: `ltx_cl_${Date.now()}_${seq}`,
            branchId: folio.branchId || 'br_vi',
            txRef,
            dateLagos: getLagosDateString(),
            department: 'Finance',
            salesPoint: 'Front Desk',
            txType: actionType === 'Refund' ? 'Refund' : 'Revenue',
            paymentMethod: validMethod,
            amountNgn: amt,
            description: `City Ledger ${actionType} — ${folio.folioNumber} (${folio.corporateOrganizationName || folio.guestName}): ${cleanDesc}`,
            folioId: folio.id,
            reservationId: folio.reservationId,
            corporateAccountId: folio.corporateAccountId || null,
            staffId: req.staffUser!.id,
            staffName: req.staffUser!.name,
            createdAt: nowIso,
          });

          const updatedFolio = recalculateFolio(db, folio.id);
          db.activityLogs.unshift({
            id: `act_cl_${Date.now()}`,
            branchId: folio.branchId || 'br_vi',
            action: `City Ledger ${actionType} Posted`,
            department: 'Finance',
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `${folio.folioNumber} (${folio.guestName}): ${actionType} ₦${amt.toLocaleString('en-NG')} via ${validMethod}. New balance: ₦${(updatedFolio?.balanceNgn ?? 0).toLocaleString('en-NG')}`,
            createdAt: nowIso,
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: folio.branchId || 'br_vi',
            action: `City Ledger ${actionType}`,
            resourceType: 'CityLedger',
            resourceId: folio.folioNumber,
            summary: `Posted City Ledger ${actionType} of ₦${amt.toLocaleString('en-NG')} on ${folio.folioNumber} via ${validMethod}.`,
            ipAddress: req.ip,
          });
          return { entry, folio: updatedFolio };
        });
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to post City Ledger transaction.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // SUPER ADMIN INDIVIDUAL IP & LAN NETWORK ACCESS RESTRICTIONS
  // ---------------------------------------------------------------------------
  router.get('/staff/security/client-ip', requireStaff(), (req: AuthedRequest, res) => {
    const meta = extractDeviceMetadata(req);
    res.json({ ipAddress: meta.ipAddress, deviceLabel: meta.deviceLabel });
  });

  router.patch(
    '/staff/security/users/:id/network-restriction',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const { networkRestrictionMode, allowedStaticIps, allowedLanCidrs } = req.body ?? {};
      const validModes: NetworkRestrictionMode[] = ['Unrestricted', 'Static IP', 'LAN', 'Static IP & LAN'];
      if (!validModes.includes(networkRestrictionMode)) {
        res.status(400).json({ error: 'Invalid network restriction mode.' });
        return;
      }

      const cleanStaticIps: string[] = Array.isArray(allowedStaticIps)
        ? allowedStaticIps
            .map((v) => String(v || '').trim())
            .filter(Boolean)
            .map((ip) => normalizeClientIp(ip))
        : [];
      const cleanLanCidrs: string[] = Array.isArray(allowedLanCidrs)
        ? allowedLanCidrs.map((v) => String(v || '').trim()).filter(Boolean)
        : [];

      for (const ip of cleanStaticIps) {
        if (!isValidStaticIp(ip)) {
          res.status(400).json({ error: `Invalid static IP address: "${ip}". Use IPv4 or IPv6 format (e.g. 102.89.32.14).` });
          return;
        }
      }
      for (const cidr of cleanLanCidrs) {
        if (!isValidLanCidr(cidr)) {
          res.status(400).json({ error: `Invalid LAN subnet CIDR: "${cidr}". Use CIDR format such as 192.168.1.0/24 or 10.0.0.0/8.` });
          return;
        }
      }

      if (
        (networkRestrictionMode === 'Static IP' || networkRestrictionMode === 'Static IP & LAN') &&
        cleanStaticIps.length === 0
      ) {
        res.status(400).json({ error: 'Provide at least one approved Static IP address for this mode.' });
        return;
      }
      if (
        (networkRestrictionMode === 'LAN' || networkRestrictionMode === 'Static IP & LAN') &&
        cleanLanCidrs.length === 0
      ) {
        res.status(400).json({ error: 'Provide at least one approved LAN CIDR range (e.g. 192.168.1.0/24).' });
        return;
      }

      const callerMeta = extractDeviceMetadata(req);

      try {
        const updatedUser = await withTransaction((db) => {
          const target = db.staff.find((s) => s.id === req.params.id);
          if (!target) throw new Error('Staff account not found.');

          if (target.id === req.staffUser!.id && networkRestrictionMode !== 'Unrestricted') {
            const selfCheck = evaluateStaffNetworkAccess(
              {
                name: target.name,
                networkRestrictionMode,
                allowedStaticIps: cleanStaticIps,
                allowedLanCidrs: cleanLanCidrs,
              },
              callerMeta.ipAddress
            );
            if (!selfCheck.allowed) {
              throw new Error(
                `Self-lockout prevented: Your current workstation IP (${callerMeta.ipAddress}) is not included in the new restriction rules.`
              );
            }
          }

          target.networkRestrictionMode = networkRestrictionMode;
          target.allowedStaticIps = Array.from(new Set(cleanStaticIps));
          target.allowedLanCidrs = Array.from(new Set(cleanLanCidrs));

          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: target.branchId || 'br_vi',
            action: 'Staff IP/LAN Access Policy Updated',
            resourceType: 'StaffUser',
            resourceId: target.staffCode,
            summary: `Set ${target.name} (${target.email}) network policy to ${networkRestrictionMode} [Static: ${
              target.allowedStaticIps.join(', ') || 'None'
            } | LAN: ${target.allowedLanCidrs.join(', ') || 'None'}].`,
            ipAddress: callerMeta.ipAddress,
          });
          db.activityLogs.unshift({
            id: `act_net_${Date.now()}`,
            branchId: target.branchId || 'br_vi',
            action: 'Network Access Policy Updated',
            department: 'Finance',
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `${target.name} (${target.staffCode}) access mode: ${networkRestrictionMode}`,
            createdAt: new Date().toISOString(),
          });

          return sanitizeStaffUser(target);
        });
        res.json({ user: updatedUser });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update network policy.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // RETURNING GUEST DIRECTORY FOR ONE-CLICK CHECK-IN + RFID TAP
  // ---------------------------------------------------------------------------
  router.get(
    '/staff/front-desk/returning-guests',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist']),
    (req: AuthedRequest, res) => {
      if (req.staffUser!.role === 'Supervisor' && req.staffUser!.supervisorUnit !== 'Front Desk & Rooms') {
        res.status(403).json({ error: 'Only Front Desk & Rooms Supervisor or Desk staff may query returning guest profiles.' });
        return;
      }
      const query = String(req.query.q || '').trim().toLowerCase();
      const db = getDbSnapshot();
      const allowedBranches = getAllowedBranchIdsForUser(db, req.staffUser);

      const grouped = new Map<string, ReturningGuestProfile & { latestTs: number }>();
      const ordered = [...db.reservations]
        .filter((r) => !allowedBranches || allowedBranches.has(r.branchId || 'br_vi'))
        .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

      for (const r of ordered) {
        const normPhone = r.guestPhone.replace(/\s+/g, '').toLowerCase();
        const normEmail = r.guestEmail.trim().toLowerCase();
        const key = normPhone || normEmail || r.guestName.trim().toLowerCase();
        if (!key) continue;

        const existing = grouped.get(key);
        const ts = new Date(r.createdAt || 0).getTime() || 0;
        const maskedId = r.idNumber || maskSensitive(decryptSensitive(r.idNumberEncrypted));

        if (!existing) {
          grouped.set(key, {
            sourceReservationId: r.id,
            bookingRef: r.bookingRef,
            guestName: r.guestName,
            guestPhone: r.guestPhone,
            guestEmail: r.guestEmail,
            idType: r.idType || 'International Passport',
            idNumberMasked: maskedId || 'On File',
            corporateAccountId: r.corporateAccountId || null,
            corporateOrganizationName: r.corporateOrganizationName || null,
            totalStays: 1,
            lastRoomNumber: r.roomNumber,
            lastCheckOutDate: r.checkOutDate,
            lastStatus: r.status,
            latestTs: ts,
          });
        } else {
          existing.totalStays += 1;
          if (ts > existing.latestTs) {
            existing.sourceReservationId = r.id;
            existing.bookingRef = r.bookingRef;
            existing.guestName = r.guestName;
            existing.idType = r.idType || existing.idType;
            existing.idNumberMasked = maskedId || existing.idNumberMasked;
            existing.lastRoomNumber = r.roomNumber;
            existing.lastCheckOutDate = r.checkOutDate;
            existing.lastStatus = r.status;
            existing.latestTs = ts;
          }
        }
      }

      const list: ReturningGuestProfile[] = Array.from(grouped.values())
        .filter((g) => {
          if (!query) return true;
          return (
            g.guestName.toLowerCase().includes(query) ||
            g.guestPhone.toLowerCase().includes(query) ||
            g.guestEmail.toLowerCase().includes(query) ||
            g.bookingRef.toLowerCase().includes(query) ||
            g.lastRoomNumber.toLowerCase().includes(query) ||
            (g.corporateOrganizationName || '').toLowerCase().includes(query)
          );
        })
        .slice(0, 40)
        .map(({ latestTs: _ts, ...rest }) => rest);

      res.json({ guests: list });
    }
  );

  // ---------------------------------------------------------------------------
  // MAINTENANCE & UTILITIES SUPERVISOR (ELECTRICITY, GAS, FUEL, REPAIRS)
  // PURCHASE APPROVAL CHAIN: MAINTENANCE SUP -> AUDITOR -> GM -> ACCOUNTANT
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/maintenance/utilities',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor']),
    async (req: AuthedRequest, res) => {
      if (
        req.staffUser!.role === 'Supervisor' &&
        req.staffUser!.supervisorUnit !== 'Maintenance & Utilities'
      ) {
        res.status(403).json({ error: 'Only the Maintenance & Utilities Supervisor or Admin may log utility meter/fuel/gas records.' });
        return;
      }

      const {
        category,
        entryType,
        logDate,
        meterOrTankLabel,
        openingReading,
        closingReading,
        quantityDelta,
        runtimeHours,
        unitCostNgn,
        supplierOrSource,
        invoiceOrMeterRef,
        notes,
      } = req.body ?? {};

      const validCategories: UtilityCategory[] = ['Electricity', 'Cooking Gas', 'Generator Fuel'];
      if (!validCategories.includes(category)) {
        res.status(400).json({ error: 'Category must be Electricity, Cooking Gas, or Generator Fuel.' });
        return;
      }
      const validEntryType: 'Reading' | 'Receipt' | 'Consumption' = ['Reading', 'Receipt', 'Consumption'].includes(
        entryType
      )
        ? entryType
        : category === 'Electricity'
          ? 'Reading'
          : 'Consumption';

      const cleanLabel = sanitizePlainText(meterOrTankLabel || `${category} Primary Meter`, 120);
      const openVal = Math.max(0, Number(openingReading || 0));
      const closeInput = closingReading !== undefined && closingReading !== '' ? Number(closingReading) : undefined;
      const deltaInput = quantityDelta !== undefined && quantityDelta !== '' ? Number(quantityDelta) : undefined;
      const costPerUnit = Math.max(0, Number(unitCostNgn || 0));
      const runHrs = runtimeHours !== undefined && runtimeHours !== '' ? Math.max(0, Number(runtimeHours)) : undefined;

      let finalOpen = openVal;
      let finalClose = closeInput ?? openVal;
      let finalDelta = 0;

      if (category === 'Electricity') {
        if (closeInput !== undefined && deltaInput === undefined) {
          if (closeInput < openVal) {
            res.status(400).json({ error: 'Closing kWh reading cannot be lower than opening kWh reading.' });
            return;
          }
          finalClose = closeInput;
          finalDelta = Number((closeInput - openVal).toFixed(2));
        } else {
          finalDelta = Math.max(0, Number(deltaInput || 0));
          finalClose = Number((openVal + finalDelta).toFixed(2));
        }
      } else if (validEntryType === 'Receipt') {
        finalDelta = Math.max(0, Number(deltaInput ?? (closeInput !== undefined ? closeInput - openVal : 0)));
        finalClose = Number((openVal + finalDelta).toFixed(2));
      } else if (validEntryType === 'Consumption') {
        finalDelta = Math.max(0, Number(deltaInput ?? (closeInput !== undefined ? openVal - closeInput : 0)));
        finalClose = Math.max(0, Number((openVal - finalDelta).toFixed(2)));
      } else {
        finalClose = closeInput ?? openVal;
        finalDelta = Number(Math.abs(finalClose - openVal).toFixed(2));
      }

      if (finalDelta <= 0) {
        res.status(400).json({ error: 'Enter a positive quantity or meter delta for this utility entry.' });
        return;
      }

      const unit: UtilityLogEntry['unit'] =
        category === 'Electricity' ? 'kWh' : category === 'Cooking Gas' ? 'kg' : 'Liters';

      try {
        const entry = await withTransaction((db) => {
          if (!Array.isArray(db.utilityLogs)) db.utilityLogs = [];
          if (typeof db.counters.utilityLog !== 'number') {
            db.counters.utilityLog = db.utilityLogs.length + 1;
          }
          const seq = db.counters.utilityLog++;
          const nowIso = new Date().toISOString();
          const logRef = `UTL-2611-${String(seq).padStart(2, '0')}`;
          const branchId = req.staffUser!.branchId || 'br_vi';

          const parsedAttachments = sanitizeImageAttachmentsInput(
            req.body?.attachments,
            req.staffUser!,
            4
          );

          const created: UtilityLogEntry = {
            id: `utl_${Date.now()}_${seq}`,
            logRef,
            branchId,
            category,
            entryType: validEntryType,
            logDate: /^\d{4}-\d{2}-\d{2}$/.test(String(logDate || '')) ? String(logDate) : getLagosDateString(),
            unit,
            meterOrTankLabel: cleanLabel,
            openingReading: Number(finalOpen.toFixed(2)),
            closingReading: Number(finalClose.toFixed(2)),
            quantityDelta: Number(finalDelta.toFixed(2)),
            ...(runHrs !== undefined ? { runtimeHours: Number(runHrs.toFixed(1)) } : {}),
            unitCostNgn: Math.round(costPerUnit),
            totalCostNgn: Math.round(finalDelta * costPerUnit),
            supplierOrSource: sanitizePlainText(supplierOrSource || '', 120),
            invoiceOrMeterRef: sanitizePlainText(invoiceOrMeterRef || '', 80),
            notes: sanitizePlainText(notes || '', 280),
            attachments: parsedAttachments,
            recordedByStaffId: req.staffUser!.id,
            recordedByName: req.staffUser!.name,
            auditorVerified: false,
            createdAt: nowIso,
          };
          db.utilityLogs.unshift(created);

          pushStaffNotification(db, {
            branchId,
            category: 'Maintenance',
            title: `${created.category} ${created.entryType} Logged (${created.logRef})`,
            message: `${req.staffUser!.name} logged ${created.quantityDelta} ${created.unit} (${created.meterOrTankLabel}) for Auditor verification.`,
            targetRoles: ['Auditor'],
            targetDepartment: 'Maintenance',
            targetTab: 'maintenance',
            resourceType: 'UtilityLogEntry',
            resourceId: created.logRef,
          });

          db.activityLogs.unshift({
            id: `act_utl_${Date.now()}`,
            branchId,
            action: `${created.category} ${created.entryType} Recorded`,
            department: 'Maintenance',
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `${created.logRef}: ${created.quantityDelta} ${created.unit} on ${created.meterOrTankLabel} (Bal: ${created.closingReading} ${created.unit})`,
            createdAt: nowIso,
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId,
            action: `Utility Log Created (${created.category})`,
            resourceType: 'UtilityLogEntry',
            resourceId: created.logRef,
            summary: `${created.entryType}: ${created.quantityDelta} ${created.unit} (${created.meterOrTankLabel}), Cost ₦${created.totalCostNgn.toLocaleString('en-NG')}.`,
            ipAddress: req.ip,
          });
          return created;
        });
        res.status(201).json({ entry });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save utility log.' });
      }
    }
  );

  router.post(
    '/staff/maintenance/utilities/:id/verify',
    requireStaff(['Auditor']),
    async (req: AuthedRequest, res) => {
      const note = sanitizePlainText(req.body?.note || 'Meter / stock reading audited and reconciled.', 240);
      try {
        const entry = await withTransaction((db) => {
          const target = (db.utilityLogs || []).find((u) => u.id === req.params.id);
          if (!target) throw new Error('Utility log entry not found.');
          const nowIso = new Date().toISOString();
          target.auditorVerified = true;
          target.auditorVerifiedByName = req.staffUser!.name;
          target.auditorVerifiedAt = nowIso;
          target.auditorNote = note;

          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: target.branchId,
            action: 'Utility Log Verified by Auditor',
            resourceType: 'UtilityLogEntry',
            resourceId: target.logRef,
            summary: `Auditor ${req.staffUser!.name} verified ${target.logRef} (${target.category}: ${target.quantityDelta} ${target.unit}).`,
            ipAddress: req.ip,
          });
          return target;
        });
        res.json({ entry });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to verify utility entry.' });
      }
    }
  );

  router.post(
    '/staff/maintenance/repairs',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor']),
    async (req: AuthedRequest, res) => {
      if (
        req.staffUser!.role === 'Supervisor' &&
        req.staffUser!.supervisorUnit !== 'Maintenance & Utilities'
      ) {
        res.status(403).json({ error: 'Only Maintenance & Utilities Supervisor or Admin may log maintenance repairs.' });
        return;
      }
      const {
        assetOrLocation,
        category,
        priority,
        issueDescription,
        actionTaken,
        technicianName,
        partsCostNgn,
        laborCostNgn,
        status,
      } = req.body ?? {};
      const cleanAsset = sanitizePlainText(assetOrLocation, 140);
      const cleanIssue = sanitizePlainText(issueDescription, 320);
      if (!cleanAsset || cleanIssue.length < 4) {
        res.status(400).json({ error: 'Asset/location and detailed issue description are required.' });
        return;
      }

      try {
        const repair = await withTransaction((db) => {
          if (!Array.isArray(db.maintenanceRepairs)) db.maintenanceRepairs = [];
          if (typeof db.counters.repair !== 'number') {
            db.counters.repair = db.maintenanceRepairs.length + 1;
          }
          const seq = db.counters.repair++;
          const nowIso = new Date().toISOString();
          const parts = Math.max(0, Math.round(Number(partsCostNgn || 0)));
          const labor = Math.max(0, Math.round(Number(laborCostNgn || 0)));
          const validStatus: MaintenanceRepairRecord['status'] = [
            'Reported',
            'In Progress',
            'Awaiting Parts',
            'Completed',
          ].includes(status)
            ? status
            : 'In Progress';

          const parsedAttachments = sanitizeImageAttachmentsInput(
            req.body?.attachments,
            req.staffUser!,
            6
          );

          const created: MaintenanceRepairRecord = {
            id: `rep_${Date.now()}_${seq}`,
            repairRef: `REP-2611-${String(seq).padStart(2, '0')}`,
            branchId: req.staffUser!.branchId || 'br_vi',
            assetOrLocation: cleanAsset,
            category: (
              [
                'Electrical',
                'Plumbing',
                'HVAC & Cooling',
                'Generator & Power',
                'Kitchen & Gas',
                'Carpentry & Civil',
                'Other',
              ].includes(category)
                ? category
                : 'Other'
            ) as MaintenanceRepairRecord['category'],
            priority: (['Low', 'Medium', 'High', 'Critical'].includes(priority)
              ? priority
              : 'Medium') as MaintenanceRepairRecord['priority'],
            issueDescription: cleanIssue,
            actionTaken: sanitizePlainText(actionTaken || 'Work order initiated.', 280),
            technicianName: sanitizePlainText(technicianName || req.staffUser!.name, 120),
            partsCostNgn: parts,
            laborCostNgn: labor,
            totalCostNgn: parts + labor,
            status: validStatus,
            attachments: parsedAttachments,
            reportedByStaffId: req.staffUser!.id,
            reportedByName: req.staffUser!.name,
            createdAt: nowIso,
            completedAt: validStatus === 'Completed' ? nowIso : null,
          };
          db.maintenanceRepairs.unshift(created);

          pushStaffNotification(db, {
            branchId: created.branchId,
            category: 'Maintenance',
            title: `Maintenance Repair Logged (${created.repairRef})`,
            message: `${created.assetOrLocation} [${created.priority}] — ₦${created.totalCostNgn.toLocaleString('en-NG')}.`,
            targetRoles: ['Auditor'],
            targetDepartment: 'Maintenance',
            targetTab: 'maintenance',
            resourceType: 'MaintenanceRepairRecord',
            resourceId: created.repairRef,
          });
          db.activityLogs.unshift({
            id: `act_rep_${Date.now()}`,
            branchId: created.branchId,
            action: 'Maintenance Work Order Created',
            department: 'Maintenance',
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `${created.repairRef}: ${created.assetOrLocation} (${created.category}) — ₦${created.totalCostNgn.toLocaleString('en-NG')}`,
            createdAt: nowIso,
          });
          return created;
        });
        res.status(201).json({ repair });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to log repair work order.' });
      }
    }
  );

  router.patch(
    '/staff/maintenance/repairs/:id',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor', 'Auditor']),
    async (req: AuthedRequest, res) => {
      if (
        req.staffUser!.role === 'Supervisor' &&
        req.staffUser!.supervisorUnit !== 'Maintenance & Utilities'
      ) {
        res.status(403).json({ error: 'Only Maintenance & Utilities Supervisor, Auditor, or Admin may update repairs.' });
        return;
      }
      const { status, actionTaken, partsCostNgn, laborCostNgn, auditorComment } = req.body ?? {};
      try {
        const repair = await withTransaction((db) => {
          const target = (db.maintenanceRepairs || []).find((r) => r.id === req.params.id);
          if (!target) throw new Error('Repair record not found.');
          const nowIso = new Date().toISOString();

          if (status === 'Verified by Audit') {
            if (req.staffUser!.role !== 'Auditor') {
              throw new Error('Only the Auditor may verify and close out audited maintenance repairs.');
            }
            target.status = 'Verified by Audit';
            target.auditorVerifiedByName = req.staffUser!.name;
            target.auditorVerifiedAt = nowIso;
            target.auditorComment = sanitizePlainText(auditorComment || 'Repair work and parts verified.', 240);
            if (!target.completedAt) target.completedAt = nowIso;
          } else if (status) {
            const allowed: MaintenanceRepairRecord['status'][] = [
              'Reported',
              'In Progress',
              'Awaiting Parts',
              'Completed',
            ];
            if (!allowed.includes(status)) throw new Error('Invalid repair status.');
            target.status = status;
            if (status === 'Completed' && !target.completedAt) {
              target.completedAt = nowIso;
            }
          }
          if (actionTaken !== undefined) {
            target.actionTaken = sanitizePlainText(actionTaken, 280);
          }
          if (partsCostNgn !== undefined) {
            target.partsCostNgn = Math.max(0, Math.round(Number(partsCostNgn || 0)));
          }
          if (laborCostNgn !== undefined) {
            target.laborCostNgn = Math.max(0, Math.round(Number(laborCostNgn || 0)));
          }
          target.totalCostNgn = target.partsCostNgn + target.laborCostNgn;

          // Append or remove repair image attachments (locked after Audit verification)
          const hasAddAtt = Array.isArray(req.body?.addAttachments) && req.body.addAttachments.length > 0;
          const removeAttId = typeof req.body?.removeAttachmentId === 'string' ? req.body.removeAttachmentId.trim() : '';
          let attachmentSummary = '';
          if (hasAddAtt || removeAttId) {
            if (target.status === 'Verified by Audit' && req.staffUser!.role !== 'Auditor' && req.staffUser!.role !== 'Super Administrator') {
              throw new Error('Cannot modify image attachments after Audit verification.');
            }
            const existing = Array.isArray(target.attachments) ? [...target.attachments] : [];
            if (removeAttId) {
              const next = existing.filter((a) => a.id !== removeAttId);
              if (next.length !== existing.length) {
                target.attachments = next;
                attachmentSummary += ' Removed 1 photo.';
              }
            }
            if (hasAddAtt) {
              const currentCount = (target.attachments || []).length;
              const remaining = Math.max(0, 8 - currentCount);
              if (remaining <= 0) {
                throw new Error('Maximum of 8 photo attachments per repair work order reached.');
              }
              const added = sanitizeImageAttachmentsInput(req.body.addAttachments, req.staffUser!, remaining);
              target.attachments = [...(target.attachments || []), ...added];
              attachmentSummary += ` Added ${added.length} photo(s).`;
            }
          }

          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId: target.branchId,
            action: `Repair Work Order ${target.status}`,
            resourceType: 'MaintenanceRepairRecord',
            resourceId: target.repairRef,
            summary: `Updated ${target.repairRef} (${target.assetOrLocation}) to ${target.status}. Total cost ₦${target.totalCostNgn.toLocaleString('en-NG')}.${attachmentSummary}`,
            ipAddress: req.ip,
          });
          return target;
        });
        res.json({ repair });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update repair record.' });
      }
    }
  );

  // Maintenance Purchase Request: Maintenance Sup -> Auditor -> General Manager -> Accountant
  router.post(
    '/staff/maintenance/purchase-requests',
    requireStaff(['Super Administrator', 'Administrator', 'Supervisor']),
    async (req: AuthedRequest, res) => {
      if (
        req.staffUser!.role === 'Supervisor' &&
        req.staffUser!.supervisorUnit !== 'Maintenance & Utilities'
      ) {
        res.status(403).json({
          error: 'Only the Maintenance & Utilities Supervisor (or Admin) may submit maintenance purchase requests.',
        });
        return;
      }

      const { category, itemName, unit, quantity, estimatedUnitCostNgn, vendorName, urgency, reason, dateNeeded } =
        req.body ?? {};
      const qty = Number(quantity || 0);
      const unitCost = Math.max(0, Math.round(Number(estimatedUnitCostNgn || 0)));
      const cleanItem = sanitizePlainText(itemName, 140);
      const cleanReason = sanitizePlainText(reason, 320);

      if (!cleanItem || qty <= 0 || unitCost <= 0 || cleanReason.length < 4) {
        res.status(400).json({ error: 'Item name, positive quantity, unit cost, and detailed reason are required.' });
        return;
      }

      try {
        const request = await withTransaction((db) => {
          if (!Array.isArray(db.maintenancePurchaseRequests)) db.maintenancePurchaseRequests = [];
          if (typeof db.counters.maintenancePr !== 'number') {
            db.counters.maintenancePr = db.maintenancePurchaseRequests.length + 1;
          }
          const seq = db.counters.maintenancePr++;
          const nowIso = new Date().toISOString();
          const mprRef = `MPR-2611-${String(seq).padStart(2, '0')}`;
          const branchId = req.staffUser!.branchId || 'br_vi';
          const estTotal = Math.round(qty * unitCost);

          const validCats: MaintenancePurchaseRequest['category'][] = [
            'Electricity & Electrical',
            'Cooking Gas',
            'Generator Fuel',
            'Spare Parts & Tools',
            'Facility Repair Contractor',
          ];

          const created: MaintenancePurchaseRequest = {
            id: `mpr_${Date.now()}_${seq}`,
            mprRef,
            branchId,
            category: validCats.includes(category) ? category : 'Spare Parts & Tools',
            itemName: cleanItem,
            unit: sanitizePlainText(unit || 'units', 30),
            quantity: qty,
            estimatedUnitCostNgn: unitCost,
            estimatedTotalNgn: estTotal,
            vendorName: sanitizePlainText(vendorName || '', 120),
            urgency: (['Normal', 'Urgent', 'Emergency'].includes(urgency)
              ? urgency
              : 'Normal') as MaintenancePurchaseRequest['urgency'],
            reason: cleanReason,
            dateNeeded: /^\d{4}-\d{2}-\d{2}$/.test(String(dateNeeded || ''))
              ? String(dateNeeded)
              : getLagosDateString(),
            requestedByStaffId: req.staffUser!.id,
            requestedByName: req.staffUser!.name,
            status: 'Pending',
            currentStage: 'Auditor',
            auditTrail: [
              {
                id: `mpra_${Date.now()}`,
                stage: 'Auditor',
                action: 'Submitted',
                actorStaffId: req.staffUser!.id,
                actorName: req.staffUser!.name,
                actorRole: req.staffUser!.supervisorUnit
                  ? `${req.staffUser!.role} (${req.staffUser!.supervisorUnit})`
                  : req.staffUser!.role,
                comment: cleanReason,
                createdAt: nowIso,
              },
            ],
            createdAt: nowIso,
            updatedAt: nowIso,
          };

          db.maintenancePurchaseRequests.unshift(created);

          pushStaffNotification(db, {
            branchId,
            category: 'Maintenance',
            title: `Maintenance Purchase ${mprRef} Awaiting Auditor Review`,
            message: `${req.staffUser!.name} requested ${qty} ${created.unit} of ${cleanItem} (₦${estTotal.toLocaleString('en-NG')}).`,
            targetRoles: ['Auditor'],
            targetDepartment: 'Maintenance',
            targetTab: 'maintenance',
            resourceType: 'MaintenancePurchaseRequest',
            resourceId: created.id,
          });

          db.activityLogs.unshift({
            id: `act_mpr_${Date.now()}`,
            branchId,
            action: 'Maintenance Purchase Request Submitted',
            department: 'Maintenance',
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            details: `${mprRef}: ${qty} ${created.unit} ${cleanItem} (₦${estTotal.toLocaleString('en-NG')}) → Stage: Auditor`,
            createdAt: nowIso,
          });
          recordSecurityAudit(db, {
            actorStaffId: req.staffUser!.id,
            actorName: req.staffUser!.name,
            actorRole: req.staffUser!.role,
            branchId,
            action: 'Maintenance Purchase Request Submitted',
            resourceType: 'MaintenancePurchaseRequest',
            resourceId: mprRef,
            summary: `Submitted ${mprRef} (${cleanItem}, ₦${estTotal.toLocaleString('en-NG')}) to Auditor for sequential approval.`,
            ipAddress: req.ip,
          });
          return created;
        });
        res.status(201).json({ request });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to submit purchase request.' });
      }
    }
  );

  router.post(
    '/staff/maintenance/purchase-requests/:id/review',
    requireStaff(['Auditor', 'General Manager', 'Administrator', 'Super Administrator', 'Supervisor']),
    async (req: AuthedRequest, res) => {
      const { decision, comment } = req.body ?? {};
      if (decision !== 'Approve' && decision !== 'Reject') {
        res.status(400).json({ error: 'Decision must be Approve or Reject.' });
        return;
      }
      const cleanComment = sanitizePlainText(comment || '', 300);
      if (decision === 'Reject' && cleanComment.length < 4) {
        res.status(400).json({ error: 'A detailed comment is required when rejecting a maintenance purchase request.' });
        return;
      }

      try {
        const request = await withTransaction((db) => {
          const target = (db.maintenancePurchaseRequests || []).find((m) => m.id === req.params.id);
          if (!target) throw new Error('Maintenance purchase request not found.');
          if (target.status === 'Approved' || target.status === 'Rejected' || target.currentStage === 'Completed') {
            throw new Error(`${target.mprRef} is already finalized (${target.status}).`);
          }

          const user = req.staffUser!;
          const stage = target.currentStage;
          const isAccountantActor =
            user.role === 'Administrator' ||
            (user.role === 'Supervisor' && user.supervisorUnit === 'Finance & Accounts');

          const stageAuthorized =
            (stage === 'Auditor' && user.role === 'Auditor') ||
            (stage === 'General Manager' && user.role === 'General Manager') ||
            (stage === 'Accountant' && isAccountantActor);

          if (!stageAuthorized) {
            const expectedLabel =
              stage === 'Auditor'
                ? 'Auditor'
                : stage === 'General Manager'
                  ? 'General Manager'
                  : 'Accountant (Finance & Accounts / Administrator)';
            throw new Error(
              `${target.mprRef} is currently at stage "${stage}" and requires review by ${expectedLabel}.`
            );
          }

          const nowIso = new Date().toISOString();
          target.auditTrail.push({
            id: `mpra_${Date.now()}`,
            stage,
            action: decision === 'Approve' ? 'Approved' : 'Rejected',
            actorStaffId: user.id,
            actorName: user.name,
            actorRole: user.supervisorUnit ? `${user.role} (${user.supervisorUnit})` : user.role,
            comment:
              cleanComment ||
              (decision === 'Approve' ? `Approved at ${stage} stage.` : 'Rejected during review.'),
            createdAt: nowIso,
          });
          target.updatedAt = nowIso;

          if (decision === 'Reject') {
            target.status = 'Rejected';
            pushStaffNotification(db, {
              branchId: target.branchId,
              category: 'Maintenance',
              title: `${target.mprRef} Rejected at ${stage}`,
              message: `${user.name} (${stage}) rejected ${target.itemName}: "${cleanComment}".`,
              targetRoles: ['Supervisor', 'Auditor', 'General Manager'],
              targetDepartment: 'Maintenance',
              targetTab: 'maintenance',
              resourceType: 'MaintenancePurchaseRequest',
              resourceId: target.id,
            });
            recordSecurityAudit(db, {
              actorStaffId: user.id,
              actorName: user.name,
              actorRole: user.role,
              branchId: target.branchId,
              action: `Maintenance PR Rejected (${stage})`,
              resourceType: 'MaintenancePurchaseRequest',
              resourceId: target.mprRef,
              summary: `Rejected ${target.mprRef} at ${stage}: ${cleanComment}`,
              ipAddress: req.ip,
            });
            return target;
          }

          // Sequential advance: Auditor -> General Manager -> Accountant -> Completed
          let nextStage: MaintenancePurchaseStage = 'Completed';
          if (stage === 'Auditor') nextStage = 'General Manager';
          else if (stage === 'General Manager') nextStage = 'Accountant';
          else if (stage === 'Accountant') nextStage = 'Completed';

          target.currentStage = nextStage;

          if (nextStage === 'Completed') {
            target.status = 'Approved';
            const expSeq = db.counters.expense++;
            const expRef = `EXP-2611-${String(expSeq).padStart(2, '0')}`;
            const todayLagos = getLagosDateString();
            db.expenses.unshift({
              id: `exp_mnt_${Date.now()}_${expSeq}`,
              branchId: target.branchId,
              expenseRef: expRef,
              department: 'Maintenance',
              category: target.category,
              description: `${target.mprRef}: ${target.quantity} ${target.unit} ${target.itemName} (${target.vendorName || 'Approved Vendor'})`,
              amountNgn: target.estimatedTotalNgn,
              paymentMethod: 'Bank Transfer',
              recordedByName: user.name,
              dateLagos: todayLagos,
              createdAt: nowIso,
            });
            const txSeq = db.counters.tx++;
            db.ledgerTransactions.unshift({
              id: `ltx_mnt_${Date.now()}_${txSeq}`,
              branchId: target.branchId,
              txRef: `TX-2611-${txSeq}`,
              dateLagos: todayLagos,
              department: 'Maintenance',
              salesPoint: 'Front Desk',
              txType: 'Expense',
              paymentMethod: 'Bank Transfer',
              amountNgn: target.estimatedTotalNgn,
              description: `Maintenance Approved Procurement ${target.mprRef} (${target.itemName})`,
              folioId: null,
              reservationId: null,
              staffId: user.id,
              staffName: user.name,
              createdAt: nowIso,
            });
            target.expensePostedRef = expRef;

            pushStaffNotification(db, {
              branchId: target.branchId,
              category: 'Maintenance',
              title: `${target.mprRef} Approved by Accountant (${expRef})`,
              message: `Accountant ${user.name} finalized ${target.mprRef} (${target.itemName}, ₦${target.estimatedTotalNgn.toLocaleString('en-NG')}). Expense ${expRef} posted.`,
              targetRoles: ['Supervisor', 'Auditor', 'General Manager'],
              targetDepartment: 'Maintenance',
              targetTab: 'maintenance',
              resourceType: 'MaintenancePurchaseRequest',
              resourceId: target.id,
            });
          } else {
            target.status = 'Partially Approved';
            const nextTargets: StaffRole[] =
              nextStage === 'General Manager'
                ? ['General Manager']
                : ['Administrator', 'Supervisor'];
            pushStaffNotification(db, {
              branchId: target.branchId,
              category: 'Maintenance',
              title: `${target.mprRef} Cleared ${stage} — Forwarded to ${nextStage}`,
              message: `${user.name} approved ${target.itemName} (₦${target.estimatedTotalNgn.toLocaleString('en-NG')}). Next approver: ${nextStage}.`,
              targetRoles: nextTargets,
              targetDepartment: 'Maintenance',
              targetTab: nextStage === 'General Manager' ? 'gm_dashboard' : 'finance',
              resourceType: 'MaintenancePurchaseRequest',
              resourceId: target.id,
            });
          }

          db.activityLogs.unshift({
            id: `act_mprrev_${Date.now()}`,
            branchId: target.branchId,
            action: `Maintenance PR Approved (${stage})`,
            department: 'Maintenance',
            actorName: user.name,
            actorRole: user.role,
            details: `${target.mprRef} approved at ${stage} → ${nextStage === 'Completed' ? 'Final Approved & Expense Posted' : `Forwarded to ${nextStage}`}`,
            createdAt: nowIso,
          });
          recordSecurityAudit(db, {
            actorStaffId: user.id,
            actorName: user.name,
            actorRole: user.role,
            branchId: target.branchId,
            action: `Maintenance PR Approved (${stage})`,
            resourceType: 'MaintenancePurchaseRequest',
            resourceId: target.mprRef,
            summary: `${user.name} approved ${target.mprRef} (${target.itemName}, ₦${target.estimatedTotalNgn.toLocaleString('en-NG')}) at ${stage}. Next: ${nextStage}.`,
            ipAddress: req.ip,
          });
          return target;
        });
        res.json({ request });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to review maintenance purchase request.' });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // CENTRALIZED CROSS-DEPARTMENT IMAGE ATTACHMENTS VAULT
  // Viewable by: Auditor, Finance (Administrator / Finance & Accounts Supervisor),
  //              General Manager, Managing Director, and Super Administrator.
  // ---------------------------------------------------------------------------
  const ALLOWED_IMAGE_DATA_URL_RE = /^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/;
  const MAX_IMAGE_DATA_URL_CHARS = 450_000;

  function canViewAllDepartmentAttachments(user: StaffUser): boolean {
    if (
      user.role === 'Super Administrator' ||
      user.role === 'Managing Director' ||
      user.role === 'General Manager' ||
      user.role === 'Auditor' ||
      user.role === 'Administrator'
    ) {
      return true;
    }
    if (user.role === 'Supervisor' && user.supervisorUnit === 'Finance & Accounts') {
      return true;
    }
    return false;
  }

  function sanitizeSingleFileName(raw: unknown): string {
    const cleaned = String(raw || 'attachment.jpg')
      .replace(/[/\\:*?"<>|\u0000-\u001F]/g, '_')
      .trim()
      .slice(0, 120);
    return cleaned || 'attachment.jpg';
  }

  function sanitizeImageAttachmentsInput(
    raw: unknown,
    actor: StaffUser,
    maxCount = 6
  ): ImageAttachment[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) {
      throw new Error('Attachments payload must be an array of images.');
    }
    if (raw.length > maxCount) {
      throw new Error(`A maximum of ${maxCount} image attachment(s) is allowed in this request.`);
    }
    const nowIso = new Date().toISOString();
    const out: ImageAttachment[] = [];
    raw.forEach((item, idx) => {
      if (!item || typeof item !== 'object') {
        throw new Error('Invalid image attachment entry.');
      }
      const dataUrl = String((item as Record<string, unknown>).dataUrl || '');
      if (!ALLOWED_IMAGE_DATA_URL_RE.test(dataUrl)) {
        throw new Error('Only JPEG, PNG, WebP, or GIF image uploads are permitted. SVG and non-image files are blocked.');
      }
      if (dataUrl.length > MAX_IMAGE_DATA_URL_CHARS) {
        throw new Error('One or more images exceed the maximum allowed size (~330 KB encoded). Please compress the image and try again.');
      }
      const mimeMatch = /^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,/.exec(dataUrl);
      const mimeType = mimeMatch ? (mimeMatch[1] === 'image/jpg' ? 'image/jpeg' : mimeMatch[1]) : 'image/jpeg';
      out.push({
        id: `att_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
        fileName: sanitizeSingleFileName((item as Record<string, unknown>).fileName),
        mimeType,
        dataUrl,
        caption: sanitizePlainText((item as Record<string, unknown>).caption || '', 200) || undefined,
        uploadedByStaffId: actor.id,
        uploadedByName: actor.name,
        uploadedByRole: actor.role,
        uploadedAt: nowIso,
      });
    });
    return out;
  }

  router.get(
    '/staff/attachments',
    requireStaff([
      'Super Administrator',
      'Managing Director',
      'General Manager',
      'Auditor',
      'Administrator',
      'Supervisor',
    ]),
    (req: AuthedRequest, res) => {
      const user = req.staffUser!;
      if (!canViewAllDepartmentAttachments(user)) {
        res.status(403).json({
          error:
            'Only Auditor, Finance, General Manager, Managing Director, and Super Administrator may view cross-department image attachments.',
        });
        return;
      }

      try {
        const db = getDbSnapshot();
        const allowedBranches = getAllowedBranchIdsForUser(db, user);
        const branchOk = (branchId?: string) =>
          !allowedBranches || allowedBranches.has(branchId || 'br_vi');

        const departmentFilter = String(req.query.department || '').trim();
        const sourceTypeFilter = String(req.query.sourceType || '').trim();
        const branchFilter = String(req.query.branchId || '').trim();
        const dateFromRaw = String(req.query.dateFrom || '').trim();
        const dateToRaw = String(req.query.dateTo || '').trim();
        const qFilter = String(req.query.q || '').trim().toLowerCase();

        const fromMs = dateFromRaw ? new Date(`${dateFromRaw}T00:00:00+01:00`).getTime() : NaN;
        const toMs = dateToRaw ? new Date(`${dateToRaw}T23:59:59.999+01:00`).getTime() : NaN;

        const items: UnifiedDepartmentAttachment[] = [];

        // 1. Maintenance Repair Work Order Photos
        for (const rep of db.maintenanceRepairs || []) {
          if (!branchOk(rep.branchId)) continue;
          for (const att of rep.attachments || []) {
            if (!ALLOWED_IMAGE_DATA_URL_RE.test(att.dataUrl)) continue;
            items.push({
              id: att.id,
              sourceType: 'Repair',
              sourceId: rep.id,
              sourceRef: rep.repairRef,
              department: 'Maintenance',
              branchId: rep.branchId || 'br_vi',
              title: `${rep.assetOrLocation} (${rep.category})`,
              caption: att.caption || rep.issueDescription,
              fileName: att.fileName,
              mimeType: att.mimeType,
              dataUrl: att.dataUrl,
              uploadedByName: att.uploadedByName || rep.reportedByName,
              uploadedByRole: att.uploadedByRole,
              uploadedAt: att.uploadedAt || rep.createdAt,
              status: rep.status,
            });
          }
        }

        // 2. Utility Log Meter & Delivery Receipt Photos
        for (const utl of db.utilityLogs || []) {
          if (!branchOk(utl.branchId)) continue;
          for (const att of utl.attachments || []) {
            if (!ALLOWED_IMAGE_DATA_URL_RE.test(att.dataUrl)) continue;
            items.push({
              id: att.id,
              sourceType: 'Utility Log',
              sourceId: utl.id,
              sourceRef: utl.logRef,
              department: 'Maintenance',
              branchId: utl.branchId || 'br_vi',
              title: `${utl.category} ${utl.entryType} — ${utl.meterOrTankLabel}`,
              caption: att.caption || utl.notes || `${utl.quantityDelta} ${utl.unit}`,
              fileName: att.fileName,
              mimeType: att.mimeType,
              dataUrl: att.dataUrl,
              uploadedByName: att.uploadedByName || utl.recordedByName,
              uploadedByRole: att.uploadedByRole,
              uploadedAt: att.uploadedAt || utl.createdAt,
              status: utl.auditorVerified ? 'Verified by Audit' : 'Pending Audit',
            });
          }
        }

        // 3. Damaged & Expired Stock Evidence Photos
        for (const dmg of db.damagedStockReports || []) {
          if (!branchOk(dmg.branchId)) continue;
          if (!dmg.evidenceDataUrl || !ALLOWED_IMAGE_DATA_URL_RE.test(dmg.evidenceDataUrl)) continue;
          const mimeMatch = /^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,/.exec(dmg.evidenceDataUrl);
          const dmgDept = (dmg.department || 'Inventory') as DepartmentName;
          items.push({
            id: `dmg_ev_${dmg.id}`,
            sourceType: 'Damaged Stock',
            sourceId: dmg.id,
            sourceRef: dmg.reportRef,
            department: dmgDept,
            branchId: dmg.branchId || 'br_vi',
            title: `${dmg.itemName} (${dmg.category})`,
            caption: dmg.reason || `Qty ${dmg.quantity} ${dmg.unit} · ${dmg.location}`,
            fileName: sanitizeSingleFileName(dmg.evidenceName || `${dmg.reportRef}.jpg`),
            mimeType: mimeMatch ? (mimeMatch[1] === 'image/jpg' ? 'image/jpeg' : mimeMatch[1]) : 'image/jpeg',
            dataUrl: dmg.evidenceDataUrl,
            uploadedByName: dmg.reportedByName,
            uploadedByRole: dmg.location,
            uploadedAt: dmg.createdAt,
            status: dmg.status,
          });
        }

        // 4. General Departmental Image Attachments (Housekeeping, Front Desk, Laundry, POS, Finance, etc.)
        for (const rec of db.departmentAttachments || []) {
          if (!branchOk(rec.branchId)) continue;
          if (!ALLOWED_IMAGE_DATA_URL_RE.test(rec.dataUrl)) continue;
          items.push({
            id: rec.id,
            sourceType: 'Department Record',
            sourceId: rec.id,
            sourceRef: rec.sourceRef || rec.attachmentRef,
            department: rec.department,
            branchId: rec.branchId || 'br_vi',
            title: rec.title,
            caption: rec.caption,
            fileName: rec.fileName,
            mimeType: rec.mimeType,
            dataUrl: rec.dataUrl,
            uploadedByName: rec.uploadedByName,
            uploadedByRole: rec.uploadedByRole,
            uploadedAt: rec.uploadedAt,
            status: 'Attached',
          });
        }

        const filtered = items
          .filter((item) => {
            if (departmentFilter && departmentFilter !== 'All' && item.department !== departmentFilter) {
              return false;
            }
            if (sourceTypeFilter && sourceTypeFilter !== 'All' && item.sourceType !== sourceTypeFilter) {
              return false;
            }
            if (branchFilter && branchFilter !== 'ALL' && item.branchId !== branchFilter) {
              return false;
            }
            if (!Number.isNaN(fromMs)) {
              const ts = new Date(item.uploadedAt).getTime();
              if (Number.isNaN(ts) || ts < fromMs) return false;
            }
            if (!Number.isNaN(toMs)) {
              const ts = new Date(item.uploadedAt).getTime();
              if (Number.isNaN(ts) || ts > toMs) return false;
            }
            if (qFilter) {
              const hay = [
                item.sourceRef,
                item.title,
                item.caption || '',
                item.department,
                item.fileName,
                item.uploadedByName,
                item.sourceType,
                item.status || '',
              ]
                .join(' ')
                .toLowerCase();
              if (!hay.includes(qFilter)) return false;
            }
            return true;
          })
          .sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());

        const byDepartment: Record<string, number> = {};
        const bySource: Record<string, number> = {};
        for (const it of items) {
          byDepartment[it.department] = (byDepartment[it.department] || 0) + 1;
          bySource[it.sourceType] = (bySource[it.sourceType] || 0) + 1;
        }

        res.json({
          attachments: filtered,
          totalCount: filtered.length,
          allCount: items.length,
          summary: {
            byDepartment,
            bySource,
          },
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Unable to load department image attachments.',
        });
      }
    }
  );

  router.post(
    '/staff/attachments',
    requireStaff([
      'Super Administrator',
      'Administrator',
      'General Manager',
      'Auditor',
      'Supervisor',
      'Inventory',
      'Cost Control',
      'Receptionist',
      'Waiter',
    ]),
    async (req: AuthedRequest, res) => {
      const user = req.staffUser!;
      const allowedDepts: DepartmentName[] = [
        'Front Desk',
        'Accommodation',
        'Restaurant',
        'Bar',
        'Laundry',
        'Events/Hall',
        'Housekeeping',
        'Inventory',
        'Maintenance',
        'Finance',
      ];
      const requestedDept = String(req.body?.department || user.department || 'Maintenance') as DepartmentName;
      const department: DepartmentName = allowedDepts.includes(requestedDept) ? requestedDept : 'Maintenance';
      const title = sanitizePlainText(req.body?.title, 140);
      const caption = sanitizePlainText(req.body?.caption || '', 260);
      const sourceRef = sanitizePlainText(req.body?.sourceRef || '', 60);

      if (!title || title.length < 3) {
        res.status(400).json({ error: 'A short descriptive title is required for the attachment.' });
        return;
      }

      try {
        const parsed = sanitizeImageAttachmentsInput(
          [
            {
              fileName: req.body?.fileName,
              dataUrl: req.body?.dataUrl,
              caption,
            },
          ],
          user,
          1
        );
        const img = parsed[0];

        const record = await withTransaction((db) => {
          if (!Array.isArray(db.departmentAttachments)) db.departmentAttachments = [];
          if (typeof db.counters.attachment !== 'number') {
            db.counters.attachment = db.departmentAttachments.length + 1;
          }
          const seq = db.counters.attachment++;
          const branchId = user.branchId || 'br_vi';
          const attachmentRef = `ATT-2611-${String(seq).padStart(3, '0')}`;
          const created: DepartmentAttachmentRecord = {
            id: img.id,
            attachmentRef,
            branchId,
            department,
            sourceRef: sourceRef || undefined,
            title,
            caption: caption || undefined,
            fileName: img.fileName,
            mimeType: img.mimeType,
            dataUrl: img.dataUrl,
            uploadedByStaffId: user.id,
            uploadedByName: user.name,
            uploadedByRole: user.role,
            uploadedAt: img.uploadedAt,
          };
          db.departmentAttachments.unshift(created);

          recordSecurityAudit(db, {
            actorStaffId: user.id,
            actorName: user.name,
            actorRole: user.role,
            branchId,
            action: 'Department Image Attachment Uploaded',
            resourceType: 'DepartmentAttachmentRecord',
            resourceId: attachmentRef,
            summary: `${user.name} (${department}) uploaded "${title}" (${img.fileName}).`,
            ipAddress: req.ip,
          });
          return created;
        });

        res.status(201).json({ attachment: record });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to upload department attachment.',
        });
      }
    }
  );

  router.delete(
    '/staff/attachments/:id',
    requireStaff(['Super Administrator', 'Administrator', 'Auditor', 'Supervisor', 'General Manager']),
    async (req: AuthedRequest, res) => {
      const user = req.staffUser!;
      try {
        await withTransaction((db) => {
          const list = db.departmentAttachments || [];
          const idx = list.findIndex((a) => a.id === req.params.id);
          if (idx === -1) throw new Error('Department attachment not found.');
          const target = list[idx];
          if (user.role !== 'Super Administrator' && target.uploadedByStaffId !== user.id) {
            throw new Error('Only the uploader or Super Administrator may delete this attachment.');
          }
          list.splice(idx, 1);
          recordSecurityAudit(db, {
            actorStaffId: user.id,
            actorName: user.name,
            actorRole: user.role,
            branchId: target.branchId,
            action: 'Department Image Attachment Deleted',
            resourceType: 'DepartmentAttachmentRecord',
            resourceId: target.attachmentRef,
            summary: `${user.name} deleted attachment ${target.attachmentRef} (${target.title}).`,
            ipAddress: req.ip,
          });
        });
        res.json({ ok: true });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to delete attachment.',
        });
      }
    }
  );

  // Supabase Storage configuration status & routed file upload endpoints
  router.get(
    '/staff/supabase/status',
    requireStaff([
      'Super Administrator',
      'Administrator',
      'Managing Director',
      'General Manager',
      'Auditor',
      'Cost Control',
      'Supervisor',
      'Inventory',
      'Receptionist',
      'Waiter',
    ]),
    (_req: AuthedRequest, res) => {
      res.json(getSupabaseConfig());
    }
  );

  router.post(
    '/staff/supabase/uploads',
    requireStaff([
      'Super Administrator',
      'Administrator',
      'Managing Director',
      'General Manager',
      'Auditor',
      'Cost Control',
      'Supervisor',
      'Inventory',
      'Receptionist',
      'Waiter',
    ]),
    async (req: AuthedRequest, res) => {
      const user = req.staffUser!;
      const requestedBranchId = sanitizePlainText(req.body?.branchId || user.branchId || 'br_vi', 64);

      const db = getDbSnapshot();
      const allowedBranches = getAllowedBranchIdsForUser(db, user);
      if (allowedBranches && !allowedBranches.has(requestedBranchId)) {
        res.status(403).json({ error: 'You are not authorized to upload files for this branch.' });
        return;
      }

      try {
        const storagePolicy = ensureSystemSettings(db.systemSettings).storage;
        const effectiveUseSigned =
          typeof req.body?.useSignedUrl === 'boolean'
            ? req.body.useSignedUrl
            : storagePolicy.useSignedUrls;
        const effectiveSignedExpiry =
          req.body?.signedUrlExpiresInSeconds !== undefined
            ? Number(req.body.signedUrlExpiresInSeconds)
            : storagePolicy.signedUrlExpirySeconds;

        const record = await handleSupabaseFileUpload(
          {
            fileName: String(req.body?.fileName || 'file'),
            dataUrl: typeof req.body?.dataUrl === 'string' ? req.body.dataUrl : undefined,
            base64: typeof req.body?.base64 === 'string' ? req.body.base64 : undefined,
            mimeType: typeof req.body?.mimeType === 'string' ? req.body.mimeType : undefined,
            branchId: requestedBranchId,
            caption: typeof req.body?.caption === 'string' ? req.body.caption : '',
            department:
              typeof req.body?.department === 'string' ? req.body.department : user.department,
            uploadedByStaffId: user.id,
            uploadedByName: user.name,
            useSignedUrl: effectiveUseSigned,
            signedUrlExpiresInSeconds: effectiveSignedExpiry,
          },
          {
            maxSizeBytes: storagePolicy.maxUploadSizeMb * 1024 * 1024,
            allowedMimeTypes: storagePolicy.allowedMimeTypes,
          }
        );

        await withTransaction((txDb) => {
          recordSecurityAudit(txDb, {
            actorStaffId: user.id,
            actorName: user.name,
            actorRole: user.role,
            branchId: requestedBranchId,
            action: 'Supabase File Uploaded',
            resourceType: 'SupabaseStorageObject',
            resourceId: record.storage_path,
            summary: `${user.name} uploaded ${record.file_name} (${record.file_size_bytes} bytes) to branch ${requestedBranchId}.`,
            ipAddress: req.ip,
          });
        });

        res.status(201).json({ record });
      } catch (err) {
        if (err instanceof SupabaseConfigError) {
          res.status(503).json({ error: err.message });
          return;
        }
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to upload file to Supabase Storage.',
        });
      }
    }
  );

  // =========================================================================
  // SYSTEM SETTINGS & INTEGRATIONS — SUPER ADMINISTRATOR ONLY
  // =========================================================================
  const buildSettingsPayload = (db: HotelDatabase, req: express.Request) => {
    const settings = ensureSystemSettings(db.systemSettings);
    const supabaseStatus = getSupabaseConfig();
    const envChecklist = getEnvironmentIntegrationChecklist(settings.customEnvVars);
    const resendItem = envChecklist.find((i) => i.name === 'RESEND_API_KEY');
    return {
      settings,
      envChecklist,
      supabaseStatus,
      emailConfigured: resendItem?.status === 'configured',
      emailSource: resendItem?.source,
      inboundCallbackBaseUrl: resolveSafeAppOrigin(req.headers.origin as string | undefined),
    };
  };

  router.get(
    '/staff/settings',
    requireStaff(['Super Administrator']),
    (req: AuthedRequest, res) => {
      const db = getDbSnapshot();
      res.json(buildSettingsPayload(db, req));
    }
  );

  router.patch(
    '/staff/settings',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const body = req.body ?? {};

      try {
        const updatedDbSettings = await withTransaction((db) => {
          const current = ensureSystemSettings(db.systemSettings);
          const next: SystemSettingsConfig = {
            ...current,
            general: { ...current.general },
            storage: { ...current.storage },
            email: { ...current.email },
            security: { ...current.security },
            paymentGateways: current.paymentGateways.map((g) => ({ ...g })),
            externalSites: current.externalSites.map((s) => ({ ...s })),
          };

          if (body.general && typeof body.general === 'object') {
            const g = body.general;
            if (g.appName !== undefined) {
              const name = sanitizePlainText(g.appName, 120);
              if (name.length < 3) throw new Error('Application name must be at least 3 characters.');
              next.general.appName = name;
            }
            if (g.primaryDomain !== undefined) {
              const domain = String(g.primaryDomain || '').trim();
              next.general.primaryDomain = domain ? validateSafeExternalUrl(domain, false) : '';
            }
            if (g.supportEmail !== undefined) {
              const email = String(g.supportEmail || '').trim().toLowerCase();
              if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                throw new Error('Enter a valid support email address.');
              }
              next.general.supportEmail = email;
            }
            if (g.supportPhone !== undefined) {
              next.general.supportPhone = sanitizePlainText(g.supportPhone, 40);
            }
            if (g.timezone !== undefined) {
              const tz = sanitizePlainText(g.timezone, 64);
              if (tz) next.general.timezone = tz;
            }
            if (g.currency !== undefined) {
              const cur = sanitizePlainText(g.currency, 8).toUpperCase();
              if (cur) next.general.currency = cur;
            }
            if (g.standardCheckOutTimeWat !== undefined) {
              const t = String(g.standardCheckOutTimeWat || '').trim();
              if (!/^\d{2}:\d{2}$/.test(t)) {
                throw new Error('Check-out time must be formatted as HH:MM (24-hour WAT).');
              }
              next.general.standardCheckOutTimeWat = t;
              db.securityPolicy.automatedCheckoutTimeWat = t;
            }
            if (typeof g.publicBookingEnabled === 'boolean') {
              next.general.publicBookingEnabled = g.publicBookingEnabled;
            }
            if (typeof g.maintenanceMode === 'boolean') {
              next.general.maintenanceMode = g.maintenanceMode;
            }
            if (g.maintenanceMessage !== undefined) {
              next.general.maintenanceMessage = sanitizePlainText(g.maintenanceMessage, 240);
            }
          }

          if (body.storage && typeof body.storage === 'object') {
            const st = body.storage;
            if (
              st.provider === 'Local Encrypted Store' ||
              st.provider === 'Supabase Storage' ||
              st.provider === 'Hybrid'
            ) {
              next.storage.provider = st.provider;
            }
            if (st.maxUploadSizeMb !== undefined) {
              const n = Number(st.maxUploadSizeMb);
              if (!Number.isFinite(n) || n < 1 || n > 10) {
                throw new Error('Max upload size must be between 1 and 10 MB.');
              }
              next.storage.maxUploadSizeMb = Math.round(n);
            }
            if (st.maxImageDimensionPx !== undefined) {
              const px = Number(st.maxImageDimensionPx);
              if (!Number.isFinite(px) || px < 400 || px > 4096) {
                throw new Error('Max image dimension must be between 400 and 4096 pixels.');
              }
              next.storage.maxImageDimensionPx = Math.round(px);
            }
            if (Array.isArray(st.allowedMimeTypes)) {
              const filtered = st.allowedMimeTypes.filter((m: unknown) =>
                ALLOWED_STORAGE_MIMES.includes(m as AllowedStorageMimeType)
              ) as AllowedStorageMimeType[];
              if (filtered.length === 0) {
                throw new Error(
                  'At least one allowed file format (image or text) must remain enabled.'
                );
              }
              next.storage.allowedMimeTypes = Array.from(new Set(filtered));
            }
            if (typeof st.useSignedUrls === 'boolean') {
              next.storage.useSignedUrls = st.useSignedUrls;
            }
            if (st.signedUrlExpirySeconds !== undefined) {
              const exp = Number(st.signedUrlExpirySeconds);
              if (!Number.isFinite(exp) || exp < 60 || exp > 86400) {
                throw new Error('Signed URL expiry must be between 60 and 86,400 seconds.');
              }
              next.storage.signedUrlExpirySeconds = Math.round(exp);
            }
          }

          if (body.email && typeof body.email === 'object') {
            const em = body.email;
            if (em.senderName !== undefined) {
              next.email.senderName = sanitizePlainText(em.senderName, 80) || 'Gladmann Hotel HMS';
            }
            if (em.fromAddress !== undefined) {
              const addr = String(em.fromAddress || '').trim().toLowerCase();
              if (addr && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) {
                throw new Error('Enter a valid From email address.');
              }
              next.email.fromAddress = addr;
            }
            if (em.replyToAddress !== undefined) {
              const addr = String(em.replyToAddress || '').trim().toLowerCase();
              if (addr && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) {
                throw new Error('Enter a valid Reply-To email address.');
              }
              next.email.replyToAddress = addr;
            }
            if (typeof em.welcomeEmailEnabled === 'boolean') {
              next.email.welcomeEmailEnabled = em.welcomeEmailEnabled;
            }
            if (em.deliveryMode === 'Live Send' || em.deliveryMode === 'Queue Only') {
              next.email.deliveryMode = em.deliveryMode;
            }
          }

          if (Array.isArray(body.paymentGateways)) {
            const incomingById = new Map<string, Partial<PaymentGatewaySetting>>();
            for (const g of body.paymentGateways) {
              if (g && typeof g.id === 'string') incomingById.set(g.id, g);
            }
            next.paymentGateways = next.paymentGateways.map((existing) => {
              const patch = incomingById.get(existing.id);
              if (!patch) return existing;
              return {
                ...existing,
                enabled: typeof patch.enabled === 'boolean' ? patch.enabled : existing.enabled,
                mode: patch.mode === 'Live' || patch.mode === 'Test' ? patch.mode : existing.mode,
                settlementCurrency:
                  patch.settlementCurrency !== undefined
                    ? sanitizePlainText(patch.settlementCurrency, 8).toUpperCase() || existing.settlementCurrency
                    : existing.settlementCurrency,
              };
            });
          }

          if (body.security && typeof body.security === 'object') {
            const sec = body.security;
            if (typeof sec.mfaRequiredForPrivileged === 'boolean') {
              next.security.mfaRequiredForPrivileged = sec.mfaRequiredForPrivileged;
              db.securityPolicy.mfaRequiredForPrivileged = sec.mfaRequiredForPrivileged;
            }
            if (sec.sessionIdleTimeoutMinutes !== undefined) {
              const mins = Number(sec.sessionIdleTimeoutMinutes);
              if (!Number.isFinite(mins) || mins < 5 || mins > 480) {
                throw new Error('Session idle timeout must be between 5 and 480 minutes.');
              }
              next.security.sessionIdleTimeoutMinutes = Math.round(mins);
              db.securityPolicy.sessionIdleTimeoutMinutes = Math.round(mins);
            }
            if (sec.maxFailedLoginAttempts !== undefined) {
              const attempts = Number(sec.maxFailedLoginAttempts);
              if (!Number.isFinite(attempts) || attempts < 3 || attempts > 15) {
                throw new Error('Max failed login attempts must be between 3 and 15.');
              }
              next.security.maxFailedLoginAttempts = Math.round(attempts);
              db.securityPolicy.maxFailedLoginAttempts = Math.round(attempts);
            }
            if (Array.isArray(sec.allowedCorsOrigins)) {
              const validated: string[] = [];
              for (const rawOrigin of sec.allowedCorsOrigins.slice(0, 20)) {
                const str = String(rawOrigin || '').trim();
                if (!str) continue;
                const cleanUrl = new URL(validateSafeExternalUrl(str, false));
                validated.push(cleanUrl.origin);
              }
              next.security.allowedCorsOrigins = Array.from(new Set(validated));
            }
          }

          if (Array.isArray(body.customWebhookEvents)) {
            const normalizedEvents: string[] = [];
            for (const rawEv of body.customWebhookEvents.slice(0, 40)) {
              const norm = normalizeWebhookEventName(rawEv);
              if (norm && !DEFAULT_WEBHOOK_EVENTS.includes(norm)) {
                normalizedEvents.push(norm);
              }
            }
            next.customWebhookEvents = Array.from(new Set(normalizedEvents));
          }

          next.updatedAt = new Date().toISOString();
          next.updatedByName = actor.name;
          db.systemSettings = next;

          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || 'br_vi',
            action: 'System Settings Updated',
            resourceType: 'SystemSettingsConfig',
            resourceId: 'global',
            summary: `${actor.name} updated system settings sections: ${Object.keys(body).join(', ') || 'none'}.`,
            ipAddress: req.ip,
          });

          return next;
        });

        const payload = buildSettingsPayload(getDbSnapshot(), req);
        res.json({ ...payload, settings: updatedDbSettings });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to save system settings.',
        });
      }
    }
  );

  router.post(
    '/staff/settings/external-sites',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const body = req.body ?? {};
      const name = sanitizePlainText(body.name, 100);
      const categoryRaw = String(body.category || 'Custom Integration') as ExternalSiteCategory;
      const category: ExternalSiteCategory = ALLOWED_EXTERNAL_SITE_CATEGORIES.includes(categoryRaw)
        ? categoryRaw
        : 'Custom Integration';

      if (name.length < 2) {
        res.status(400).json({ error: 'Provide a name for the external site or webhook integration.' });
        return;
      }

      try {
        const siteUrl = body.siteUrl ? validateSafeExternalUrl(String(body.siteUrl), false) : '';
        const webhookUrl = body.webhookUrl ? validateSafeExternalUrl(String(body.webhookUrl), true) : '';
        if (!siteUrl && !webhookUrl) {
          throw new Error('Provide at least a Site URL or an HTTPS Webhook URL.');
        }

        const eventsRaw = Array.isArray(body.events) ? body.events : [];
        const events = Array.from(
          new Set(
            eventsRaw
              .map((e: unknown) => normalizeWebhookEventName(e))
              .filter(Boolean) as WebhookEventType[]
          )
        );
        const notes = sanitizePlainText(body.notes || '', 260);
        const enabled = body.enabled !== false;

        const created = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const nowIso = new Date().toISOString();
          const entry: ExternalSiteIntegration = {
            id: `ext_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            name,
            category,
            siteUrl,
            webhookUrl,
            events,
            enabled,
            notes,
            lastPingStatus: null,
            lastPingCode: null,
            lastPingLatencyMs: null,
            lastPingAt: null,
            lastPingMessage: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          settings.externalSites.unshift(entry);
          settings.updatedAt = nowIso;
          settings.updatedByName = actor.name;
          db.systemSettings = settings;

          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || 'br_vi',
            action: 'External Site Integration Added',
            resourceType: 'ExternalSiteIntegration',
            resourceId: entry.id,
            summary: `${actor.name} added external site integration "${entry.name}" (${entry.category}).`,
            ipAddress: req.ip,
          });
          return entry;
        });

        res.status(201).json({ site: created, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to add external site integration.',
        });
      }
    }
  );

  router.patch(
    '/staff/settings/external-sites/:id',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const body = req.body ?? {};
      try {
        const updated = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.externalSites.findIndex((s) => s.id === req.params.id);
          if (idx === -1) throw new Error('External site integration not found.');
          const existing = settings.externalSites[idx];

          const nextSiteUrl =
            body.siteUrl !== undefined
              ? String(body.siteUrl || '').trim()
                ? validateSafeExternalUrl(String(body.siteUrl), false)
                : ''
              : existing.siteUrl;
          const nextWebhookUrl =
            body.webhookUrl !== undefined
              ? String(body.webhookUrl || '').trim()
                ? validateSafeExternalUrl(String(body.webhookUrl), true)
                : ''
              : existing.webhookUrl;
          if (!nextSiteUrl && !nextWebhookUrl) {
            throw new Error('Integration must retain either a Site URL or an HTTPS Webhook URL.');
          }

          const categoryRaw = body.category as ExternalSiteCategory | undefined;
          const nextCategory =
            categoryRaw && ALLOWED_EXTERNAL_SITE_CATEGORIES.includes(categoryRaw)
              ? categoryRaw
              : existing.category;

          const nextEvents = Array.isArray(body.events)
            ? (Array.from(
                new Set(
                  body.events
                    .map((e: unknown) => normalizeWebhookEventName(e))
                    .filter(Boolean)
                )
              ) as WebhookEventType[])
            : existing.events;

          const nowIso = new Date().toISOString();
          const next: ExternalSiteIntegration = {
            ...existing,
            name: body.name !== undefined ? sanitizePlainText(body.name, 100) || existing.name : existing.name,
            category: nextCategory,
            siteUrl: nextSiteUrl,
            webhookUrl: nextWebhookUrl,
            events: nextEvents,
            enabled: typeof body.enabled === 'boolean' ? body.enabled : existing.enabled,
            notes: body.notes !== undefined ? sanitizePlainText(body.notes, 260) : existing.notes,
            updatedAt: nowIso,
          };
          settings.externalSites[idx] = next;
          settings.updatedAt = nowIso;
          settings.updatedByName = actor.name;
          db.systemSettings = settings;

          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || 'br_vi',
            action: 'External Site Integration Updated',
            resourceType: 'ExternalSiteIntegration',
            resourceId: next.id,
            summary: `${actor.name} updated external site "${next.name}" (enabled=${next.enabled}).`,
            ipAddress: req.ip,
          });
          return next;
        });
        res.json({ site: updated, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to update external site integration.',
        });
      }
    }
  );

  router.delete(
    '/staff/settings/external-sites/:id',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      try {
        await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.externalSites.findIndex((s) => s.id === req.params.id);
          if (idx === -1) throw new Error('External site integration not found.');
          const [removed] = settings.externalSites.splice(idx, 1);
          settings.updatedAt = new Date().toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;

          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || 'br_vi',
            action: 'External Site Integration Removed',
            resourceType: 'ExternalSiteIntegration',
            resourceId: removed.id,
            summary: `${actor.name} removed external site integration "${removed.name}".`,
            ipAddress: req.ip,
          });
        });
        res.json({ ok: true, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to delete external site integration.',
        });
      }
    }
  );

  router.post(
    '/staff/settings/test-supabase',
    requireStaff(['Super Administrator']),
    async (_req: AuthedRequest, res) => {
      const cfg = getSupabaseConfig();
      const client = getSupabaseClient();
      if (!cfg.configured || !client) {
        const missing: string[] = [];
        if (!cfg.hasUrl) {
          missing.push(
            cfg.urlSource === 'placeholder'
              ? 'SUPABASE_URL (still set to a placeholder or invalid URL)'
              : 'SUPABASE_URL (or VITE_SUPABASE_URL)'
          );
        }
        if (!cfg.hasAnonKey) {
          missing.push(
            cfg.keySource === 'placeholder'
              ? 'SUPABASE_ANON_KEY (still set to a placeholder value)'
              : 'SUPABASE_ANON_KEY (or VITE_SUPABASE_ANON_KEY)'
          );
        }
        const detail = `Supabase is not configured on the server. Missing or invalid: ${missing.join(', ')}. Set them in Render Environment Variables or System Settings → API Keys & Env Vars.`;
        res.status(503).json({
          ok: false,
          configured: false,
          hasUrl: cfg.hasUrl,
          hasAnonKey: cfg.hasAnonKey,
          urlSource: cfg.urlSource,
          keySource: cfg.keySource,
          bucket: cfg.bucket,
          tableName: cfg.tableName,
          error: detail,
          message: detail,
        });
        return;
      }

      const startMs = Date.now();
      let storageOk = false;
      let storageMessage = '';
      let tableOk = false;
      let tableMessage = '';

      try {
        const { error: storageErr } = await client.storage.from(cfg.bucket).list('', { limit: 1 });
        if (storageErr) {
          storageMessage = storageErr.message;
        } else {
          storageOk = true;
          storageMessage = `Bucket "${cfg.bucket}" reachable.`;
        }
      } catch (err) {
        storageMessage = err instanceof Error ? err.message : 'Storage probe failed.';
      }

      try {
        const { error: tableErr } = await client.from(cfg.tableName).select('id').limit(1);
        if (tableErr) {
          tableMessage = tableErr.message;
        } else {
          tableOk = true;
          tableMessage = `Table "${cfg.tableName}" reachable.`;
        }
      } catch (err) {
        tableMessage = err instanceof Error ? err.message : 'Database table probe failed.';
      }

      res.json({
        ok: storageOk && tableOk,
        configured: true,
        latencyMs: Date.now() - startMs,
        bucket: cfg.bucket,
        tableName: cfg.tableName,
        storageOk,
        storageMessage,
        tableOk,
        tableMessage,
      });
    }
  );

  router.post(
    '/staff/settings/provision-supabase',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;

      const rawMode = String(body.mode || 'auto').trim().toLowerCase();
      const mode: SupabaseProvisionMode =
        rawMode === 'management-api' || rawMode === 'postgres' ? rawMode : 'auto';

      const transientAccessToken =
        typeof body.accessToken === 'string' && body.accessToken.trim()
          ? body.accessToken.trim()
          : undefined;
      const transientDatabaseUrl =
        typeof body.databaseUrl === 'string' && body.databaseUrl.trim()
          ? body.databaseUrl.trim()
          : undefined;
      const projectRefOverride =
        typeof body.projectRef === 'string' && body.projectRef.trim()
          ? body.projectRef.trim()
          : undefined;

      const saveToVault = Boolean(body.saveToVault);
      const saveStoragePolicy = body.saveStoragePolicy !== false;

      const currentDb = getDbSnapshot();
      const currentSettings = ensureSystemSettings(currentDb.systemSettings);

      const requestedMimes = Array.isArray(body.allowedMimeTypes)
        ? body.allowedMimeTypes
            .map((m) => String(m || '').trim().toLowerCase())
            .filter((m): m is AllowedStorageMimeType =>
              (ALLOWED_STORAGE_MIMES as readonly string[]).includes(m)
            )
        : currentSettings.storage.allowedMimeTypes;

      const allowedMimeTypes: AllowedStorageMimeType[] =
        requestedMimes.length > 0 ? requestedMimes : [...ALLOWED_STORAGE_MIMES];

      const maxUploadSizeMb =
        typeof body.maxUploadSizeMb === 'number' && Number.isFinite(body.maxUploadSizeMb)
          ? Math.min(10, Math.max(1, Math.floor(body.maxUploadSizeMb)))
          : currentSettings.storage.maxUploadSizeMb;

      const useSignedUrls =
        typeof body.useSignedUrls === 'boolean'
          ? body.useSignedUrls
          : currentSettings.storage.useSignedUrls;

      try {
        if (saveToVault && (transientAccessToken || transientDatabaseUrl || projectRefOverride)) {
          await withTransaction((db) => {
            if (projectRefOverride) {
              setEncryptedSecretOnDb(db, {
                key: 'SUPABASE_PROJECT_REF',
                value: projectRefOverride,
                actorStaffId: actor.id,
                actorName: actor.name,
              });
            }
            if (transientAccessToken) {
              setEncryptedSecretOnDb(db, {
                key: 'SUPABASE_ACCESS_TOKEN',
                value: transientAccessToken,
                actorStaffId: actor.id,
                actorName: actor.name,
              });
            }
            if (transientDatabaseUrl) {
              setEncryptedSecretOnDb(db, {
                key: 'SUPABASE_DATABASE_URL',
                value: transientDatabaseUrl,
                actorStaffId: actor.id,
                actorName: actor.name,
              });
            }
            syncRuntimeConfigFromDb(db);
          });
        }

        const result = await provisionSupabaseStorage({
          mode,
          projectRef: projectRefOverride,
          allowedMimeTypes,
          maxUploadSizeMb,
          useSignedUrls,
          transientAccessToken,
          transientDatabaseUrl,
        });

        await withTransaction((db) => {
          if (result.ok && saveStoragePolicy) {
            const settings = ensureSystemSettings(db.systemSettings);
            settings.storage = {
              ...settings.storage,
              allowedMimeTypes: result.enabledMimeTypes,
              maxUploadSizeMb: result.maxUploadSizeMb,
              useSignedUrls: result.useSignedUrls,
            };
            settings.updatedAt = new Date().toISOString();
            settings.updatedByName = actor.name;
            db.systemSettings = settings;
          }

          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || 'br_vi',
            action: result.ok
              ? 'Supabase Storage Auto-Provisioned'
              : 'Supabase Storage Auto-Provision Failed',
            resourceType: 'SystemSettingsConfig',
            resourceId: result.bucket,
            summary: result.ok
              ? `${actor.name} auto-provisioned bucket "${result.bucket}" and table "public.${result.tableName}" via ${result.methodUsed} (${result.enabledMimeTypes.length} formats).`
              : `${actor.name} auto-provision attempt (${mode}) failed for bucket "${result.bucket}".`,
            ipAddress: req.ip,
          });
        });

        const freshDb = getDbSnapshot();
        res.json({
          ...result,
          settingsPayload: buildSettingsPayload(freshDb, req),
        });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Unable to run automatic Supabase storage setup.';
        res.status(400).json({
          ok: false,
          methodUsed: null,
          message,
          steps: [],
          verification: {
            ran: false,
            ok: false,
            storageOk: false,
            storageMessage: '',
            tableOk: false,
            tableMessage: '',
          },
        });
      }
    }
  );

  router.post(
    '/staff/settings/test-webhook',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const siteId = String(req.body?.siteId || '').trim();
      if (!siteId) {
        res.status(400).json({ error: 'Select an external site integration to ping.' });
        return;
      }

      const db = getDbSnapshot();
      const settings = ensureSystemSettings(db.systemSettings);
      const target = settings.externalSites.find((s) => s.id === siteId);
      if (!target) {
        res.status(404).json({ error: 'External site integration not found.' });
        return;
      }
      if (!target.webhookUrl) {
        res.status(400).json({ error: 'This integration does not have an HTTPS webhook URL configured.' });
        return;
      }

      let safeTarget: URL;
      try {
        safeTarget = await assertSafePublicWebhookTarget(target.webhookUrl);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Blocked webhook destination.' });
        return;
      }

      const startMs = Date.now();
      let pingOk = false;
      let statusCode: number | null = null;
      let message = '';

      try {
        const response = await fetch(safeTarget.toString(), {
          method: 'POST',
          redirect: 'manual',
          signal: AbortSignal.timeout(5000),
          headers: {
            'Content-Type': 'application/json',
            'X-Gladmann-Event': 'settings.ping',
            'X-Gladmann-Integration-Id': target.id,
          },
          body: JSON.stringify({
            event: 'settings.ping',
            integrationId: target.id,
            integrationName: target.name,
            sentAt: new Date().toISOString(),
            sentBy: actor.name,
          }),
        });
        statusCode = response.status;
        pingOk = response.status >= 200 && response.status < 300;
        message = pingOk
          ? `Endpoint acknowledged ping with HTTP ${response.status}.`
          : `Endpoint responded with HTTP ${response.status}.`;
      } catch (err) {
        message = err instanceof Error ? `Ping failed: ${err.message}` : 'Webhook ping failed.';
      }

      const latencyMs = Date.now() - startMs;
      const nowIso = new Date().toISOString();

      await withTransaction((txDb) => {
        const txSettings = ensureSystemSettings(txDb.systemSettings);
        const idx = txSettings.externalSites.findIndex((s) => s.id === siteId);
        if (idx !== -1) {
          txSettings.externalSites[idx] = {
            ...txSettings.externalSites[idx],
            lastPingStatus: pingOk ? 'ok' : 'failed',
            lastPingCode: statusCode,
            lastPingLatencyMs: latencyMs,
            lastPingAt: nowIso,
            lastPingMessage: message,
            updatedAt: nowIso,
          };
          txDb.systemSettings = txSettings;
        }
        recordSecurityAudit(txDb, {
          actorStaffId: actor.id,
          actorName: actor.name,
          actorRole: actor.role,
          branchId: actor.branchId || 'br_vi',
          action: 'External Webhook Ping Tested',
          resourceType: 'ExternalSiteIntegration',
          resourceId: target.id,
          summary: `${actor.name} tested webhook for "${target.name}" -> ${pingOk ? 'OK' : 'FAILED'} (${statusCode ?? 'no status'}, ${latencyMs}ms).`,
          ipAddress: req.ip,
        });
      });

      res.json({
        ok: pingOk,
        statusCode,
        latencyMs,
        message,
        ...buildSettingsPayload(getDbSnapshot(), req),
      });
    }
  );

  router.post(
    '/staff/settings/test-email',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const resendKey = getRuntimeEnv('RESEND_API_KEY').trim();
      const configured =
        Boolean(resendKey) && !resendKey.includes('REPLACE_WITH_');

      if (!configured) {
        res.json({
          ok: false,
          configured: false,
          message:
            'RESEND_API_KEY is not configured yet. Add it under System Settings → API Keys & Env Vars (DB Override) or in your server environment variables.',
        });
        return;
      }

      const recipient = String(actor.email || '').trim().toLowerCase();
      if (!recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
        res.status(400).json({
          ok: false,
          configured: true,
          message: 'Your Super Administrator account does not have a valid contact email configured.',
        });
        return;
      }

      const settings = ensureSystemSettings(getDbSnapshot().systemSettings);
      const fromAddress =
        getRuntimeEnv('EMAIL_FROM').trim() ||
        `${settings.email.senderName} <${settings.email.fromAddress || 'noreply@gladmannhotel.ng'}>`;

      try {
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          signal: AbortSignal.timeout(7000),
          headers: {
            Authorization: `Bearer ${resendKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: fromAddress,
            to: [recipient],
            reply_to: settings.email.replyToAddress || undefined,
            subject: 'Gladmann HMS — Test Email Delivery Verification',
            html: `<p>Hello ${actor.name.replace(/[<>&]/g, '')},</p><p>This test confirms outbound email delivery is properly configured for <strong>${settings.general.appName.replace(/[<>&]/g, '')}</strong>.</p>`,
          }),
        });
        if (!response.ok) {
          res.status(502).json({
            ok: false,
            configured: true,
            message: `Email provider returned HTTP ${response.status}. Verify EMAIL_FROM domain verification and RESEND_API_KEY.`,
          });
          return;
        }
        await withTransaction((txDb) => {
          recordSecurityAudit(txDb, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || 'br_vi',
            action: 'Test Email Delivery Sent',
            resourceType: 'SystemSettingsConfig',
            resourceId: 'email',
            summary: `${actor.name} triggered a live email delivery test to their own staff email.`,
            ipAddress: req.ip,
          });
        });
        res.json({
          ok: true,
          configured: true,
          message: `Test email dispatched to ${recipient}.`,
        });
      } catch (err) {
        res.status(502).json({
          ok: false,
          configured: true,
          message: err instanceof Error ? err.message : 'Unable to reach email provider.',
        });
      }
    }
  );

  // --- Payment Gateways CRUD (Super Administrator only) ---
  router.post(
    '/staff/settings/payment-gateways',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const body = req.body ?? {};
      const provider = sanitizePlainText(body.provider, 60);
      if (provider.length < 2) {
        res.status(400).json({ error: 'Enter a payment provider name (at least 2 characters).' });
        return;
      }
      try {
        const envSecretName = body.envSecretName
          ? validateEnvVarName(body.envSecretName)
          : undefined;
        const created = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const entry: PaymentGatewaySetting = {
            id: `pg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            provider,
            enabled: body.enabled !== false,
            mode: body.mode === 'Live' ? 'Live' : 'Test',
            settlementCurrency: sanitizePlainText(body.settlementCurrency || 'NGN', 8).toUpperCase() || 'NGN',
            ...(envSecretName ? { envSecretName } : {}),
            notes: sanitizePlainText(body.notes || '', 200),
            isCustom: true,
          };
          settings.paymentGateways.push(entry);
          settings.updatedAt = new Date().toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || 'br_vi',
            action: 'Payment Gateway Added',
            resourceType: 'PaymentGatewaySetting',
            resourceId: entry.id,
            summary: `${actor.name} added payment gateway "${entry.provider}" (${entry.mode}).`,
            ipAddress: req.ip,
          });
          return entry;
        });
        res.status(201).json({ gateway: created, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to add payment gateway.',
        });
      }
    }
  );

  router.patch(
    '/staff/settings/payment-gateways/:id',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const body = req.body ?? {};
      try {
        const updated = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.paymentGateways.findIndex((g) => g.id === req.params.id);
          if (idx === -1) throw new Error('Payment gateway not found.');
          const existing = settings.paymentGateways[idx];
          const envSecretName =
            body.envSecretName !== undefined
              ? String(body.envSecretName || '').trim()
                ? validateEnvVarName(body.envSecretName)
                : undefined
              : existing.envSecretName;
          const next: PaymentGatewaySetting = {
            ...existing,
            provider:
              body.provider !== undefined
                ? sanitizePlainText(body.provider, 60) || existing.provider
                : existing.provider,
            enabled: typeof body.enabled === 'boolean' ? body.enabled : existing.enabled,
            mode: body.mode === 'Live' || body.mode === 'Test' ? body.mode : existing.mode,
            settlementCurrency:
              body.settlementCurrency !== undefined
                ? sanitizePlainText(body.settlementCurrency, 8).toUpperCase() || existing.settlementCurrency
                : existing.settlementCurrency,
            envSecretName,
            notes: body.notes !== undefined ? sanitizePlainText(body.notes, 200) : existing.notes,
          };
          settings.paymentGateways[idx] = next;
          settings.updatedAt = new Date().toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || 'br_vi',
            action: 'Payment Gateway Updated',
            resourceType: 'PaymentGatewaySetting',
            resourceId: next.id,
            summary: `${actor.name} updated payment gateway "${next.provider}" (enabled=${next.enabled}, mode=${next.mode}).`,
            ipAddress: req.ip,
          });
          return next;
        });
        res.json({ gateway: updated, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to update payment gateway.',
        });
      }
    }
  );

  router.delete(
    '/staff/settings/payment-gateways/:id',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      try {
        await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.paymentGateways.findIndex((g) => g.id === req.params.id);
          if (idx === -1) throw new Error('Payment gateway not found.');
          const [removed] = settings.paymentGateways.splice(idx, 1);
          settings.updatedAt = new Date().toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || 'br_vi',
            action: 'Payment Gateway Removed',
            resourceType: 'PaymentGatewaySetting',
            resourceId: removed.id,
            summary: `${actor.name} removed payment gateway "${removed.provider}".`,
            ipAddress: req.ip,
          });
        });
        res.json({ ok: true, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to remove payment gateway.',
        });
      }
    }
  );

  // --- Custom Dynamic Settings CRUD (Super Administrator only) ---
  router.post(
    '/staff/settings/custom',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const body = req.body ?? {};
      try {
        const key = validateCustomSettingKey(body.key);
        const label = sanitizePlainText(body.label || key, 100);
        const sectionRaw = String(body.section || 'custom') as CustomSettingSection;
        const section: CustomSettingSection = ALLOWED_CUSTOM_SECTIONS.includes(sectionRaw)
          ? sectionRaw
          : 'custom';
        const valueTypeRaw = String(body.valueType || 'text') as CustomSettingValueType;
        const valueType: CustomSettingValueType = ALLOWED_CUSTOM_VALUE_TYPES.includes(valueTypeRaw)
          ? valueTypeRaw
          : 'text';
        const value = coerceCustomSettingValue(valueType, body.value);
        const description = sanitizePlainText(body.description || '', 240);

        const created = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const duplicate = settings.customSettings.find(
            (s) => s.section === section && s.key.toLowerCase() === key.toLowerCase()
          );
          if (duplicate) {
            throw new Error(`Setting key "${key}" already exists in the "${section}" section.`);
          }
          const nowIso = new Date().toISOString();
          const entry: CustomSettingRecord = {
            id: `cs_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            section,
            key,
            label,
            valueType,
            value,
            description,
            updatedAt: nowIso,
            updatedByName: actor.name,
          };
          settings.customSettings.unshift(entry);
          settings.updatedAt = nowIso;
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || 'br_vi',
            action: 'Custom Setting Added',
            resourceType: 'CustomSettingRecord',
            resourceId: `${section}:${key}`,
            summary: `${actor.name} added custom setting "${label}" (${section}.${key}).`,
            ipAddress: req.ip,
          });
          return entry;
        });
        res.status(201).json({ customSetting: created, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to add custom setting.',
        });
      }
    }
  );

  router.patch(
    '/staff/settings/custom/:id',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const body = req.body ?? {};
      try {
        const updated = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.customSettings.findIndex((s) => s.id === req.params.id);
          if (idx === -1) throw new Error('Custom setting not found.');
          const existing = settings.customSettings[idx];
          const nextSectionRaw = body.section as CustomSettingSection | undefined;
          const nextSection =
            nextSectionRaw && ALLOWED_CUSTOM_SECTIONS.includes(nextSectionRaw)
              ? nextSectionRaw
              : existing.section;
          const nextTypeRaw = body.valueType as CustomSettingValueType | undefined;
          const nextType =
            nextTypeRaw && ALLOWED_CUSTOM_VALUE_TYPES.includes(nextTypeRaw)
              ? nextTypeRaw
              : existing.valueType;
          const nextKey = body.key !== undefined ? validateCustomSettingKey(body.key) : existing.key;
          const conflict = settings.customSettings.find(
            (s) =>
              s.id !== existing.id &&
              s.section === nextSection &&
              s.key.toLowerCase() === nextKey.toLowerCase()
          );
          if (conflict) {
            throw new Error(`Setting key "${nextKey}" already exists in "${nextSection}".`);
          }
          const nextValue =
            body.value !== undefined
              ? coerceCustomSettingValue(nextType, body.value)
              : coerceCustomSettingValue(nextType, existing.value);
          const nowIso = new Date().toISOString();
          const next: CustomSettingRecord = {
            ...existing,
            section: nextSection,
            key: nextKey,
            label:
              body.label !== undefined
                ? sanitizePlainText(body.label, 100) || existing.label
                : existing.label,
            valueType: nextType,
            value: nextValue,
            description:
              body.description !== undefined
                ? sanitizePlainText(body.description, 240)
                : existing.description,
            updatedAt: nowIso,
            updatedByName: actor.name,
          };
          settings.customSettings[idx] = next;
          settings.updatedAt = nowIso;
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || 'br_vi',
            action: 'Custom Setting Updated',
            resourceType: 'CustomSettingRecord',
            resourceId: `${next.section}:${next.key}`,
            summary: `${actor.name} updated custom setting "${next.label}" (${next.section}.${next.key}).`,
            ipAddress: req.ip,
          });
          return next;
        });
        res.json({ customSetting: updated, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to update custom setting.',
        });
      }
    }
  );

  router.delete(
    '/staff/settings/custom/:id',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      try {
        await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.customSettings.findIndex((s) => s.id === req.params.id);
          if (idx === -1) throw new Error('Custom setting not found.');
          const [removed] = settings.customSettings.splice(idx, 1);
          settings.updatedAt = new Date().toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || 'br_vi',
            action: 'Custom Setting Deleted',
            resourceType: 'CustomSettingRecord',
            resourceId: `${removed.section}:${removed.key}`,
            summary: `${actor.name} removed custom setting "${removed.label}".`,
            ipAddress: req.ip,
          });
        });
        res.json({ ok: true, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to delete custom setting.',
        });
      }
    }
  );

  // --- Custom Tracked Environment Variables CRUD (Names Only — No Raw Secrets) ---
  router.post(
    '/staff/settings/env-vars',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const body = req.body ?? {};
      try {
        const name = validateEnvVarName(body.name);
        const catRaw = String(body.category || 'Custom Integration') as EnvVarStatusItem['category'];
        const category = ALLOWED_ENV_CATEGORIES.includes(catRaw) ? catRaw : 'Custom Integration';
        const description = sanitizePlainText(body.description || 'Server-side integration variable.', 220);
        const required = Boolean(body.required);

        const created = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const existingList = getEnvironmentIntegrationChecklist(settings.customEnvVars);
          if (existingList.some((e) => e.name === name)) {
            throw new Error(`Environment variable "${name}" is already tracked.`);
          }
          const entry: CustomEnvVarDefinition = {
            id: `env_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name,
            category,
            description,
            required,
          };
          settings.customEnvVars.push(entry);
          settings.updatedAt = new Date().toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || 'br_vi',
            action: 'Tracked Env Var Added',
            resourceType: 'CustomEnvVarDefinition',
            resourceId: name,
            summary: `${actor.name} registered env var "${name}" for server status tracking.`,
            ipAddress: req.ip,
          });
          return entry;
        });
        res.status(201).json({ envVar: created, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to register environment variable.',
        });
      }
    }
  );

  router.delete(
    '/staff/settings/env-vars/:id',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      try {
        await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.customEnvVars.findIndex((e) => e.id === req.params.id);
          if (idx === -1) throw new Error('Custom environment variable not found.');
          const [removed] = settings.customEnvVars.splice(idx, 1);
          settings.updatedAt = new Date().toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || 'br_vi',
            action: 'Tracked Env Var Removed',
            resourceType: 'CustomEnvVarDefinition',
            resourceId: removed.name,
            summary: `${actor.name} removed tracked env var "${removed.name}".`,
            ipAddress: req.ip,
          });
        });
        res.json({ ok: true, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to remove environment variable.',
        });
      }
    }
  );

  // --- Storage Bucket Profiles CRUD ---
  router.post(
    '/staff/settings/storage-profiles',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const body = req.body ?? {};
      const label = sanitizePlainText(body.label, 80);
      const bucketName = sanitizePlainText(body.bucketName, 80);
      const tableName = sanitizePlainText(body.tableName || '', 80);
      if (label.length < 2 || bucketName.length < 2) {
        res.status(400).json({ error: 'Provide a profile label and bucket name.' });
        return;
      }
      const provider: StorageBucketProfile['provider'] =
        body.provider === 'Local Encrypted Store' || body.provider === 'S3 Compatible'
          ? body.provider
          : 'Supabase Storage';
      try {
        const created = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const isDefault = Boolean(body.isDefault);
          if (isDefault) {
            settings.storageProfiles = settings.storageProfiles.map((p) => ({
              ...p,
              isDefault: false,
            }));
          }
          const entry: StorageBucketProfile = {
            id: `stp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            label,
            bucketName,
            tableName,
            provider,
            useSignedUrls: Boolean(body.useSignedUrls),
            isDefault,
            notes: sanitizePlainText(body.notes || '', 200),
          };
          settings.storageProfiles.push(entry);
          settings.updatedAt = new Date().toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || 'br_vi',
            action: 'Storage Profile Added',
            resourceType: 'StorageBucketProfile',
            resourceId: entry.id,
            summary: `${actor.name} added storage profile "${entry.label}" (${entry.bucketName}).`,
            ipAddress: req.ip,
          });
          return entry;
        });
        res.status(201).json({ profile: created, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to add storage profile.',
        });
      }
    }
  );

  router.patch(
    '/staff/settings/storage-profiles/:id',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const body = req.body ?? {};
      try {
        const updated = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.storageProfiles.findIndex((p) => p.id === req.params.id);
          if (idx === -1) throw new Error('Storage profile not found.');
          if (body.isDefault === true) {
            settings.storageProfiles = settings.storageProfiles.map((p) => ({
              ...p,
              isDefault: false,
            }));
          }
          const existing = settings.storageProfiles[idx];
          const next: StorageBucketProfile = {
            ...existing,
            label: body.label !== undefined ? sanitizePlainText(body.label, 80) || existing.label : existing.label,
            bucketName:
              body.bucketName !== undefined
                ? sanitizePlainText(body.bucketName, 80) || existing.bucketName
                : existing.bucketName,
            tableName: body.tableName !== undefined ? sanitizePlainText(body.tableName, 80) : existing.tableName,
            provider:
              body.provider === 'Local Encrypted Store' ||
              body.provider === 'S3 Compatible' ||
              body.provider === 'Supabase Storage'
                ? body.provider
                : existing.provider,
            useSignedUrls:
              typeof body.useSignedUrls === 'boolean' ? body.useSignedUrls : existing.useSignedUrls,
            isDefault: typeof body.isDefault === 'boolean' ? body.isDefault : existing.isDefault,
            notes: body.notes !== undefined ? sanitizePlainText(body.notes, 200) : existing.notes,
          };
          settings.storageProfiles[idx] = next;
          settings.updatedAt = new Date().toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          return next;
        });
        res.json({ profile: updated, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to update storage profile.',
        });
      }
    }
  );

  router.delete(
    '/staff/settings/storage-profiles/:id',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      try {
        await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.storageProfiles.findIndex((p) => p.id === req.params.id);
          if (idx === -1) throw new Error('Storage profile not found.');
          settings.storageProfiles.splice(idx, 1);
          settings.updatedAt = new Date().toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
        });
        res.json({ ok: true, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to delete storage profile.',
        });
      }
    }
  );

  // --- Email Sender Profiles CRUD ---
  router.post(
    '/staff/settings/email-profiles',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const body = req.body ?? {};
      const label = sanitizePlainText(body.label, 80);
      const fromAddress = String(body.fromAddress || '').trim().toLowerCase();
      const replyToAddress = String(body.replyToAddress || '').trim().toLowerCase();
      if (label.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fromAddress)) {
        res.status(400).json({ error: 'Provide a profile label and a valid From email address.' });
        return;
      }
      if (replyToAddress && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyToAddress)) {
        res.status(400).json({ error: 'Provide a valid Reply-To email address.' });
        return;
      }
      try {
        const created = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const isDefault = Boolean(body.isDefault);
          if (isDefault) {
            settings.emailProfiles = settings.emailProfiles.map((p) => ({
              ...p,
              isDefault: false,
            }));
          }
          const entry: EmailSenderProfile = {
            id: `emp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            label,
            senderName: sanitizePlainText(body.senderName || label, 80),
            fromAddress,
            replyToAddress,
            purpose: sanitizePlainText(body.purpose || '', 180),
            isDefault,
          };
          settings.emailProfiles.push(entry);
          settings.updatedAt = new Date().toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          return entry;
        });
        res.status(201).json({ profile: created, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to add email sender profile.',
        });
      }
    }
  );

  router.patch(
    '/staff/settings/email-profiles/:id',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const body = req.body ?? {};
      try {
        const updated = await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.emailProfiles.findIndex((p) => p.id === req.params.id);
          if (idx === -1) throw new Error('Email sender profile not found.');
          if (body.isDefault === true) {
            settings.emailProfiles = settings.emailProfiles.map((p) => ({
              ...p,
              isDefault: false,
            }));
          }
          const existing = settings.emailProfiles[idx];
          const fromAddress =
            body.fromAddress !== undefined
              ? String(body.fromAddress || '').trim().toLowerCase()
              : existing.fromAddress;
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fromAddress)) {
            throw new Error('Provide a valid From email address.');
          }
          const replyToAddress =
            body.replyToAddress !== undefined
              ? String(body.replyToAddress || '').trim().toLowerCase()
              : existing.replyToAddress;
          if (replyToAddress && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyToAddress)) {
            throw new Error('Provide a valid Reply-To email address.');
          }
          const next: EmailSenderProfile = {
            ...existing,
            label: body.label !== undefined ? sanitizePlainText(body.label, 80) || existing.label : existing.label,
            senderName:
              body.senderName !== undefined
                ? sanitizePlainText(body.senderName, 80) || existing.senderName
                : existing.senderName,
            fromAddress,
            replyToAddress,
            purpose: body.purpose !== undefined ? sanitizePlainText(body.purpose, 180) : existing.purpose,
            isDefault: typeof body.isDefault === 'boolean' ? body.isDefault : existing.isDefault,
          };
          settings.emailProfiles[idx] = next;
          settings.updatedAt = new Date().toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
          return next;
        });
        res.json({ profile: updated, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to update email sender profile.',
        });
      }
    }
  );

  router.delete(
    '/staff/settings/email-profiles/:id',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      try {
        await withTransaction((db) => {
          const settings = ensureSystemSettings(db.systemSettings);
          const idx = settings.emailProfiles.findIndex((p) => p.id === req.params.id);
          if (idx === -1) throw new Error('Email sender profile not found.');
          settings.emailProfiles.splice(idx, 1);
          settings.updatedAt = new Date().toISOString();
          settings.updatedByName = actor.name;
          db.systemSettings = settings;
        });
        res.json({ ok: true, ...buildSettingsPayload(getDbSnapshot(), req) });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to delete email sender profile.',
        });
      }
    }
  );

  // --- Database-Driven Encrypted Runtime Credentials Vault (Super Administrator Only) ---
  router.get(
    '/staff/settings/credentials',
    requireStaff(['Super Administrator']),
    (_req: AuthedRequest, res) => {
      res.json(buildRuntimeCredentialsPayload(getDbSnapshot()));
    }
  );

  router.put(
    '/staff/settings/credentials/:key',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const body = req.body ?? {};
      try {
        const key = validateRuntimeCredentialKey(req.params.key);
        const catRaw = body.category as EnvVarStatusItem['category'] | undefined;
        const category =
          catRaw && ALLOWED_ENV_CATEGORIES.includes(catRaw) ? catRaw : undefined;

        const saved = await withTransaction((db) => {
          const rec = setEncryptedSecretOnDb(db, {
            key,
            value: body.value,
            category,
            label: body.label !== undefined ? sanitizePlainText(body.label, 100) : undefined,
            description:
              body.description !== undefined ? sanitizePlainText(body.description, 240) : undefined,
            isSecret: typeof body.isSecret === 'boolean' ? body.isSecret : undefined,
            actorStaffId: actor.id,
            actorName: actor.name,
          });
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || 'br_vi',
            action: 'Runtime Credential Override Saved',
            resourceType: 'StoredRuntimeSecretRecord',
            resourceId: rec.key,
            summary: `${actor.name} updated encrypted DB override for ${rec.key} (fp:${rec.keyFingerprint}).`,
            ipAddress: req.ip,
          });
          return rec;
        });

        // Hot-reload in-memory vault and reset cached SDK clients immediately
        const latestDb = getDbSnapshot();
        syncRuntimeConfigFromDb(latestDb);

        res.json({
          savedKey: saved.key,
          keyFingerprint: saved.keyFingerprint,
          ...buildRuntimeCredentialsPayload(latestDb),
          settingsPayload: buildSettingsPayload(latestDb, req),
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to save runtime credential override.',
        });
      }
    }
  );

  router.post(
    '/staff/settings/credentials/batch',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const items = req.body?.items;
      if (!Array.isArray(items) || items.length === 0 || items.length > 30) {
        res.status(400).json({ error: 'Provide between 1 and 30 credential entries to update.' });
        return;
      }

      try {
        const savedKeys = await withTransaction((db) => {
          const updated: string[] = [];
          for (const raw of items) {
            if (!raw || typeof raw !== 'object') continue;
            const catRaw = raw.category as EnvVarStatusItem['category'] | undefined;
            const category =
              catRaw && ALLOWED_ENV_CATEGORIES.includes(catRaw) ? catRaw : undefined;
            const rec = setEncryptedSecretOnDb(db, {
              key: raw.key,
              value: raw.value,
              category,
              label: raw.label !== undefined ? sanitizePlainText(raw.label, 100) : undefined,
              description:
                raw.description !== undefined ? sanitizePlainText(raw.description, 240) : undefined,
              isSecret: typeof raw.isSecret === 'boolean' ? raw.isSecret : undefined,
              actorStaffId: actor.id,
              actorName: actor.name,
            });
            updated.push(rec.key);
          }
          if (updated.length === 0) {
            throw new Error('No valid credential entries provided.');
          }
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || 'br_vi',
            action: 'Runtime Credentials Batch Updated',
            resourceType: 'StoredRuntimeSecretRecord',
            resourceId: updated.join(','),
            summary: `${actor.name} updated ${updated.length} encrypted DB credential override(s): ${updated.join(', ')}.`,
            ipAddress: req.ip,
          });
          return updated;
        });

        const latestDb = getDbSnapshot();
        syncRuntimeConfigFromDb(latestDb);

        res.json({
          savedKeys,
          ...buildRuntimeCredentialsPayload(latestDb),
          settingsPayload: buildSettingsPayload(latestDb, req),
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Batch credential update failed.',
        });
      }
    }
  );

  router.delete(
    '/staff/settings/credentials/:key',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      try {
        const key = validateRuntimeCredentialKey(req.params.key);
        await withTransaction((db) => {
          if (!db.systemSecrets || !db.systemSecrets[key]) {
            throw new Error(`No database override exists for "${key}".`);
          }
          delete db.systemSecrets[key];
          recordSecurityAudit(db, {
            actorStaffId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            branchId: actor.branchId || 'br_vi',
            action: 'Runtime Credential Override Reverted',
            resourceType: 'StoredRuntimeSecretRecord',
            resourceId: key,
            summary: `${actor.name} removed DB override for ${key}; reverted to server environment fallback.`,
            ipAddress: req.ip,
          });
        });

        const latestDb = getDbSnapshot();
        syncRuntimeConfigFromDb(latestDb);

        res.json({
          ok: true,
          revertedKey: key,
          ...buildRuntimeCredentialsPayload(latestDb),
          settingsPayload: buildSettingsPayload(latestDb, req),
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to revert credential override.',
        });
      }
    }
  );

  router.post(
    '/staff/settings/credentials/reload',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      const actor = req.staffUser!;
      const payload = bootstrapRuntimeConfig(getDbSnapshot);
      await withTransaction((db) => {
        recordSecurityAudit(db, {
          actorStaffId: actor.id,
          actorName: actor.name,
          actorRole: actor.role,
          branchId: actor.branchId || 'br_vi',
          action: 'Runtime Credential Vault Reloaded',
          resourceType: 'StoredRuntimeSecretRecord',
          resourceId: 'vault',
          summary: `${actor.name} reloaded runtime credentials vault (${payload.summary.dbOverrides} DB overrides active).`,
          ipAddress: req.ip,
        });
      });
      res.json({
        ok: true,
        ...payload,
        settingsPayload: buildSettingsPayload(getDbSnapshot(), req),
      });
    }
  );

  registerModuleRoutes(router, requireStaff);
}
