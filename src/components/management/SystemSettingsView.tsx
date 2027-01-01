import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  Database,
  Edit2,
  ExternalLink,
  FileText,
  Globe,
  HardDrive,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  Mail,
  Plus,
  RefreshCw,
  Save,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../../lib/api';
import { formatLagosDateTime } from '../../lib/format';
import type {
  AllowedStorageMimeType,
  EnvVarStatusItem,
  ExternalSiteCategory,
  ExternalSiteIntegration,
  PaymentGatewaySetting,
  StaffUser,
  SystemSettingsConfig,
  SystemSettingsPayload,
  WebhookEventType,
} from '../../types/hotel';
import {
  CustomSettingsSectionPanel,
  EmailProfilesPanel,
  EnvVarRegistrarPanel,
  StorageProfilesPanel,
} from './SystemSettingsExtras';
import { RuntimeCredentialsPanel } from './RuntimeCredentialsPanel';
import { SupabaseAutoSetupPanel } from './SupabaseAutoSetupPanel';

interface SystemSettingsViewProps {
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

type SettingsTab = 'general' | 'external' | 'storage' | 'env' | 'email' | 'payments' | 'custom';

const EXTERNAL_CATEGORIES: ExternalSiteCategory[] = [
  'OTA / Booking Channel',
  'Corporate Portal',
  'Webhook Endpoint',
  'CRM & Analytics',
  'Custom Integration',
];

const DEFAULT_WEBHOOK_EVENTS: Array<{ key: string; label: string }> = [
  { key: 'reservation.created', label: 'Reservation Created' },
  { key: 'guest.checked_in', label: 'Guest Checked In' },
  { key: 'guest.checked_out', label: 'Guest Checked Out' },
  { key: 'payment.received', label: 'Payment Received' },
  { key: 'void.approved', label: 'Void Approved' },
];

const IMAGE_MIME_OPTIONS: Array<{ value: AllowedStorageMimeType; label: string }> = [
  { value: 'image/jpeg', label: 'JPEG (.jpg / .jpeg)' },
  { value: 'image/png', label: 'PNG (.png)' },
  { value: 'image/webp', label: 'WebP (.webp)' },
];

const TEXT_MIME_OPTIONS: Array<{ value: AllowedStorageMimeType; label: string }> = [
  { value: 'text/plain', label: 'Plain Text (.txt / .log)' },
  { value: 'text/csv', label: 'CSV (.csv)' },
  { value: 'text/markdown', label: 'Markdown (.md / .markdown)' },
  { value: 'application/json', label: 'JSON (.json)' },
];

const ALL_ALLOWED_MIME_TYPES: AllowedStorageMimeType[] = [
  ...IMAGE_MIME_OPTIONS.map((o) => o.value),
  ...TEXT_MIME_OPTIONS.map((o) => o.value),
];

export const SystemSettingsView: React.FC<SystemSettingsViewProps> = ({ user, onRefresh }) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>('general');
  const [payload, setPayload] = useState<SystemSettingsPayload | null>(null);
  const [draft, setDraft] = useState<SystemSettingsConfig | null>(null);
  const [corsText, setCorsText] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err' | 'info'; text: string } | null>(null);

  // External site add & inline edit
  const [newSite, setNewSite] = useState({
    name: '',
    category: 'OTA / Booking Channel' as ExternalSiteCategory,
    siteUrl: '',
    webhookUrl: '',
    events: ['reservation.created', 'guest.checked_in'] as WebhookEventType[],
    enabled: true,
    notes: '',
  });
  const [addingSite, setAddingSite] = useState(false);
  const [editingSiteId, setEditingSiteId] = useState<string | null>(null);
  const [siteEditDraft, setSiteEditDraft] = useState<Partial<ExternalSiteIntegration>>({});
  const [customEventInput, setCustomEventInput] = useState('');
  const [pingingId, setPingingId] = useState<string | null>(null);

  // Payment gateway add & inline edit
  const [editingGatewayId, setEditingGatewayId] = useState<string | null>(null);
  const [gatewayEditDraft, setGatewayEditDraft] = useState<Partial<PaymentGatewaySetting>>({});
  const [newGateway, setNewGateway] = useState({
    provider: '',
    mode: 'Test' as 'Test' | 'Live',
    settlementCurrency: 'NGN',
    envSecretName: '',
    notes: '',
  });

