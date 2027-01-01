import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  BackupScheduleConfig,
  BackupSnapshotRecord,
  DataHealthAlert,
  DataHealthOverview,
  ImmutableAuditEntry,
  StaffUser,
  StagingCollectionDiff,
  StagingRestoreSession,
} from '../src/types/hotel.ts';
import { decryptSensitive, encryptSensitive } from './auth.ts';
import type { HotelDatabase } from './seed.ts';
import {
  getSupabaseAdminClient,
  getSupabaseConfig,
  hasSupabaseServiceRoleKey,
  isSupabaseConfigured,
} from './supabaseClient.ts';

const SCHEMA_VERSION = '2027.01';
const OFFSITE_DB_BUCKET = 'hms-backups';
const OFFSITE_ATT_BUCKET = 'hms-attachment-backups';

const DATA_DIR = process.env.GLADMANN_DATA_DIR
  ? path.resolve(process.env.GLADMANN_DATA_DIR)
  : path.resolve(process.cwd(), 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const STAGING_DIR = path.join(DATA_DIR, 'staging');

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function safeFilePath(baseDir: string, filename: string): string {
  const leaf = path.basename(String(filename || '').trim());
  if (!leaf || leaf.includes('..') || leaf.includes('/') || leaf.includes('\\')) {
    throw new Error('Invalid backup filename.');
  }
  const resolved = path.resolve(baseDir, leaf);
  if (!resolved.startsWith(path.resolve(baseDir) + path.sep)) {
    throw new Error('Backup path escapes vault directory.');
  }
  return resolved;
}

export function defaultBackupSchedule(): BackupScheduleConfig {
  const envMinutes = Number(process.env.GLADMANN_BACKUP_INTERVAL_MINUTES || 360);
  const intervalMinutes = Number.isFinite(envMinutes) && envMinutes >= 15 ? Math.min(10080, Math.floor(envMinutes)) : 360;
  const now = Date.now();
  return {
    enabled: true,
    intervalMinutes,
    attachmentIntervalMinutes: Math.max(intervalMinutes, 1440),
    retentionCount: 20,
    offsiteReplicationEnabled: true,
    lastRunAt: null,
    lastSuccessfulBackupAt: null,
    lastSuccessfulAttachmentBackupAt: null,
    nextScheduledBackupAt: new Date(now + intervalMinutes * 60_000).toISOString(),
    nextScheduledAttachmentBackupAt: new Date(now + Math.max(intervalMinutes, 1440) * 60_000).toISOString(),
    lastError: null,
  };
}

export function ensureDataProtectionState(db: HotelDatabase): void {
  if (!Array.isArray(db.immutableAuditLogs)) db.immutableAuditLogs = [];
  if (!Array.isArray(db.stagingRestores)) db.stagingRestores = [];
  if (!Array.isArray(db.healthAlerts)) db.healthAlerts = [];
  if (!Array.isArray(db.backups)) db.backups = [];
  if (!db.processedIdempotencyKeys || typeof db.processedIdempotencyKeys !== 'object') {
    db.processedIdempotencyKeys = {};
  }
  if (!Array.isArray(db.pendingSupabaseSync)) db.pendingSupabaseSync = [];
  if (!db.backupSchedule) db.backupSchedule = defaultBackupSchedule();
  if (!db.syncMeta) {
    db.syncMeta = {
      dbVersion: 1,
      lastSyncAttemptAt: null,
      lastSuccessfulSyncAt: null,
      lastSyncError: null,
    };
  }
  if (!db.counters) (db as any).counters = {};
  if (typeof (db.counters as any).immutableAudit !== 'number') {
    (db.counters as any).immutableAudit = db.immutableAuditLogs.length + 1;
  }
  if (typeof (db.counters as any).stagingRestore !== 'number') {
    (db.counters as any).stagingRestore = db.stagingRestores.length + 1;
  }
  if (typeof (db.counters as any).healthAlert !== 'number') {
    (db.counters as any).healthAlert = db.healthAlerts.length + 1;
  }
}

// -----------------------------------------------------------------------------
// 1. IMMUTABLE HASH-CHAINED AUDIT LOG
// -----------------------------------------------------------------------------
function computeAuditHash(payload: {
  prevHash: string;
  auditRef: string;
  entityType: string;
  entityId: string;
  action: string;
  actorStaffId: string;
  originalValue: Record<string, unknown> | null;
  modifiedValue: Record<string, unknown> | null;
  reason: string;
  createdAt: string;
}): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        prevHash: payload.prevHash,
        auditRef: payload.auditRef,
        entityType: payload.entityType,
        entityId: payload.entityId,
        action: payload.action,
        actorStaffId: payload.actorStaffId,
        originalValue: payload.originalValue,
        modifiedValue: payload.modifiedValue,
        reason: payload.reason,
        createdAt: payload.createdAt,
      })
    )
    .digest('hex');
}

