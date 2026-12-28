import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Database,
  KeyRound,
  Loader2,
  Play,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { api } from '../../lib/api';
import type {
  AllowedStorageMimeType,
  SupabaseProvisionResult,
  SystemSettingsConfig,
  SystemSettingsPayload,
} from '../../types/hotel';

interface SupabaseAutoSetupPanelProps {
  payload: SystemSettingsPayload;
  draftStorage: SystemSettingsConfig['storage'];
  onPayload: (next: SystemSettingsPayload) => void;
  onFeedback: (fb: { type: 'ok' | 'err' | 'info'; text: string }) => void;
  onOpenVault: () => void;
}

export const SupabaseAutoSetupPanel: React.FC<SupabaseAutoSetupPanelProps> = ({
  payload,
  draftStorage,
  onPayload,
  onFeedback,
  onOpenVault,
}) => {
  const [mode, setMode] = useState<'auto' | 'management-api' | 'postgres'>('auto');
  const [projectRef, setProjectRef] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [databaseUrl, setDatabaseUrl] = useState('');
  const [saveToVault, setSaveToVault] = useState(false);
  const [saveStoragePolicy, setSaveStoragePolicy] = useState(true);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<SupabaseProvisionResult | null>(null);

  const status = payload.supabaseStatus;
  const hasStoredMgmt = Boolean(status.hasAccessToken && (status.projectRef || projectRef.trim()));
  const hasStoredPg = Boolean(status.hasDatabaseUrl);
  const hasOneTimeInput = Boolean(accessToken.trim() || databaseUrl.trim());
  const canRun = hasStoredMgmt || hasStoredPg || hasOneTimeInput;

  const sourceLabel = (present?: boolean, source?: string) => {
    if (!present) return 'Not Set';
    if (source === 'database') return 'Vault Ready';
    if (source === 'env') return 'Env Ready';
    return 'Ready';
  };

  const handleRunSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setRunning(true);
    setResult(null);

    try {
      const response = await api.provisionSupabaseStorage({
        mode,
        projectRef: projectRef.trim() || undefined,
        accessToken: accessToken.trim() || undefined,
        databaseUrl: databaseUrl.trim() || undefined,
        saveToVault,
        saveStoragePolicy,
        allowedMimeTypes: draftStorage.allowedMimeTypes as AllowedStorageMimeType[],
        maxUploadSizeMb: draftStorage.maxUploadSizeMb,
        useSignedUrls: draftStorage.useSignedUrls,
      });

      // Clear sensitive inputs immediately after submission.
      setAccessToken('');
      setDatabaseUrl('');
      setResult(response);

      if (response.settingsPayload) {
        onPayload(response.settingsPayload);
      }

      onFeedback({
        type: response.ok ? (response.verification.ok ? 'ok' : 'info') : 'err',
        text: response.message,
      });
    } catch (err) {
      setAccessToken('');
      setDatabaseUrl('');
      const msg = err instanceof Error ? err.message : 'Unable to run automatic Supabase setup.';
      onFeedback({ type: 'err', text: msg });
      setResult({
        ok: false,
        methodUsed: null,
        bucket: status.bucket,
        tableName: status.tableName,
        projectRef: status.projectRef || null,
        enabledMimeTypes: draftStorage.allowedMimeTypes,
        maxUploadSizeMb: draftStorage.maxUploadSizeMb,
        useSignedUrls: draftStorage.useSignedUrls,
        steps: [],
        verification: {
          ran: false,
          ok: false,
          storageOk: false,
          storageMessage: '',
          tableOk: false,
          tableMessage: '',
        },
        message: msg,
      });
    } finally {
      setRunning(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleRunSetup(e)}
      className="bg-white border border-slate-200 rounded-lg p-6 space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
        <div>
          <h3 className="text-sm font-semibold text-[#0B192C] flex items-center gap-2">
            <Terminal className="w-4 h-4 text-[#A8802B]" />
            Automatic Supabase Storage Setup
          </h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Automatically create or update bucket{' '}
            <strong className="font-mono text-[#0B192C]">{status.bucket}</strong>, table{' '}
            <strong className="font-mono text-[#0B192C]">public.{status.tableName}</strong>, image + text
            MIME rules, and RLS policies using the Supabase Management API and/or direct Postgres.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenVault}
          className="h-8 px-3 border border-slate-300 bg-white hover:bg-slate-50 rounded text-[11px] font-semibold text-[#0B192C] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
        >
          <KeyRound className="w-3.5 h-3.5 text-[#A8802B]" />
          Manage in Encrypted Vault
        </button>
      </div>

      {/* Stored Readiness Summary */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[11px]">
        <div className="p-3 rounded border border-slate-200 bg-slate-50 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[#0B192C]">Project Ref</span>
            <span
              className={`font-semibold whitespace-nowrap ${
                status.projectRef ? 'text-emerald-700' : 'text-slate-500'
              }`}
            >
              {status.projectRef ? 'Detected' : 'Not Set'}
            </span>
          </div>
          <p className="font-mono text-slate-600 truncate">
            {status.projectRef || 'Auto-read from SUPABASE_URL'}
          </p>
        </div>

        <div className="p-3 rounded border border-slate-200 bg-slate-50 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[#0B192C]">Management API Token</span>
            <span
              className={`font-semibold whitespace-nowrap ${
                status.hasAccessToken ? 'text-emerald-700' : 'text-slate-500'
              }`}
            >
              {sourceLabel(status.hasAccessToken, status.accessTokenSource)}
            </span>
          </div>
          <p className="font-mono text-slate-600">SUPABASE_ACCESS_TOKEN</p>
        </div>

        <div className="p-3 rounded border border-slate-200 bg-slate-50 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[#0B192C]">Postgres Database URL</span>
            <span
              className={`font-semibold whitespace-nowrap ${
                status.hasDatabaseUrl ? 'text-emerald-700' : 'text-slate-500'
              }`}
            >
              {sourceLabel(status.hasDatabaseUrl, status.databaseUrlSource)}
            </span>
          </div>
          <p className="font-mono text-slate-600">SUPABASE_DATABASE_URL</p>
        </div>
      </div>

      {/* Mode + Optional One-Time Inputs */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label className="block text-slate-600 font-medium mb-1">Provisioning Method</label>
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as 'auto' | 'management-api' | 'postgres')}
            className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white text-[#0B192C]"
          >
            <option value="auto">Auto (Management API → Postgres fallback)</option>
            <option value="management-api">Supabase Management API Only</option>
            <option value="postgres">Direct Postgres Connection Only</option>
          </select>
        </div>

        <div>
          <label className="block text-slate-600 font-medium mb-1">
            Project Ref Override <span className="text-slate-400 font-normal">(optional)</span>
          </label>
          <input
            type="text"
            value={projectRef}
            onChange={(e) => setProjectRef(e.target.value)}
            placeholder={status.projectRef ? `Using ${status.projectRef}` : 'e.g. abcdefghijklmnop'}
            className="w-full h-9 px-3 border border-slate-300 rounded font-mono text-[#0B192C]"
            autoComplete="off"
          />
        </div>

        <div>
          <label className="block text-slate-600 font-medium mb-1">
            Personal Access Token{' '}
            <span className="text-slate-400 font-normal">
              ({status.hasAccessToken ? 'leave blank to use stored token' : 'Account → Access Tokens'})
            </span>
          </label>
          <input
            type="password"
            value={accessToken}
            onChange={(e) => setAccessToken(e.target.value)}
            placeholder={status.hasAccessToken ? '•••••••• (stored)' : 'sbp_...'}
            className="w-full h-9 px-3 border border-slate-300 rounded font-mono text-[#0B192C]"
            autoComplete="new-password"
          />
        </div>

        <div>
          <label className="block text-slate-600 font-medium mb-1">
            Postgres Database URL{' '}
            <span className="text-slate-400 font-normal">
              ({status.hasDatabaseUrl ? 'leave blank to use stored URL' : 'Project Settings → Database → Connect'})
            </span>
          </label>
          <input
            type="password"
            value={databaseUrl}
            onChange={(e) => setDatabaseUrl(e.target.value)}
            placeholder={status.hasDatabaseUrl ? '•••••••• (stored)' : 'postgresql://postgres:...@db.<ref>.supabase.co:5432/postgres'}
            className="w-full h-9 px-3 border border-slate-300 rounded font-mono text-[#0B192C]"
            autoComplete="new-password"
          />
        </div>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-100">
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={saveStoragePolicy}
              onChange={(e) => setSaveStoragePolicy(e.target.checked)}
            />
            <span>
              Also save active format policy ({draftStorage.allowedMimeTypes.length} formats,{' '}
              {draftStorage.maxUploadSizeMb} MB max) to Storage Settings on success
            </span>
          </label>
          <label className="flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={saveToVault}
              onChange={(e) => setSaveToVault(e.target.checked)}
            />
            <span>Save any pasted credentials above in the Encrypted Vault for future runs</span>
          </label>
        </div>

        <button
          type="submit"
          disabled={running || !canRun}
          className="h-9 px-4 bg-[#0B192C] hover:bg-[#132844] disabled:opacity-50 text-white rounded font-semibold inline-flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap shrink-0"
        >
          {running ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D6B265]" />
              Running Setup...
            </>
          ) : (
            <>
              <Play className="w-3.5 h-3.5 text-[#D6B265]" />
              Run Automatic Storage Setup
            </>
          )}
        </button>
      </div>

      <div className="flex items-start gap-2 text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded px-3 py-2.5">
        <ShieldCheck className="w-4 h-4 text-[#A8802B] shrink-0 mt-0.5" />
        <span>
          Credentials are sent strictly to your backend server, never logged or returned to the browser, and
          cleared from this form immediately after submitting. You can revoke the Personal Access Token or
          delete the Database URL from the Encrypted Vault as soon as setup finishes.
        </span>
      </div>

      {result && (
        <div
          className={`p-4 rounded border space-y-2.5 text-[11px] ${
            result.ok && result.verification.ok
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : result.ok
                ? 'bg-amber-50 border-amber-200 text-amber-900'
                : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <div className="flex items-start gap-2 font-semibold">
            {result.ok && result.verification.ok ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span>{result.message}</span>
          </div>

          {result.steps.length > 0 && (
            <div className="space-y-1 font-mono pl-6">
              {result.steps.map((step, idx) => (
                <div key={`${step.method}-${idx}`}>
                  <span className="uppercase font-semibold">
                    [{step.status}] {step.method === 'management-api' ? 'Management API' : 'Postgres'}:
                  </span>{' '}
                  {step.message}
                </div>
              ))}
            </div>
          )}

          {result.verification.ran && (
            <div className="pt-2 border-t border-current/15 font-mono pl-6 space-y-0.5">
              <div className="flex items-center gap-1.5 font-sans font-semibold mb-1">
                <Database className="w-3.5 h-3.5" />
                Post-Setup Live Check
              </div>
              <div>
                Bucket ({result.bucket}): {result.verification.storageOk ? 'OK' : 'WARN'} —{' '}
                {result.verification.storageMessage}
              </div>
              <div>
                Table ({result.tableName}): {result.verification.tableOk ? 'OK' : 'WARN'} —{' '}
                {result.verification.tableMessage}
              </div>
            </div>
          )}
        </div>
      )}
    </form>
  );
};
