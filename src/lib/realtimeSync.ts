import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js';
import { getStoredToken } from './api';

export type LiveSyncMode = 'live-supabase' | 'live-sse' | 'reconnecting' | 'offline';

export interface RealtimeConfig {
  enabled: boolean;
  url: string | null;
  anonKey: string | null;
  tables: string[];
}

export interface DualSyncSubscriptionOptions {
  onSync: (source: 'sse' | 'supabase', payload?: unknown) => void;
  onStatusChange?: (status: { mode: LiveSyncMode; lastEventAt: string | null }) => void;
  debounceMs?: number;
}

let cachedSupabaseClient: SupabaseClient | null = null;
let cachedClientKey = '';

function getBrowserSupabaseClient(url: string, anonKey: string): SupabaseClient {
  const sig = `${url}::${anonKey}`;
  if (cachedSupabaseClient && cachedClientKey === sig) {
    return cachedSupabaseClient;
  }
  cachedClientKey = sig;
  cachedSupabaseClient = createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    realtime: {
      params: { eventsPerSecond: 5 },
    },
  });
  return cachedSupabaseClient;
}

/**
 * Fetches the safe anon-only Supabase Realtime config from the backend.
 * Service-role keys are NEVER transmitted to or stored in browser code.
 */
export async function fetchRealtimeConfig(): Promise<RealtimeConfig> {
  const token = getStoredToken();
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch('/api/sync/realtime-config', {
    credentials: 'include',
    headers,
  });
  if (!res.ok) {
    return { enabled: false, url: null, anonKey: null, tables: [] };
  }
  return (await res.json()) as RealtimeConfig;
}

/**
 * Dual-channel real-time subscription combining:
 *  1) Server SSE stream (/api/events) for immediate same-instance updates
 *  2) Supabase Realtime (postgres_changes) across all connected branches/departments
 *
 * Debounces burst events so dashboards refresh cleanly without thrashing or loops.
 */
export function subscribeToDualRealtimeSync(options: DualSyncSubscriptionOptions): () => void {
  const debounceMs = options.debounceMs ?? 350;
  let disposed = false;
  let sseLive = false;
  let supabaseLive = false;
  let lastEventAt: string | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSource: 'sse' | 'supabase' = 'sse';
  let lastPayload: unknown = undefined;
  let channel: RealtimeChannel | null = null;
  let clientRef: SupabaseClient | null = null;

  const emitStatus = () => {
    if (disposed) return;
    let mode: LiveSyncMode = 'reconnecting';
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      mode = 'offline';
    } else if (supabaseLive) {
      mode = 'live-supabase';
    } else if (sseLive) {
      mode = 'live-sse';
    } else {
      mode = 'reconnecting';
    }
    options.onStatusChange?.({ mode, lastEventAt });
  };

  const triggerSync = (source: 'sse' | 'supabase', payload?: unknown) => {
    if (disposed) return;
    lastSource = source;
    lastPayload = payload;
    lastEventAt = new Date().toISOString();
    emitStatus();
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      if (!disposed) {
        options.onSync(lastSource, lastPayload);
      }
    }, debounceMs);
  };

  // 1) Local server SSE subscription
  const source = new EventSource('/api/events');
  source.addEventListener('connected', () => {
    sseLive = true;
    emitStatus();
  });
  source.onopen = () => {
    sseLive = true;
    emitStatus();
  };
  source.onerror = () => {
    sseLive = false;
    emitStatus();
  };
  source.addEventListener('hotel_sync', (ev: MessageEvent) => {
    let parsed: unknown = undefined;
    try {
      parsed = JSON.parse(ev.data);
    } catch {
      parsed = undefined;
    }
    triggerSync('sse', parsed);
  });

  // 2) Supabase Realtime postgres_changes subscription (uses anon key only)
  void fetchRealtimeConfig()
    .then((cfg) => {
      if (disposed || !cfg.enabled || !cfg.url || !cfg.anonKey || cfg.tables.length === 0) {
        return;
      }
      clientRef = getBrowserSupabaseClient(cfg.url, cfg.anonKey);
      let ch = clientRef.channel(`gladmann-hms-sync-${Math.random().toString(36).slice(2, 8)}`);
      for (const table of cfg.tables) {
        ch = ch.on(
          'postgres_changes',
          { event: '*', schema: 'public', table },
          (changePayload) => {
            triggerSync('supabase', { table, changePayload });
          }
        );
      }
      channel = ch.subscribe((status) => {
        if (disposed) return;
        supabaseLive = status === 'SUBSCRIBED';
        emitStatus();
      });
    })
    .catch(() => {
      // Gracefully keep SSE active when Supabase Realtime is unreachable
    });

  const handleOnline = () => {
    emitStatus();
    triggerSync('sse', { reconnected: true });
  };
  const handleOffline = () => {
    sseLive = false;
    supabaseLive = false;
    emitStatus();
  };
  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);

  emitStatus();

  return () => {
    disposed = true;
    if (debounceTimer) clearTimeout(debounceTimer);
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('offline', handleOffline);
    source.close();
    if (channel && clientRef) {
      void clientRef.removeChannel(channel);
    }
  };
}