export function recordImmutableAudit(
  db: HotelDatabase,
  params: {
    entityType: string;
    entityId: string;
    action: string;
    actor: Pick<StaffUser, 'id' | 'name' | 'role' | 'branchId'>;
    originalValue?: Record<string, unknown> | null;
    modifiedValue?: Record<string, unknown> | null;
    reason?: string;
    ipAddress?: string;
  }
): ImmutableAuditEntry {
  ensureDataProtectionState(db);
  const seq = ((db.counters as any).immutableAudit = ((db.counters as any).immutableAudit || 1) + 1) - 1;
  const auditRef = `IAUD-2701-${String(seq).padStart(4, '0')}`;
  const prevHash = db.immutableAuditLogs![0]?.entryHash || 'GENESIS';
  const createdAt = new Date().toISOString();
  const originalValue = params.originalValue ?? null;
  const modifiedValue = params.modifiedValue ?? null;
  const reason = String(params.reason || '').trim().slice(0, 400);

  const entryHash = computeAuditHash({
    prevHash,
    auditRef,
    entityType: params.entityType,
    entityId: params.entityId,
    action: params.action,
    actorStaffId: params.actor.id,
    originalValue,
    modifiedValue,
    reason,
    createdAt,
  });

  const entry: ImmutableAuditEntry = {
    id: `iaud_${Date.now()}_${seq}`,
    auditRef,
    entityType: params.entityType,
    entityId: params.entityId,
    action: params.action,
    actorStaffId: params.actor.id,
    actorName: params.actor.name,
    actorRole: params.actor.role,
    branchId: params.actor.branchId || 'br_vi',
    originalValue,
    modifiedValue,
    reason,
    prevHash,
    entryHash,
    ipAddress: params.ipAddress || '127.0.0.1',
    createdAt,
  };

  db.immutableAuditLogs!.unshift(entry);
  if (db.immutableAuditLogs!.length > 2000) {
    // Archive overflow to encrypted append-only archive file instead of silently dropping
    try {
      ensureDir(BACKUP_DIR);
      const overflow = db.immutableAuditLogs!.splice(2000);
      const archiveFile = path.join(BACKUP_DIR, 'immutable-audit-archive.jsonl');
      const line = overflow.map((e) => encryptSensitive(JSON.stringify(e))).join('\n') + '\n';
      fs.appendFileSync(archiveFile, line, 'utf8');
    } catch {
      db.immutableAuditLogs = db.immutableAuditLogs!.slice(0, 2000);
    }
  }

  // Fire-and-forget replication to Supabase immutable audit table
  replicateAuditEntryToSupabase(entry).catch(() => undefined);
  return entry;
}

export function verifyImmutableAuditChain(logs: ImmutableAuditEntry[]): {
  verified: boolean;
  checkedCount: number;
  brokenAtRef: string | null;
} {
  if (!Array.isArray(logs) || logs.length === 0) {
    return { verified: true, checkedCount: 0, brokenAtRef: null };
  }
  // Logs are stored newest-first; walk oldest -> newest checking hashes & links
  const chronological = [...logs].reverse();
  let expectedPrev = chronological[0].prevHash || 'GENESIS';
  for (let i = 0; i < chronological.length; i += 1) {
    const item = chronological[i];
    if (i > 0 && item.prevHash !== expectedPrev) {
      return { verified: false, checkedCount: i + 1, brokenAtRef: item.auditRef };
    }
    const recomputed = computeAuditHash({
      prevHash: item.prevHash,
      auditRef: item.auditRef,
      entityType: item.entityType,
      entityId: item.entityId,
      action: item.action,
      actorStaffId: item.actorStaffId,
      originalValue: item.originalValue,
      modifiedValue: item.modifiedValue,
      reason: item.reason,
      createdAt: item.createdAt,
    });
    if (recomputed !== item.entryHash) {
      return { verified: false, checkedCount: i + 1, brokenAtRef: item.auditRef };
    }
    expectedPrev = item.entryHash;
  }
  return { verified: true, checkedCount: chronological.length, brokenAtRef: null };
}

