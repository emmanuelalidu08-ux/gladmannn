import fs from 'node:fs';
import path from 'node:path';
import type express from 'express';
import type { StaffRole } from '../src/types/hotel.ts';
import type { AuthedRequest } from './auth.ts';
import {
  buildDataHealthOverview,
  checkIdempotencyKey,
  ensureDataProtectionState,
  pushDataHealthAlert,
  recordImmutableAudit,
  storeIdempotencyKey,
  syncAllDepartmentsSummaryToSupabase,
  verifyImmutableAuditChain,
} from './dataProtection.ts';
import {
  applyStagingRestore,
  createEncryptedBackup,
  discardStagingRestore,
  getDbSnapshot,
  stageBackupRestore,
  withTransaction,
} from './db.ts';
import { getPublicRealtimeConfig } from './supabaseClient.ts';

type RequireStaffFn = (
  allowedRoles?: StaffRole[]
) => (req: AuthedRequest, res: express.Response, next: express.NextFunction) => void;

const SENSITIVE_FIELD_RE = /password|secret|token|key|mfa|pin|credential|authorization|cookie|private/i;

function redactObject(raw: unknown, depth = 0): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || depth > 2) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 24)) {
    if (SENSITIVE_FIELD_RE.test(k)) {
      out[k] = '[REDACTED]';
      continue;
    }
    if (typeof v === 'string') {
      out[k] = v.length > 180 ? `${v.slice(0, 180)}...` : v;
    } else if (typeof v === 'number' || typeof v === 'boolean' || v === null) {
      out[k] = v;
    } else if (Array.isArray(v)) {
      out[k] = `[${v.length} item(s)]`;
    } else if (typeof v === 'object') {
      out[k] = redactObject(v, depth + 1) || '[object]';
    }
  }
  return out;
}

const AUDITED_MUTATION_PATTERNS: Array<{ re: RegExp; entityType: string; action: string }> = [
  { re: /^\/staff\/reservations$/, entityType: 'Reservation', action: 'Created Reservation' },
  { re: /^\/staff\/reservations\/[^/]+\/check-in$/, entityType: 'Reservation', action: 'Guest Check-In' },
  { re: /^\/staff\/folios\/[^/]+\/entries$/, entityType: 'FolioEntry', action: 'Posted Folio Entry / Payment' },
  { re: /^\/staff\/folios\/[^/]+\/checkout$/, entityType: 'Folio', action: 'Guest Check-Out' },
  { re: /^\/staff\/pos\/orders$/, entityType: 'PosOrder', action: 'Recorded POS Sale' },
  { re: /^\/staff\/laundry\/orders$/, entityType: 'LaundryOrder', action: 'Recorded Laundry Order' },
  { re: /^\/staff\/expenses$/, entityType: 'Expense', action: 'Recorded Expense' },
  { re: /^\/staff\/approvals\/[^/]+\/resolve$/, entityType: 'Approval', action: 'Resolved Approval' },
  { re: /^\/staff\/voids/, entityType: 'VoidRequest', action: 'Void Request / Resolution' },
  { re: /^\/staff\/inventory/, entityType: 'Inventory', action: 'Inventory Operation' },
  { re: /^\/staff\/grn/, entityType: 'GRN', action: 'Goods Received Note Operation' },
  { re: /^\/staff\/market-lists/, entityType: 'MarketList', action: 'Market List Operation' },
  { re: /^\/staff\/housekeeping-inventory/, entityType: 'HousekeepingInventory', action: 'Housekeeping Inventory Action' },
  { re: /^\/staff\/maintenance/, entityType: 'Maintenance', action: 'Maintenance Store / Asset Action' },
  { re: /^\/staff\/generators/, entityType: 'Generator', action: 'Generator / Fuel Action' },
];

/**
 * Router-level idempotency & immutable audit hook for authenticated /staff mutations.
 * Skips auth, data-protection, and sync/replay routes (which handle idempotency directly).
 */
