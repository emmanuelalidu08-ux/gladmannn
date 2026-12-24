import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import type {
  EnvVarStatusItem,
  RuntimeCredentialsPayload,
  SystemSettingsPayload,
} from '../types/hotel';

export interface FeedbackBanner {
  type: 'ok' | 'err' | 'info';
  text: string;
}

interface UseRuntimeCredentialsOptions {
  onSettingsSynced?: (nextSettingsPayload: SystemSettingsPayload) => void;
  onFeedback?: (feedback: FeedbackBanner | null) => void;
}

/**
 * Manages client state for the encrypted database-driven runtime credentials vault.
 * Draft values stay strictly in React memory and are cleared immediately after saving
 * so plaintext secrets are never persisted in browser storage.
 */
export function useRuntimeCredentials(options: UseRuntimeCredentialsOptions = {}) {
  const { onSettingsSynced, onFeedback } = options;

  const [vault, setVault] = useState<RuntimeCredentialsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [batchSaving, setBatchSaving] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [draftValues, setDraftValues] = useState<Record<string, string>>({});
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | EnvVarStatusItem['category']>('ALL');

  const loadVault = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.getRuntimeCredentials();
      setVault(data);
    } catch (err) {
      onFeedback?.({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load runtime credentials vault.',
      });
    } finally {
      setLoading(false);
    }
  }, [onFeedback]);

  useEffect(() => {
    void loadVault();
  }, [loadVault]);

  const setDraftValue = useCallback((key: string, value: string) => {
    setDraftValues((prev) => {
      if (!value) {
        if (!(key in prev)) return prev;
        const copy = { ...prev };
        delete copy[key];
        return copy;
      }
      return { ...prev, [key]: value };
    });
  }, []);

  const clearDraftValue = useCallback((key: string) => {
    setDraftValues((prev) => {
      if (!(key in prev)) return prev;
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });
  }, []);

  const clearAllDrafts = useCallback(() => {
    setDraftValues({});
  }, []);

  const dirtyKeys = useMemo(
    () => Object.keys(draftValues).filter((k) => draftValues[k].trim().length > 0),
    [draftValues]
  );

  const filteredCredentials = useMemo(() => {
    if (!vault) return [];
    if (categoryFilter === 'ALL') return vault.credentials;
    return vault.credentials.filter((c) => c.category === categoryFilter);
  }, [vault, categoryFilter]);

  const applyVaultResponse = useCallback(
    (res: RuntimeCredentialsPayload & { settingsPayload?: SystemSettingsPayload }) => {
      setVault({
        credentials: res.credentials,
        summary: res.summary,
        protectedKeys: res.protectedKeys,
      });
      if (res.settingsPayload) {
        onSettingsSynced?.(res.settingsPayload);
      }
    },
    [onSettingsSynced]
  );

  const saveOverride = useCallback(
    async (
      key: string,
      valueOverride?: string,
      meta?: {
        category?: EnvVarStatusItem['category'];
        label?: string;
        description?: string;
        isSecret?: boolean;
      }
    ) => {
      const val = (valueOverride ?? draftValues[key] ?? '').trim();
      if (!val) {
        onFeedback?.({ type: 'err', text: `Enter a value for ${key} before saving.` });
        return false;
      }
      setBusyKey(key);
      onFeedback?.(null);
      try {
        const res = await api.upsertRuntimeCredential(key, {
          value: val,
          ...meta,
        });
        applyVaultResponse(res);
        clearDraftValue(key);
        onFeedback?.({
          type: 'ok',
          text: `${res.savedKey} encrypted and injected into runtime immediately (fp:${res.keyFingerprint.slice(0, 8)}).`,
        });
        return true;
      } catch (err) {
        onFeedback?.({
          type: 'err',
          text: err instanceof Error ? err.message : `Unable to save override for ${key}.`,
        });
        return false;
      } finally {
        setBusyKey(null);
      }
    },
    [applyVaultResponse, clearDraftValue, draftValues, onFeedback]
  );

  const saveAllDrafts = useCallback(async () => {
    if (dirtyKeys.length === 0) return false;
    setBatchSaving(true);
    onFeedback?.(null);
    try {
      const items = dirtyKeys.map((key) => ({ key, value: draftValues[key].trim() }));
      const res = await api.batchUpsertRuntimeCredentials(items);
      applyVaultResponse(res);
      setDraftValues({});
      onFeedback?.({
        type: 'ok',
        text: `Applied ${res.savedKeys.length} encrypted credential override(s) live with zero restart: ${res.savedKeys.join(', ')}.`,
      });
      return true;
    } catch (err) {
      onFeedback?.({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to save staged credential overrides.',
      });
      return false;
    } finally {
      setBatchSaving(false);
    }
  }, [applyVaultResponse, dirtyKeys, draftValues, onFeedback]);

  const revertToEnv = useCallback(
    async (key: string) => {
      setBusyKey(key);
      onFeedback?.(null);
      try {
        const res = await api.deleteRuntimeCredential(key);
        applyVaultResponse(res);
        clearDraftValue(key);
        onFeedback?.({
          type: 'info',
          text: `Removed DB override for ${res.revertedKey}. Runtime now falls back to server environment variables.`,
        });
        return true;
      } catch (err) {
        onFeedback?.({
          type: 'err',
          text: err instanceof Error ? err.message : `Unable to revert ${key}.`,
        });
        return false;
      } finally {
        setBusyKey(null);
      }
    },
    [applyVaultResponse, clearDraftValue, onFeedback]
  );

  const reloadVault = useCallback(async () => {
    setReloading(true);
    onFeedback?.(null);
    try {
      const res = await api.reloadRuntimeCredentials();
      applyVaultResponse(res);
      onFeedback?.({
        type: 'ok',
        text: `Runtime credentials vault reloaded (${res.summary.dbOverrides} DB override(s) active, SDK clients refreshed).`,
      });
      return true;
    } catch (err) {
      onFeedback?.({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to reload runtime credentials vault.',
      });
      return false;
    } finally {
      setReloading(false);
    }
  }, [applyVaultResponse, onFeedback]);

  return {
    vault,
    credentials: filteredCredentials,
    loading,
    busyKey,
    batchSaving,
    reloading,
    draftValues,
    dirtyKeys,
    categoryFilter,
    setCategoryFilter,
    setDraftValue,
    clearDraftValue,
    clearAllDrafts,
    saveOverride,
    saveAllDrafts,
    revertToEnv,
    reloadVault,
    refreshVault: loadVault,
  };
}