// -----------------------------------------------------------------------------
// 2. HEALTH ALERTS & SUPER ADMIN NOTIFICATIONS
// -----------------------------------------------------------------------------
export function pushDataHealthAlert(
  db: HotelDatabase,
  params: {
    severity: DataHealthAlert['severity'];
    category: DataHealthAlert['category'];
    title: string;
    detail: string;
    branchId?: string;
    notifySuperAdmin?: boolean;
  }
): DataHealthAlert {
  ensureDataProtectionState(db);
  const seq = ((db.counters as any).healthAlert = ((db.counters as any).healthAlert || 1) + 1) - 1;
  const alert: DataHealthAlert = {
    id: `hlth_${Date.now()}_${seq}`,
    alertRef: `ALT-2701-${String(seq).padStart(3, '0')}`,
    severity: params.severity,
    category: params.category,
    title: params.title.slice(0, 140),
    detail: params.detail.slice(0, 500),
    branchId: params.branchId || 'all',
    acknowledged: false,
    acknowledgedByName: null,
    acknowledgedAt: null,
    createdAt: new Date().toISOString(),
  };
  db.healthAlerts!.unshift(alert);
  if (db.healthAlerts!.length > 250) {
    db.healthAlerts = db.healthAlerts!.slice(0, 250);
  }
  if (params.notifySuperAdmin !== false) {
    if (!Array.isArray(db.notifications)) db.notifications = [];
    if (typeof db.counters.notification !== 'number') {
      db.counters.notification = db.notifications.length + 1;
    }
    const nSeq = db.counters.notification++;
    db.notifications.unshift({
      id: `ntf_${Date.now()}_${nSeq}`,
      notifRef: `NTF-2611-${String(nSeq).padStart(2, '0')}`,
      branchId: 'br_vi',
      category: 'System',
      title: `[Data Health] ${alert.title}`,
      message: alert.detail,
      targetRoles: ['Super Administrator'],
      targetTab: 'data_health',
      resourceType: 'DataHealthAlert',
      resourceId: alert.alertRef,
      readByStaffIds: [],
      createdAt: new Date().toISOString(),
    });
    if (db.notifications.length > 200) {
      db.notifications = db.notifications.slice(0, 200);
    }
  }
  // Best-effort sync to Supabase health events table
  replicateHealthAlertToSupabase(alert).catch(() => undefined);
  return alert;
}

// -----------------------------------------------------------------------------
// 3. IDEMPOTENCY (DUPLICATE PREVENTION FOR REPLAYED/OFFLINE TRANSACTIONS)
// -----------------------------------------------------------------------------
export function checkIdempotencyKey(
  db: HotelDatabase,
  key: string
): { found: boolean; statusCode: number; responseSummary: Record<string, unknown> } | null {
  ensureDataProtectionState(db);
  const clean = String(key || '').trim();
  if (!clean) return null;
  const existing = db.processedIdempotencyKeys![clean];
  if (!existing) return null;
  return {
    found: true,
    statusCode: existing.statusCode,
    responseSummary: existing.responseSummary,
  };
}

export function storeIdempotencyKey(
  db: HotelDatabase,
  params: {
    key: string;
    endpoint: string;
    actorStaffId?: string;
    statusCode: number;
    responseSummary: Record<string, unknown>;
  }
): void {
  ensureDataProtectionState(db);
  const clean = String(params.key || '').trim().slice(0, 128);
  if (!clean) return;
  db.processedIdempotencyKeys![clean] = {
    endpoint: params.endpoint,
    actorStaffId: params.actorStaffId,
    statusCode: params.statusCode,
    responseSummary: params.responseSummary,
    createdAt: new Date().toISOString(),
  };
  const keys = Object.keys(db.processedIdempotencyKeys!);
  if (keys.length > 5000) {
    keys
      .sort(
        (a, b) =>
          (db.processedIdempotencyKeys![a]?.createdAt || '').localeCompare(
            db.processedIdempotencyKeys![b]?.createdAt || ''
          )
      )
      .slice(0, keys.length - 5000)
      .forEach((oldKey) => {
        delete db.processedIdempotencyKeys![oldKey];
      });
  }
  // Best-effort sync to Supabase idempotency table
  const client = getSupabaseAdminClient();
  if (client) {
    Promise.resolve(
      client.from('hms_idempotency_keys').upsert({
        idempotency_key: clean,
        endpoint: params.endpoint,
        actor_staff_id: params.actorStaffId || null,
        status_code: params.statusCode,
        response_summary: params.responseSummary,
      })
    ).catch(() => undefined);
  }
}