export function createMutationGuardMiddleware(
  req: AuthedRequest,
  res: express.Response,
  next: express.NextFunction
): void {
  const isMutation = req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH';
  const apiPath = req.path.startsWith('/staff/') ? req.path : `/staff${req.path}`;
  if (!isMutation || !apiPath.startsWith('/staff/')) {
    next();
    return;
  }
  if (
    apiPath.startsWith('/staff/data-protection/') ||
    apiPath.startsWith('/staff/sync/replay') ||
    apiPath.startsWith('/staff/system-settings/')
  ) {
    next();
    return;
  }

  // Strictly require an authenticated staff session before consulting idempotency cache
  if (!req.staffUser) {
    next();
    return;
  }

  const headerKey = String(req.headers['x-idempotency-key'] || '').trim();
  const bodyKey =
    req.body && typeof req.body === 'object' && typeof req.body.idempotencyKey === 'string'
      ? req.body.idempotencyKey.trim()
      : '';
  const idempotencyKey = (headerKey || bodyKey).slice(0, 128);

  if (idempotencyKey) {
    const existing = checkIdempotencyKey(getDbSnapshot(), idempotencyKey);
    if (existing) {
      res.status(200).json({
        ...existing.responseSummary,
        duplicate: true,
        idempotencyKey,
        message: 'Duplicate transaction prevented (already processed safely).',
      });
      return;
    }
  }

  const matchedRule = AUDITED_MUTATION_PATTERNS.find((p) => p.re.test(apiPath));
  const shouldCapture = Boolean(idempotencyKey || matchedRule);
  if (!shouldCapture) {
    next();
    return;
  }

  const origJson = res.json.bind(res);
  res.json = ((payload: unknown) => {
    const status = res.statusCode || 200;
    if (status >= 200 && status < 300) {
      const actor = req.staffUser;
      const bodySnap = redactObject(req.body);
      const resSummary = redactObject(payload) || { ok: true };
      const reason =
        (req.body && typeof req.body.reason === 'string' && req.body.reason) ||
        (req.body && typeof req.body.notes === 'string' && req.body.notes) ||
        `${req.method} ${req.path}`;
      const ip = String(req.headers['x-forwarded-for'] || req.ip || '127.0.0.1').split(',')[0].trim();

      void withTransaction((db) => {
        if (idempotencyKey) {
          storeIdempotencyKey(db, {
            key: idempotencyKey,
            endpoint: `${req.method} ${apiPath}`,
            actorStaffId: actor?.id,
            statusCode: status,
            responseSummary: resSummary,
          });
        }
        if (matchedRule && actor) {
          recordImmutableAudit(db, {
            entityType: matchedRule.entityType,
            entityId: String(req.params?.id || apiPath.split('/').pop() || matchedRule.entityType),
            action: matchedRule.action,
            actor,
            originalValue: null,
            modifiedValue: bodySnap,
            reason: String(reason).slice(0, 300),
            ipAddress: ip,
          });

          // Anomaly alert: >= 3 void actions within 5 minutes
          if (matchedRule.entityType === 'VoidRequest') {
            const fiveMinAgo = Date.now() - 5 * 60_000;
            const recentVoids = (db.immutableAuditLogs || []).filter(
              (l) =>
                l.entityType === 'VoidRequest' && new Date(l.createdAt).getTime() >= fiveMinAgo
            );
            const alreadyAlerted = (db.healthAlerts || []).some(
              (a) =>
                a.category === 'anomaly' &&
                a.title.includes('Elevated Void Activity') &&
                new Date(a.createdAt).getTime() >= fiveMinAgo
            );
            if (recentVoids.length >= 3 && !alreadyAlerted) {
              pushDataHealthAlert(db, {
                severity: 'warning',
                category: 'anomaly',
                title: 'Elevated Void Activity Detected',
                detail: `${recentVoids.length} void requests/resolutions recorded within the last 5 minutes (latest by ${actor.name}). Please review the immutable audit log.`,
                branchId: actor.branchId || 'br_vi',
                notifySuperAdmin: true,
              });
            }
          }
        }
      }).catch(() => undefined);
    }
    return origJson(payload);
  }) as typeof res.json;

  next();
}