  // Diagnostics
  const [testingStorage, setTestingStorage] = useState(false);
  const [storageDiag, setStorageDiag] = useState<{
    ok: boolean;
    configured: boolean;
    latencyMs?: number;
    bucket: string;
    tableName: string;
    storageOk?: boolean;
    storageMessage?: string;
    tableOk?: boolean;
    tableMessage?: string;
    message?: string;
  } | null>(null);
  const [testingEmail, setTestingEmail] = useState(false);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.getSystemSettings();
      setPayload(data);
      setDraft(data.settings);
      setCorsText((data.settings.security.allowedCorsOrigins || []).join('\n'));
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load system settings.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const copyText = (key: string, value: string) => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    }
  };

  const applyServerPayload = (nextPayload: SystemSettingsPayload) => {
    setPayload(nextPayload);
    setDraft(nextPayload.settings);
    setCorsText((nextPayload.settings.security.allowedCorsOrigins || []).join('\n'));
  };

  const availableWebhookEvents = useMemo(() => {
    const custom = (payload?.settings.customWebhookEvents || []).map((ev) => ({
      key: ev,
      label: ev,
      isCustom: true,
    }));
    return [
      ...DEFAULT_WEBHOOK_EVENTS.map((e) => ({ ...e, isCustom: false })),
      ...custom,
    ];
  }, [payload]);

  const handleSaveSection = async (
    section: 'general' | 'storage' | 'email' | 'paymentGateways' | 'security'
  ) => {
    if (!draft) return;
    setSaving(true);
    setFeedback(null);
    try {
      let patch: Parameters<typeof api.updateSystemSettings>[0] = {};
      if (section === 'general') patch = { general: draft.general };
      if (section === 'storage') patch = { storage: draft.storage };
      if (section === 'email') patch = { email: draft.email };
      if (section === 'paymentGateways') {
        patch = {
          paymentGateways: draft.paymentGateways.map((g) => ({
            id: g.id,
            enabled: g.enabled,
            mode: g.mode,
            settlementCurrency: g.settlementCurrency,
          })),
        };
      }
      if (section === 'security') {
        const origins = corsText
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        patch = {
          security: {
            ...draft.security,
            allowedCorsOrigins: origins,
          },
        };
      }
      const next = await api.updateSystemSettings(patch);
      applyServerPayload(next);
      await onRefresh();
      setFeedback({ type: 'ok', text: 'Settings saved and recorded in the security audit trail.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to save settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleAddCustomWebhookEvent = async () => {
    const cleaned = customEventInput.trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '');
    if (cleaned.length < 2) {
      setFeedback({ type: 'err', text: 'Event name must be at least 2 characters (e.g. room.changed).' });
      return;
    }
    const nextList = Array.from(
      new Set([...(payload?.settings.customWebhookEvents || []), cleaned])
    );
    try {
      const next = await api.updateSystemSettings({ customWebhookEvents: nextList });
      applyServerPayload(next);
      setCustomEventInput('');
      setFeedback({ type: 'ok', text: `Added custom webhook event "${cleaned}".` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to add event.' });
    }
  };

  const handleRemoveCustomWebhookEvent = async (ev: string) => {
    const nextList = (payload?.settings.customWebhookEvents || []).filter((x) => x !== ev);
    try {
      const next = await api.updateSystemSettings({ customWebhookEvents: nextList });
      applyServerPayload(next);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to remove event.' });
    }
  };

  const handleAddExternalSite = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddingSite(true);
    setFeedback(null);
    try {
      const next = await api.addExternalSite(newSite);
      applyServerPayload(next);
      setNewSite({
        name: '',
        category: 'OTA / Booking Channel',
        siteUrl: '',
        webhookUrl: '',
        events: ['reservation.created', 'guest.checked_in'],
        enabled: true,
        notes: '',
      });
      setFeedback({ type: 'ok', text: `Added external integration "${next.site.name}".` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to add integration.',
      });
    } finally {
      setAddingSite(false);
    }
  };

  const handleSaveSiteEdit = async (id: string) => {
    setSaving(true);
    setFeedback(null);
    try {
      const next = await api.updateExternalSite(id, {
        name: siteEditDraft.name,
        category: siteEditDraft.category,
        siteUrl: siteEditDraft.siteUrl,
        webhookUrl: siteEditDraft.webhookUrl,
        events: siteEditDraft.events,
        enabled: siteEditDraft.enabled,
        notes: siteEditDraft.notes,
      });
      applyServerPayload(next);
      setEditingSiteId(null);
      setSiteEditDraft({});
      setFeedback({ type: 'ok', text: `Updated integration "${next.site.name}".` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to update integration.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleSite = async (site: ExternalSiteIntegration) => {
    setFeedback(null);
    try {
      const next = await api.updateExternalSite(site.id, { enabled: !site.enabled });
      applyServerPayload(next);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to update integration.',
      });
    }
  };

  const handleDeleteSite = async (site: ExternalSiteIntegration) => {
    setFeedback(null);
    try {
      const next = await api.deleteExternalSite(site.id);
      applyServerPayload(next);
      setFeedback({ type: 'info', text: `Removed integration "${site.name}".` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to remove integration.',
      });
    }
  };

  const handlePingWebhook = async (site: ExternalSiteIntegration) => {
    setPingingId(site.id);
    setFeedback(null);
    try {
      const res = await api.testExternalSiteWebhook(site.id);
      applyServerPayload(res);
      setFeedback({
        type: res.ok ? 'ok' : 'err',
        text: `${site.name}: ${res.message} (${res.latencyMs} ms)`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Webhook test failed.',
      });
    } finally {
      setPingingId(null);
    }
  };

  const handleAddGateway = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await api.addPaymentGateway({
        provider: newGateway.provider,
        mode: newGateway.mode,
        settlementCurrency: newGateway.settlementCurrency,
        envSecretName: newGateway.envSecretName.trim() || undefined,
        notes: newGateway.notes,
        enabled: true,
      });
      applyServerPayload(res);
      setNewGateway({ provider: '', mode: 'Test', settlementCurrency: 'NGN', envSecretName: '', notes: '' });
      setFeedback({ type: 'ok', text: `Added payment channel "${res.gateway.provider}".` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to add gateway.' });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveGatewayEdit = async (id: string) => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await api.updatePaymentGateway(id, gatewayEditDraft);
      applyServerPayload(res);
      setEditingGatewayId(null);
      setGatewayEditDraft({});
      setFeedback({ type: 'ok', text: `Updated payment channel "${res.gateway.provider}".` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to update gateway.' });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteGateway = async (gw: PaymentGatewaySetting) => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await api.deletePaymentGateway(gw.id);
      applyServerPayload(res);
      setFeedback({ type: 'info', text: `Removed payment channel "${gw.provider}".` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to remove gateway.' });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCustomEnv = async (item: EnvVarStatusItem) => {
    if (!item.id) return;
    try {
      const res = await api.deleteCustomEnvVar(item.id);
      applyServerPayload(res);
      setFeedback({ type: 'info', text: `Stopped tracking "${item.name}".` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to remove variable.' });
    }
  };

  const handleTestSupabase = async () => {
    setTestingStorage(true);
    setStorageDiag(null);
    try {
      const diag = await api.testSupabaseConnection();
      setStorageDiag(diag);
    } catch (err) {
      setStorageDiag({
        ok: false,
        configured: Boolean(payload?.supabaseStatus.configured),
        bucket: payload?.supabaseStatus.bucket || 'department-photos',
        tableName: payload?.supabaseStatus.tableName || 'department_photos',
        message: err instanceof Error ? err.message : 'Connection test failed.',
      });
    } finally {
      setTestingStorage(false);
    }
  };

  const handleTestEmail = async () => {
    setTestingEmail(true);
    setFeedback(null);
    try {
      const res = await api.testEmailDelivery();
      setFeedback({
        type: res.ok ? 'ok' : res.configured ? 'err' : 'info',
        text: res.message,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Email delivery test failed.',
      });
    } finally {
      setTestingEmail(false);
    }
  };

  const groupedEnv = useMemo(() => {
    const groups = new Map<string, EnvVarStatusItem[]>();
    for (const item of payload?.envChecklist || []) {
      const list = groups.get(item.category) || [];
      list.push(item);
      groups.set(item.category, list);
    }
    return Array.from(groups.entries());
  }, [payload]);

  if (user.role !== 'Super Administrator') {
    return (
      <div className="bg-white border border-rose-200 rounded-lg p-6 text-sm text-rose-900 flex items-start gap-3">
        <ShieldCheck className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
        <div>
          <p className="font-semibold">Restricted to Super Administrator</p>
          <p className="text-xs text-rose-700 mt-1">
            System settings, external site integrations, storage policies, and environment status are accessible only to Super Administrator accounts.
          </p>
        </div>
      </div>
    );
  }

  if (loading || !draft || !payload) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-12 flex items-center justify-center gap-3 text-sm text-slate-600">
        <Loader2 className="w-5 h-5 animate-spin text-[#A8802B]" />
        Loading Super Administrator system configuration...
      </div>
    );
  }

  const configuredEnvCount = payload.envChecklist.filter((i) => i.status === 'configured').length;
  const activeSitesCount = payload.settings.externalSites.filter((s) => s.enabled).length;
  const activeGatewaysCount = payload.settings.paymentGateways.filter((g) => g.enabled).length;
  const customSettingsCount = (payload.settings.customSettings || []).length;

  const updateGateway = (id: string, patch: Partial<PaymentGatewaySetting>) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            paymentGateways: prev.paymentGateways.map((g) => (g.id === id ? { ...g, ...patch } : g)),
          }
        : prev
    );
  };

  const toggleNewEvent = (ev: string) => {
    setNewSite((prev) => ({
      ...prev,
      events: prev.events.includes(ev) ? prev.events.filter((x) => x !== ev) : [...prev.events, ev],
    }));
  };

  const toggleEditEvent = (ev: string) => {
    const current = siteEditDraft.events || [];
    setSiteEditDraft({
      ...siteEditDraft,
      events: current.includes(ev) ? current.filter((x) => x !== ev) : [...current, ev],
    });
  };

  const toggleMimeType = (mime: AllowedStorageMimeType) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const exists = prev.storage.allowedMimeTypes.includes(mime);
      if (exists && prev.storage.allowedMimeTypes.length === 1) return prev;
      return {
        ...prev,
        storage: {
          ...prev.storage,
          allowedMimeTypes: exists
            ? prev.storage.allowedMimeTypes.filter((m) => m !== mime)
            : [...prev.storage.allowedMimeTypes, mime],
        },
      };
    });
  };

  const enableAllMimeTypes = () => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            storage: {
              ...prev.storage,
              allowedMimeTypes: [...ALL_ALLOWED_MIME_TYPES],
            },
          }
        : prev
    );
  };

  const envStatusBadge = (status: EnvVarStatusItem['status']) => {
    if (status === 'configured') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-emerald-200 bg-emerald-50 text-emerald-800 text-[11px] font-semibold whitespace-nowrap">
          <CheckCircle2 className="w-3 h-3" />
          Configured
        </span>
      );
    }
    if (status === 'placeholder') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-amber-200 bg-amber-50 text-amber-800 text-[11px] font-semibold whitespace-nowrap">
          <AlertCircle className="w-3 h-3" />
          Placeholder
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 bg-slate-100 text-slate-600 text-[11px] font-semibold whitespace-nowrap">
        Missing
      </span>
    );
  };

  const tabs: Array<{ id: SettingsTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'general', label: 'General & Property', icon: Settings },
    { id: 'external', label: 'External Sites & Webhooks', icon: Globe },
    { id: 'storage', label: 'Storage Settings', icon: HardDrive },
    { id: 'env', label: 'API Keys & Env Vars', icon: KeyRound },
    { id: 'email', label: 'Email & Notifications', icon: Mail },
    { id: 'payments', label: 'Payments & Security', icon: CreditCard },
    { id: 'custom', label: `Custom Settings (${customSettingsCount})`, icon: SlidersHorizontal },
  ];

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-[#0B192C] text-white rounded-lg p-5 flex flex-wrap items-center justify-between gap-4 border border-[#1E3350]">
        <div>
          <div className="flex items-center gap-2 text-[#D6B265] text-xs font-semibold uppercase tracking-wider mb-1">
            <ShieldCheck className="w-4 h-4" />
            Super Administrator Console · Global Configuration
          </div>
          <h2 style={{ fontFamily: 'var(--font-display)' }} className="text-2xl font-semibold">
            System Settings &amp; External Integrations
          </h2>
          <p className="text-xs text-slate-300 mt-1">
            Last updated {formatLagosDateTime(payload.settings.updatedAt)} by {payload.settings.updatedByName}. Add, edit, or extend any setting across every section below.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadSettings()}
          className="h-9 px-3.5 rounded bg-white/10 hover:bg-white/20 border border-white/20 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Reload Status
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-[11px] font-medium text-slate-500">Environment Variables</p>
          <p className="text-2xl font-mono tabular-nums font-bold text-[#0B192C] mt-1">
            {configuredEnvCount}/{payload.envChecklist.length}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">Active on server runtime</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-[11px] font-medium text-slate-500">Cloud Storage</p>
          <p className="text-lg font-semibold text-[#0B192C] mt-1">
            {payload.supabaseStatus.configured ? 'Supabase Ready' : 'Local Only'}
          </p>
          <p className="text-[11px] font-mono text-slate-500 mt-0.5 truncate">
            {payload.supabaseStatus.bucket}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-[11px] font-medium text-slate-500">External Sites &amp; Webhooks</p>
          <p className="text-2xl font-mono tabular-nums font-bold text-[#0B192C] mt-1">
            {activeSitesCount}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {payload.settings.externalSites.length} registered
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-[11px] font-medium text-slate-500">Payment Channels</p>
          <p className="text-2xl font-mono tabular-nums font-bold text-[#0B192C] mt-1">
            {activeGatewaysCount}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {payload.settings.paymentGateways.length} total gateways
          </p>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setActiveTab(tab.id);
                setFeedback(null);
              }}
              className={`h-9 px-3.5 rounded text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap border ${
                active
                  ? 'bg-[#0B192C] text-white border-[#0B192C]'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <Icon className={`w-3.5 h-3.5 ${active ? 'text-[#D6B265]' : 'text-slate-500'}`} />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Status Banner */}
      {feedback && (
        <div
          role="alert"
          className={`px-4 py-3 rounded border text-xs flex items-start gap-2.5 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : feedback.type === 'err'
                ? 'bg-rose-50 border-rose-200 text-rose-900'
                : 'bg-sky-50 border-sky-200 text-sky-900'
          }`}
        >
          {feedback.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* TAB 1: General & Property */}
      {activeTab === 'general' && (
        <div className="space-y-5 text-xs">
          <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">General Application &amp; Property Defaults</h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Core identity, domain, checkout automation hour, and public booking portal availability.
                </p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveSection('general')}
                className="h-9 px-4 bg-[#0B192C] hover:bg-[#132844] disabled:opacity-50 text-white rounded font-semibold inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
              >
                {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5 text-[#D6B265]" />}
                Save General Settings
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-slate-600 font-medium mb-1">Application Name</label>
                <input
                  type="text"
                  value={draft.general.appName}
                  onChange={(e) => setDraft({ ...draft, general: { ...draft.general, appName: e.target.value } })}
                  className="w-full h-9 px-3 border border-slate-300 rounded text-[#0B192C]"
                />
              </div>
              <div>
                <label className="block text-slate-600 font-medium mb-1">Primary Site Domain / URL</label>
                <input
                  type="url"
                  value={draft.general.primaryDomain}
                  onChange={(e) => setDraft({ ...draft, general: { ...draft.general, primaryDomain: e.target.value } })}
                  placeholder="https://gladmannhotel.ng"
                  className="w-full h-9 px-3 border border-slate-300 rounded font-mono text-[#0B192C]"
                />
              </div>
              <div>
                <label className="block text-slate-600 font-medium mb-1">Support Email</label>
                <input
                  type="email"
                  value={draft.general.supportEmail}
                  onChange={(e) => setDraft({ ...draft, general: { ...draft.general, supportEmail: e.target.value } })}
                  className="w-full h-9 px-3 border border-slate-300 rounded text-[#0B192C]"
                />
              </div>
              <div>
                <label className="block text-slate-600 font-medium mb-1">Support Phone</label>
                <input
                  type="text"
                  value={draft.general.supportPhone}
                  onChange={(e) => setDraft({ ...draft, general: { ...draft.general, supportPhone: e.target.value } })}
                  className="w-full h-9 px-3 border border-slate-300 rounded text-[#0B192C]"
                />
              </div>
              <div>
                <label className="block text-slate-600 font-medium mb-1">Default Timezone</label>
                <input
                  type="text"
                  value={draft.general.timezone}
                  onChange={(e) => setDraft({ ...draft, general: { ...draft.general, timezone: e.target.value } })}
                  className="w-full h-9 px-3 border border-slate-300 rounded font-mono text-[#0B192C]"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-600 font-medium mb-1">Currency</label>
                  <input
                    type="text"
                    maxLength={8}
                    value={draft.general.currency}
                    onChange={(e) => setDraft({ ...draft, general: { ...draft.general, currency: e.target.value.toUpperCase() } })}
                    className="w-full h-9 px-3 border border-slate-300 rounded font-mono text-[#0B192C]"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 font-medium mb-1">Checkout Time (WAT)</label>
                  <input
                    type="time"
                    value={draft.general.standardCheckOutTimeWat}
                    onChange={(e) => setDraft({ ...draft, general: { ...draft.general, standardCheckOutTimeWat: e.target.value } })}
                    className="w-full h-9 px-3 border border-slate-300 rounded font-mono text-[#0B192C]"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
              <label className="flex items-start gap-2.5 p-3.5 rounded border border-slate-200 bg-slate-50 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.general.publicBookingEnabled}
                  onChange={(e) =>
                    setDraft({ ...draft, general: { ...draft.general, publicBookingEnabled: e.target.checked } })
                  }
                  className="mt-0.5"
                />
                <div>
                  <span className="font-semibold text-[#0B192C] block">Public Guest Booking Portal Enabled</span>
                  <span className="text-[11px] text-slate-500">
                    Allow external guests to browse room availability and submit online reservations.
                  </span>
                </div>
              </label>

              <label className="flex items-start gap-2.5 p-3.5 rounded border border-slate-200 bg-slate-50 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.general.maintenanceMode}
                  onChange={(e) =>
                    setDraft({ ...draft, general: { ...draft.general, maintenanceMode: e.target.checked } })
                  }
                  className="mt-0.5"
                />
                <div>
                  <span className="font-semibold text-[#0B192C] block">Maintenance Notice Banner</span>
                  <span className="text-[11px] text-slate-500">
                    Flag planned maintenance window for staff awareness without locking out Super Admin.
                  </span>
                </div>
              </label>
            </div>

            {draft.general.maintenanceMode && (
              <div>
                <label className="block text-slate-600 font-medium mb-1">Maintenance Notice Message</label>
                <input
                  type="text"
                  maxLength={240}
                  value={draft.general.maintenanceMessage}
                  onChange={(e) =>
                    setDraft({ ...draft, general: { ...draft.general, maintenanceMessage: e.target.value } })
                  }
                  placeholder="e.g. Scheduled upgrade window Sunday 02:00–03:00 WAT."
                  className="w-full h-9 px-3 border border-amber-300 bg-amber-50 rounded text-[#0B192C]"
                />
              </div>
            )}
          </div>

          <CustomSettingsSectionPanel
            payload={payload}
            onPayload={applyServerPayload}
            onFeedback={setFeedback}
            fixedSection="general"
            title="Additional General Settings"
          />
        </div>
      )}

      {/* TAB 2: External Sites & Webhooks */}
      {activeTab === 'external' && (
        <div className="space-y-5 text-xs">
          {/* Callback Origin & Custom Webhook Events */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
            <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-semibold text-[#0B192C]">Base Callback Origin for External Partners</p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Register this origin for webhook callbacks or return URLs on third-party portals.
                </p>
                <p className="font-mono text-xs text-[#0B192C] bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5 mt-2 inline-block">
                  {payload.inboundCallbackBaseUrl}
                </p>
              </div>
              <button
                type="button"
                onClick={() => copyText('callback_base', payload.inboundCallbackBaseUrl)}
                className="h-9 px-3 border border-slate-300 rounded font-semibold text-[#0B192C] hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Copy className="w-3.5 h-3.5" />
                {copiedKey === 'callback_base' ? 'Copied' : 'Copy Origin'}
              </button>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-2.5">
              <p className="font-semibold text-[#0B192C]">Custom Webhook Event Types</p>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={customEventInput}
                  onChange={(e) => setCustomEventInput(e.target.value)}
                  placeholder="e.g. room.changed or laundry.ready"
                  className="flex-1 h-9 px-3 border border-slate-300 rounded font-mono text-[#0B192C]"
                />
                <button
                  type="button"
                  onClick={() => void handleAddCustomWebhookEvent()}
                  className="h-9 px-3.5 bg-[#0B192C] text-white rounded font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5 text-[#D6B265]" />
                  Add Event
                </button>
              </div>
              {(payload.settings.customWebhookEvents || []).length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {payload.settings.customWebhookEvents.map((ev) => (
                    <span
                      key={ev}
                      className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded border border-slate-200 bg-slate-50 font-mono text-[10px] text-[#0B192C]"
                    >
                      {ev}
                      <button
                        type="button"
                        onClick={() => void handleRemoveCustomWebhookEvent(ev)}
                        aria-label={`Remove event ${ev}`}
                        className="text-slate-400 hover:text-rose-600 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
            {/* Existing Integrations List (with Inline Edit!) */}
            <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Connected External Sites &amp; Webhooks ({payload.settings.externalSites.length})
              </h3>
              {payload.settings.externalSites.length === 0 ? (
                <div className="p-8 text-center border border-dashed border-slate-200 rounded text-slate-500">
                  No external sites or webhook destinations registered yet. Add one using the form on the right.
                </div>
              ) : (
                <div className="space-y-3">
                  {payload.settings.externalSites.map((site) => {
                    const isEditing = editingSiteId === site.id;
                    return (
                      <div key={site.id} className="border border-slate-200 rounded-lg p-4 space-y-2.5">
                        {isEditing ? (
                          <div className="space-y-2.5">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                              <input
                                type="text"
                                value={siteEditDraft.name ?? site.name}
                                onChange={(e) => setSiteEditDraft({ ...siteEditDraft, name: e.target.value })}
                                className="h-9 px-3 border border-slate-300 rounded"
                                placeholder="Integration Name"
                              />
                              <select
                                value={siteEditDraft.category ?? site.category}
                                onChange={(e) =>
                                  setSiteEditDraft({
                                    ...siteEditDraft,
                                    category: e.target.value as ExternalSiteCategory,
                                  })
                                }
                                className="h-9 px-2.5 border border-slate-300 rounded bg-white"
                              >
                                {EXTERNAL_CATEGORIES.map((c) => (
                                  <option key={c} value={c}>
                                    {c}
                                  </option>
                                ))}
                              </select>
                              <input
                                type="url"
                                value={siteEditDraft.siteUrl ?? site.siteUrl}
                                onChange={(e) => setSiteEditDraft({ ...siteEditDraft, siteUrl: e.target.value })}
                                placeholder="External Site URL"
                                className="h-9 px-3 border border-slate-300 rounded font-mono"
                              />
                              <input
                                type="url"
                                value={siteEditDraft.webhookUrl ?? site.webhookUrl}
                                onChange={(e) => setSiteEditDraft({ ...siteEditDraft, webhookUrl: e.target.value })}
                                placeholder="https://hooks.partner.com/..."
                                className="h-9 px-3 border border-slate-300 rounded font-mono"
                              />
                            </div>
                            <div className="flex flex-wrap gap-3">
                              {availableWebhookEvents.map((ev) => (
                                <label key={ev.key} className="flex items-center gap-1.5 text-[11px] cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={(siteEditDraft.events || []).includes(ev.key)}
                                    onChange={() => toggleEditEvent(ev.key)}
                                  />
                                  {ev.label}
                                </label>
                              ))}
                            </div>
                            <input
                              type="text"
                              value={siteEditDraft.notes ?? site.notes}
                              onChange={(e) => setSiteEditDraft({ ...siteEditDraft, notes: e.target.value })}
                              placeholder="Notes"
                              className="w-full h-9 px-3 border border-slate-300 rounded"
                            />
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingSiteId(null);
                                  setSiteEditDraft({});
                                }}
                                className="h-8 px-3 border border-slate-300 rounded font-semibold cursor-pointer"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => void handleSaveSiteEdit(site.id)}
                                className="h-8 px-3 bg-[#0B192C] text-white rounded font-semibold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Check className="w-3.5 h-3.5 text-[#D6B265]" />
                                Save Changes
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <p className="font-semibold text-[#0B192C] text-sm">{site.name}</p>
                                  <span className="px-2 py-0.5 rounded border border-slate-200 bg-slate-50 text-[10px] font-semibold text-slate-600">
                                    {site.category}
                                  </span>
                                  <span
                                    className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${
                                      site.enabled
                                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                        : 'border-slate-200 bg-slate-100 text-slate-500'
                                    }`}
                                  >
                                    {site.enabled ? 'Active' : 'Paused'}
                                  </span>
                                </div>
                                {site.siteUrl && (
                                  <a
                                    href={site.siteUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-[11px] font-mono text-[#A8802B] hover:underline inline-flex items-center gap-1 mt-1"
                                  >
                                    {site.siteUrl}
                                    <ExternalLink className="w-3 h-3" />
                                  </a>
                                )}
                                {site.webhookUrl && (
                                  <p className="text-[11px] font-mono text-slate-600 break-all mt-0.5">
                                    Webhook: {site.webhookUrl}
                                  </p>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                {site.webhookUrl && (
                                  <button
                                    type="button"
                                    disabled={pingingId === site.id}
                                    onClick={() => void handlePingWebhook(site)}
                                    className="h-8 px-2.5 border border-slate-300 rounded text-[11px] font-semibold text-[#0B192C] hover:bg-slate-50 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-50"
                                  >
                                    {pingingId === site.id ? (
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                    ) : (
                                      <Activity className="w-3 h-3 text-[#A8802B]" />
                                    )}
                                    Test Ping
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingSiteId(site.id);
                                    setSiteEditDraft({
                                      name: site.name,
                                      category: site.category,
                                      siteUrl: site.siteUrl,
                                      webhookUrl: site.webhookUrl,
                                      events: [...site.events],
                                      enabled: site.enabled,
                                      notes: site.notes,
                                    });
                                  }}
                                  className="h-8 px-2.5 border border-slate-300 rounded text-[11px] font-semibold text-[#0B192C] hover:bg-slate-50 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                                >
                                  <Edit2 className="w-3 h-3" />
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleToggleSite(site)}
                                  className="h-8 px-2.5 border border-slate-300 rounded text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                                >
                                  {site.enabled ? 'Pause' : 'Enable'}
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Remove ${site.name}`}
                                  onClick={() => void handleDeleteSite(site)}
                                  className="h-8 px-2 border border-rose-200 rounded text-rose-700 hover:bg-rose-50 cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                            {site.events.length > 0 && (
                              <div className="flex flex-wrap gap-1.5">
                                {site.events.map((ev) => (
                                  <span
                                    key={ev}
                                    className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-mono text-[10px]"
                                  >
                                    {ev}
                                  </span>
                                ))}
                              </div>
                            )}
                            {site.notes && <p className="text-[11px] text-slate-500">{site.notes}</p>}
                            {site.lastPingAt && (
                              <p
                                className={`text-[10px] font-mono ${
                                  site.lastPingStatus === 'ok' ? 'text-emerald-700' : 'text-rose-700'
                                }`}
                              >
                                Last ping ({formatLagosDateTime(site.lastPingAt)}): {site.lastPingMessage} ({site.lastPingLatencyMs} ms)
                              </p>
                            )}
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Add External Site Form */}
            <form
              onSubmit={handleAddExternalSite}
              className="xl:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-3"
            >
              <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
                <Plus className="w-4 h-4 text-[#A8802B]" />
                <h3 className="text-sm font-semibold text-[#0B192C]">Add External Site / Webhook</h3>
              </div>
              <div>
                <label className="block text-slate-600 font-medium mb-1">Integration Name *</label>
                <input
                  type="text"
                  required
                  value={newSite.name}
                  onChange={(e) => setNewSite({ ...newSite, name: e.target.value })}
                  placeholder="e.g. Booking.com Channel Manager"
                  className="w-full h-9 px-3 border border-slate-300 rounded text-[#0B192C]"
                />
              </div>
              <div>
                <label className="block text-slate-600 font-medium mb-1">Category</label>
                <select
                  value={newSite.category}
                  onChange={(e) =>
                    setNewSite({ ...newSite, category: e.target.value as ExternalSiteCategory })
                  }
                  className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white text-[#0B192C]"
                >
                  {EXTERNAL_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-600 font-medium mb-1">External Site URL</label>
                <input
                  type="url"
                  value={newSite.siteUrl}
                  onChange={(e) => setNewSite({ ...newSite, siteUrl: e.target.value })}
                  placeholder="https://admin.booking.com"
                  className="w-full h-9 px-3 border border-slate-300 rounded font-mono text-[#0B192C]"
                />
              </div>
              <div>
                <label className="block text-slate-600 font-medium mb-1">Outbound Webhook URL (HTTPS only)</label>
                <input
                  type="url"
                  value={newSite.webhookUrl}
                  onChange={(e) => setNewSite({ ...newSite, webhookUrl: e.target.value })}
                  placeholder="https://hooks.partner.com/gladmann"
                  className="w-full h-9 px-3 border border-slate-300 rounded font-mono text-[#0B192C]"
                />
              </div>
              <div>
                <span className="block text-slate-600 font-medium mb-1.5">Subscribed Events</span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {availableWebhookEvents.map((ev) => (
                    <label key={ev.key} className="flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newSite.events.includes(ev.key)}
                        onChange={() => toggleNewEvent(ev.key)}
                      />
                      {ev.label}
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-slate-600 font-medium mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={newSite.notes}
                  onChange={(e) => setNewSite({ ...newSite, notes: e.target.value })}
                  placeholder="Account manager, sync cadence, or setup notes..."
                  className="w-full p-2.5 border border-slate-300 rounded text-[#0B192C]"
                />
              </div>
              <button
                type="submit"
                disabled={addingSite}
                className="w-full h-9 bg-[#0B192C] hover:bg-[#132844] disabled:opacity-50 text-white rounded font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                {addingSite ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5 text-[#D6B265]" />}
                Register Integration
              </button>
            </form>
          </div>

          <CustomSettingsSectionPanel
            payload={payload}
            onPayload={applyServerPayload}
            onFeedback={setFeedback}
            fixedSection="external"
            title="Additional Integration Settings"
          />
        </div>
      )}

      {/* TAB 3: Storage Settings */}
      {activeTab === 'storage' && (
        <div className="space-y-5 text-xs">
          {/* Live Supabase Diagnostics */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <Database className="w-5 h-5 text-[#A8802B] shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-sm font-semibold text-[#0B192C]">Supabase Storage Runtime Binding</h3>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Server uploads route through the initialized Supabase client reading Render environment variables.
                  </p>
                  <div className="flex flex-wrap gap-4 mt-2 text-[11px] font-mono text-slate-700">
                    <span>
                      Status:{' '}
                      <strong className={payload.supabaseStatus.configured ? 'text-emerald-700' : 'text-amber-700'}>
                        {payload.supabaseStatus.configured ? 'Configured' : 'Not Configured'}
                      </strong>
                    </span>
                    <span>
                      Bucket: <strong>{payload.supabaseStatus.bucket}</strong>
                    </span>
                    <span>
                      Table: <strong>{payload.supabaseStatus.tableName}</strong>
                    </span>
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={testingStorage}
                onClick={() => void handleTestSupabase()}
                className="h-9 px-3.5 bg-[#0B192C] hover:bg-[#132844] disabled:opacity-50 text-white rounded font-semibold inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
              >
                {testingStorage ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Activity className="w-3.5 h-3.5 text-[#D6B265]" />}
                Test Storage Connection
              </button>
            </div>

            {storageDiag && (
              <div
                className={`p-3.5 rounded border space-y-1 text-[11px] font-mono ${
                  storageDiag.ok
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}
              >
                <p className="font-sans font-semibold">
                  {storageDiag.ok
                    ? `Connection verified (${storageDiag.latencyMs} ms)`
                    : storageDiag.message || 'One or more storage checks returned an issue.'}
                </p>
                {storageDiag.storageMessage && (
                  <p>
                    Storage Bucket ({storageDiag.bucket}): {storageDiag.storageOk ? 'OK' : 'WARN'} — {storageDiag.storageMessage}
                  </p>
                )}
                {storageDiag.tableMessage && (
                  <p>
                    Metadata Table ({storageDiag.tableName}): {storageDiag.tableOk ? 'OK' : 'WARN'} — {storageDiag.tableMessage}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Storage Policy Controls */}
          <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">Upload Policies &amp; Media Controls</h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Configure storage routing, size limits, allowed image and text formats, and signed URL access policy.
                </p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveSection('storage')}
                className="h-9 px-4 bg-[#0B192C] hover:bg-[#132844] disabled:opacity-50 text-white rounded font-semibold inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
              >
                {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5 text-[#D6B265]" />}
                Save Storage Settings
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-slate-600 font-medium mb-1">Active Storage Provider</label>
                <select
                  value={draft.storage.provider}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      storage: {
                        ...draft.storage,
                        provider: e.target.value as SystemSettingsConfig['storage']['provider'],
                      },
                    })
                  }
                  className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white text-[#0B192C]"
                >
                  <option value="Hybrid">Hybrid (Local + Supabase)</option>
                  <option value="Supabase Storage">Supabase Storage</option>
                  <option value="Local Encrypted Store">Local Encrypted Store</option>
                </select>
              </div>
              <div>
                <label className="block text-slate-600 font-medium mb-1">Max Upload Size (MB)</label>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={draft.storage.maxUploadSizeMb}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      storage: { ...draft.storage, maxUploadSizeMb: Number(e.target.value) },
                    })
                  }
                  className="w-full h-9 px-3 border border-slate-300 rounded font-mono tabular-nums text-[#0B192C]"
                />
              </div>
              <div>
                <label className="block text-slate-600 font-medium mb-1">Max Image Dimension (px)</label>
                <input
                  type="number"
                  min={400}
                  max={4096}
                  value={draft.storage.maxImageDimensionPx}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      storage: { ...draft.storage, maxImageDimensionPx: Number(e.target.value) },
                    })
                  }
                  className="w-full h-9 px-3 border border-slate-300 rounded font-mono tabular-nums text-[#0B192C]"
                />
              </div>
            </div>

            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-slate-600 font-medium">Allowed Upload File Formats</span>
                <button
                  type="button"
                  onClick={enableAllMimeTypes}
                  disabled={ALL_ALLOWED_MIME_TYPES.every((m) => draft.storage.allowedMimeTypes.includes(m))}
                  className="px-2.5 py-1 rounded border border-[#C59B43]/50 bg-[#FDFBF7] hover:bg-[#F7F1E2] disabled:opacity-40 text-[11px] font-semibold text-[#0B192C] cursor-pointer whitespace-nowrap"
                >
                  Enable All (Images + Text)
                </button>
              </div>

              <div>
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#0B192C] mb-2">
                  <ImageIcon className="w-3.5 h-3.5 text-[#A8802B]" />
                  Allowed Image Formats
                </span>
                <div className="flex flex-wrap gap-2.5">
                  {IMAGE_MIME_OPTIONS.map((opt) => (
                    <label
                      key={opt.value}
                      className="inline-flex items-center gap-2 px-3 py-2 rounded border border-slate-200 bg-slate-50 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={draft.storage.allowedMimeTypes.includes(opt.value)}
                        onChange={() => toggleMimeType(opt.value)}
                      />
                      <span className="font-medium text-[#0B192C]">{opt.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#0B192C] mb-2">
                  <FileText className="w-3.5 h-3.5 text-[#A8802B]" />
                  Allowed Text Formats
                </span>
                <div className="flex flex-wrap gap-2.5">
                  {TEXT_MIME_OPTIONS.map((opt) => (
                    <label
                      key={opt.value}
                      className="inline-flex items-center gap-2 px-3 py-2 rounded border border-slate-200 bg-slate-50 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={draft.storage.allowedMimeTypes.includes(opt.value)}
                        onChange={() => toggleMimeType(opt.value)}
                      />
                      <span className="font-medium text-[#0B192C]">{opt.label}</span>
                    </label>
                  ))}
                </div>
                <p className="text-[11px] text-slate-500 mt-2">
                  Active formats are enforced live on server uploads. Executable, HTML, SVG, and JavaScript files are always blocked.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
              <label className="flex items-start gap-2.5 p-3.5 rounded border border-slate-200 bg-slate-50 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.storage.useSignedUrls}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      storage: { ...draft.storage, useSignedUrls: e.target.checked },
                    })
                  }
                  className="mt-0.5"
                />
                <div>
                  <span className="font-semibold text-[#0B192C] block">Use Signed URLs (Private Bucket Mode)</span>
                  <span className="text-[11px] text-slate-500">
                    Issue expiring signed access URLs instead of permanent public object URLs.
                  </span>
                </div>
              </label>

              <div>
                <label className="block text-slate-600 font-medium mb-1">Signed URL Expiry (Seconds)</label>
                <input
                  type="number"
                  min={60}
                  max={86400}
                  disabled={!draft.storage.useSignedUrls}
                  value={draft.storage.signedUrlExpirySeconds}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      storage: { ...draft.storage, signedUrlExpirySeconds: Number(e.target.value) },
                    })
                  }
                  className="w-full h-9 px-3 border border-slate-300 rounded font-mono tabular-nums text-[#0B192C] disabled:bg-slate-100"
                />
              </div>
            </div>
          </div>

          <SupabaseAutoSetupPanel
            payload={payload}
            draftStorage={draft.storage}
            onPayload={applyServerPayload}
            onFeedback={setFeedback}
            onOpenVault={() => setActiveTab('env')}
          />

          {/* Supabase Bucket & Metadata Table Setup Guide */}
          {(() => {
            const safeBucket = String(payload.supabaseStatus.bucket || 'gladmann_storage')
              .replace(/[^a-zA-Z0-9_-]/g, '');
            const safeTable = String(payload.supabaseStatus.tableName || 'photos')
              .replace(/[^a-zA-Z0-9_]/g, '');
            const activeMimes =
              draft.storage.allowedMimeTypes.length > 0
                ? draft.storage.allowedMimeTypes
                : ALL_ALLOWED_MIME_TYPES;
            const mimeListCsv = activeMimes.join(', ');
            const mimeSqlArray = activeMimes.map((m) => `'${m}'`).join(', ');
            const maxBytes = Math.max(1, Number(draft.storage.maxUploadSizeMb) || 5) * 1024 * 1024;
            const setupSql = `-- 1. Ensure storage bucket supports both image and text files
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  '${safeBucket}',
  '${safeBucket}',
  ${draft.storage.useSignedUrls ? 'false' : 'true'},
  ${maxBytes},
  array[${mimeSqlArray}]::text[]
)
on conflict (id) do update set
  name = excluded.name,
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- 2. Create metadata table used by Gladmann HMS uploads
create extension if not exists pgcrypto;

create table if not exists public.${safeTable} (
  id uuid primary key default gen_random_uuid(),
  file_url text not null,
  storage_path text not null unique,
  branch_id text not null,
  caption text not null default '',
  file_name text not null,
  mime_type text not null,
  file_size_bytes integer not null,
  department text,
  uploaded_by_staff_id text,
  uploaded_by_name text,
  created_at timestamptz not null default now()
);

-- Upgrade legacy tables safely (replace image-only checks if present)
alter table public.${safeTable}
  add column if not exists department text,
  add column if not exists uploaded_by_staff_id text,
  add column if not exists uploaded_by_name text;

alter table public.${safeTable}
  drop constraint if exists ${safeTable}_mime_type_check,
  drop constraint if exists ${safeTable}_file_size_bytes_check;

alter table public.${safeTable}
  add constraint ${safeTable}_mime_type_check
    check (mime_type in (${draft.storage.allowedMimeTypes.map((m) => `'${m}'`).join(', ')})),
  add constraint ${safeTable}_file_size_bytes_check
    check (file_size_bytes > 0 and file_size_bytes <= ${Math.max(1, Number(draft.storage.maxUploadSizeMb) || 5) * 1024 * 1024});

create index if not exists idx_${safeTable}_branch_created
  on public.${safeTable} (branch_id, created_at desc);

-- 3. Schema & table grants for SUPABASE_URL + SUPABASE_ANON_KEY runtime
grant usage on schema public to anon, authenticated;
grant select, insert, delete on table public.${safeTable} to anon, authenticated;

alter table public.${safeTable} enable row level security;

drop policy if exists "Authenticated users can read ${safeTable}" on public.${safeTable};
drop policy if exists "Authenticated users can insert ${safeTable}" on public.${safeTable};
drop policy if exists "hms_${safeTable}_select" on public.${safeTable};
create policy "hms_${safeTable}_select"
  on public.${safeTable} for select
  to anon, authenticated
  using (true);

drop policy if exists "hms_${safeTable}_insert" on public.${safeTable};
create policy "hms_${safeTable}_insert"
  on public.${safeTable} for insert
  to anon, authenticated
  with check (
    mime_type in (${draft.storage.allowedMimeTypes.map((m) => `'${m}'`).join(', ')})
    and file_size_bytes > 0
    and file_size_bytes <= ${Math.max(1, Number(draft.storage.maxUploadSizeMb) || 5) * 1024 * 1024}
  );

drop policy if exists "hms_${safeTable}_delete" on public.${safeTable};
create policy "hms_${safeTable}_delete"
  on public.${safeTable} for delete
  to anon, authenticated
  using (true);

-- 4. Storage object policies scoped to bucket "${safeBucket}"
drop policy if exists "Authenticated users can upload department photos" on storage.objects;
drop policy if exists "Public read access for department photos" on storage.objects;
drop policy if exists "hms_${safeBucket}_read" on storage.objects;
create policy "hms_${safeBucket}_read"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = '${safeBucket}');

drop policy if exists "hms_${safeBucket}_insert" on storage.objects;
create policy "hms_${safeBucket}_insert"
  on storage.objects for insert
  to anon, authenticated
  with check (bucket_id = '${safeBucket}');

drop policy if exists "hms_${safeBucket}_update" on storage.objects;
create policy "hms_${safeBucket}_update"
  on storage.objects for update
  to anon, authenticated
  using (bucket_id = '${safeBucket}')
  with check (bucket_id = '${safeBucket}');

drop policy if exists "hms_${safeBucket}_delete" on storage.objects;
create policy "hms_${safeBucket}_delete"
  on storage.objects for delete
  to anon, authenticated
  using (bucket_id = '${safeBucket}');

-- 5. Reload PostgREST schema cache
notify pgrst, 'reload schema';`;

            return (
              <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
                  <div>
                    <h3 className="text-sm font-semibold text-[#0B192C]">Supabase Bucket &amp; Metadata Table Setup</h3>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Apply these settings in your Supabase project so bucket <strong className="font-mono text-[#0B192C]">{safeBucket}</strong> and table{' '}
                      <strong className="font-mono text-[#0B192C]">public.{safeTable}</strong> accept both images and text files.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => copyText('supabase-sql', setupSql)}
                    className="h-8 px-3 bg-[#0B192C] hover:bg-[#132844] text-white rounded text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    {copiedKey === 'supabase-sql' ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-300" />
                        Copied SQL
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5 text-[#D6B265]" />
                        Copy Setup SQL
                      </>
                    )}
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px]">
                  <div className="p-3 rounded border border-slate-200 bg-slate-50 space-y-1">
                    <span className="font-semibold text-[#0B192C] block">Bucket MIME Allowlist (Dashboard → Storage → {safeBucket})</span>
                    <div className="flex items-start justify-between gap-2">
                      <code className="font-mono text-slate-700 break-all">{mimeListCsv}</code>
                      <button
                        type="button"
                        onClick={() => copyText('supabase-mimes', mimeListCsv)}
                        className="shrink-0 text-[#A8802B] hover:text-[#0B192C] font-semibold cursor-pointer"
                      >
                        {copiedKey === 'supabase-mimes' ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  </div>
                  <div className="p-3 rounded border border-slate-200 bg-slate-50 space-y-1">
                    <span className="font-semibold text-[#0B192C] block">Folder Layout &amp; Size Limit</span>
                    <p className="font-mono text-slate-700">
                      Max size: {Math.max(1, Number(draft.storage.maxUploadSizeMb) || 5)} MB ({draft.storage.useSignedUrls ? 'Private / Signed URLs' : 'Public Bucket'})
                    </p>
                    <p className="font-mono text-slate-600">
                      Images → {safeBucket}/&lt;branch&gt;/images/YYYY/MM/
                    </p>
                    <p className="font-mono text-slate-600">
                      Text → {safeBucket}/&lt;branch&gt;/text/YYYY/MM/
                    </p>
                  </div>
                </div>

                <pre className="p-3.5 rounded border border-slate-200 bg-[#0B192C] text-slate-100 text-[11px] font-mono overflow-x-auto leading-relaxed">
                  {setupSql}
                </pre>

                <p className="text-[11px] text-slate-500">
                  Run this script once in <strong className="text-[#0B192C]">Supabase Dashboard → SQL Editor</strong>, then click{' '}
                  <strong className="text-[#0B192C]">Test Storage Connection</strong> above to verify both the bucket and metadata table respond OK.
                </p>
              </div>
            );
          })()}

          <StorageProfilesPanel payload={payload} onPayload={applyServerPayload} onFeedback={setFeedback} />
          <CustomSettingsSectionPanel
            payload={payload}
            onPayload={applyServerPayload}
            onFeedback={setFeedback}
            fixedSection="storage"
            title="Additional Storage Settings"
          />
        </div>
      )}

      {/* TAB 4: Database-Driven Credentials Vault & Environment Variables */}
      {activeTab === 'env' && (
        <div className="space-y-5 text-xs">
          <RuntimeCredentialsPanel
            onSettingsSynced={applyServerPayload}
            onFeedback={setFeedback}
            onTestSupabase={handleTestSupabase}
            testingStorage={testingStorage}
            onTestEmail={handleTestEmail}
            testingEmail={testingEmail}
          />

          <EnvVarRegistrarPanel payload={payload} onPayload={applyServerPayload} onFeedback={setFeedback} />

          {groupedEnv.map(([category, items]) => (
            <div key={category} className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#0B192C]">{category}</h3>
                <span className="text-[11px] font-mono text-slate-500">
                  {items.filter((i) => i.status === 'configured').length}/{items.length} configured
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-left text-slate-500">
                      <th className="py-2.5 px-5 font-semibold">Variable Name</th>
                      <th className="py-2.5 px-4 font-semibold">Purpose</th>
                      <th className="py-2.5 px-4 font-semibold">Status</th>
                      <th className="py-2.5 px-5 font-semibold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {items.map((item) => (
                      <tr key={item.name} className="h-12">
                        <td className="py-2.5 px-5 font-mono font-semibold text-[#0B192C] whitespace-nowrap">
                          {item.name}
                          {item.required && <span className="text-rose-600 ml-1">*</span>}
                          {item.isCustom && (
                            <span className="ml-1.5 px-1.5 py-0.5 rounded bg-slate-100 text-[9px] font-sans font-semibold text-slate-600">
                              Custom
                            </span>
                          )}
                          {item.fallbackUsed && (
                            <span className="block text-[10px] font-normal text-slate-400">
                              using {item.fallbackUsed}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-slate-600">{item.description}</td>
                        <td className="py-2.5 px-4">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {envStatusBadge(item.status)}
                            {item.source === 'database' && (
                              <span className="px-1.5 py-0.5 rounded bg-[#0B192C] text-[#D6B265] text-[9px] font-semibold uppercase tracking-wide whitespace-nowrap">
                                DB Override
                              </span>
                            )}
                            {item.source === 'env' && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[9px] font-semibold uppercase tracking-wide whitespace-nowrap">
                                Env Fallback
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 px-5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => copyText(item.name, item.name)}
                              className="h-7 px-2.5 border border-slate-300 rounded text-[11px] font-semibold text-[#0B192C] hover:bg-slate-50 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                            >
                              <Copy className="w-3 h-3" />
                              {copiedKey === item.name ? 'Copied' : 'Copy'}
                            </button>
                            {item.isCustom && item.id && (
                              <button
                                type="button"
                                aria-label={`Remove ${item.name}`}
                                onClick={() => void handleDeleteCustomEnv(item)}
                                className="h-7 px-2 border border-rose-200 rounded text-rose-700 hover:bg-rose-50 cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* TAB 5: Email & Notifications */}
      {activeTab === 'email' && (
        <div className="space-y-5 text-xs">
          <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">Automated Email &amp; Onboarding Delivery</h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Provider Status:{' '}
                  <strong className={payload.emailConfigured ? 'text-emerald-700' : 'text-amber-700'}>
                    {payload.emailConfigured ? 'RESEND_API_KEY configured' : 'Queue-only (RESEND_API_KEY not set)'}
                  </strong>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={testingEmail}
                  onClick={() => void handleTestEmail()}
                  className="h-9 px-3.5 border border-slate-300 rounded font-semibold text-[#0B192C] hover:bg-slate-50 inline-flex items-center gap-2 cursor-pointer whitespace-nowrap disabled:opacity-50"
                >
                  {testingEmail ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Mail className="w-3.5 h-3.5 text-[#A8802B]" />}
                  Test Email Delivery
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveSection('email')}
                  className="h-9 px-4 bg-[#0B192C] hover:bg-[#132844] disabled:opacity-50 text-white rounded font-semibold inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
                >
                  {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5 text-[#D6B265]" />}
                  Save Email Settings
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-slate-600 font-medium mb-1">Sender Display Name</label>
                <input
                  type="text"
                  value={draft.email.senderName}
                  onChange={(e) => setDraft({ ...draft, email: { ...draft.email, senderName: e.target.value } })}
                  className="w-full h-9 px-3 border border-slate-300 rounded text-[#0B192C]"
                />
              </div>
              <div>
                <label className="block text-slate-600 font-medium mb-1">Delivery Mode</label>
                <select
                  value={draft.email.deliveryMode}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      email: {
                        ...draft.email,
                        deliveryMode: e.target.value as SystemSettingsConfig['email']['deliveryMode'],
                      },
                    })
                  }
                  className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white text-[#0B192C]"
                >
                  <option value="Live Send">Live Send (dispatch via Resend)</option>
                  <option value="Queue Only">Queue Only (hold in outbox)</option>
                </select>
              </div>
              <div>
                <label className="block text-slate-600 font-medium mb-1">Default From Address</label>
                <input
                  type="email"
                  value={draft.email.fromAddress}
                  onChange={(e) => setDraft({ ...draft, email: { ...draft.email, fromAddress: e.target.value } })}
                  className="w-full h-9 px-3 border border-slate-300 rounded font-mono text-[#0B192C]"
                />
              </div>
              <div>
                <label className="block text-slate-600 font-medium mb-1">Reply-To Address</label>
                <input
                  type="email"
                  value={draft.email.replyToAddress}
                  onChange={(e) => setDraft({ ...draft, email: { ...draft.email, replyToAddress: e.target.value } })}
                  className="w-full h-9 px-3 border border-slate-300 rounded font-mono text-[#0B192C]"
                />
              </div>
            </div>

            <label className="flex items-start gap-2.5 p-3.5 rounded border border-slate-200 bg-slate-50 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.email.welcomeEmailEnabled}
                onChange={(e) =>
                  setDraft({ ...draft, email: { ...draft.email, welcomeEmailEnabled: e.target.checked } })
                }
                className="mt-0.5"
              />
              <div>
                <span className="font-semibold text-[#0B192C] block">Send Automated Onboarding &amp; Password Reset Emails</span>
                <span className="text-[11px] text-slate-500">
                  When an optional contact email is supplied during staff account creation, queue an asynchronous welcome message containing the login link and one-time password reset token.
                </span>
              </div>
            </label>
          </div>

          <EmailProfilesPanel payload={payload} onPayload={applyServerPayload} onFeedback={setFeedback} />
          <CustomSettingsSectionPanel
            payload={payload}
            onPayload={applyServerPayload}
            onFeedback={setFeedback}
            fixedSection="email"
            title="Additional Email Settings"
          />
        </div>
      )}

      {/* TAB 6: Payments & Security */}
      {activeTab === 'payments' && (
        <div className="space-y-5 text-xs">
          {/* Payment Gateways (Editable + Add/Delete!) */}
          <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">Payment Channels &amp; POS Terminals</h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Reconfigure existing providers, add new payment gateways, or remove unused ones. Secret keys stay in Render env vars.
                </p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveSection('paymentGateways')}
                className="h-9 px-4 bg-[#0B192C] hover:bg-[#132844] disabled:opacity-50 text-white rounded font-semibold inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
              >
                {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5 text-[#D6B265]" />}
                Save Payment Channels
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-slate-500">
                    <th className="py-2 pr-3 font-semibold">Provider</th>
                    <th className="py-2 pr-3 font-semibold">Enabled</th>
                    <th className="py-2 pr-3 font-semibold">Mode</th>
                    <th className="py-2 pr-3 font-semibold">Currency</th>
                    <th className="py-2 pr-3 font-semibold">Server Secret Env</th>
                    <th className="py-2 text-right font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {draft.paymentGateways.map((gw) => {
                    const isEditing = editingGatewayId === gw.id;
                    const envStatus = gw.envSecretName
                      ? payload.envChecklist.find((i) => i.name === gw.envSecretName)?.status || 'missing'
                      : null;
                    if (isEditing) {
                      return (
                        <tr key={gw.id} className="bg-slate-50">
                          <td colSpan={6} className="py-3 px-2 space-y-2">
                            <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                              <input
                                type="text"
                                value={gatewayEditDraft.provider ?? gw.provider}
                                onChange={(e) => setGatewayEditDraft({ ...gatewayEditDraft, provider: e.target.value })}
                                placeholder="Provider name"
                                className="h-8 px-2.5 border border-slate-300 rounded bg-white"
                              />
                              <select
                                value={gatewayEditDraft.mode ?? gw.mode}
                                onChange={(e) =>
                                  setGatewayEditDraft({ ...gatewayEditDraft, mode: e.target.value as 'Test' | 'Live' })
                                }
                                className="h-8 px-2 border border-slate-300 rounded bg-white"
                              >
                                <option value="Test">Test</option>
                                <option value="Live">Live</option>
                              </select>
                              <input
                                type="text"
                                maxLength={8}
                                value={gatewayEditDraft.settlementCurrency ?? gw.settlementCurrency}
                                onChange={(e) =>
                                  setGatewayEditDraft({
                                    ...gatewayEditDraft,
                                    settlementCurrency: e.target.value.toUpperCase(),
                                  })
                                }
                                placeholder="NGN"
                                className="h-8 px-2.5 border border-slate-300 rounded bg-white font-mono"
                              />
                              <input
                                type="text"
                                value={gatewayEditDraft.envSecretName ?? gw.envSecretName ?? ''}
                                onChange={(e) =>
                                  setGatewayEditDraft({
                                    ...gatewayEditDraft,
                                    envSecretName: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''),
                                  })
                                }
                                placeholder="ENV_VAR_NAME (optional)"
                                className="h-8 px-2.5 border border-slate-300 rounded bg-white font-mono"
                              />
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <input
                                type="text"
                                value={gatewayEditDraft.notes ?? gw.notes ?? ''}
                                onChange={(e) => setGatewayEditDraft({ ...gatewayEditDraft, notes: e.target.value })}
                                placeholder="Notes"
                                className="flex-1 min-w-[200px] h-8 px-2.5 border border-slate-300 rounded bg-white"
                              />
                              <div className="flex gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setEditingGatewayId(null)}
                                  className="h-8 px-2.5 border border-slate-300 bg-white rounded font-semibold cursor-pointer"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={saving}
                                  onClick={() => void handleSaveGatewayEdit(gw.id)}
                                  className="h-8 px-3 bg-[#0B192C] text-white rounded font-semibold inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Check className="w-3 h-3 text-[#D6B265]" />
                                  Save
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      );
                    }
                    return (
                      <tr key={gw.id} className="h-12">
                        <td className="py-2 pr-3">
                          <p className="font-semibold text-[#0B192C] whitespace-nowrap">{gw.provider}</p>
                          {gw.notes && <p className="text-[10px] text-slate-400">{gw.notes}</p>}
                        </td>
                        <td className="py-2 pr-3">
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={gw.enabled}
                              onChange={(e) => updateGateway(gw.id, { enabled: e.target.checked })}
                            />
                            <span>{gw.enabled ? 'Active' : 'Off'}</span>
                          </label>
                        </td>
                        <td className="py-2 pr-3">
                          <select
                            value={gw.mode}
                            onChange={(e) =>
                              updateGateway(gw.id, { mode: e.target.value as 'Test' | 'Live' })
                            }
                            className="h-8 px-2 border border-slate-300 rounded bg-white text-xs"
                          >
                            <option value="Test">Test</option>
                            <option value="Live">Live</option>
                          </select>
                        </td>
                        <td className="py-2 pr-3">
                          <input
                            type="text"
                            maxLength={8}
                            value={gw.settlementCurrency}
                            onChange={(e) =>
                              updateGateway(gw.id, { settlementCurrency: e.target.value.toUpperCase() })
                            }
                            className="h-8 w-20 px-2 border border-slate-300 rounded font-mono text-xs"
                          />
                        </td>
                        <td className="py-2 pr-3">
                          {gw.envSecretName && envStatus ? (
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-[11px] text-slate-600">{gw.envSecretName}</span>
                              {envStatusBadge(envStatus)}
                            </div>
                          ) : (
                            <span className="text-slate-400">Terminal-based</span>
                          )}
                        </td>
                        <td className="py-2 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingGatewayId(gw.id);
                                setGatewayEditDraft({ ...gw });
                              }}
                              className="h-7 px-2 border border-slate-300 rounded text-[11px] font-semibold text-[#0B192C] hover:bg-slate-50 inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Edit2 className="w-3 h-3" />
                              Edit
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete ${gw.provider}`}
                              onClick={() => void handleDeleteGateway(gw)}
                              className="h-7 px-2 border border-rose-200 rounded text-rose-700 hover:bg-rose-50 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Add new payment channel */}
            <form onSubmit={handleAddGateway} className="border-t border-slate-200 pt-4 space-y-2.5">
              <p className="font-semibold text-[#0B192C]">Add New Payment Channel</p>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                <input
                  type="text"
                  required
                  value={newGateway.provider}
                  onChange={(e) => setNewGateway({ ...newGateway, provider: e.target.value })}
                  placeholder="Provider (e.g. Stripe)"
                  className="h-9 px-3 border border-slate-300 rounded"
                />
                <select
                  value={newGateway.mode}
                  onChange={(e) => setNewGateway({ ...newGateway, mode: e.target.value as 'Test' | 'Live' })}
                  className="h-9 px-2.5 border border-slate-300 rounded bg-white"
                >
                  <option value="Test">Test</option>
                  <option value="Live">Live</option>
                </select>
                <input
                  type="text"
                  maxLength={8}
                  value={newGateway.settlementCurrency}
                  onChange={(e) =>
                    setNewGateway({ ...newGateway, settlementCurrency: e.target.value.toUpperCase() })
                  }
                  placeholder="NGN"
                  className="h-9 px-3 border border-slate-300 rounded font-mono"
                />
                <input
                  type="text"
                  value={newGateway.envSecretName}
                  onChange={(e) =>
                    setNewGateway({
                      ...newGateway,
                      envSecretName: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''),
                    })
                  }
                  placeholder="STRIPE_SECRET_KEY (optional)"
                  className="h-9 px-3 border border-slate-300 rounded font-mono"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <input
                  type="text"
                  value={newGateway.notes}
                  onChange={(e) => setNewGateway({ ...newGateway, notes: e.target.value })}
                  placeholder="Optional note about settlement or terminal usage"
                  className="flex-1 min-w-[200px] h-9 px-3 border border-slate-300 rounded"
                />
                <button
                  type="submit"
                  disabled={saving}
                  className="h-9 px-3.5 bg-[#0B192C] text-white rounded font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5 text-[#D6B265]" />
                  Add Payment Channel
                </button>
              </div>
            </form>
          </div>

          {/* Security & Allowed Origins */}
          <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">Global Security &amp; Allowed Origins</h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Synchronized immediately with active authentication and session policies.
                </p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveSection('security')}
                className="h-9 px-4 bg-[#0B192C] hover:bg-[#132844] disabled:opacity-50 text-white rounded font-semibold inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
              >
                {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5 text-[#D6B265]" />}
                Save Security Policy
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-slate-600 font-medium mb-1">Session Idle Timeout (Minutes)</label>
                <input
                  type="number"
                  min={5}
                  max={480}
                  value={draft.security.sessionIdleTimeoutMinutes}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      security: { ...draft.security, sessionIdleTimeoutMinutes: Number(e.target.value) },
                    })
                  }
                  className="w-full h-9 px-3 border border-slate-300 rounded font-mono tabular-nums text-[#0B192C]"
                />
              </div>
              <div>
                <label className="block text-slate-600 font-medium mb-1">Max Failed Login Attempts</label>
                <input
                  type="number"
                  min={3}
                  max={15}
                  value={draft.security.maxFailedLoginAttempts}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      security: { ...draft.security, maxFailedLoginAttempts: Number(e.target.value) },
                    })
                  }
                  className="w-full h-9 px-3 border border-slate-300 rounded font-mono tabular-nums text-[#0B192C]"
                />
              </div>
            </div>

            <label className="flex items-start gap-2.5 p-3.5 rounded border border-slate-200 bg-slate-50 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.security.mfaRequiredForPrivileged}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    security: { ...draft.security, mfaRequiredForPrivileged: e.target.checked },
                  })
                }
                className="mt-0.5"
              />
              <div>
                <span className="font-semibold text-[#0B192C] block">Require 2-Step MFA for Privileged Roles</span>
                <span className="text-[11px] text-slate-500">
                  Enforces TOTP verification on sign-in for Super Admin, MD, GM, Admin, Auditor, Supervisor, and Cost Control accounts.
                </span>
              </div>
            </label>

            <div>
              <label className="block text-slate-600 font-medium mb-1">
                Allowed External Origins (One https:// origin per line)
              </label>
              <textarea
                rows={3}
                value={corsText}
                onChange={(e) => setCorsText(e.target.value)}
                placeholder="https://booking.gladmannhotel.ng"
                className="w-full p-2.5 border border-slate-300 rounded font-mono text-[#0B192C]"
              />
            </div>
          </div>

          <CustomSettingsSectionPanel
            payload={payload}
            onPayload={applyServerPayload}
            onFeedback={setFeedback}
            fixedSection="payments"
            title="Additional Payment Settings"
          />
          <CustomSettingsSectionPanel
            payload={payload}
            onPayload={applyServerPayload}
            onFeedback={setFeedback}
            fixedSection="security"
            title="Additional Security Settings"
          />
        </div>
      )}

      {/* TAB 7: All Custom Settings */}
      {activeTab === 'custom' && (
        <CustomSettingsSectionPanel
          payload={payload}
          onPayload={applyServerPayload}
          onFeedback={setFeedback}
          title="All Custom System Settings"
        />
      )}
    </div>
  );
};