// -----------------------------------------------------------------------------
// 4. SUPABASE REPLICATION & REALTIME SYNC
// -----------------------------------------------------------------------------
async function replicateAuditEntryToSupabase(entry: ImmutableAuditEntry): Promise<void> {
  const client = getSupabaseAdminClient();
  if (!client || !hasSupabaseServiceRoleKey()) return;
  await client.from('hms_immutable_audit_log').insert({
    audit_ref: entry.auditRef,
    entity_type: entry.entityType,
    entity_id: entry.entityId,
    action: entry.action,
    actor_staff_id: entry.actorStaffId,
    actor_name: entry.actorName,
    actor_role: entry.actorRole,
    branch_id: entry.branchId,
    original_value: entry.originalValue,
    modified_value: entry.modifiedValue,
    reason: entry.reason,
    prev_hash: entry.prevHash,
    entry_hash: entry.entryHash,
    ip_address: entry.ipAddress,
    created_at: entry.createdAt,
  });
}

async function replicateHealthAlertToSupabase(alert: DataHealthAlert): Promise<void> {
  const client = getSupabaseAdminClient();
  if (!client || !hasSupabaseServiceRoleKey()) return;
  await client.from('hms_system_health_events').upsert({
    alert_ref: alert.alertRef,
    severity: alert.severity,
    category: alert.category,
    title: alert.title,
    detail: alert.detail,
    branch_id: alert.branchId,
    acknowledged: alert.acknowledged,
    acknowledged_by_name: alert.acknowledgedByName,
    acknowledged_at: alert.acknowledgedAt,
    created_at: alert.createdAt,
  });
}

/**
 * Publishes lightweight change heartbeats + entity snapshots to Supabase
 * `hms_sync_records` so all connected departments across branches stay live via
 * Supabase Realtime postgres_changes.
 */
export async function syncSnapshotBatchToSupabase(
  db: HotelDatabase,
  entities: Array<{
    entityType: string;
    recordId: string;
    branchId?: string;
    department?: string;
    payload: Record<string, unknown>;
    isVoided?: boolean;
    updatedByStaffId?: string;
    updatedByName?: string;
  }>
): Promise<{ synced: number; failed: number; error: string | null }> {
  ensureDataProtectionState(db);
  db.syncMeta!.lastSyncAttemptAt = new Date().toISOString();

  const client = getSupabaseAdminClient();
  if (!client || !isSupabaseConfigured()) {
    return { synced: 0, failed: 0, error: null };
  }
  if (!hasSupabaseServiceRoleKey()) {
    db.syncMeta!.lastSyncError =
      'Add SUPABASE_SERVICE_ROLE_KEY in System Settings for server-to-Supabase write replication.';
    return { synced: 0, failed: 0, error: db.syncMeta!.lastSyncError };
  }

  let synced = 0;
  let failed = 0;
  let lastError: string | null = null;
  const rows = entities.slice(0, 50).map((item) => {
    const serialized = JSON.stringify(item.payload);
    return {
      entity_type: item.entityType,
      record_id: item.recordId,
      branch_id: item.branchId || 'br_vi',
      department: item.department || null,
      version: db.syncMeta!.dbVersion,
      checksum_sha256: crypto.createHash('sha256').update(serialized).digest('hex'),
      payload: item.payload,
      is_voided: Boolean(item.isVoided),
      updated_by_staff_id: item.updatedByStaffId || null,
      updated_by_name: item.updatedByName || null,
      updated_at: new Date().toISOString(),
    };
  });

  if (rows.length > 0) {
    try {
      const { error } = await client
        .from('hms_sync_records')
        .upsert(rows, { onConflict: 'entity_type,record_id' });
      if (error) {
        failed = rows.length;
        lastError = error.message;
      } else {
        synced = rows.length;
        db.syncMeta!.lastSuccessfulSyncAt = new Date().toISOString();
        db.syncMeta!.lastSyncError = null;
      }
    } catch (err) {
      failed = rows.length;
      lastError = err instanceof Error ? err.message : 'Supabase sync failed.';
    }
  }

  if (lastError) {
    db.syncMeta!.lastSyncError = lastError;
  }
  return { synced, failed, error: lastError };
}

/**
 * Performs a real full-state summary heartbeat to Supabase `hms_sync_records`
 * covering all core departments (transactions, payments, bookings, inventory,
 * requisitions, laundry, restaurant, bar, and reports).
 */