export function registerDataProtectionRoutes(
  router: express.Router,
  requireStaff: RequireStaffFn
): void {
  // ---------------------------------------------------------------------------
  // 1. REALTIME CLIENT CONFIG (SAFE ANON-ONLY — NEVER EXPOSES SERVICE_ROLE KEY)
  // ---------------------------------------------------------------------------
  router.get('/sync/realtime-config', requireStaff(), (_req, res) => {
    const cfg = getPublicRealtimeConfig();
    res.json({
      enabled: cfg.enabled,
      url: cfg.url,
      anonKey: cfg.anonKey,
      tables: cfg.tables,
    });
  });

  // ---------------------------------------------------------------------------
  // 2. LIGHTWEIGHT SYNC STATUS (ALL AUTHENTICATED STAFF)
  // ---------------------------------------------------------------------------
  router.get('/staff/sync/status', requireStaff(), (_req, res) => {
    const db = getDbSnapshot();
    ensureDataProtectionState(db);
    const rt = getPublicRealtimeConfig();
    res.json({
      ok: true,
      dbVersion: db.syncMeta!.dbVersion || 1,
      realtimeEnabled: rt.enabled,
      lastSyncAttemptAt: db.syncMeta!.lastSyncAttemptAt,
      lastSuccessfulSyncAt: db.syncMeta!.lastSuccessfulSyncAt,
      pendingReplicationCount: (db.pendingSupabaseSync || []).length,
      lastBackupAt: db.backupSchedule!.lastSuccessfulBackupAt,
      nextScheduledBackupAt: db.backupSchedule!.nextScheduledBackupAt,
      serverTime: new Date().toISOString(),
    });
  });

  // ---------------------------------------------------------------------------
  // 3. OFFLINE QUEUE REPLAY (DUPLICATE PREVENTION + CONFLICT DETECTION)
  // ---------------------------------------------------------------------------
  router.post('/staff/sync/replay', requireStaff(), async (req: AuthedRequest, res) => {
    try {
      const actor = req.staffUser!;
      const idempotencyKey = String(
        req.headers['x-idempotency-key'] || req.body?.idempotencyKey || ''
      )
        .trim()
        .slice(0, 128);
      if (!idempotencyKey) {
        res.status(400).json({ error: 'idempotencyKey is required for offline queue replay.' });
        return;
      }

      const actionType = String(req.body?.actionType || '').trim();
      const payload =
        req.body?.payload && typeof req.body.payload === 'object'
          ? (req.body.payload as Record<string, unknown>)
          : {};
      const expectedDbVersion =
        req.body?.expectedDbVersion !== undefined ? Number(req.body.expectedDbVersion) : null;
      const resolution = String(req.body?.resolution || '').trim();
      const queuedAt = String(req.body?.queuedAt || new Date().toISOString());

      // Duplicate check BEFORE modifying anything
      const existing = checkIdempotencyKey(getDbSnapshot(), idempotencyKey);
      if (existing) {
        res.status(200).json({
          ok: true,
          duplicate: true,
          idempotencyKey,
          statusCode: existing.statusCode,
          summary: existing.responseSummary,
          message: 'Duplicate offline action prevented (already synced earlier).',
        });
        return;
      }

      if (actionType === 'audit_ping' && actor.role !== 'Super Administrator') {
        res.status(403).json({ error: 'Only Super Administrator can run diagnostic sync pings.' });
        return;
      }

      const outcome = await withTransaction((db) => {
        ensureDataProtectionState(db);
        // Re-check inside atomic transaction lock to eliminate race conditions
        const innerExisting = checkIdempotencyKey(db, idempotencyKey);
        if (innerExisting) {
          return {
            status: 200,
            body: {
              ok: true,
              duplicate: true,
              idempotencyKey,
              summary: innerExisting.responseSummary,
              message: 'Duplicate offline action prevented (already synced earlier).',
            },
          };
        }

        const currentVersion = db.syncMeta!.dbVersion || 1;
        // Optimistic concurrency conflict check for reservation_note edits
        if (
          actionType === 'reservation_note' &&
          expectedDbVersion !== null &&
          Number.isFinite(expectedDbVersion) &&
          expectedDbVersion < currentVersion &&
          resolution !== 'merge_note'
        ) {
          const targetId = String(payload.reservationId || '');
          const targetRes = db.reservations.find((r) => r.id === targetId);
          return {
            status: 409,
            body: {
              conflict: true,
              idempotencyKey,
              error: 'Record was updated by another user while offline. Review before applying.',
              serverVersion: currentVersion,
              expectedDbVersion,
              serverSnapshot: targetRes
                ? {
                    bookingRef: targetRes.bookingRef,
                    status: targetRes.status,
                    notes: targetRes.notes || '',
                  }
                : null,
            },
          };
        }

        let summary: Record<string, unknown> = { ok: true, actionType, queuedAt };

        if (actionType === 'reservation_note') {
          const reservationId = String(payload.reservationId || '').trim();
          const noteText = String(payload.note || '').trim().slice(0, 300);
          if (!reservationId || !noteText) {
            throw new Error('reservationId and note are required.');
          }
          const target = db.reservations.find((r) => r.id === reservationId);
          if (!target) {
            throw new Error('Target reservation not found.');
          }
          const prevNote = target.notes || '';
          const stamp = `[Offline Sync ${queuedAt.slice(0, 16).replace('T', ' ')}] ${actor.name}: ${noteText}`;
          target.notes = prevNote ? `${prevNote}\n${stamp}` : stamp;
          recordImmutableAudit(db, {
            entityType: 'Reservation',
            entityId: target.bookingRef,
            action: 'Synced Offline Reservation Note',
            actor,
            originalValue: { notes: prevNote.slice(0, 200) },
            modifiedValue: { notes: target.notes.slice(0, 200) },
            reason: `Replayed queued offline action (${idempotencyKey.slice(0, 12)})`,
          });
          summary = {
            ok: true,
            actionType,
            bookingRef: target.bookingRef,
            message: `Offline note merged into ${target.bookingRef}.`,
          };
        } else if (actionType === 'audit_ping') {
          const label = String(payload.label || 'Duplicate-guard diagnostic').slice(0, 120);
          recordImmutableAudit(db, {
            entityType: 'SyncDiagnostic',
            entityId: idempotencyKey.slice(0, 16),
            action: 'Idempotency Diagnostic Ping',
            actor,
            originalValue: null,
            modifiedValue: { label, queuedAt },
            reason: 'Super Administrator verified duplicate-prevention guard',
          });
          summary = {
            ok: true,
            actionType,
            label,
            message: 'Diagnostic sync recorded safely.',
          };
        } else if (actionType === 'queued_operation') {
          const desc = String(payload.description || 'Offline operational record').slice(0, 240);
          const dept = String(payload.department || actor.department || 'Front Desk').slice(0, 60);
          db.activityLogs.unshift({
            id: `act_sync_${Date.now()}`,
            branchId: actor.branchId || 'br_vi',
            action: 'Offline Queued Action Synchronized',
            department: dept as any,
            actorName: actor.name,
            actorRole: actor.role,
            details: `${desc} (Key: ${idempotencyKey.slice(0, 12)})`,
            createdAt: new Date().toISOString(),
          });
          recordImmutableAudit(db, {
            entityType: 'OfflineSync',
            entityId: idempotencyKey.slice(0, 16),
            action: 'Replayed Queued Offline Operation',
            actor,
            originalValue: null,
            modifiedValue: redactObject(payload),
            reason: desc,
          });
          summary = {
            ok: true,
            actionType,
            message: 'Queued offline operation synchronized safely.',
          };
        } else {
          throw new Error(`Unsupported offline action type "${actionType}".`);
        }

        storeIdempotencyKey(db, {
          key: idempotencyKey,
          endpoint: 'POST /staff/sync/replay',
          actorStaffId: actor.id,
          statusCode: 200,
          responseSummary: summary,
        });

        return {
          status: 200,
          body: { ...summary, duplicate: false, idempotencyKey },
        };
      });

      res.status(outcome.status).json(outcome.body);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to replay queued offline operation.',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 4. SUPER ADMIN DATA HEALTH & BACKUP MONITORING OVERVIEW
  // ---------------------------------------------------------------------------
  router.get(
    '/staff/data-protection/overview',
    requireStaff(['Super Administrator']),
    (_req, res) => {
      const overview = buildDataHealthOverview(getDbSnapshot());
      res.json(overview);
    }
  );

  // ---------------------------------------------------------------------------
  // 5. IMMUTABLE AUDIT LOGS & HASH CHAIN VERIFICATION (SUPER ADMIN + AUDITOR)
  // ---------------------------------------------------------------------------
  router.get(
    '/staff/data-protection/audit-logs',
    requireStaff(['Super Administrator', 'Auditor']),
    (req, res) => {
      const db = getDbSnapshot();
      ensureDataProtectionState(db);
      const q = String(req.query.q || '').trim().toLowerCase();
      const entityType = String(req.query.entityType || '').trim();
      let logs = db.immutableAuditLogs || [];
      if (entityType && entityType !== 'All') {
        logs = logs.filter((l) => l.entityType === entityType);
      }
      if (q) {
        logs = logs.filter(
          (l) =>
            l.auditRef.toLowerCase().includes(q) ||
            l.action.toLowerCase().includes(q) ||
            l.actorName.toLowerCase().includes(q) ||
            l.entityId.toLowerCase().includes(q) ||
            l.reason.toLowerCase().includes(q)
        );
      }
      res.json({
        logs: logs.slice(0, 300),
        totalCount: (db.immutableAuditLogs || []).length,
        chain: verifyImmutableAuditChain(db.immutableAuditLogs || []),
      });
    }
  );

  router.get(
    '/staff/data-protection/verify-chain',
    requireStaff(['Super Administrator', 'Auditor']),
    (_req, res) => {
      const db = getDbSnapshot();
      ensureDataProtectionState(db);
      res.json(verifyImmutableAuditChain(db.immutableAuditLogs || []));
    }
  );

  // ---------------------------------------------------------------------------
  // 6. AUTOMATED BACKUPS (DATABASE + SEPARATE ATTACHMENTS BACKUP)
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/data-protection/backups',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      try {
        const backupType =
          req.body?.backupType === 'attachments' ? 'attachments' : 'database';
        const notes = String(req.body?.notes || '').trim().slice(0, 240);
        const backup = await createEncryptedBackup(req.staffUser!, notes, {
          backupType,
          triggerMode: 'Manual',
        });
        res.status(201).json({ backup });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Unable to create encrypted backup.',
        });
      }
    }
  );

  router.post(
    '/staff/data-protection/schedule',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      try {
        const schedule = await withTransaction((db) => {
          ensureDataProtectionState(db);
          const sched = db.backupSchedule!;
          const prev = { ...sched };
          if (typeof req.body?.enabled === 'boolean') sched.enabled = req.body.enabled;
          if (req.body?.intervalMinutes !== undefined) {
            const mins = Number(req.body.intervalMinutes);
            if (!Number.isFinite(mins) || mins < 15 || mins > 10080) {
              throw new Error('Database backup interval must be between 15 and 10,080 minutes.');
            }
            sched.intervalMinutes = Math.floor(mins);
            sched.nextScheduledBackupAt = new Date(Date.now() + sched.intervalMinutes * 60_000).toISOString();
          }
          if (req.body?.attachmentIntervalMinutes !== undefined) {
            const mins = Number(req.body.attachmentIntervalMinutes);
            if (!Number.isFinite(mins) || mins < 60 || mins > 20160) {
              throw new Error('Attachment backup interval must be between 60 and 20,160 minutes.');
            }
            sched.attachmentIntervalMinutes = Math.floor(mins);
            sched.nextScheduledAttachmentBackupAt = new Date(
              Date.now() + sched.attachmentIntervalMinutes * 60_000
            ).toISOString();
          }
          if (req.body?.retentionCount !== undefined) {
            const keep = Number(req.body.retentionCount);
            if (!Number.isFinite(keep) || keep < 5 || keep > 200) {
              throw new Error('Retention count must be between 5 and 200 snapshots.');
            }
            sched.retentionCount = Math.floor(keep);
          }
          if (typeof req.body?.offsiteReplicationEnabled === 'boolean') {
            sched.offsiteReplicationEnabled = req.body.offsiteReplicationEnabled;
          }
          recordImmutableAudit(db, {
            entityType: 'BackupSchedule',
            entityId: 'global',
            action: 'Updated Backup Schedule',
            actor: req.staffUser!,
            originalValue: {
              enabled: prev.enabled,
              intervalMinutes: prev.intervalMinutes,
              attachmentIntervalMinutes: prev.attachmentIntervalMinutes,
              retentionCount: prev.retentionCount,
              offsiteReplicationEnabled: prev.offsiteReplicationEnabled,
            },
            modifiedValue: {
              enabled: sched.enabled,
              intervalMinutes: sched.intervalMinutes,
              attachmentIntervalMinutes: sched.attachmentIntervalMinutes,
              retentionCount: sched.retentionCount,
              offsiteReplicationEnabled: sched.offsiteReplicationEnabled,
            },
            reason: 'Super Administrator adjusted automated backup policy.',
          });
          return { ...sched };
        });
        res.json({ schedule });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to update backup schedule.',
        });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 7. MANUAL ALL-DEPARTMENTS SYNC TO CENTRAL SUPABASE
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/data-protection/sync-now',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      try {
        const result = await withTransaction(async (db) => {
          return syncAllDepartmentsSummaryToSupabase(db, req.staffUser);
        });
        res.json(result);
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Synchronization failed.',
        });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 8. ISOLATED STAGING RESTORE & CONTROLLED RECOVERY (NEVER AUTO-OVERWRITES LIVE)
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/data-protection/staging-restore',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      try {
        const backupId = String(req.body?.backupId || '').trim();
        if (!backupId) {
          res.status(400).json({ error: 'Select a database backup snapshot to stage.' });
          return;
        }
        const pitrTargetTimestamp = req.body?.pitrTargetTimestamp
          ? String(req.body.pitrTargetTimestamp).trim()
          : null;
        const notes = String(req.body?.notes || '').trim().slice(0, 300);
        const session = await stageBackupRestore({
          backupId,
          actor: req.staffUser!,
          pitrTargetTimestamp,
          notes,
        });
        res.status(201).json({ session });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to stage backup for recovery review.',
        });
      }
    }
  );

  router.post(
    '/staff/data-protection/staging-restore/:id/apply',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      try {
        const mode = req.body?.mode === 'full' ? 'full' : 'selective';
        const collections = Array.isArray(req.body?.collections)
          ? req.body.collections.map((c: unknown) => String(c))
          : [];
        const reason = String(req.body?.reason || '').trim();
        const confirmation = String(req.body?.confirmation || '').trim();
        const result = await applyStagingRestore({
          stagingId: req.params.id,
          actor: req.staffUser!,
          mode,
          collections,
          reason,
          confirmation,
        });
        res.json({ ok: true, ...result });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to apply staged recovery.',
        });
      }
    }
  );

  router.post(
    '/staff/data-protection/staging-restore/:id/discard',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      try {
        const session = await discardStagingRestore(req.params.id, req.staffUser!);
        res.json({ ok: true, session });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to discard staging session.',
        });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 9. DATA HEALTH ALERT ACKNOWLEDGEMENT
  // ---------------------------------------------------------------------------
  router.post(
    '/staff/data-protection/alerts/:id/ack',
    requireStaff(['Super Administrator']),
    async (req: AuthedRequest, res) => {
      try {
        const alert = await withTransaction((db) => {
          ensureDataProtectionState(db);
          const found = db.healthAlerts!.find((a) => a.id === req.params.id);
          if (!found) throw new Error('Health alert not found.');
          found.acknowledged = true;
          found.acknowledgedByName = req.staffUser!.name;
          found.acknowledgedAt = new Date().toISOString();
          return found;
        });
        res.json({ alert });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Unable to acknowledge alert.',
        });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 10. ENTERPRISE SUPABASE SQL MIGRATION SCRIPT (READ-ONLY)
  // ---------------------------------------------------------------------------
  router.get(
    '/staff/data-protection/migration-sql',
    requireStaff(['Super Administrator']),
    (_req, res) => {
      const sqlPath = path.resolve(
        process.cwd(),
        'supabase',
        'migrations',
        '20270101_enterprise_sync_backup_audit.sql'
      );
      if (!fs.existsSync(sqlPath)) {
        res.status(404).json({ error: 'Enterprise SQL migration file not found.' });
        return;
      }
      const sql = fs.readFileSync(sqlPath, 'utf8');
      res.json({
        filename: '20270101_enterprise_sync_backup_audit.sql',
        sql,
      });
    }
  );
}
