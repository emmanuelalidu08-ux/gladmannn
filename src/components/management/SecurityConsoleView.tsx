import React, { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  DatabaseBackup,
  Globe,
  KeyRound,
  Lock,
  Monitor,
  MonitorSmartphone,
  ShieldCheck,
  Unlock,
} from 'lucide-react';
import { api } from '../../lib/api';
import { formatLagosDateTime } from '../../lib/format';
import type { ManagementStateSnapshot, NetworkRestrictionMode, StaffUser } from '../../types/hotel';

interface SecurityConsoleViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

export const SecurityConsoleView: React.FC<SecurityConsoleViewProps> = ({
  state,
  user,
  onRefresh,
}) => {
  const isSuperAdmin = user.role === 'Super Administrator';
  const isAuditor = user.role === 'Auditor';
  const canViewLogs = isSuperAdmin || isAuditor;

  const [mfaSetup, setMfaSetup] = useState<{
    mfaEnabled: boolean;
    secretPreview: string;
    currentTotp: string;
  } | null>(null);
  const [pwdForm, setPwdForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [policyForm, setPolicyForm] = useState(state.securityPolicy);
  const [backupNotes, setBackupNotes] = useState('Scheduled pre-shift encrypted ledger backup');
  const [restoreTargetId, setRestoreTargetId] = useState<string>('');
  const [restoreConfirm, setRestoreConfirm] = useState('');
  const [expandedAuditId, setExpandedAuditId] = useState<string | null>(null);
  const [clientNetInfo, setClientNetInfo] = useState<{ detectedIp: string; isPrivateLan: boolean } | null>(null);
  const [netDrafts, setNetDrafts] = useState<
    Record<string, { mode: NetworkRestrictionMode; ipsText: string; cidrsText: string }>
  >({});
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    api
      .getMfaSetup()
      .then((d) => setMfaSetup(d))
      .catch(() => {});
    api
      .getClientNetworkInfo()
      .then((info) => setClientNetInfo(info))
      .catch(() => {});
  }, []);

  const getNetDraft = (staff: StaffUser) =>
    netDrafts[staff.id] || {
      mode: (staff.networkRestrictionMode || 'Unrestricted') as NetworkRestrictionMode,
      ipsText: (staff.allowedStaticIps || []).join(', '),
      cidrsText: (staff.allowedLanCidrs || []).join(', '),
    };

  const setNetDraft = (
    staff: StaffUser,
    patch: Partial<{ mode: NetworkRestrictionMode; ipsText: string; cidrsText: string }>
  ) => {
    const cur = getNetDraft(staff);
    setNetDrafts((prev) => ({ ...prev, [staff.id]: { ...cur, ...patch } }));
  };

  const handleSaveNetworkRestriction = async (staff: StaffUser) => {
    const draft = getNetDraft(staff);
    const allowedStaticIps = draft.ipsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const allowedLanCidrs = draft.cidrsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    setBusy(true);
    setFeedback(null);
    try {
      await api.updateStaffNetworkRestriction(staff.id, {
        networkRestrictionMode: draft.mode,
        allowedStaticIps,
        allowedLanCidrs,
      });
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Updated network access policy for ${staff.name} (${draft.mode}).`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to save network restriction.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pwdForm.newPassword !== pwdForm.confirmPassword) {
      setFeedback({ type: 'err', text: 'New password and confirmation do not match.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await api.changePassword(pwdForm.currentPassword, pwdForm.newPassword);
      setPwdForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      await onRefresh();
      setFeedback({ type: 'ok', text: 'Password updated cleanly under fintech complexity policy.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to change password.' });
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.revokeSession(sessionId);
      await onRefresh();
      setFeedback({ type: 'ok', text: `Workstation session ${sessionId} revoked.` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to revoke session.' });
    } finally {
      setBusy(false);
    }
  };

  const handleUnlockUser = async (userId: string) => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.unlockUserAccount(userId);
      await onRefresh();
      setFeedback({ type: 'ok', text: `Unlocked account ${res.email}.` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unlock failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      await api.updateSecurityPolicy(policyForm);
      await onRefresh();
      setFeedback({ type: 'ok', text: 'Fintech security policy updated across all stations.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to update policy.' });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateBackup = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.createEncryptedBackup(backupNotes);
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Encrypted AES-256-GCM backup ${res.backup.backupRef} written (${res.backup.sizeBytes.toLocaleString()} bytes).`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Backup failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restoreTargetId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.restoreEncryptedBackup(restoreTargetId, restoreConfirm);
      setRestoreConfirm('');
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Database restored from ${res.restoredRef} (Safety pre-restore snapshot: ${res.safetyBackupRef}).`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Restore failed.' });
    } finally {
      setBusy(false);
    }
  };

  const lockedUsers = state.staffUsers.filter(
    (u) => u.lockedUntil && new Date(u.lockedUntil).getTime() > Date.now()
  );

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-[#0B192C]">
            Fintech Security, MFA, Sessions &amp; Encrypted Vault Recovery
          </h2>
          <p className="text-xs text-slate-500">
            {state.integrationStatus.encryptionAlgorithm} · Idle expiry {state.securityPolicy.sessionIdleTimeoutMinutes}m · Lockout after {state.securityPolicy.maxFailedLoginAttempts} failed logins
          </p>
        </div>
        <div className="text-xs font-mono text-slate-600">
          {mfaSetup?.mfaEnabled ? 'MFA Active on Your Account' : 'Standard Auth Account'}
        </div>
      </div>

      {feedback && (
        <div
          className={`px-4 py-3 rounded border text-xs flex justify-between items-center ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Password Policy & Personal MFA Status */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-5">
          <div>
            <div className="flex items-center gap-2 mb-2">
              <KeyRound className="w-4 h-4 text-[#C59B43]" />
              <h3 className="text-sm font-semibold text-[#0B192C]">MFA Authenticator &amp; Password Policy</h3>
            </div>
            <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded text-xs space-y-1">
              <p>
                <span className="text-slate-500">MFA Enrollment:</span>{' '}
                <span className="font-semibold text-[#0B192C]">
                  {mfaSetup?.mfaEnabled ? 'Enabled (Required for Privileged Access)' : 'Disabled'}
                </span>
              </p>
              {mfaSetup?.mfaEnabled && (
                <>
                  <p className="font-mono text-[11px] text-slate-600">
                    Vault Secret Fingerprint: {mfaSetup.secretPreview || 'AES-256 Protected'}
                  </p>
                  <p className="font-mono text-xs font-bold text-[#0B192C]">
                    Live RFC-6238 TOTP: {mfaSetup.currentTotp || '------'}
                  </p>
                </>
              )}
            </div>
          </div>

          <form onSubmit={handlePasswordChange} className="space-y-3 text-xs pt-3 border-t border-slate-200">
            <h4 className="font-semibold text-[#0B192C]">Update Account Password</h4>
            <p className="text-[11px] text-slate-500">
              Minimum {state.securityPolicy.minPasswordLength} characters with uppercase, lowercase, number, and special character.
            </p>
            <div>
              <label className="block text-slate-600 mb-1">Current Password</label>
              <input
                type="password"
                required
                value={pwdForm.currentPassword}
                onChange={(e) => setPwdForm({ ...pwdForm, currentPassword: e.target.value })}
                className="w-full h-9 px-3 border border-slate-300 rounded"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-slate-600 mb-1">New Password</label>
                <input
                  type="password"
                  required
                  value={pwdForm.newPassword}
                  onChange={(e) => setPwdForm({ ...pwdForm, newPassword: e.target.value })}
                  className="w-full h-9 px-3 border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Confirm New</label>
                <input
                  type="password"
                  required
                  value={pwdForm.confirmPassword}
                  onChange={(e) => setPwdForm({ ...pwdForm, confirmPassword: e.target.value })}
                  className="w-full h-9 px-3 border border-slate-300 rounded"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full h-9 bg-[#0B192C] text-white font-semibold rounded cursor-pointer"
            >
              Change Password
            </button>
          </form>
        </div>

        {/* Active Sessions & Device Management */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <MonitorSmartphone className="w-4 h-4 text-[#C59B43]" />
              <h3 className="text-sm font-semibold text-[#0B192C]">Active Workstation Sessions</h3>
            </div>
            <span className="text-xs font-mono text-slate-500">
              {(state.sessions || []).filter((s) => !s.revoked).length} active
            </span>
          </div>
          <div className="overflow-x-auto max-h-96 overflow-y-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                  <th className="py-2.5 px-4 font-semibold">Staff &amp; Device</th>
                  <th className="py-2.5 px-4 font-semibold">IP Address</th>
                  <th className="py-2.5 px-4 font-semibold">Last Activity</th>
                  <th className="py-2.5 px-4 font-semibold">Status</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(state.sessions || []).length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 px-4 text-center text-slate-500">
                      No active device sessions recorded.
                    </td>
                  </tr>
                ) : (
                  (state.sessions || []).slice(0, 25).map((sess) => (
                    <tr key={sess.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4">
                        <p className="font-semibold text-[#0B192C]">{sess.staffName}</p>
                        <p className="text-[11px] text-slate-500">
                          {sess.role} · {sess.deviceLabel}
                        </p>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-600">{sess.ipAddress}</td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500">
                        {formatLagosDateTime(sess.lastActivityAt)}
                      </td>
                      <td className="py-2.5 px-4">
                        <span className={sess.revoked ? 'text-rose-700 font-semibold' : 'text-emerald-700 font-semibold'}>
                          {sess.revoked ? `Revoked (${sess.revokedByName || 'System'})` : 'Active'}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        {!sess.revoked && (sess.staffId === user.id || isSuperAdmin) && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleRevokeSession(sess.id)}
                            className="px-2.5 py-1 border border-rose-300 text-rose-700 rounded text-[11px] font-semibold hover:bg-rose-50 cursor-pointer"
                          >
                            Revoke
                          </button>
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

      {/* Super Admin Policy, Lockouts & Encrypted Backups */}
      {isSuperAdmin && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#C59B43]" />
              <h3 className="text-sm font-semibold text-[#0B192C]">Fintech Security Policy Controls</h3>
            </div>
            <form onSubmit={handleSavePolicy} className="space-y-3 text-xs">
              <label className="flex items-center gap-2 font-medium text-[#0B192C]">
                <input
                  type="checkbox"
                  checked={policyForm.mfaRequiredForPrivileged}
                  onChange={(e) =>
                    setPolicyForm({ ...policyForm, mfaRequiredForPrivileged: e.target.checked })
                  }
                />
                Enforce Mandatory 2-Step MFA on All Privileged Roles
              </label>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-600 mb-1">Idle Timeout (mins)</label>
                  <input
                    type="number"
                    min={5}
                    max={240}
                    value={policyForm.sessionIdleTimeoutMinutes}
                    onChange={(e) =>
                      setPolicyForm({
                        ...policyForm,
                        sessionIdleTimeoutMinutes: Number(e.target.value),
                      })
                    }
                    className="w-full h-9 px-3 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Max Session (hours)</label>
                  <input
                    type="number"
                    min={1}
                    max={24}
                    value={policyForm.sessionAbsoluteHours}
                    onChange={(e) =>
                      setPolicyForm({
                        ...policyForm,
                        sessionAbsoluteHours: Number(e.target.value),
                      })
                    }
                    className="w-full h-9 px-3 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Lockout Threshold (tries)</label>
                  <input
                    type="number"
                    min={3}
                    max={10}
                    value={policyForm.maxFailedLoginAttempts}
                    onChange={(e) =>
                      setPolicyForm({
                        ...policyForm,
                        maxFailedLoginAttempts: Number(e.target.value),
                      })
                    }
                    className="w-full h-9 px-3 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Lockout Duration (mins)</label>
                  <input
                    type="number"
                    min={5}
                    max={120}
                    value={policyForm.lockoutDurationMinutes}
                    onChange={(e) =>
                      setPolicyForm({
                        ...policyForm,
                        lockoutDurationMinutes: Number(e.target.value),
                      })
                    }
                    className="w-full h-9 px-3 border border-slate-300 rounded font-mono"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full h-9 bg-[#0B192C] text-white font-semibold rounded cursor-pointer"
              >
                Update Security Policy
              </button>
            </form>

            {lockedUsers.length > 0 && (
              <div className="pt-3 border-t border-slate-200 space-y-2 text-xs">
                <p className="font-semibold text-rose-700 flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5" />
                  Temporarily Locked Accounts ({lockedUsers.length})
                </p>
                {lockedUsers.map((lu) => (
                  <div
                    key={lu.id}
                    className="flex items-center justify-between p-2.5 bg-rose-50 border border-rose-200 rounded"
                  >
                    <span>
                      {lu.name} ({lu.email})
                    </span>
                    <button
                      type="button"
                      onClick={() => handleUnlockUser(lu.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-rose-300 rounded text-rose-800 font-semibold cursor-pointer"
                    >
                      <Unlock className="w-3 h-3" />
                      Unlock
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Encrypted Backup & Recovery */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <DatabaseBackup className="w-4 h-4 text-[#C59B43]" />
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  AES-256-GCM Encrypted Database Backups &amp; Recovery
                </h3>
              </div>
              <span className="text-xs font-mono text-slate-500">
                {(state.backups || []).length} encrypted snapshots
              </span>
            </div>
            <p className="text-[11px] text-slate-600">
              For automated schedules, separate attachment backups, isolated staging recovery, PITR guidance, and immutable hash-chain verification, open <span className="font-semibold text-[#0B192C]">Data Health &amp; Backups</span> in the sidebar.
            </p>

            <div className="flex flex-wrap gap-2 text-xs">
              <input
                type="text"
                value={backupNotes}
                onChange={(e) => setBackupNotes(e.target.value)}
                placeholder="Snapshot notes..."
                className="flex-1 min-w-[200px] h-9 px-3 border border-slate-300 rounded"
              />
              <button
                type="button"
                disabled={busy}
                onClick={handleCreateBackup}
                className="px-4 h-9 bg-[#0B192C] text-white font-semibold rounded cursor-pointer"
              >
                Create Encrypted Backup
              </button>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                    <th className="py-2 px-3 font-semibold">Snapshot</th>
                    <th className="py-2 px-3 font-semibold">SHA-256 Checksum</th>
                    <th className="py-2 px-3 font-semibold text-right">Size</th>
                    <th className="py-2 px-3 font-semibold text-right">Created</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(state.backups || []).length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-4 px-3 text-center text-slate-500">
                        No encrypted backups created yet. Click &quot;Create Encrypted Backup&quot; above.
                      </td>
                    </tr>
                  ) : (
                    (state.backups || []).map((bkp) => (
                      <tr key={bkp.id} className="hover:bg-slate-50">
                        <td className="py-2 px-3">
                          <p className="font-mono font-bold text-[#0B192C]">{bkp.backupRef}</p>
                          <p className="text-[11px] text-slate-500">{bkp.notes}</p>
                        </td>
                        <td className="py-2 px-3 font-mono text-[11px] text-slate-500">
                          {bkp.checksumSha256.slice(0, 18)}...
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          {Math.round(bkp.sizeBytes / 1024)} KB
                        </td>
                        <td className="py-2 px-3 text-right font-mono text-[11px] text-slate-500">
                          {formatLagosDateTime(bkp.createdAt)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {(state.backups || []).length > 0 && (
              <form
                onSubmit={handleRestoreBackup}
                className="p-3 bg-[#F8F9FA] border border-slate-200 rounded flex flex-wrap items-center gap-2 text-xs"
              >
                <select
                  required
                  value={restoreTargetId}
                  onChange={(e) => setRestoreTargetId(e.target.value)}
                  className="h-9 px-2.5 border border-slate-300 rounded bg-white"
                >
                  <option value="">Select snapshot to restore...</option>
                  {(state.backups || []).map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.backupRef} — {formatLagosDateTime(b.createdAt)}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  required
                  placeholder="Type RESTORE-GLADMANN"
                  value={restoreConfirm}
                  onChange={(e) => setRestoreConfirm(e.target.value)}
                  className="h-9 px-3 border border-slate-300 rounded font-mono"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="px-3.5 h-9 bg-rose-700 text-white font-semibold rounded cursor-pointer"
                >
                  Verify SHA-256 &amp; Restore
                </button>
              </form>
            )}
          </div>

          {/* Per-User Static IP & LAN Network Restriction Manager (Super Admin) */}
          <div className="lg:col-span-12 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Globe className="w-4 h-4 text-[#C59B43]" />
                <div>
                  <h3 className="text-sm font-semibold text-[#0B192C]">
                    Individual Staff IP &amp; LAN Network Access Restrictions
                  </h3>
                  <p className="text-xs text-slate-500">
                    Restrict any staff user to a Static IP, a Local Area Network (CIDR), or both. Enforced across login, MFA, and API requests.
                  </p>
                </div>
              </div>
              {clientNetInfo && (
                <div className="px-3 py-1.5 bg-[#F8F9FA] border border-slate-200 rounded text-xs font-mono text-[#0B192C]">
                  Your Station IP: <strong>{clientNetInfo.detectedIp}</strong> ·{' '}
                  {clientNetInfo.isPrivateLan ? 'Private LAN / Loopback' : 'Public WAN IP'}
                </div>
              )}
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                    <th className="py-2.5 px-3 font-semibold">Staff Member</th>
                    <th className="py-2.5 px-3 font-semibold">Access Policy Mode</th>
                    <th className="py-2.5 px-3 font-semibold">Allowed Static IP(s)</th>
                    <th className="py-2.5 px-3 font-semibold">Allowed LAN CIDR(s)</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Save</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {state.staffUsers.map((st) => {
                    const draft = getNetDraft(st);
                    const needsIp = draft.mode === 'Static IP' || draft.mode === 'Static IP & LAN';
                    const needsLan = draft.mode === 'LAN' || draft.mode === 'Static IP & LAN';
                    return (
                      <tr key={st.id} className="hover:bg-slate-50/70 align-top">
                        <td className="py-2.5 px-3">
                          <p className="font-semibold text-[#0B192C]">{st.name}</p>
                          <p className="text-[11px] font-mono text-slate-500">
                            {st.staffCode} · {st.role}
                          </p>
                        </td>
                        <td className="py-2.5 px-3">
                          <select
                            value={draft.mode}
                            onChange={(e) =>
                              setNetDraft(st, { mode: e.target.value as NetworkRestrictionMode })
                            }
                            className="h-8 px-2 border border-slate-300 rounded bg-white text-xs w-44"
                          >
                            <option value="Unrestricted">Unrestricted (Any IP)</option>
                            <option value="Static IP">Static IP Only</option>
                            <option value="LAN">LAN Network Only</option>
                            <option value="Static IP & LAN">Static IP &amp; LAN (Either)</option>
                          </select>
                        </td>
                        <td className="py-2.5 px-3 space-y-1">
                          <input
                            type="text"
                            disabled={!needsIp}
                            value={draft.ipsText}
                            onChange={(e) => setNetDraft(st, { ipsText: e.target.value })}
                            placeholder={needsIp ? 'e.g. 197.210.55.12, 127.0.0.1' : 'Disabled in this mode'}
                            className="w-full min-w-[200px] h-8 px-2 border border-slate-300 rounded font-mono disabled:bg-slate-100 disabled:text-slate-400"
                          />
                          {needsIp && clientNetInfo && (
                            <button
                              type="button"
                              onClick={() => {
                                const cur = draft.ipsText
                                  .split(',')
                                  .map((x) => x.trim())
                                  .filter(Boolean);
                                if (!cur.includes(clientNetInfo.detectedIp)) {
                                  cur.push(clientNetInfo.detectedIp);
                                }
                                setNetDraft(st, { ipsText: cur.join(', ') });
                              }}
                              className="text-[10px] font-semibold text-[#0B192C] underline hover:text-[#A8802B] cursor-pointer"
                            >
                              + Add Detected IP ({clientNetInfo.detectedIp})
                            </button>
                          )}
                        </td>
                        <td className="py-2.5 px-3 space-y-1">
                          <input
                            type="text"
                            disabled={!needsLan}
                            value={draft.cidrsText}
                            onChange={(e) => setNetDraft(st, { cidrsText: e.target.value })}
                            placeholder={needsLan ? 'e.g. 192.168.1.0/24, 10.0.0.0/8' : 'Disabled in this mode'}
                            className="w-full min-w-[210px] h-8 px-2 border border-slate-300 rounded font-mono disabled:bg-slate-100 disabled:text-slate-400"
                          />
                          {needsLan && (
                            <button
                              type="button"
                              onClick={() =>
                                setNetDraft(st, {
                                  cidrsText: '192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12, 127.0.0.0/8',
                                })
                              }
                              className="text-[10px] font-semibold text-[#0B192C] underline hover:text-[#A8802B] cursor-pointer"
                            >
                              + Apply Hotel Private LAN Preset
                            </button>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleSaveNetworkRestriction(st)}
                            className="h-8 px-3 bg-[#0B192C] hover:bg-[#132844] text-white font-semibold rounded cursor-pointer whitespace-nowrap"
                          >
                            Apply Rule
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Windows Desktop Workstation (.exe) Build Info */}
          <div className="lg:col-span-12 bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4 text-xs">
            <div className="flex items-start gap-3">
              <Monitor className="w-5 h-5 text-[#C59B43] shrink-0 mt-0.5" />
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Gladmann HMS Desktop Application (.exe Packaging Ready)
                </h3>
                <p className="text-slate-600 mt-0.5">
                  Bundled with Electron + local Express server storing encrypted database snapshots in the Windows user data vault.
                </p>
                <p className="font-mono text-[11px] text-slate-500 mt-1">
                  Build Windows installer &amp; portable .exe on Windows: <strong className="text-[#0B192C]">npm run desktop:build:win</strong>
                </p>
              </div>
            </div>
            <span className="font-mono text-[11px] px-3 py-1.5 bg-[#F8F9FA] border border-slate-200 rounded text-[#0B192C]">
              Target: Gladmann-Hotel-HMS-Setup.exe &amp; Portable .exe
            </span>
          </div>
        </div>
      )}

      {/* Login Attempt Monitor & Immutable Security Audit Trail (Super Admin & Auditor) */}
      {canViewLogs && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-[#0B192C]">Login Attempt Monitoring</h3>
            </div>
            <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
              {(state.loginAttempts || []).slice(0, 30).map((att) => (
                <div key={att.id} className="p-3.5 text-xs flex items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold text-[#0B192C]">
                      {att.staffName || att.username || att.email}{' '}
                      <span className="font-mono text-[11px] text-slate-400">({att.mfaStage})</span>
                    </p>
                    <p className="text-slate-600">{att.reason}</p>
                    <p className="font-mono text-[11px] text-slate-400">
                      {att.ipAddress} · {att.deviceLabel} · {formatLagosDateTime(att.createdAt)}
                    </p>
                  </div>
                  <span className={`font-semibold shrink-0 ${att.success ? 'text-emerald-700' : 'text-rose-700'}`}>
                    {att.success ? 'Pass' : 'Failed'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#0B192C]">Immutable Security &amp; Sensitive Transaction Trail</h3>
              <span className="text-xs font-mono text-slate-500">
                {(state.securityAuditTrails || []).length} entries
              </span>
            </div>
            <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
              {(state.securityAuditTrails || []).slice(0, 40).map((ev) => {
                const open = expandedAuditId === ev.id;
                return (
                  <div key={ev.id} className="p-3.5 text-xs">
                    <div
                      onClick={() => setExpandedAuditId(open ? null : ev.id)}
                      className="flex items-start justify-between gap-2 cursor-pointer"
                    >
                      <div className="flex items-start gap-2">
                        {open ? (
                          <ChevronDown className="w-4 h-4 text-slate-400 mt-0.5" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-slate-400 mt-0.5" />
                        )}
                        <div>
                          <p className="font-semibold text-[#0B192C]">
                            <span className="font-mono">{ev.auditRef}</span> · {ev.action}
                          </p>
                          <p className="text-slate-600">{ev.summary}</p>
                        </div>
                      </div>
                      <span className="font-mono text-[11px] text-slate-400 shrink-0">
                        {formatLagosDateTime(ev.createdAt)}
                      </span>
                    </div>
                    {open && (
                      <div className="mt-2 ml-6 p-2.5 bg-[#F8F9FA] border border-slate-200 rounded font-mono text-[11px] text-slate-600">
                        Actor: {ev.actorName} ({ev.actorRole}) · Resource: {ev.resourceType} [{ev.resourceId}] · IP: {ev.ipAddress}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