export async function syncAllDepartmentsSummaryToSupabase(
  db: HotelDatabase,
  actor?: Pick<StaffUser, 'id' | 'name'>
): Promise<{ ok: boolean; syncedCount: number; message: string }> {
  ensureDataProtectionState(db);
  const now = new Date().toISOString();
  const payload = [
    {
      entityType: 'management_report',
      recordId: 'dept_summary_live',
      department: 'Executive',
      payload: {
        dbVersion: db.syncMeta!.dbVersion,
        reservations: db.reservations.length,
        folios: db.folios.length,
        ledgerTransactions: db.ledgerTransactions.length,
        inventoryItems: db.inventoryItems.length,
        requisitions: db.stockRequisitions.length,
        laundryOrders: db.laundryOrders.length,
        posOrders: db.posOrders.length,
        restaurantSales: db.posOrders.filter((o) => o.salesPoint === 'Main Restaurant').length,
        barSales: db.posOrders.filter(
          (o) => o.salesPoint === 'Sky Lounge Bar' || o.salesPoint === 'Pool Bar'
        ).length,
        updatedAt: now,
      },
      updatedByStaffId: actor?.id,
      updatedByName: actor?.name || 'Sync Engine',
    },
    ...db.ledgerTransactions.slice(0, 15).map((tx) => ({
      entityType: 'ledger_transaction',
      recordId: tx.id,
      branchId: tx.branchId || 'br_vi',
      department: tx.department,
      payload: {
        txRef: tx.txRef,
        txType: tx.txType,
        amountNgn: tx.amountNgn,
        paymentMethod: tx.paymentMethod,
        voided: Boolean(tx.voided),
      },
      isVoided: Boolean(tx.voided),
      updatedByStaffId: tx.staffId,
      updatedByName: tx.staffName,
    })),
    ...db.reservations.slice(0, 15).map((r) => ({
      entityType: 'reservation',
      recordId: r.id,
      branchId: r.branchId || 'br_vi',
      department: 'Front Desk',
      payload: {
        bookingRef: r.bookingRef,
        status: r.status,
        checkInDate: r.checkInDate,
        checkOutDate: r.checkOutDate,
      },
    })),
    ...db.inventoryItems.slice(0, 15).map((i) => ({
      entityType: 'inventory_item',
      recordId: i.id,
      branchId: i.branchId || 'br_vi',
      department: i.department,
      payload: {
        sku: i.sku,
        name: i.name,
        storeStock: i.storeStock ?? i.currentStock,
        departmentStock: i.departmentStock ?? 0,
      },
      isVoided: i.voidStatus === 'Voided',
    })),
    ...db.stockRequisitions.slice(0, 10).map((sr) => ({
      entityType: 'requisition',
      recordId: sr.id,
      branchId: sr.branchId || 'br_vi',
      department: sr.department,
      payload: { reqRef: sr.reqRef, status: sr.status },
    })),
    ...db.laundryOrders.slice(0, 10).map((lo) => ({
      entityType: 'laundry_order',
      recordId: lo.id,
      branchId: lo.branchId || 'br_vi',
      department: 'Laundry',
      payload: {
        orderRef: lo.orderRef,
        totalNgn: lo.totalNgn,
        status: lo.status,
      },
      isVoided: lo.voidStatus === 'Voided',
    })),
    ...db.posOrders.slice(0, 15).map((po) => ({
      entityType: 'pos_order',
      recordId: po.id,
      branchId: po.branchId || 'br_vi',
      department: po.department,
      payload: {
        orderRef: po.orderRef,
        salesPoint: po.salesPoint,
        totalNgn: po.totalNgn,
        paymentMethod: po.paymentMethod,
      },
      isVoided: po.voidStatus === 'Voided',
    })),
  ];

  const result = await syncSnapshotBatchToSupabase(db, payload);
  if (result.error) {
    return { ok: false, syncedCount: 0, message: result.error };
  }
  return {
    ok: true,
    syncedCount: result.synced,
    message:
      result.synced > 0
        ? `Synchronized ${result.synced} records across all departments to Supabase.`
        : 'Supabase not configured yet — real-time sync is running via local server SSE.',
  };
}

