import React, { useState } from 'react';
import { Check, Edit2, Loader2, Plus, Save, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { api } from '../../lib/api';
import type {
  CustomSettingRecord,
  CustomSettingSection,
  CustomSettingValueType,
  EmailSenderProfile,
  EnvVarStatusItem,
  StorageBucketProfile,
  SystemSettingsPayload,
} from '../../types/hotel';

export const SECTION_LABELS: Record<CustomSettingSection, string> = {
  general: 'General & Property',
  external: 'External Sites & Webhooks',
  storage: 'Storage Settings',
  email: 'Email & Notifications',
  payments: 'Payments & Gateways',
  security: 'Security & Access',
  custom: 'Custom / Misc',
};

const ENV_CATEGORIES: EnvVarStatusItem['category'][] = [
  'Custom Integration',
  'Supabase Storage',
  'Email & Notifications',
  'AI Services',
  'Payments',
  'Core & Security',
];

interface PanelCommonProps {
  payload: SystemSettingsPayload;
  onPayload: (next: SystemSettingsPayload) => void;
  onFeedback: (msg: { type: 'ok' | 'err' | 'info'; text: string }) => void;
}

export const CustomSettingsSectionPanel: React.FC<
  PanelCommonProps & { fixedSection?: CustomSettingSection; title?: string }
> = ({ payload, onPayload, onFeedback, fixedSection, title }) => {
  const [sectionFilter, setSectionFilter] = useState<string>(fixedSection || 'all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Partial<CustomSettingRecord>>({});
  const [busy, setBusy] = useState(false);

  const [newForm, setNewForm] = useState({
    section: (fixedSection || 'custom') as CustomSettingSection,
    key: '',
    label: '',
    valueType: 'text' as CustomSettingValueType,
    value: '' as string | number | boolean,
    description: '',
  });

  const allItems = payload.settings.customSettings || [];
  const visible = allItems.filter((item) =>
    fixedSection ? item.section === fixedSection : sectionFilter === 'all' || item.section === sectionFilter
  );

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api.addCustomSetting({
        section: fixedSection || newForm.section,
        key: newForm.key,
        label: newForm.label || newForm.key,
        valueType: newForm.valueType,
        value: newForm.valueType === 'boolean' ? Boolean(newForm.value) : newForm.value,
        description: newForm.description,
      });
      onPayload(res);
      setNewForm({
        section: fixedSection || newForm.section,
        key: '',
        label: '',
        valueType: 'text',
        value: '',
        description: '',
      });
      onFeedback({ type: 'ok', text: `Added custom setting "${res.customSetting.label}".` });
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to add setting.' });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async (id: string) => {
    setBusy(true);
    try {
      const res = await api.updateCustomSetting(id, editDraft);
      onPayload(res);
      setEditingId(null);
      setEditDraft({});
      onFeedback({ type: 'ok', text: `Updated setting "${res.customSetting.label}".` });
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to update setting.' });
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (item: CustomSettingRecord) => {
    setBusy(true);
    try {
      const res = await api.deleteCustomSetting(item.id);
      onPayload(res);
      onFeedback({ type: 'info', text: `Removed custom setting "${item.label}".` });
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to remove setting.' });
    } finally {
      setBusy(false);
    }
  };

  const renderValueInput = (
    type: CustomSettingValueType,
    val: string | number | boolean,
    onChange: (v: string | number | boolean) => void
  ) => {
    if (type === 'boolean') {
      return (
        <select
          value={String(Boolean(val))}
          onChange={(e) => onChange(e.target.value === 'true')}
          className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white text-[#0B192C]"
        >
          <option value="true">Enabled (true)</option>
          <option value="false">Disabled (false)</option>
        </select>
      );
    }
    if (type === 'json') {
      return (
        <textarea
          rows={2}
          value={String(val ?? '')}
          onChange={(e) => onChange(e.target.value)}
          placeholder='{"enabled": true}'
          className="w-full p-2 border border-slate-300 rounded font-mono text-[11px] text-[#0B192C]"
        />
      );
    }
    return (
      <input
        type={type === 'number' ? 'number' : type === 'url' ? 'url' : 'text'}
        value={String(val ?? '')}
        onChange={(e) => onChange(type === 'number' ? e.target.value : e.target.value)}
        placeholder={type === 'url' ? 'https://example.com' : type === 'number' ? '0' : 'Value'}
        className="w-full h-9 px-3 border border-slate-300 rounded text-[#0B192C]"
      />
    );
  };

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="w-4 h-4 text-[#A8802B]" />
          <h3 className="text-sm font-semibold text-[#0B192C]">
            {title || 'Additional Custom Settings'} ({visible.length})
          </h3>
        </div>
        {!fixedSection && (
          <select
            value={sectionFilter}
            onChange={(e) => setSectionFilter(e.target.value)}
            className="h-8 px-2.5 border border-slate-300 rounded bg-white text-xs"
          >
            <option value="all">All Sections</option>
            {(Object.keys(SECTION_LABELS) as CustomSettingSection[]).map((sec) => (
              <option key={sec} value={sec}>
                {SECTION_LABELS[sec]}
              </option>
            ))}
          </select>
        )}
      </div>

      {visible.length > 0 && (
        <div className="space-y-2">
          {visible.map((item) => {
            const isEditing = editingId === item.id;
            return (
              <div key={item.id} className="border border-slate-200 rounded-lg p-3.5 bg-slate-50/50 space-y-2.5">
                {isEditing ? (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                      <input
                        type="text"
                        value={editDraft.label ?? item.label}
                        onChange={(e) => setEditDraft({ ...editDraft, label: e.target.value })}
                        placeholder="Label"
                        className="h-9 px-2.5 border border-slate-300 rounded bg-white"
                      />
                      <input
                        type="text"
                        value={editDraft.key ?? item.key}
                        onChange={(e) => setEditDraft({ ...editDraft, key: e.target.value })}
                        placeholder="setting_key"
                        className="h-9 px-2.5 border border-slate-300 rounded bg-white font-mono"
                      />
                      <select
                        value={editDraft.valueType ?? item.valueType}
                        onChange={(e) =>
                          setEditDraft({
                            ...editDraft,
                            valueType: e.target.value as CustomSettingValueType,
                          })
                        }
                        className="h-9 px-2 border border-slate-300 rounded bg-white"
                      >
                        <option value="text">Text</option>
                        <option value="number">Number</option>
                        <option value="boolean">Toggle (Boolean)</option>
                        <option value="url">URL</option>
                        <option value="json">JSON</option>
                      </select>
                      {!fixedSection && (
                        <select
                          value={editDraft.section ?? item.section}
                          onChange={(e) =>
                            setEditDraft({
                              ...editDraft,
                              section: e.target.value as CustomSettingSection,
                            })
                          }
                          className="h-9 px-2 border border-slate-300 rounded bg-white"
                        >
                          {(Object.keys(SECTION_LABELS) as CustomSettingSection[]).map((sec) => (
                            <option key={sec} value={sec}>
                              {SECTION_LABELS[sec]}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                    {renderValueInput(
                      (editDraft.valueType ?? item.valueType) as CustomSettingValueType,
                      editDraft.value !== undefined ? editDraft.value : item.value,
                      (v) => setEditDraft({ ...editDraft, value: v })
                    )}
                    <input
                      type="text"
                      value={editDraft.description ?? item.description}
                      onChange={(e) => setEditDraft({ ...editDraft, description: e.target.value })}
                      placeholder="Description / purpose"
                      className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(null);
                          setEditDraft({});
                        }}
                        className="h-8 px-3 border border-slate-300 bg-white rounded font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSaveEdit(item.id)}
                        className="h-8 px-3 bg-[#0B192C] text-white rounded font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <Save className="w-3.5 h-3.5 text-[#D6B265]" />
                        Save
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-[#0B192C]">{item.label}</span>
                        <span className="font-mono text-[11px] text-slate-500">
                          {item.section}.{item.key}
                        </span>
                        <span className="px-1.5 py-0.5 rounded border border-slate-200 bg-white text-[10px] font-semibold uppercase text-slate-500">
                          {item.valueType}
                        </span>
                      </div>
                      <p className="font-mono text-[11px] text-[#0B192C] break-all">
                        {item.valueType === 'boolean'
                          ? item.value
                            ? 'true (Enabled)'
                            : 'false (Disabled)'
                          : String(item.value)}
                      </p>
                      {item.description && <p className="text-[11px] text-slate-500">{item.description}</p>}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(item.id);
                          setEditDraft({
                            label: item.label,
                            key: item.key,
                            section: item.section,
                            valueType: item.valueType,
                            value: item.value,
                            description: item.description,
                          });
                        }}
                        className="h-8 px-2.5 border border-slate-300 bg-white rounded text-[11px] font-semibold text-[#0B192C] hover:bg-slate-50 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Edit2 className="w-3 h-3" />
                        Edit
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${item.label}`}
                        disabled={busy}
                        onClick={() => void handleDelete(item)}
                        className="h-8 px-2 border border-rose-200 bg-white rounded text-rose-700 hover:bg-rose-50 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Add new custom setting */}
      <form onSubmit={handleAdd} className="border-t border-slate-200 pt-4 space-y-2.5">
        <p className="font-semibold text-[#0B192C]">Add New Custom Setting</p>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
          {!fixedSection && (
            <select
              value={newForm.section}
              onChange={(e) => setNewForm({ ...newForm, section: e.target.value as CustomSettingSection })}
              className="h-9 px-2.5 border border-slate-300 rounded bg-white"
            >
              {(Object.keys(SECTION_LABELS) as CustomSettingSection[]).map((sec) => (
                <option key={sec} value={sec}>
                  {SECTION_LABELS[sec]}
                </option>
              ))}
            </select>
          )}
          <input
            type="text"
            required
            value={newForm.key}
            onChange={(e) => setNewForm({ ...newForm, key: e.target.value })}
            placeholder="key_name (e.g. tax_vat_pct)"
            className="h-9 px-3 border border-slate-300 rounded font-mono"
          />
          <input
            type="text"
            required
            value={newForm.label}
            onChange={(e) => setNewForm({ ...newForm, label: e.target.value })}
            placeholder="Display Label"
            className="h-9 px-3 border border-slate-300 rounded"
          />
          <select
            value={newForm.valueType}
            onChange={(e) => {
              const nextType = e.target.value as CustomSettingValueType;
              setNewForm({
                ...newForm,
                valueType: nextType,
                value: nextType === 'boolean' ? false : '',
              });
            }}
            className="h-9 px-2.5 border border-slate-300 rounded bg-white"
          >
            <option value="text">Text</option>
            <option value="number">Number</option>
            <option value="boolean">Toggle (Boolean)</option>
            <option value="url">URL</option>
            <option value="json">JSON</option>
          </select>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {renderValueInput(newForm.valueType, newForm.value, (v) => setNewForm({ ...newForm, value: v }))}
          <input
            type="text"
            value={newForm.description}
            onChange={(e) => setNewForm({ ...newForm, description: e.target.value })}
            placeholder="Optional description (avoid storing secret API keys here)"
            className="h-9 px-3 border border-slate-300 rounded"
          />
        </div>
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={busy}
            className="h-9 px-3.5 bg-[#0B192C] hover:bg-[#132844] disabled:opacity-50 text-white rounded font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5 text-[#D6B265]" />}
            Add Setting
          </button>
        </div>
      </form>
    </div>
  );
};

export const StorageProfilesPanel: React.FC<PanelCommonProps> = ({
  payload,
  onPayload,
  onFeedback,
}) => {
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Partial<StorageBucketProfile>>({});
  const [form, setForm] = useState({
    label: '',
    bucketName: '',
    tableName: '',
    provider: 'Supabase Storage' as StorageBucketProfile['provider'],
    useSignedUrls: false,
    isDefault: false,
    notes: '',
  });
  const profiles = payload.settings.storageProfiles || [];

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api.addStorageProfile(form);
      onPayload(res);
      setForm({
        label: '',
        bucketName: '',
        tableName: '',
        provider: 'Supabase Storage',
        useSignedUrls: false,
        isDefault: false,
        notes: '',
      });
      onFeedback({ type: 'ok', text: `Added storage profile "${res.profile.label}".` });
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to add profile.' });
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async (id: string) => {
    setBusy(true);
    try {
      const res = await api.updateStorageProfile(id, editDraft);
      onPayload(res);
      setEditingId(null);
      setEditDraft({});
      onFeedback({ type: 'ok', text: `Updated storage profile "${res.profile.label}".` });
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to update profile.' });
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (p: StorageBucketProfile) => {
    setBusy(true);
    try {
      const res = await api.deleteStorageProfile(p.id);
      onPayload(res);
      onFeedback({ type: 'info', text: `Removed storage profile "${p.label}".` });
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to remove profile.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4 text-xs">
      <div className="pb-2 border-b border-slate-100">
        <h3 className="text-sm font-semibold text-[#0B192C]">Additional Storage Bucket Profiles ({profiles.length})</h3>
        <p className="text-[11px] text-slate-500 mt-0.5">
          Register secondary buckets, metadata tables, or S3-compatible targets for departmental archives.
        </p>
      </div>

      {profiles.length > 0 && (
        <div className="space-y-2">
          {profiles.map((p) => (
            <div key={p.id} className="border border-slate-200 rounded p-3 bg-slate-50/50 space-y-2">
              {editingId === p.id ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                    <input
                      type="text"
                      value={editDraft.label ?? p.label}
                      onChange={(e) => setEditDraft({ ...editDraft, label: e.target.value })}
                      className="h-8 px-2.5 border border-slate-300 rounded bg-white"
                    />
                    <input
                      type="text"
                      value={editDraft.bucketName ?? p.bucketName}
                      onChange={(e) => setEditDraft({ ...editDraft, bucketName: e.target.value })}
                      className="h-8 px-2.5 border border-slate-300 rounded bg-white font-mono"
                    />
                    <input
                      type="text"
                      value={editDraft.tableName ?? p.tableName}
                      onChange={(e) => setEditDraft({ ...editDraft, tableName: e.target.value })}
                      placeholder="Metadata table"
                      className="h-8 px-2.5 border border-slate-300 rounded bg-white font-mono"
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={editDraft.useSignedUrls ?? p.useSignedUrls}
                          onChange={(e) => setEditDraft({ ...editDraft, useSignedUrls: e.target.checked })}
                        />
                        Signed URLs
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={editDraft.isDefault ?? p.isDefault}
                          onChange={(e) => setEditDraft({ ...editDraft, isDefault: e.target.checked })}
                        />
                        Default Profile
                      </label>
                    </div>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="h-8 px-2.5 border border-slate-300 bg-white rounded font-semibold cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSave(p.id)}
                        className="h-8 px-2.5 bg-[#0B192C] text-white rounded font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Check className="w-3 h-3 text-[#D6B265]" />
                        Save
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-[#0B192C]">{p.label}</span>
                      <span className="px-1.5 py-0.5 rounded border border-slate-200 bg-white text-[10px] font-semibold">
                        {p.provider}
                      </span>
                      {p.isDefault && (
                        <span className="px-1.5 py-0.5 rounded border border-emerald-200 bg-emerald-50 text-emerald-800 text-[10px] font-semibold">
                          Default
                        </span>
                      )}
                    </div>
                    <p className="font-mono text-[11px] text-slate-600">
                      Bucket: {p.bucketName}
                      {p.tableName ? ` · Table: ${p.tableName}` : ''}
                      {p.useSignedUrls ? ' · Signed URLs' : ' · Public URL'}
                    </p>
                    {p.notes && <p className="text-[11px] text-slate-500">{p.notes}</p>}
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(p.id);
                        setEditDraft({ ...p });
                      }}
                      className="h-8 px-2.5 border border-slate-300 bg-white rounded font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Edit2 className="w-3 h-3" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(p)}
                      className="h-8 px-2 border border-rose-200 bg-white rounded text-rose-700 hover:bg-rose-50 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <form onSubmit={handleAdd} className="border-t border-slate-200 pt-3.5 space-y-2.5">
        <p className="font-semibold text-[#0B192C]">Add Storage Profile</p>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
          <input
            type="text"
            required
            value={form.label}
            onChange={(e) => setForm({ ...form, label: e.target.value })}
            placeholder="Label (e.g. Audit Receipts)"
            className="h-9 px-3 border border-slate-300 rounded"
          />
          <input
            type="text"
            required
            value={form.bucketName}
            onChange={(e) => setForm({ ...form, bucketName: e.target.value })}
            placeholder="Bucket name"
            className="h-9 px-3 border border-slate-300 rounded font-mono"
          />
          <input
            type="text"
            value={form.tableName}
            onChange={(e) => setForm({ ...form, tableName: e.target.value })}
            placeholder="Table name (optional)"
            className="h-9 px-3 border border-slate-300 rounded font-mono"
          />
          <select
            value={form.provider}
            onChange={(e) =>
              setForm({ ...form, provider: e.target.value as StorageBucketProfile['provider'] })
            }
            className="h-9 px-2.5 border border-slate-300 rounded bg-white"
          >
            <option value="Supabase Storage">Supabase Storage</option>
            <option value="Local Encrypted Store">Local Encrypted Store</option>
            <option value="S3 Compatible">S3 Compatible</option>
          </select>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={form.useSignedUrls}
                onChange={(e) => setForm({ ...form, useSignedUrls: e.target.checked })}
              />
              Private / Signed URLs
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={form.isDefault}
                onChange={(e) => setForm({ ...form, isDefault: e.target.checked })}
              />
              Set as default profile
            </label>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="h-9 px-3.5 bg-[#0B192C] text-white rounded font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-[#D6B265]" />
            Add Profile
          </button>
        </div>
      </form>
    </div>
  );
};

export const EmailProfilesPanel: React.FC<PanelCommonProps> = ({
  payload,
  onPayload,
  onFeedback,
}) => {
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Partial<EmailSenderProfile>>({});
  const [form, setForm] = useState({
    label: '',
    senderName: '',
    fromAddress: '',
    replyToAddress: '',
    purpose: '',
    isDefault: false,
  });
  const profiles = payload.settings.emailProfiles || [];

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api.addEmailProfile(form);
      onPayload(res);
      setForm({
        label: '',
        senderName: '',
        fromAddress: '',
        replyToAddress: '',
        purpose: '',
        isDefault: false,
      });
      onFeedback({ type: 'ok', text: `Added email sender profile "${res.profile.label}".` });
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to add email profile.' });
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async (id: string) => {
    setBusy(true);
    try {
      const res = await api.updateEmailProfile(id, editDraft);
      onPayload(res);
      setEditingId(null);
      setEditDraft({});
      onFeedback({ type: 'ok', text: `Updated email profile "${res.profile.label}".` });
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to update email profile.' });
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (p: EmailSenderProfile) => {
    setBusy(true);
    try {
      const res = await api.deleteEmailProfile(p.id);
      onPayload(res);
      onFeedback({ type: 'info', text: `Removed email profile "${p.label}".` });
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to remove email profile.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4 text-xs">
      <div className="pb-2 border-b border-slate-100">
        <h3 className="text-sm font-semibold text-[#0B192C]">Additional Email Sender Profiles ({profiles.length})</h3>
        <p className="text-[11px] text-slate-500 mt-0.5">
          Configure departmental sender identities (e.g. Reservations, Corporate Billing, Concierge).
        </p>
      </div>

      {profiles.length > 0 && (
        <div className="space-y-2">
          {profiles.map((p) => (
            <div key={p.id} className="border border-slate-200 rounded p-3 bg-slate-50/50 space-y-2">
              {editingId === p.id ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={editDraft.label ?? p.label}
                      onChange={(e) => setEditDraft({ ...editDraft, label: e.target.value })}
                      className="h-8 px-2.5 border border-slate-300 rounded bg-white"
                    />
                    <input
                      type="text"
                      value={editDraft.senderName ?? p.senderName}
                      onChange={(e) => setEditDraft({ ...editDraft, senderName: e.target.value })}
                      className="h-8 px-2.5 border border-slate-300 rounded bg-white"
                    />
                    <input
                      type="email"
                      value={editDraft.fromAddress ?? p.fromAddress}
                      onChange={(e) => setEditDraft({ ...editDraft, fromAddress: e.target.value })}
                      className="h-8 px-2.5 border border-slate-300 rounded bg-white font-mono"
                    />
                    <input
                      type="email"
                      value={editDraft.replyToAddress ?? p.replyToAddress}
                      onChange={(e) => setEditDraft({ ...editDraft, replyToAddress: e.target.value })}
                      placeholder="Reply-To email"
                      className="h-8 px-2.5 border border-slate-300 rounded bg-white font-mono"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editDraft.isDefault ?? p.isDefault}
                        onChange={(e) => setEditDraft({ ...editDraft, isDefault: e.target.checked })}
                      />
                      Default Sender
                    </label>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="h-8 px-2.5 border border-slate-300 bg-white rounded font-semibold cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSave(p.id)}
                        className="h-8 px-2.5 bg-[#0B192C] text-white rounded font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Check className="w-3 h-3 text-[#D6B265]" />
                        Save
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-[#0B192C]">{p.label}</span>
                      {p.isDefault && (
                        <span className="px-1.5 py-0.5 rounded border border-emerald-200 bg-emerald-50 text-emerald-800 text-[10px] font-semibold">
                          Default
                        </span>
                      )}
                    </div>
                    <p className="font-mono text-[11px] text-slate-600">
                      {p.senderName} &lt;{p.fromAddress}&gt;
                      {p.replyToAddress ? ` · Reply-To: ${p.replyToAddress}` : ''}
                    </p>
                    {p.purpose && <p className="text-[11px] text-slate-500">{p.purpose}</p>}
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(p.id);
                        setEditDraft({ ...p });
                      }}
                      className="h-8 px-2.5 border border-slate-300 bg-white rounded font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Edit2 className="w-3 h-3" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(p)}
                      className="h-8 px-2 border border-rose-200 bg-white rounded text-rose-700 hover:bg-rose-50 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <form onSubmit={handleAdd} className="border-t border-slate-200 pt-3.5 space-y-2.5">
        <p className="font-semibold text-[#0B192C]">Add Sender Profile</p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          <input
            type="text"
            required
            value={form.label}
            onChange={(e) => setForm({ ...form, label: e.target.value })}
            placeholder="Label (e.g. Reservations Desk)"
            className="h-9 px-3 border border-slate-300 rounded"
          />
          <input
            type="text"
            value={form.senderName}
            onChange={(e) => setForm({ ...form, senderName: e.target.value })}
            placeholder="Display Name (e.g. Gladmann Reservations)"
            className="h-9 px-3 border border-slate-300 rounded"
          />
          <input
            type="email"
            required
            value={form.fromAddress}
            onChange={(e) => setForm({ ...form, fromAddress: e.target.value })}
            placeholder="reservations@gladmannhotel.ng"
            className="h-9 px-3 border border-slate-300 rounded font-mono"
          />
          <input
            type="email"
            value={form.replyToAddress}
            onChange={(e) => setForm({ ...form, replyToAddress: e.target.value })}
            placeholder="Reply-To (optional)"
            className="h-9 px-3 border border-slate-300 rounded font-mono"
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <input
            type="text"
            value={form.purpose}
            onChange={(e) => setForm({ ...form, purpose: e.target.value })}
            placeholder="Purpose / usage note"
            className="flex-1 min-w-[200px] h-9 px-3 border border-slate-300 rounded"
          />
          <button
            type="submit"
            disabled={busy}
            className="h-9 px-3.5 bg-[#0B192C] text-white rounded font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5 text-[#D6B265]" />
            Add Sender
          </button>
        </div>
      </form>
    </div>
  );
};

export const EnvVarRegistrarPanel: React.FC<PanelCommonProps> = ({
  payload,
  onPayload,
  onFeedback,
}) => {
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    name: '',
    category: 'Custom Integration' as EnvVarStatusItem['category'],
    description: '',
    required: false,
  });

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api.addCustomEnvVar(form);
      onPayload(res);
      setForm({ name: '', category: 'Custom Integration', description: '', required: false });
      onFeedback({
        type: 'ok',
        text: `Now tracking server environment variable "${res.envVar.name}" (status check only — no secret stored in browser).`,
      });
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to register variable.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={handleAdd}
      className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs"
    >
      <div className="pb-2 border-b border-slate-100">
        <h3 className="text-sm font-semibold text-[#0B192C]">Track Additional Server Environment Variable</h3>
        <p className="text-[11px] text-slate-500 mt-0.5">
          Register the variable <strong>name</strong> (e.g. <span className="font-mono">STRIPE_SECRET_KEY</span>, <span className="font-mono">TWILIO_AUTH_TOKEN</span>) so this console monitors whether it is configured on Render without ever storing its secret value.
        </p>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
        <input
          type="text"
          required
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '') })}
          placeholder="NEW_API_SECRET_KEY"
          className="h-9 px-3 border border-slate-300 rounded font-mono"
        />
        <select
          value={form.category}
          onChange={(e) =>
            setForm({ ...form, category: e.target.value as EnvVarStatusItem['category'] })
          }
          className="h-9 px-2.5 border border-slate-300 rounded bg-white"
        >
          {ENV_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <input
          type="text"
          value={form.description}
          onChange={(e) => setForm({ ...form, description: e.target.value })}
          placeholder="Description / linked service"
          className="h-9 px-3 border border-slate-300 rounded"
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="inline-flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={form.required}
            onChange={(e) => setForm({ ...form, required: e.target.checked })}
          />
          Mark as required in checklist
        </label>
        <button
          type="submit"
          disabled={busy}
          className="h-9 px-3.5 bg-[#0B192C] text-white rounded font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5 text-[#D6B265]" />
          Track Variable
        </button>
      </div>
    </form>
  );
};
