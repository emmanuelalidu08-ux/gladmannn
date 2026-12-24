import React, { useState } from 'react';
import {
  Database,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
} from 'lucide-react';
import { useRuntimeCredentials, type FeedbackBanner } from '../../hooks/useRuntimeCredentials';
import { formatLagosDateTime } from '../../lib/format';
import type {
  EnvVarStatusItem,
  RuntimeCredentialSource,
  SystemSettingsPayload,
} from '../../types/hotel';

interface RuntimeCredentialsPanelProps {
  onSettingsSynced: (nextPayload: SystemSettingsPayload) => void;
  onFeedback: (feedback: FeedbackBanner | null) => void;
  onTestSupabase?: () => Promise<void>;
  testingStorage?: boolean;
  onTestEmail?: () => Promise<void>;
  testingEmail?: boolean;
}

const CATEGORIES: Array<'ALL' | EnvVarStatusItem['category']> = [
  'ALL',
  'Supabase Storage',
  'Email & Notifications',
  'Payments',
  'AI Services',
  'Core & Security',
  'Custom Integration',
];

const EDITABLE_CATEGORIES: EnvVarStatusItem['category'][] = [
  'Supabase Storage',
  'Email & Notifications',
  'Payments',
  'AI Services',
  'Core & Security',
  'Custom Integration',
];

function sourceBadge(source: RuntimeCredentialSource) {
  if (source === 'database') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0B192C] text-[#D6B265] border border-[#0B192C] text-[10px] font-semibold uppercase tracking-wide whitespace-nowrap">
        <Database className="w-2.5 h-2.5" />
        DB Override
      </span>
    );
  }
  if (source === 'env') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold uppercase tracking-wide whitespace-nowrap">
        Env Fallback
      </span>
    );
  }
  if (source === 'placeholder') {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold uppercase tracking-wide whitespace-nowrap">
        Placeholder
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-semibold uppercase tracking-wide whitespace-nowrap">
      Missing
    </span>
  );
}