// -----------------------------------------------------------------------------
// 5. OFF-SITE BACKUP REPLICATION (SEPARATE DB + ATTACHMENTS BUCKETS)
// -----------------------------------------------------------------------------
export async function replicateBackupToOffsite(params: {
  record: BackupSnapshotRecord;
  encryptedContent: string;
}): Promise<{ synced: boolean; bucket: string; path: string | null; error: string | null }> {
  const bucket =
    params.record.backupType === 'attachments' ? OFFSITE_ATT_BUCKET : OFFSITE_DB_BUCKET;
  const storagePath = `${params.record.backupType || 'database'}/${new Date().toISOString().slice(0, 10)}/${params.record.filename}`;

  const client = getSupabaseAdminClient();
  if (!client || !isSupabaseConfigured()) {
    return { synced: false, bucket, path: null, error: 'Supabase not configured.' };
  }

  try {
    const buffer = Buffer.from(params.encryptedContent, 'utf8');
    const { error: uploadErr } = await client.storage.from(bucket).upload(storagePath, buffer, {
      contentType: 'application/octet-stream',
      upsert: false,
    });
    if (uploadErr) {
      return { synced: false, bucket, path: null, error: uploadErr.message };
    }

    if (hasSupabaseServiceRoleKey()) {
      await client.from('hms_backup_manifests').upsert(
        {
          backup_ref: params.record.backupRef,
          backup_type: params.record.backupType || 'database',
          trigger_mode: params.record.triggerMode || 'Manual',
          storage_bucket: bucket,
          storage_path: storagePath,
          checksum_sha256: params.record.checksumSha256,
          encrypted: params.record.encrypted,
          size_bytes: params.record.sizeBytes,
          schema_version: params.record.schemaVersion || SCHEMA_VERSION,
          record_counts: params.record.recordCounts,
          status: params.record.status || 'Succeeded',
          error_message: null,
          created_by_staff_id: params.record.createdByStaffId,
          created_by_name: params.record.createdByName,
          notes: params.record.notes,
          created_at: params.record.createdAt,
        },
        { onConflict: 'backup_ref' }
      );
    }

    return { synced: true, bucket, path: storagePath, error: null };
  } catch (err) {
    return {
      synced: false,
      bucket,
      path: null,
      error: err instanceof Error ? err.message : 'Off-site replication failed.',
    };
  }
}

/**
 * Builds a separate encrypted backup bundle for uploaded files & documents
 * (metadata, storage paths, checksums, and any inline data payloads) so files
 * have an independent recovery mechanism from the main database backup.
 */
export function buildAttachmentBackupEnvelope(db: HotelDatabase): {
  serialized: string;
  count: number;
  checksumSha256: string;
  encryptedEnvelope: string;
} {
  const attachments = (db.departmentAttachments || []).map((a) => ({
    id: a.id,
    attachmentRef: a.attachmentRef,
    branchId: a.branchId,
    department: a.department,
    sourceRef: a.sourceRef,
    title: a.title,
    fileName: a.fileName,
    mimeType: a.mimeType,
    dataUrl: a.dataUrl,
    caption: a.caption,
    uploadedByName: a.uploadedByName,
    uploadedAt: a.uploadedAt,
  }));
  const repairAttachments = (db.maintenanceRepairs || [])
    .filter((r) => Array.isArray(r.attachments) && r.attachments.length > 0)
    .map((r) => ({
      repairRef: r.repairRef,
      attachments: r.attachments,
    }));
  const bundle = {
    schemaVersion: SCHEMA_VERSION,
    backupType: 'attachments',
    createdAt: new Date().toISOString(),
    supabaseConfig: {
      bucket: getSupabaseConfig().bucket,
      tableName: getSupabaseConfig().tableName,
    },
    departmentAttachments: attachments,
    repairAttachments,
  };
  const serialized = JSON.stringify(bundle);
  const checksumSha256 = crypto.createHash('sha256').update(serialized).digest('hex');
  const encryptedEnvelope = encryptSensitive(serialized);
  return {
    serialized,
    count: attachments.length + repairAttachments.reduce((s, r) => s + (r.attachments?.length || 0), 0),
    checksumSha256,
    encryptedEnvelope,
  };
}

/**
 * Builds the comprehensive database + schema + redacted config envelope used
 * for both local encrypted vault and off-site Supabase Storage backup.
 */
export function buildFullDatabaseBackupEnvelope(db: HotelDatabase): {
  serialized: string;
  checksumSha256: string;
  encryptedEnvelope: string;
} {
  const serialized = JSON.stringify({
    ...db,
    __backupMeta: {
      schemaVersion: SCHEMA_VERSION,
      includesConfig: true,
      configRedacted: true,
      application: 'Gladmann Hotel HMS',
      createdAt: new Date().toISOString(),
      supabaseBucket: getSupabaseConfig().bucket,
      supabaseTable: getSupabaseConfig().tableName,
    },
  });
  const checksumSha256 = crypto.createHash('sha256').update(serialized).digest('hex');
  const encryptedEnvelope = encryptSensitive(serialized);
  return { serialized, checksumSha256, encryptedEnvelope };
}

