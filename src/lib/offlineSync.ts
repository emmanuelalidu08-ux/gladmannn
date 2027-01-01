import { useCallback, useEffect, useState } from 'react';
import { getStoredCsrf, getStoredToken } from './api';
import type { LiveSyncMode } from './realtimeSync';

const QUEUE_STORAGE_KEY = 'gladmann_offline_queue_v1';

export type OfflineActionType = 'reservation_note' | 'queued_operation' | 'audit_ping';

export interface OfflineQueueItem {
  id: string;
  idempotencyKey: string;
  actionType: OfflineActionType;
  label: string;
  payload: Record<string, unknown>;
  expectedDbVersion: number | null;
  queuedAt: string;
  attempts: number;
  status: 'pending' | 'syncing' | 'conflict' | 'failed';
  lastError: string | null;
  conflictServerSnapshot?: Record<string, unknown> | null;
}

type QueueListener = (items: OfflineQueueItem[]) => void;
const listeners = new Set<QueueListener>();

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `idem_${crypto.randomUUID()}`;
  }
  return `idem_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

export function readOfflineQueue(): OfflineQueueItem[] {
  try {
    const raw = window.localStorage.getItem(QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OfflineQueueItem[]) : [];
  } catch {
    return [];
  }
}

function writeOfflineQueue(items: OfflineQueueItem[]): void {
  try {
    window.localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
  for (const listener of listeners) {
    try {
      listener(items);
    } catch {
      // Ignore listener errors
    }
  }
}

export function subscribeOfflineQueue(listener: QueueListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function enqueueOfflineAction(params: {
  actionType: OfflineActionType;
  label: string;
  payload: Record<string, unknown>;
  expectedDbVersion?: number | null;
  idempotencyKey?: string;
}): OfflineQueueItem {
  const item: OfflineQueueItem = {
    id: `oq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    idempotencyKey: params.idempotencyKey || generateIdempotencyKey(),
    actionType: params.actionType,
    label: params.label.slice(0, 120),
    payload: params.payload,
    expectedDbVersion: params.expectedDbVersion ?? null,
    queuedAt: new Date().toISOString(),
    attempts: 0,
    status: 'pending',
    lastError: null,
    conflictServerSnapshot: null,
  };
  const next = [...readOfflineQueue(), item];
  writeOfflineQueue(next);
  return item;
}

export function removeOfflineQueueItem(id: string): void {
  writeOfflineQueue(readOfflineQueue().filter((i) => i.id !== id));
}

export function clearResolvedOrDiscardConflict(id: string): void {
  removeOfflineQueueItem(id);
}

let flushInFlight = false;

async function sendReplayRequest(
  item: OfflineQueueItem,
  resolution?: string
): Promise<{ status: number; data: Record<string, any> }> {
  const token = getStoredToken();
  const csrf = getStoredCsrf();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Idempotency-Key': item.idempotencyKey,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (csrf) headers['X-CSRF-Token'] = csrf;

  const res = await fetch('/api/staff/sync/replay', {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify({
      idempotencyKey: item.idempotencyKey,
      actionType: item.actionType,
      payload: item.payload,
      expectedDbVersion: item.expectedDbVersion,
      queuedAt: item.queuedAt,
      resolution: resolution || undefined,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  return { status: res.status, data };
}

/**
 * Automatically flushes pending offline actions in FIFO order once online.
 * Duplicate prevention is guaranteed server-side via idempotencyKey.
 * 409 Conflicts pause safely for authorized user resolution (never silently overwrite).
 */
export async function flushOfflineQueue(): Promise<{
  synced: number;
  duplicatesPrevented: number;
  conflicts: number;
  failed: number;
}> {
  if (flushInFlight || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return { synced: 0, duplicatesPrevented: 0, conflicts: 0, failed: 0 };
  }
  flushInFlight = true;
  let synced = 0;
  let duplicatesPrevented = 0;
  let conflicts = 0;
  let failed = 0;

  try {
    const queue = readOfflineQueue();
    const remaining: OfflineQueueItem[] = [];

    for (const item of queue) {
      if (item.status === 'conflict') {
        remaining.push(item);
        conflicts += 1;
        continue;
      }
      try {
        const { status, data } = await sendReplayRequest(item);
        if (status >= 200 && status < 300) {
          if (data.duplicate) duplicatesPrevented += 1;
          else synced += 1;
        } else if (status === 409 || data.conflict) {
          remaining.push({
            ...item,
            attempts: item.attempts + 1,
            status: 'conflict',
            lastError: data.error || 'Conflict detected with newer server data.',
            conflictServerSnapshot: data.serverSnapshot || null,
          });
          conflicts += 1;
        } else {
          remaining.push({
            ...item,
            attempts: item.attempts + 1,
            status: 'failed',
            lastError: data.error || `Replay failed (${status}).`,
          });
          failed += 1;
        }
      } catch (err) {
        remaining.push({
          ...item,
          attempts: item.attempts + 1,
          status: 'pending',
          lastError: err instanceof Error ? err.message : 'Network unavailable.',
        });
        failed += 1;
      }
    }

    writeOfflineQueue(remaining);
  } finally {
    flushInFlight = false;
  }

  return { synced, duplicatesPrevented, conflicts, failed };
}

export async function resolveQueueConflict(
  id: string,
  decision: 'keep_server' | 'merge_note'
): Promise<{ ok: boolean; message: string }> {
  const item = readOfflineQueue().find((i) => i.id === id);
  if (!item) return { ok: false, message: 'Queued item not found.' };
  if (decision === 'keep_server') {
    removeOfflineQueueItem(id);
    return { ok: true, message: 'Kept current server version; queued change discarded safely.' };
  }
  const { status, data } = await sendReplayRequest(item, 'merge_note');
  if (status >= 200 && status < 300) {
    removeOfflineQueueItem(id);
    return { ok: true, message: data.message || 'Merged offline note safely with server record.' };
  }
  return { ok: false, message: data.error || 'Unable to merge conflicted record.' };
}

export function useSyncAndOfflineStatus(liveMode: LiveSyncMode) {
  const [online, setOnline] = useState<boolean>(
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  const [queue, setQueue] = useState<OfflineQueueItem[]>(() => readOfflineQueue());
  const [flushing, setFlushing] = useState(false);

  const flushNow = useCallback(async () => {
    setFlushing(true);
    try {
      return await flushOfflineQueue();
    } finally {
      setFlushing(false);
    }
  }, []);

  useEffect(() => {
    const unsub = subscribeOfflineQueue((items) => setQueue(items));
    const onOnline = () => {
      setOnline(true);
      void flushNow();
    };
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      unsub();
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [flushNow]);

  const pendingCount = queue.filter((q) => q.status === 'pending' || q.status === 'syncing').length;
  const conflictCount = queue.filter((q) => q.status === 'conflict').length;
  const failedCount = queue.filter((q) => q.status === 'failed').length;

  return {
    online,
    liveMode: online ? liveMode : 'offline',
    queue,
    pendingCount,
    conflictCount,
    failedCount,
    flushing,
    flushNow,
    resolveConflict: resolveQueueConflict,
    discardItem: removeOfflineQueueItem,
  };
}