export const RuntimeCredentialsPanel: React.FC<RuntimeCredentialsPanelProps> = ({
  onSettingsSynced,
  onFeedback,
  onTestSupabase,
  testingStorage,
  onTestEmail,
  testingEmail,
}) => {
  const {
    vault,
    credentials,
    loading,
    busyKey,
    batchSaving,
    reloading,
    draftValues,
    dirtyKeys,
    categoryFilter,
    setCategoryFilter,
    setDraftValue,
    clearAllDrafts,
    saveOverride,
    saveAllDrafts,
    revertToEnv,
    reloadVault,
  } = useRuntimeCredentials({ onSettingsSynced, onFeedback });

  const [revealedDrafts, setRevealedDrafts] = useState<Record<string, boolean>>({});
  const [showAddCustom, setShowAddCustom] = useState(false);
  const [customForm, setCustomForm] = useState({
    key: '',
    label: '',
    category: 'Custom Integration' as EnvVarStatusItem['category'],
    description: '',
    value: '',
    isSecret: true,
  });
  const [revealCustomVal, setRevealCustomVal] = useState(false);

  const toggleReveal = (key: string) => {
    setRevealedDrafts((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleAddCustomCredential = async (e: React.FormEvent) => {
    e.preventDefault();
    const key = customForm.key.trim().toUpperCase();
    if (!key || !customForm.value.trim()) {
      onFeedback({ type: 'err', text: 'Enter both a variable key name and its value.' });
      return;
    }
    const ok = await saveOverride(key, customForm.value.trim(), {
      category: customForm.category,
      label: customForm.label.trim() || key,
      description: customForm.description.trim() || 'Database-stored runtime override.',
      isSecret: customForm.isSecret,
    });
    if (ok) {
      setCustomForm({
        key: '',
        label: '',
        category: 'Custom Integration',
        description: '',
        value: '',
        isSecret: true,
      });
      setRevealCustomVal(false);
      setShowAddCustom(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header & Summary Card */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded bg-[#0B192C] flex items-center justify-center shrink-0">
              <Lock className="w-4 h-4 text-[#D6B265]" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Database-Driven Runtime Credentials Vault
              </h3>
              <p className="text-[11px] text-slate-500 mt-0.5 leading-relaxed max-w-2xl">
                Overrides saved here are encrypted with AES-256-GCM at rest and injected into server runtime memory immediately—no restarts or redeployments needed. Resolution order:{' '}
                <strong className="text-[#0B192C]">Database Override</strong> →{' '}
                <strong className="text-[#0B192C]">Server Env Fallback</strong>. Stored values are write-only and never returned in plaintext.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onTestSupabase && (
              <button
                type="button"
                disabled={testingStorage}
                onClick={() => void onTestSupabase()}
                className="h-8 px-3 border border-slate-300 rounded text-[11px] font-semibold text-[#0B192C] hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
              >
                {testingStorage ? <Loader2 className="w-3 h-3 animate-spin" /> : <Database className="w-3 h-3 text-[#A8802B]" />}
                Test Supabase
              </button>
            )}
            {onTestEmail && (
              <button
                type="button"
                disabled={testingEmail}
                onClick={() => void onTestEmail()}
                className="h-8 px-3 border border-slate-300 rounded text-[11px] font-semibold text-[#0B192C] hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
              >
                {testingEmail ? <Loader2 className="w-3 h-3 animate-spin" /> : <ShieldCheck className="w-3 h-3 text-[#A8802B]" />}
                Test Email
              </button>
            )}
            <button
              type="button"
              disabled={reloading}
              onClick={() => void reloadVault()}
              className="h-8 px-3 border border-slate-300 rounded text-[11px] font-semibold text-[#0B192C] hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
            >
              {reloading ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
              Reload Vault
            </button>
            <button
              type="button"
              onClick={() => setShowAddCustom((v) => !v)}
              className="h-8 px-3 bg-[#0B192C] hover:bg-[#132844] text-white rounded text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3 h-3 text-[#D6B265]" />
              Add Credential
            </button>
          </div>
        </div>

        {/* Summary Counters */}
        {vault && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
            <div className="bg-slate-50 border border-slate-200 rounded p-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">DB Overrides Active</p>
              <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-0.5">
                {vault.summary.dbOverrides}
              </p>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded p-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Env Fallbacks Active</p>
              <p className="text-lg font-bold font-mono tabular-nums text-emerald-700 mt-0.5">
                {vault.summary.envFallbacks}
              </p>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded p-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Unconfigured Keys</p>
              <p className="text-lg font-bold font-mono tabular-nums text-amber-700 mt-0.5">
                {vault.summary.missing}
              </p>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded p-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Master Key Source</p>
              <p className="text-xs font-mono font-semibold text-[#0B192C] mt-1.5 truncate">
                {vault.summary.encryptionKeySource}
              </p>
              {vault.summary.lastBootstrappedAt && (
                <p className="text-[9px] text-slate-400 font-mono truncate mt-0.5">
                  Loaded {formatLagosDateTime(vault.summary.lastBootstrappedAt)}
                </p>
              )}
            </div>
          </div>
        )}

        {/* Add Custom Credential Form */}
        {showAddCustom && (
          <form
            onSubmit={(e) => void handleAddCustomCredential(e)}
            className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3"
          >
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold text-[#0B192C]">Add Custom Third-Party Credential Override</p>
              <button
                type="button"
                onClick={() => setShowAddCustom(false)}
                className="text-[11px] text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                Cancel
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] text-slate-600 font-medium mb-1">Key Name</label>
                <input
                  type="text"
                  required
                  value={customForm.key}
                  onChange={(e) => setCustomForm({ ...customForm, key: e.target.value.toUpperCase() })}
                  placeholder="STRIPE_SECRET_KEY"
                  className="w-full h-8 px-2.5 border border-slate-300 rounded font-mono text-xs bg-white text-[#0B192C]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-600 font-medium mb-1">Display Label</label>
                <input
                  type="text"
                  value={customForm.label}
                  onChange={(e) => setCustomForm({ ...customForm, label: e.target.value })}
                  placeholder="Stripe Secret Key"
                  className="w-full h-8 px-2.5 border border-slate-300 rounded text-xs bg-white text-[#0B192C]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-600 font-medium mb-1">Category</label>
                <select
                  value={customForm.category}
                  onChange={(e) =>
                    setCustomForm({
                      ...customForm,
                      category: e.target.value as EnvVarStatusItem['category'],
                    })
                  }
                  className="w-full h-8 px-2 border border-slate-300 rounded text-xs bg-white text-[#0B192C]"
                >
                  {EDITABLE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-slate-600 font-medium mb-1">Value (encrypted on save)</label>
                <div className="flex items-center gap-1.5">
                  <input
                    type={customForm.isSecret && !revealCustomVal ? 'password' : 'text'}
                    required
                    autoComplete="new-password"
                    value={customForm.value}
                    onChange={(e) => setCustomForm({ ...customForm, value: e.target.value })}
                    placeholder="Enter credential value"
                    className="w-full h-8 px-2.5 border border-slate-300 rounded font-mono text-xs bg-white text-[#0B192C]"
                  />
                  {customForm.isSecret && (
                    <button
                      type="button"
                      onClick={() => setRevealCustomVal((v) => !v)}
                      className="h-8 w-8 border border-slate-300 rounded bg-white text-slate-600 hover:bg-slate-100 inline-flex items-center justify-center shrink-0 cursor-pointer"
                      aria-label="Toggle visibility"
                    >
                      {revealCustomVal ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  )}
                </div>
              </div>
              <div>
                <label className="block text-[11px] text-slate-600 font-medium mb-1">Purpose / Notes</label>
                <input
                  type="text"
                  value={customForm.description}
                  onChange={(e) => setCustomForm({ ...customForm, description: e.target.value })}
                  placeholder="Optional description of where this key is used"
                  className="w-full h-8 px-2.5 border border-slate-300 rounded text-xs bg-white text-[#0B192C]"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <label className="inline-flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={customForm.isSecret}
                  onChange={(e) => setCustomForm({ ...customForm, isSecret: e.target.checked })}
                />
                Treat as sensitive secret (mask preview &amp; password input)
              </label>
              <button
                type="submit"
                disabled={busyKey !== null}
                className="h-8 px-3.5 bg-[#0B192C] hover:bg-[#132844] disabled:opacity-50 text-white rounded text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {busyKey ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3 text-[#D6B265]" />}
                Encrypt &amp; Save Override
              </button>
            </div>
          </form>
        )}

        {/* Batch Save Sticky Bar when multiple edits are staged */}
        {dirtyKeys.length > 0 && (
          <div className="bg-[#0B192C] text-white rounded-lg px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px]">
              <strong>{dirtyKeys.length}</strong> staged override(s):{' '}
              <span className="font-mono text-[#D6B265]">{dirtyKeys.join(', ')}</span>
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={clearAllDrafts}
                className="h-7 px-2.5 border border-slate-500 rounded text-[11px] text-slate-200 hover:bg-slate-800 cursor-pointer"
              >
                Discard
              </button>
              <button
                type="button"
                disabled={batchSaving}
                onClick={() => void saveAllDrafts()}
                className="h-7 px-3 bg-[#C59B43] hover:bg-[#A8802B] disabled:opacity-50 text-[#0B192C] rounded text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {batchSaving ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
                Apply All Atomically
              </button>
            </div>
          </div>
        )}

        {/* Category Filter Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`h-7 px-2.5 rounded text-[11px] font-semibold border cursor-pointer whitespace-nowrap transition-colors ${
                categoryFilter === cat
                  ? 'bg-[#0B192C] text-white border-[#0B192C]'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {cat === 'ALL' ? 'All Keys' : cat}
            </button>
          ))}
        </div>
      </div>

      {/* Credentials Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-slate-500 inline-flex w-full items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin text-[#A8802B]" />
            Loading encrypted runtime vault...
          </div>
        ) : credentials.length === 0 ? (
          <div className="p-8 text-center text-slate-500 text-xs">
            No credentials found in this category.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {credentials.map((cred) => {
              const draft = draftValues[cred.key] || '';
              const isBusy = busyKey === cred.key || batchSaving;
              const isRevealed = Boolean(revealedDrafts[cred.key]);
              return (
                <div key={cred.key} className="p-4 flex flex-col lg:flex-row lg:items-center gap-3">
                  {/* Left Info */}
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <KeyRound className="w-3.5 h-3.5 text-[#A8802B] shrink-0" />
                      <span className="font-mono font-bold text-[#0B192C] text-xs">
                        {cred.key}
                      </span>
                      {cred.required && <span className="text-rose-600 text-xs font-bold">*</span>}
                      {sourceBadge(cred.source)}
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[9px] font-semibold">
                        {cred.category}
                      </span>
                      {cred.isSecret && (
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[9px] font-semibold">
                          Secret
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-600">{cred.description}</p>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-slate-400 font-mono">
                      {cred.maskedPreview && (
                        <span>Active: {cred.maskedPreview}</span>
                      )}
                      {cred.keyFingerprint && (
                        <span>fp:{cred.keyFingerprint.slice(0, 8)}</span>
                      )}
                      {cred.fallbackKeyUsed && (
                        <span>via {cred.fallbackKeyUsed}</span>
                      )}
                      {cred.updatedAt && cred.updatedByName && (
                        <span className="font-sans">
                          Updated {formatLagosDateTime(cred.updatedAt)} by {cred.updatedByName}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Right Write-Only Override Controls */}
                  {cred.protected ? (
                    <div className="px-3 py-1.5 rounded bg-slate-100 border border-slate-200 text-[10px] text-slate-500 font-medium whitespace-nowrap">
                      Bootstrap key (env only)
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5 lg:w-[440px] shrink-0">
                      <div className="relative flex-1">
                        <input
                          type={cred.isSecret && !isRevealed ? 'password' : 'text'}
                          autoComplete="new-password"
                          value={draft}
                          onChange={(e) => setDraftValue(cred.key, e.target.value)}
                          placeholder={
                            cred.hasDbOverride
                              ? 'Enter new value to rotate DB override'
                              : cred.hasEnvFallback
                                ? 'Override env fallback value...'
                                : 'Enter value to store encrypted...'
                          }
                          className="w-full h-8 px-2.5 pr-8 border border-slate-300 rounded font-mono text-[11px] text-[#0B192C] bg-white focus:outline-none focus:border-[#0B192C]"
                        />
                        {cred.isSecret && (
                          <button
                            type="button"
                            onClick={() => toggleReveal(cred.key)}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                            aria-label={isRevealed ? 'Hide value' : 'Show value'}
                          >
                            {isRevealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={!draft.trim() || isBusy}
                        onClick={() => void saveOverride(cred.key)}
                        className="h-8 px-2.5 bg-[#0B192C] hover:bg-[#132844] disabled:opacity-40 text-white rounded text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        {busyKey === cred.key ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Save className="w-3 h-3 text-[#D6B265]" />
                        )}
                        Save
                      </button>
                      {cred.hasDbOverride && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void revertToEnv(cred.key)}
                          title={
                            cred.hasEnvFallback
                              ? 'Remove DB override and revert to server environment variable'
                              : 'Remove DB override'
                          }
                          className="h-8 px-2 border border-amber-300 text-amber-800 hover:bg-amber-50 disabled:opacity-40 rounded text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <RotateCcw className="w-3 h-3" />
                          Revert
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Protected Bootstrap Keys Note */}
      {vault && vault.protectedKeys.length > 0 && (
        <div className="bg-slate-50 border border-slate-200 rounded-lg px-4 py-2.5 text-[11px] text-slate-600 flex flex-wrap items-center gap-2">
          <Lock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          <span>Protected bootstrap keys (server environment only, cannot be overridden in DB):</span>
          <span className="font-mono text-[#0B192C] font-semibold">
            {vault.protectedKeys.join(', ')}
          </span>
        </div>
      )}
    </div>
  );
};