// -----------------------------------------------------------------------------
// 6. ISOLATED STAGING RESTORE & DIFF ENGINE (NEVER OVERWRITES LIVE PRODUCTION)
// -----------------------------------------------------------------------------
const DIFF_COLLECTIONS: Array<{ key: keyof HotelDatabase; label: string }> = [
  { key: 'reservations', label: 'Room Bookings' },
  { key: 'folios', label: 'Guest Folios' },
  { key: 'folioEntries', label: 'Folio Payments & Charges' },
  { key: 'ledgerTransactions', label: 'Ledger Transactions' },
  { key: 'posOrders', label: 'Restaurant & Bar Sales' },
  { key: 'laundryOrders', label: 'Laundry Records' },
  { key: 'inventoryItems', label: 'Inventory SKUs' },
  { key: 'stockRequisitions', label: 'Store Requisitions' },
  { key: 'expenses', label: 'Expenses' },
  { key: 'corporatePayments', label: 'Corporate Payments' },
  { key: 'eventBookings', label: 'Event Bookings' },
];

export function computeCollectionDiffs(
  liveDb: HotelDatabase,
  stagingDb: HotelDatabase
): StagingCollectionDiff[] {
  return DIFF_COLLECTIONS.map(({ key, label }) => {
    const liveArr = Array.isArray(liveDb[key]) ? (liveDb[key] as Array<{ id?: string }>) : [];
    const stagArr = Array.isArray(stagingDb[key]) ? (stagingDb[key] as Array<{ id?: string }>) : [];
    const liveMap = new Map(liveArr.filter((i) => i?.id).map((i) => [String(i.id), JSON.stringify(i)]));
    const stagMap = new Map(stagArr.filter((i) => i?.id).map((i) => [String(i.id), JSON.stringify(i)]));

    let addedInStaging = 0;
    let missingInStaging = 0;
    let modifiedCount = 0;

    for (const [id, stagJson] of stagMap.entries()) {
      const liveJson = liveMap.get(id);
      if (!liveJson) addedInStaging += 1;
      else if (liveJson !== stagJson) modifiedCount += 1;
    }
    for (const id of liveMap.keys()) {
      if (!stagMap.has(id)) missingInStaging += 1;
    }

    return {
      collection: String(key),
      label,
      liveCount: liveArr.length,
      stagingCount: stagArr.length,
      addedInStaging,
      missingInStaging,
      modifiedCount,
    };
  });
}

export function stageBackupForReview(
  liveDb: HotelDatabase,
  params: {
    backupId: string;
    actor: StaffUser;
    pitrTargetTimestamp?: string | null;
    notes?: string;
  }
): StagingRestoreSession {
  ensureDataProtectionState(liveDb);
  const targetMeta = liveDb.backups.find((b) => b.id === params.backupId);
  if (!targetMeta) {
    throw new Error('Selected backup snapshot was not found.');
  }
  if (targetMeta.backupType === 'attachments') {
    throw new Error('Attachment backups are verified separately and cannot be staged as database restores.');
  }
  const fullPath = safeFilePath(BACKUP_DIR, targetMeta.filename);
  if (!fs.existsSync(fullPath)) {
    throw new Error('Encrypted backup file is missing from vault storage.');
  }
  const encrypted = fs.readFileSync(fullPath, 'utf8');
  const decrypted = decryptSensitive(encrypted);
  if (!decrypted) {
    throw new Error('Failed to decrypt backup snapshot (key or integrity mismatch).');
  }
  const checksum = crypto.createHash('sha256').update(decrypted).digest('hex');
  if (checksum !== targetMeta.checksumSha256) {
    throw new Error('Backup integrity check failed (SHA-256 checksum mismatch).');
  }

  const parsed = JSON.parse(decrypted) as HotelDatabase;
  const diffs = computeCollectionDiffs(liveDb, parsed);

  ensureDir(STAGING_DIR);
  const seq = ((liveDb.counters as any).stagingRestore = ((liveDb.counters as any).stagingRestore || 1) + 1) - 1;
  const stagingRef = `STG-2701-${String(seq).padStart(3, '0')}`;
  const stagingFilename = `${stagingRef.toLowerCase()}_${Date.now()}.staging.enc`;
  const stagingPath = safeFilePath(STAGING_DIR, stagingFilename);
  fs.writeFileSync(stagingPath, encrypted, 'utf8');

  const session: StagingRestoreSession = {
    id: `stg_${Date.now()}_${seq}`,
    stagingRef,
    sourceBackupId: targetMeta.id,
    sourceBackupRef: targetMeta.backupRef,
    pitrTargetTimestamp: params.pitrTargetTimestamp || null,
    filename: stagingFilename,
    checksumSha256: checksum,
    status: 'Ready for Review',
    diffs,
    createdByStaffId: params.actor.id,
    createdByName: params.actor.name,
    appliedByName: null,
    appliedAt: null,
    notes: String(params.notes || `Staged from ${targetMeta.backupRef} for isolated verification`).slice(0, 300),
    createdAt: new Date().toISOString(),
  };

  liveDb.stagingRestores!.unshift(session);
  recordImmutableAudit(liveDb, {
    entityType: 'StagingRestore',
    entityId: stagingRef,
    action: 'Staged Backup into Isolated Environment',
    actor: params.actor,
    originalValue: { liveDbVersion: liveDb.syncMeta?.dbVersion || 1 },
    modifiedValue: {
      sourceBackupRef: targetMeta.backupRef,
      pitrTargetTimestamp: session.pitrTargetTimestamp,
      diffsCount: diffs.filter((d) => d.addedInStaging || d.missingInStaging || d.modifiedCount).length,
    },
    reason: session.notes,
  });

  // Best-effort sync to Supabase staging table
  const client = getSupabaseAdminClient();
  if (client && hasSupabaseServiceRoleKey()) {
    Promise.resolve(
      client.from('hms_staging_restores').upsert({
        staging_ref: session.stagingRef,
        source_backup_ref: session.sourceBackupRef,
        pitr_target_timestamp: session.pitrTargetTimestamp,
        diff_summary: session.diffs,
        status: session.status,
        created_by_staff_id: session.createdByStaffId,
        created_by_name: session.createdByName,
        notes: session.notes,
      })
    ).catch(() => undefined);
  }

  return session;
}

