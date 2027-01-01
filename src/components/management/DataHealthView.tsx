import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArchiveRestore,
  CheckCircle2,
  CloudUpload,
  Copy,
  DatabaseBackup,
  FileCode2,
  FolderArchive,
  History,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { api } from '../../lib/api';
import { formatLagosDateTime } from '../../lib/format';
import {
  enqueueOfflineAction,
  useSyncAndOfflineStatus,
} from '../../lib/offlineSync';
import type { LiveSyncMode } from '../../lib/realtimeSync';
import type {
  DataHealthOverview,
  ImmutableAuditEntry,
  StaffUser,
  StagingRestoreSession,
} from '../../types/hotel';

interface DataHealthViewProps {
  user: StaffUser;
  liveSyncMode: LiveSyncMode;
  onRefreshParent: () => void;
}

type SubTab =
  | 'backups'
  | 'recovery'
  | 'audit'
  | 'sync'
  | 'alerts'
  | 'sql';

const MERGE_COLLECTIONS = [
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

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const DataHealthView: React.FC<DataHealthViewProps> = ({
  user,
  liveSyncMode,
  onRefreshParent,
}) => {
  const [subTab, setSubTab] = useState<SubTab>('backups');
  const [overview, setOverview] = useState<DataHealthOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Backup form state
  const [backupNotes, setBackupNotes] = useState('');
  const [schedEnabled, setSchedEnabled] = useState(true);
  const [schedInterval, setSchedInterval] = useState('360');
  const [schedAttInterval, setSchedAttInterval] = useState('1440');
  const [schedRetention, setSchedRetention] = useState('20');
  const [schedOffsite, setSchedOffsite] = useState(true);

  // Staging recovery state
  const [stageBackupId, setStageBackupId] = useState('');
  const [pitrTimestamp, setPitrTimestamp] = useState('');
  const [stageNotes, setStageNotes] = useState('');
  const [activeStaging, setActiveStaging] = useState<StagingRestoreSession | null>(null);
  const [applyMode, setApplyMode] = useState<'selective' | 'full'>('selective');
  const [selectedCols, setSelectedCols] = useState<string[]>([]);
  const [applyReason, setApplyReason] = useState('');
  const [applyConfirm, setApplyConfirm] = useState('');

  // Immutable audit state
  const [auditQuery, setAuditQuery] = useState('');
  const [auditEntityFilter, setAuditEntityFilter] = useState('All');
  const [auditLogs, setAuditLogs] = useState<ImmutableAuditEntry[]>([]);
  const [expandedAuditId, setExpandedAuditId] = useState<string | null>(null);

  // SQL migration state
  const [migrationSql, setMigrationSql] = useState<{ filename: string; sql: string } | null>(null);

  const offlineState = useSyncAndOfflineStatus(liveSyncMode);

  const loadOverview = useCallback(async () => {
    try {
      const data = await api.getDataHealthOverview();
      setOverview(data);
      setAuditLogs(data.immutableAuditLogs || []);
      setSchedEnabled(data.schedule.enabled);
      setSchedInterval(String(data.schedule.intervalMinutes));
      setSchedAttInterval(String(data.schedule.attachmentIntervalMinutes));
      setSchedRetention(String(data.schedule.retentionCount));
      setSchedOffsite(data.schedule.offsiteReplicationEnabled);
      if (!stageBackupId) {
        const firstDbBackup = data.backups.find((b) => (b.backupType || 'database') === 'database');
        if (firstDbBackup) setStageBackupId(firstDbBackup.id);
      }
      const readyStaging = data.stagingRestores.find((s) => s.status === 'Ready for Review') || null;
      setActiveStaging((prev) =>
        prev
          ? data.stagingRestores.find((s) => s.id === prev.id) || readyStaging
          : readyStaging
      );
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load Data Health overview.',
      });
    } finally {
      setLoading(false);
    }
  }, [stageBackupId]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const loadFilteredAudit = async () => {
    setBusy(true);
    try {
      const res = await api.getImmutableAuditLogs({
        q: auditQuery.trim() || undefined,
        entityType: auditEntityFilter !== 'All' ? auditEntityFilter : undefined,
      });
      setAuditLogs(res.logs);
      setOverview((prev) => (prev ? { ...prev, auditChain: res.chain } : prev));
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to query immutable audit log.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateBackup = async (backupType: 'database' | 'attachments') => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.createEnterpriseBackup({
        backupType,
        notes:
          backupNotes.trim() ||
          (backupType === 'attachments'
            ? 'Manual encrypted file & document backup'
            : 'Manual encrypted DB, schema & redacted config snapshot'),
      });
      setBackupNotes('');
      setFeedback({
        type: 'ok',
        text: `${backupType === 'attachments' ? 'Attachment' : 'Database'} backup ${res.backup.backupRef} created (${formatBytes(res.backup.sizeBytes)})${res.backup.offsiteSynced ? ' and replicated off-site.' : '. Stored locally in encrypted vault.'}`,
      });
      await loadOverview();
      onRefreshParent();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Backup creation failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      await api.updateBackupSchedule({
        enabled: schedEnabled,
        intervalMinutes: Number(schedInterval),
        attachmentIntervalMinutes: Number(schedAttInterval),
        retentionCount: Number(schedRetention),
        offsiteReplicationEnabled: schedOffsite,
      });
      setFeedback({ type: 'ok', text: 'Automated backup schedule updated.' });
      await loadOverview();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to update schedule.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleStageRestore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stageBackupId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.stageBackupForRecovery({
        backupId: stageBackupId,
        pitrTargetTimestamp: pitrTimestamp.trim() || null,
        notes: stageNotes.trim() || undefined,
      });
      setActiveStaging(res.session);
      setStageNotes('');
      setFeedback({
        type: 'ok',
        text: `Staged ${res.session.sourceBackupRef} into isolated environment ${res.session.stagingRef}. Live production data was not modified.`,
      });
      await loadOverview();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to stage backup.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleApplyStaging = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeStaging) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.applyStagingRestore(activeStaging.id, {
        mode: applyMode,
        collections: selectedCols,
        reason: applyReason,
        confirmation: applyConfirm,
      });
      setApplyConfirm('');
      setApplyReason('');
      setSelectedCols([]);
      setFeedback({
        type: 'ok',
        text: `Recovery ${res.restoredRef} applied (${res.mode}). Pre-restore safety snapshot saved as ${res.safetyBackupRef}.`,
      });
      await loadOverview();
      onRefreshParent();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to apply staged recovery.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDiscardStaging = async (id: string) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.discardStagingRestore(id);
      setActiveStaging(null);
      setFeedback({ type: 'ok', text: 'Staging session discarded safely. Live production untouched.' });
      await loadOverview();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to discard staging session.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyChain = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.verifyAuditHashChain();
      setOverview((prev) => (prev ? { ...prev, auditChain: res } : prev));
      setFeedback({
        type: res.verified ? 'ok' : 'err',
        text: res.verified
          ? `Immutable SHA-256 hash chain verified across ${res.checkedCount} entry(ies). No tampering detected.`
          : `Integrity mismatch detected at ${res.brokenAtRef}. Investigate immediately.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Chain verification failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSyncNow = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.syncAllDepartmentsNow();
      setFeedback({ type: res.ok ? 'ok' : 'err', text: res.message });
      await loadOverview();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Synchronization failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleTestDuplicateGuard = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const testKey = `diag_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const first = await api.replayOfflineAction({
        idempotencyKey: testKey,
        actionType: 'audit_ping',
        payload: { label: 'Data Health duplicate-prevention test' },
      });
      const second = await api.replayOfflineAction({
        idempotencyKey: testKey,
        actionType: 'audit_ping',
        payload: { label: 'Data Health duplicate-prevention test' },
      });
      if (!first.duplicate && second.duplicate) {
        setFeedback({
          type: 'ok',
          text: `Duplicate-prevention verified: first request committed, duplicate retry (${testKey.slice(0, 14)}...) blocked safely.`,
        });
      } else {
        setFeedback({
          type: 'err',
          text: 'Duplicate-prevention check returned an unexpected response.',
        });
      }
      await loadOverview();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Duplicate-guard test failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAckAlert = async (alertId: string) => {
    setBusy(true);
    try {
      await api.acknowledgeHealthAlert(alertId);
      await loadOverview();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to acknowledge alert.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleLoadSql = async () => {
    setBusy(true);
    try {
      const data = await api.getEnterpriseMigrationSql();
      setMigrationSql(data);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load SQL migration.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCopySql = async () => {
    if (!migrationSql) return;
    try {
      await navigator.clipboard.writeText(migrationSql.sql);
      setFeedback({ type: 'ok', text: `Copied ${migrationSql.filename} to clipboard.` });
    } catch {
      setFeedback({ type: 'err', text: 'Clipboard access blocked. Select and copy manually.' });
    }
  };

  if (user.role !== 'Super Administrator') {
    return (
      <div className="bg-white border border-slate-200 p-8 text-center">
        <ShieldAlert className="w-8 h-8 text-rose-700 mx-auto mb-3" />
        <h2 className="text-base font-semibold text-[#0B192C]">Restricted Administrator Console</h2>
        <p className="text-xs text-slate-600 mt-1">
          Only the Super Administrator may access Data Health, Automated Backups, and Recovery controls.
        </p>
      </div>
    );
  }

  const unackedAlerts = (overview?.alerts || []).filter((a) => !a.acknowledged).length;
  const pendingFailedOps =
    (overview?.sync.pendingReplicationCount || 0) +
    (overview?.sync.failedReplicationCount || 0) +
    offlineState.pendingCount +
    offlineState.conflictCount +
    offlineState.failedCount;

  const toggleCollection = (key: string) => {
    setSelectedCols((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const syncLabel =
    offlineState.liveMode === 'live-supabase'
      ? 'Supabase Realtime Live'
      : offlineState.liveMode === 'live-sse'
        ? 'Server SSE Live'
        : offlineState.liveMode === 'offline'
          ? 'Offline Mode'
          : 'Reconnecting';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-xl font-bold text-[#0B192C] tracking-tight">
            Data Health, Backups &amp; Recovery
          </h1>
          <p className="text-xs text-slate-600 mt-1">
            Automated encrypted backups, isolated staging recovery, immutable transaction auditing, and real-time Supabase synchronization.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void loadOverview()}
            className="h-9 px-3 border border-slate-300 bg-white text-xs font-medium text-[#0B192C] hover:bg-slate-50 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleSyncNow}
            className="h-9 px-3 bg-[#0B192C] text-white text-xs font-semibold hover:bg-[#162C46] flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <CloudUpload className="w-3.5 h-3.5 text-[#C59B43]" />
            Sync All Departments
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`px-4 py-3 text-xs border flex items-center justify-between gap-3 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="font-semibold underline whitespace-nowrap cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white border border-slate-200 p-4">
          <p className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">
            Last Successful Backup
          </p>
          <p className="font-mono tabular-nums text-sm font-bold text-[#0B192C] mt-1.5">
            {overview?.schedule.lastSuccessfulBackupAt
              ? formatLagosDateTime(overview.schedule.lastSuccessfulBackupAt)
              : 'Not run yet'}
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            Files:{' '}
            {overview?.schedule.lastSuccessfulAttachmentBackupAt
              ? formatLagosDateTime(overview.schedule.lastSuccessfulAttachmentBackupAt)
              : 'Pending'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 p-4">
          <p className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">
            Next Scheduled Backup
          </p>
          <p className="font-mono tabular-nums text-sm font-bold text-[#0B192C] mt-1.5">
            {overview?.schedule.enabled && overview?.schedule.nextScheduledBackupAt
              ? formatLagosDateTime(overview.schedule.nextScheduledBackupAt)
              : 'Paused'}
          </p>
          <p className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
            Every {overview?.schedule.intervalMinutes || 360} min · Keep {overview?.schedule.retentionCount || 20}
          </p>
        </div>

        <div className="bg-white border border-slate-200 p-4">
          <p className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">
            Synchronization Status
          </p>
          <p className="text-sm font-bold text-[#0B192C] mt-1.5 flex items-center gap-1.5">
            {offlineState.liveMode === 'offline' ? (
              <WifiOff className="w-4 h-4 text-rose-600 shrink-0" />
            ) : (
              <Wifi className="w-4 h-4 text-emerald-600 shrink-0" />
            )}
            <span className="truncate">{syncLabel}</span>
          </p>
          <p className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
            DB v{overview?.sync.dbVersion || 1} · {overview?.sync.totalIdempotencyKeys || 0} guard keys
          </p>
        </div>

        <div className="bg-white border border-slate-200 p-4">
          <p className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">
            Pending / Failed Ops
          </p>
          <p
            className={`font-mono tabular-nums text-sm font-bold mt-1.5 ${
              pendingFailedOps > 0 ? 'text-amber-700' : 'text-emerald-700'
            }`}
          >
            {pendingFailedOps} outstanding
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            {unackedAlerts} unacknowledged alert{unackedAlerts === 1 ? '' : 's'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 p-4">
          <p className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">
            Audit Hash Chain
          </p>
          <p
            className={`text-sm font-bold mt-1.5 flex items-center gap-1.5 ${
              overview?.auditChain.verified !== false ? 'text-emerald-700' : 'text-rose-700'
            }`}
          >
            {overview?.auditChain.verified !== false ? (
              <ShieldCheck className="w-4 h-4 shrink-0" />
            ) : (
              <ShieldAlert className="w-4 h-4 shrink-0" />
            )}
            {overview?.auditChain.verified !== false ? 'Verified Intact' : 'Mismatch Alert'}
          </p>
          <p className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
            {overview?.auditChain.checkedCount || 0} immutable entries
          </p>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-1 border-b border-slate-200">
        {(
          [
            { id: 'backups', label: 'Backups & Vault', icon: DatabaseBackup },
            { id: 'recovery', label: 'Staging Recovery & PITR', icon: ArchiveRestore },
            { id: 'audit', label: 'Immutable Audit Log', icon: History },
            { id: 'sync', label: 'Sync & Offline Queue', icon: RefreshCw },
            {
              id: 'alerts',
              label: `Health Alerts${unackedAlerts > 0 ? ` (${unackedAlerts})` : ''}`,
              icon: AlertTriangle,
            },
            { id: 'sql', label: 'Supabase SQL Setup', icon: FileCode2 },
          ] as Array<{ id: SubTab; label: string; icon: React.FC<{ className?: string }> }>
        ).map((t) => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setSubTab(t.id);
                if (t.id === 'sql' && !migrationSql) void handleLoadSql();
              }}
              className={`h-10 px-4 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
                active
                  ? 'border-[#C59B43] text-[#0B192C] bg-white'
                  : 'border-transparent text-slate-500 hover:text-[#0B192C]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {loading && !overview ? (
        <div className="bg-white border border-slate-200 p-8 text-center text-xs text-slate-500">
          Loading enterprise data protection telemetry...
        </div>
      ) : null}

      {/* TAB 1: BACKUPS & OFF-SITE VAULT */}
      {overview && subTab === 'backups' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-4 space-y-4">
            <div className="bg-white border border-slate-200 p-5 space-y-3">
              <h2 className="text-sm font-semibold text-[#0B192C]">Run On-Demand Backup</h2>
              <p className="text-[11px] text-slate-600">
                Database snapshots include records, schema metadata, and redacted configuration. Uploaded files and documents are backed up separately.
              </p>
              <input
                type="text"
                value={backupNotes}
                onChange={(e) => setBackupNotes(e.target.value)}
                placeholder="Snapshot note (optional)..."
                className="w-full h-9 px-3 border border-slate-300 text-xs"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleCreateBackup('database')}
                className="w-full h-9 bg-[#0B192C] text-white text-xs font-semibold hover:bg-[#162C46] flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <DatabaseBackup className="w-3.5 h-3.5 text-[#C59B43]" />
                Backup Database Now
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleCreateBackup('attachments')}
                className="w-full h-9 border border-[#0B192C] text-[#0B192C] text-xs font-semibold hover:bg-slate-50 flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <FolderArchive className="w-3.5 h-3.5" />
                Backup Attachments Separately
              </button>
            </div>

            <form
              onSubmit={handleSaveSchedule}
              className="bg-white border border-slate-200 p-5 space-y-3"
            >
              <h2 className="text-sm font-semibold text-[#0B192C]">Automated Schedule</h2>
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={schedEnabled}
                  onChange={(e) => setSchedEnabled(e.target.checked)}
                />
                Enable scheduled automated backups
              </label>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">DB Interval (min)</label>
                  <input
                    type="number"
                    min={15}
                    max={10080}
                    value={schedInterval}
                    onChange={(e) => setSchedInterval(e.target.value)}
                    className="w-full h-9 px-2.5 border border-slate-300 font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Files Interval (min)</label>
                  <input
                    type="number"
                    min={60}
                    max={20160}
                    value={schedAttInterval}
                    onChange={(e) => setSchedAttInterval(e.target.value)}
                    className="w-full h-9 px-2.5 border border-slate-300 font-mono tabular-nums"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Retention Count</label>
                <input
                  type="number"
                  min={5}
                  max={200}
                  value={schedRetention}
                  onChange={(e) => setSchedRetention(e.target.value)}
                  className="w-full h-9 px-2.5 border border-slate-300 text-xs font-mono tabular-nums"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={schedOffsite}
                  onChange={(e) => setSchedOffsite(e.target.checked)}
                />
                Replicate encrypted backups off-site to Supabase Storage
              </label>
              <button
                type="submit"
                disabled={busy}
                className="w-full h-9 bg-[#C59B43] text-[#0B192C] text-xs font-bold hover:brightness-95 cursor-pointer"
              >
                Save Schedule Policy
              </button>
            </form>
          </div>

          <div className="lg:col-span-8 bg-white border border-slate-200">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0B192C]">
                Encrypted Snapshot Vault ({overview.backups.length})
              </h2>
              <span className="text-[11px] text-slate-500 font-mono">
                Buckets: hms-backups · hms-attachment-backups
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[10px] tracking-wider">
                  <tr>
                    <th className="text-left px-4 py-2.5">Ref / Type</th>
                    <th className="text-left px-4 py-2.5">Created (WAT)</th>
                    <th className="text-left px-4 py-2.5">Checksum / Size</th>
                    <th className="text-left px-4 py-2.5">Off-Site</th>
                    <th className="text-right px-4 py-2.5">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.backups.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                        No encrypted backups yet. Run your first database or attachment backup on the left.
                      </td>
                    </tr>
                  ) : (
                    overview.backups.map((b) => (
                      <tr key={b.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5">
                          <p className="font-mono font-bold text-[#0B192C]">{b.backupRef}</p>
                          <p className="text-[10px] text-slate-500">
                            {(b.backupType || 'database') === 'attachments'
                              ? 'Attachments Bundle'
                              : 'Database + Schema'} · {b.triggerMode || 'Manual'}
                          </p>
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {formatLagosDateTime(b.createdAt)}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600">
                          <div>{b.checksumSha256.slice(0, 12)}...</div>
                          <div className="text-[10px]">{formatBytes(b.sizeBytes)}</div>
                        </td>
                        <td className="px-4 py-2.5 text-[11px]">
                          {b.offsiteSynced ? (
                            <span className="text-emerald-700 font-semibold">Synced</span>
                          ) : (
                            <span className="text-slate-500" title={b.offsiteError || 'Local vault'}>
                              Local Vault
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          {(b.backupType || 'database') === 'database' ? (
                            <button
                              type="button"
                              onClick={() => {
                                setStageBackupId(b.id);
                                setSubTab('recovery');
                              }}
                              className="text-xs font-semibold text-[#0B192C] hover:text-[#C59B43] whitespace-nowrap cursor-pointer"
                            >
                              Stage Recovery
                            </button>
                          ) : (
                            <span className="text-[10px] text-slate-400">File Archive</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: STAGING RECOVERY & POINT-IN-TIME RECOVERY */}
      {overview && subTab === 'recovery' && (
        <div className="space-y-5">
          <div className="bg-amber-50 border border-amber-200 p-4 text-xs text-amber-950">
            <strong className="font-semibold">Production Safety Guarantee:</strong> Restores always load into an isolated staging environment first. Live production records are never automatically overwritten. Before applying any recovery, the system takes a mandatory safety backup.
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <form
              onSubmit={handleStageRestore}
              className="lg:col-span-5 bg-white border border-slate-200 p-5 space-y-3"
            >
              <h2 className="text-sm font-semibold text-[#0B192C]">
                1. Stage Backup into Isolated Environment
              </h2>
              <p className="text-[11px] text-slate-600">
                {overview.pitrGuidance.note}
              </p>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Source Snapshot</label>
                <select
                  value={stageBackupId}
                  onChange={(e) => setStageBackupId(e.target.value)}
                  className="w-full h-9 px-2.5 border border-slate-300 text-xs"
                >
                  <option value="">Select encrypted DB backup...</option>
                  {overview.backups
                    .filter((b) => (b.backupType || 'database') === 'database')
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.backupRef} — {formatLagosDateTime(b.createdAt)} ({b.triggerMode || 'Manual'})
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">
                  PITR Target Timestamp (optional reference)
                </label>
                <input
                  type="datetime-local"
                  value={pitrTimestamp}
                  onChange={(e) => setPitrTimestamp(e.target.value)}
                  className="w-full h-9 px-2.5 border border-slate-300 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Staging Notes</label>
                <input
                  type="text"
                  value={stageNotes}
                  onChange={(e) => setStageNotes(e.target.value)}
                  placeholder="e.g. Verify missing reservations prior to selective merge"
                  className="w-full h-9 px-2.5 border border-slate-300 text-xs"
                />
              </div>
              <button
                type="submit"
                disabled={busy || !stageBackupId}
                className="w-full h-9 bg-[#0B192C] text-white text-xs font-semibold hover:bg-[#162C46] disabled:opacity-50 cursor-pointer"
              >
                Decrypt &amp; Stage for Review
              </button>
            </form>

            <div className="lg:col-span-7 bg-white border border-slate-200 p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-[#0B192C]">
                  2. Inspect Staging Diff &amp; Apply Controlled Recovery
                </h2>
                {activeStaging && (
                  <span className="font-mono text-[11px] font-bold text-[#0B192C]">
                    {activeStaging.stagingRef} · {activeStaging.status}
                  </span>
                )}
              </div>

              {!activeStaging ? (
                <p className="text-xs text-slate-500 py-6 text-center">
                  No staging session selected. Stage an encrypted backup on the left to preview collection differences before touching production.
                </p>
              ) : (
                <>
                  <div className="overflow-x-auto border border-slate-200">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-50 text-[10px] uppercase text-slate-600">
                        <tr>
                          <th className="px-3 py-2 text-left">Collection</th>
                          <th className="px-3 py-2 text-right">Live</th>
                          <th className="px-3 py-2 text-right">Staging</th>
                          <th className="px-3 py-2 text-right">Missing in Live</th>
                          <th className="px-3 py-2 text-right">Modified</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                        {activeStaging.diffs.map((d) => (
                          <tr key={d.collection}>
                            <td className="px-3 py-1.5 font-sans text-slate-800">{d.label}</td>
                            <td className="px-3 py-1.5 text-right">{d.liveCount}</td>
                            <td className="px-3 py-1.5 text-right">{d.stagingCount}</td>
                            <td className="px-3 py-1.5 text-right text-emerald-700 font-semibold">
                              +{d.addedInStaging}
                            </td>
                            <td className="px-3 py-1.5 text-right text-amber-700">
                              {d.modifiedCount}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {activeStaging.status === 'Ready for Review' && (
                    <form onSubmit={handleApplyStaging} className="space-y-3 border-t border-slate-200 pt-4">
                      <div className="flex flex-wrap gap-4 text-xs">
                        <label className="flex items-center gap-2 font-medium text-[#0B192C]">
                          <input
                            type="radio"
                            checked={applyMode === 'selective'}
                            onChange={() => setApplyMode('selective')}
                          />
                          Selective Merge (restores missing IDs only)
                        </label>
                        <label className="flex items-center gap-2 font-medium text-rose-800">
                          <input
                            type="radio"
                            checked={applyMode === 'full'}
                            onChange={() => setApplyMode('full')}
                          />
                          Controlled Full Restore
                        </label>
                      </div>

                      {applyMode === 'selective' && (
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                          {MERGE_COLLECTIONS.map((col) => (
                            <label key={col.key} className="flex items-center gap-1.5 text-slate-700">
                              <input
                                type="checkbox"
                                checked={selectedCols.includes(col.key)}
                                onChange={() => toggleCollection(col.key)}
                              />
                              {col.label}
                            </label>
                          ))}
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <input
                          type="text"
                          value={applyReason}
                          onChange={(e) => setApplyReason(e.target.value)}
                          placeholder="Recovery justification (min 10 chars)..."
                          className="h-9 px-3 border border-slate-300 text-xs"
                          required
                        />
                        <input
                          type="text"
                          value={applyConfirm}
                          onChange={(e) => setApplyConfirm(e.target.value)}
                          placeholder="Type RESTORE-GLADMANN"
                          className="h-9 px-3 border border-slate-300 text-xs font-mono"
                          required
                        />
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <button
                          type="submit"
                          disabled={busy}
                          className="h-9 px-4 bg-[#0B192C] text-white text-xs font-semibold hover:bg-[#162C46] cursor-pointer"
                        >
                          Apply Controlled Recovery
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDiscardStaging(activeStaging.id)}
                          className="h-9 px-4 border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          Discard Staging Session
                        </button>
                      </div>
                    </form>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: IMMUTABLE TRANSACTION AUDIT LOG */}
      {overview && subTab === 'audit' && (
        <div className="bg-white border border-slate-200">
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={auditQuery}
                onChange={(e) => setAuditQuery(e.target.value)}
                placeholder="Search ref, user, action, reason..."
                className="h-9 px-3 border border-slate-300 text-xs w-64"
              />
              <select
                value={auditEntityFilter}
                onChange={(e) => setAuditEntityFilter(e.target.value)}
                className="h-9 px-2.5 border border-slate-300 text-xs"
              >
                <option value="All">All Entities</option>
                <option value="Reservation">Reservations</option>
                <option value="FolioEntry">Folio Entries</option>
                <option value="PosOrder">POS Orders</option>
                <option value="LaundryOrder">Laundry Orders</option>
                <option value="VoidRequest">Void Requests</option>
                <option value="BackupSnapshot">Backups</option>
                <option value="StagingRestore">Staging Restores</option>
              </select>
              <button
                type="button"
                disabled={busy}
                onClick={() => void loadFilteredAudit()}
                className="h-9 px-3 bg-[#0B192C] text-white text-xs font-semibold cursor-pointer"
              >
                Filter
              </button>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={handleVerifyChain}
              className="h-9 px-3 border border-emerald-700 text-emerald-800 text-xs font-semibold hover:bg-emerald-50 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              Verify Hash Chain
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-[10px] uppercase text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 text-left">Audit Ref</th>
                  <th className="px-4 py-2.5 text-left">Timestamp (WAT)</th>
                  <th className="px-4 py-2.5 text-left">User / Role</th>
                  <th className="px-4 py-2.5 text-left">Action</th>
                  <th className="px-4 py-2.5 text-left">Reason</th>
                  <th className="px-4 py-2.5 text-right">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      No immutable audit entries recorded yet for this filter.
                    </td>
                  </tr>
                ) : (
                  auditLogs.map((entry) => (
                    <React.Fragment key={entry.id}>
                      <tr className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5 font-mono font-bold text-[#0B192C]">
                          {entry.auditRef}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {formatLagosDateTime(entry.createdAt)}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-slate-800">{entry.actorName}</div>
                          <div className="text-[10px] text-slate-500">{entry.actorRole}</div>
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-[#0B192C]">{entry.action}</div>
                          <div className="text-[10px] font-mono text-slate-500">
                            {entry.entityType} · {entry.entityId}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-slate-600 max-w-[220px] truncate">
                          {entry.reason || '—'}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedAuditId((p) => (p === entry.id ? null : entry.id))
                            }
                            className="text-xs font-semibold text-[#0B192C] hover:text-[#C59B43] cursor-pointer"
                          >
                            {expandedAuditId === entry.id ? 'Hide' : 'Diff'}
                          </button>
                        </td>
                      </tr>
                      {expandedAuditId === entry.id && (
                        <tr className="bg-slate-50">
                          <td colSpan={6} className="px-4 py-3 text-[11px] font-mono">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                              <div>
                                <p className="font-sans font-semibold text-slate-600 mb-1">
                                  Original Value
                                </p>
                                <pre className="bg-white border border-slate-200 p-2 overflow-x-auto max-h-40">
                                  {JSON.stringify(entry.originalValue, null, 2)}
                                </pre>
                              </div>
                              <div>
                                <p className="font-sans font-semibold text-slate-600 mb-1">
                                  Modified Value
                                </p>
                                <pre className="bg-white border border-slate-200 p-2 overflow-x-auto max-h-40">
                                  {JSON.stringify(entry.modifiedValue, null, 2)}
                                </pre>
                              </div>
                            </div>
                            <p className="text-[10px] text-slate-500 mt-2">
                              Prev Hash: {entry.prevHash.slice(0, 18)}... · Entry Hash:{' '}
                              {entry.entryHash.slice(0, 18)}...
                            </p>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: SYNC HEALTH, DUPLICATE GUARD & OFFLINE QUEUE */}
      {overview && subTab === 'sync' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-5 bg-white border border-slate-200 p-5 space-y-4">
            <h2 className="text-sm font-semibold text-[#0B192C]">Real-Time Sync Diagnostics</h2>
            <dl className="space-y-2 text-xs">
              <div className="flex justify-between gap-2 border-b border-slate-100 pb-1.5">
                <dt className="text-slate-500">Supabase Connected</dt>
                <dd className="font-semibold text-[#0B192C]">
                  {overview.sync.supabaseConfigured ? 'Yes' : 'Not Configured'}
                </dd>
              </div>
              <div className="flex justify-between gap-2 border-b border-slate-100 pb-1.5">
                <dt className="text-slate-500">Server Write Key (Service Role)</dt>
                <dd className="font-semibold text-[#0B192C]">
                  {overview.sync.hasServiceRoleKey ? 'Configured (Server-Only)' : 'Missing'}
                </dd>
              </div>
              <div className="flex justify-between gap-2 border-b border-slate-100 pb-1.5">
                <dt className="text-slate-500">Last Successful Sync</dt>
                <dd className="font-mono tabular-nums text-slate-700">
                  {overview.sync.lastSuccessfulSyncAt
                    ? formatLagosDateTime(overview.sync.lastSuccessfulSyncAt)
                    : 'Not synced yet'}
                </dd>
              </div>
              <div className="flex justify-between gap-2 border-b border-slate-100 pb-1.5">
                <dt className="text-slate-500">Duplicate-Guard Keys Stored</dt>
                <dd className="font-mono tabular-nums text-slate-700">
                  {overview.sync.totalIdempotencyKeys}
                </dd>
              </div>
            </dl>
            {overview.sync.lastSyncError && (
              <div className="p-3 bg-amber-50 border border-amber-200 text-[11px] text-amber-900">
                {overview.sync.lastSyncError}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={handleSyncNow}
                className="h-9 px-3 bg-[#0B192C] text-white text-xs font-semibold cursor-pointer"
              >
                Push Full Sync Now
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleTestDuplicateGuard}
                className="h-9 px-3 border border-[#0B192C] text-[#0B192C] text-xs font-semibold cursor-pointer"
              >
                Test Duplicate Guard
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  enqueueOfflineAction({
                    actionType: 'audit_ping',
                    label: 'Queued sync test item',
                    payload: { label: 'Verified offline queue replay' },
                    expectedDbVersion: overview.sync.dbVersion,
                  });
                  void offlineState.flushNow();
                }}
                className="h-9 px-3 border border-slate-300 text-slate-700 text-xs font-semibold cursor-pointer"
              >
                Test Queue Replay
              </button>
            </div>
          </div>

          <div className="lg:col-span-7 bg-white border border-slate-200 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0B192C]">
                Browser Offline Queue ({offlineState.queue.length})
              </h2>
              <button
                type="button"
                disabled={offlineState.flushing || !offlineState.online}
                onClick={() => void offlineState.flushNow()}
                className="h-8 px-3 border border-slate-300 text-xs font-semibold text-[#0B192C] disabled:opacity-50 cursor-pointer"
              >
                Flush Queue Now
              </button>
            </div>
            {offlineState.queue.length === 0 ? (
              <p className="text-xs text-slate-500 py-8 text-center">
                Queue is clear. Actions queued during an internet disconnection appear here and sync automatically when reconnected.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200">
                {offlineState.queue.map((item) => (
                  <div key={item.id} className="p-3 text-xs space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#0B192C]">{item.label}</span>
                      <span
                        className={`font-mono text-[10px] font-bold uppercase ${
                          item.status === 'conflict'
                            ? 'text-amber-700'
                            : item.status === 'failed'
                              ? 'text-rose-700'
                              : 'text-slate-600'
                        }`}
                      >
                        {item.status}
                      </span>
                    </div>
                    <p className="text-[11px] font-mono text-slate-500">
                      Key: {item.idempotencyKey} · Queued {formatLagosDateTime(item.queuedAt)}
                    </p>
                    {item.lastError && <p className="text-[11px] text-rose-700">{item.lastError}</p>}
                    <div className="flex gap-2 pt-1">
                      {item.status === 'conflict' && (
                        <>
                          <button
                            type="button"
                            onClick={() => void offlineState.resolveConflict(item.id, 'merge_note')}
                            className="h-7 px-2.5 bg-[#0B192C] text-white text-[11px] font-semibold cursor-pointer"
                          >
                            Merge Safely
                          </button>
                          <button
                            type="button"
                            onClick={() => void offlineState.resolveConflict(item.id, 'keep_server')}
                            className="h-7 px-2.5 border border-slate-300 text-[11px] font-semibold cursor-pointer"
                          >
                            Keep Server Version
                          </button>
                        </>
                      )}
                      {item.status !== 'conflict' && (
                        <button
                          type="button"
                          onClick={() => offlineState.discardItem(item.id)}
                          className="h-7 px-2.5 border border-slate-300 text-[11px] text-slate-700 cursor-pointer"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 5: HEALTH ALERTS */}
      {overview && subTab === 'alerts' && (
        <div className="bg-white border border-slate-200 divide-y divide-slate-100">
          {overview.alerts.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No backup failures, sync errors, or unusual activity alerts recorded.
            </div>
          ) : (
            overview.alerts.map((alert) => (
              <div key={alert.id} className="p-4 flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 text-xs">
                    <span
                      className={`font-mono text-[10px] font-bold uppercase ${
                        alert.severity === 'critical'
                          ? 'text-rose-700'
                          : alert.severity === 'warning'
                            ? 'text-amber-700'
                            : 'text-slate-600'
                      }`}
                    >
                      [{alert.severity}]
                    </span>
                    <span className="font-semibold text-[#0B192C]">{alert.title}</span>
                    <span className="font-mono text-[10px] text-slate-400">{alert.alertRef}</span>
                  </div>
                  <p className="text-xs text-slate-600">{alert.detail}</p>
                  <p className="text-[11px] font-mono text-slate-400">
                    {formatLagosDateTime(alert.createdAt)}
                    {alert.acknowledged ? ` · Acknowledged by ${alert.acknowledgedByName}` : ''}
                  </p>
                </div>
                {!alert.acknowledged && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleAckAlert(alert.id)}
                    className="h-8 px-3 border border-slate-300 text-xs font-semibold text-[#0B192C] hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                  >
                    Acknowledge
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB 6: SUPABASE ENTERPRISE SQL MIGRATION */}
      {subTab === 'sql' && (
        <div className="bg-white border border-slate-200 p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#0B192C]">
                Enterprise Sync, Backup &amp; Audit SQL Migration
              </h2>
              <p className="text-[11px] text-slate-600">
                Run this idempotent script once in your Supabase SQL Editor to enable RLS, Realtime publication, immutable audit triggers, and private backup buckets.
              </p>
            </div>
            <button
              type="button"
              disabled={!migrationSql}
              onClick={() => void handleCopySql()}
              className="h-9 px-3 bg-[#0B192C] text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5 text-[#C59B43]" />
              Copy SQL
            </button>
          </div>
          <pre className="bg-slate-950 text-slate-100 p-4 text-[11px] font-mono overflow-x-auto max-h-[420px]">
            {migrationSql ? migrationSql.sql : 'Loading migration SQL...'}
          </pre>
        </div>
      )}
    </div>
  );
};