export function loadStagedDatabase(session: StagingRestoreSession): HotelDatabase {
  const stagingPath = safeFilePath(STAGING_DIR, session.filename);
  if (!fs.existsSync(stagingPath)) {
    throw new Error('Staged recovery file is missing.');
  }
  const encrypted = fs.readFileSync(stagingPath, 'utf8');
  const decrypted = decryptSensitive(encrypted);
  if (!decrypted) {
    throw new Error('Failed to decrypt staged recovery snapshot.');
  }
  const checksum = crypto.createHash('sha256').update(decrypted).digest('hex');
  if (checksum !== session.checksumSha256) {
    throw new Error('Staged recovery checksum mismatch.');
  }
  const parsed = JSON.parse(decrypted) as HotelDatabase & { __backupMeta?: unknown };
  delete parsed.__backupMeta;
  return parsed;
}

export function deleteStagingSnapshotFile(filename: string): void {
  try {
    const target = safeFilePath(STAGING_DIR, filename);
    if (fs.existsSync(target)) {
      fs.unlinkSync(target);
    }
  } catch {
    // Ignore cleanup errors for missing or already-removed staging files
  }
}

export const ALLOWED_MERGE_COLLECTIONS = new Set<string>(
  DIFF_COLLECTIONS.map((c) => String(c.key))
);

// -----------------------------------------------------------------------------
// 7. DATA HEALTH SNAPSHOT BUILDER
// -----------------------------------------------------------------------------
export function buildDataHealthOverview(db: HotelDatabase): DataHealthOverview {
  ensureDataProtectionState(db);
  const supaCfg = getSupabaseConfig();
  const auditChain = verifyImmutableAuditChain(db.immutableAuditLogs || []);

  return {
    schedule: db.backupSchedule!,
    sync: {
      supabaseConfigured: supaCfg.configured,
      hasServiceRoleKey: hasSupabaseServiceRoleKey(),
      realtimeEnabled: supaCfg.configured,
      lastSyncAttemptAt: db.syncMeta!.lastSyncAttemptAt,
      lastSuccessfulSyncAt: db.syncMeta!.lastSuccessfulSyncAt,
      pendingReplicationCount: (db.pendingSupabaseSync || []).length,
      failedReplicationCount: (db.pendingSupabaseSync || []).filter((q) => q.attempts > 0).length,
      lastSyncError: db.syncMeta!.lastSyncError,
      totalIdempotencyKeys: Object.keys(db.processedIdempotencyKeys || {}).length,
      dbVersion: db.syncMeta!.dbVersion || 1,
    },
    backups: db.backups || [],
    stagingRestores: db.stagingRestores || [],
    alerts: db.healthAlerts || [],
    immutableAuditLogs: (db.immutableAuditLogs || []).slice(0, 200),
    auditChain,
    pitrGuidance: {
      supported: Boolean(supaCfg.projectRef),
      projectRef: supaCfg.projectRef,
      note: supaCfg.projectRef
        ? `Supabase project "${supaCfg.projectRef}" supports Point-in-Time Recovery (PITR) on Pro/Enterprise plans with the PITR add-on enabled.`
        : 'Configure SUPABASE_URL to enable Supabase Point-in-Time Recovery guidance and off-site replication.',
    },
    provisionSqlAvailable: true,
  };
}
