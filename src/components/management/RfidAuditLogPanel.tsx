import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Clock,
  FileSpreadsheet,
  Pause,
  Play,
  Printer,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Users,
} from 'lucide-react';
import { api, subscribeToRfidEvents } from '../../lib/api';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import { formatLagosDateTime, getLagosToday } from '../../lib/format';
import type {
  ManagementStateSnapshot,
  RfidAccessEventType,
  RfidAccessLog,
  StaffUser,
} from '../../types/hotel';

interface RfidAuditLogPanelProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

type TimePreset = 'all' | '1h' | 'today' | '24h' | '7d' | 'custom';

const EVENT_TYPES: ('All' | RfidAccessEventType)[] = [
  'All',
  'Door Scan',
  'Keycard Issued',
  'Keycard Revoked',
  'Marked Lost',
  'Auto-Expired',
];

function toLocalInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function toIsoBoundary(localValue: string): string | undefined {
  if (!localValue) return undefined;
  const parsed = new Date(localValue);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString();
}

function matchesLogFilters(
  log: RfidAccessLog,
  filters: {
    staff: string;
    guest: string;
    from: string;
    to: string;
    result: string;
    eventType: string;
    q: string;
  }
): boolean {
  if (filters.staff) {
    const target = filters.staff.toLowerCase();
    const idMatch = (log.staffId || '').toLowerCase() === target;
    const nameMatch = (log.staffName || '').toLowerCase().includes(target);
    if (!idMatch && !nameMatch) return false;
  }
  if (filters.guest) {
    if (!(log.guestName || '').toLowerCase().includes(filters.guest.trim().toLowerCase())) {
      return false;
    }
  }
  if (filters.result !== 'All' && log.result !== filters.result) return false;
  if (filters.eventType !== 'All' && (log.eventType || 'Door Scan') !== filters.eventType) {
    return false;
  }
  if (filters.q.trim()) {
    const q = filters.q.trim().toLowerCase();
    const hay = [
      log.cardUid,
      log.roomNumber,
      log.guestName || '',
      log.staffName || '',
      log.staffRole || '',
      log.eventType || 'Door Scan',
      log.reason || '',
    ]
      .join(' ')
      .toLowerCase();
    if (!hay.includes(q)) return false;
  }
  if (filters.from) {
    const fromMs = new Date(filters.from).getTime();
    const ts = new Date(log.scannedAt).getTime();
    if (!Number.isNaN(fromMs) && (Number.isNaN(ts) || ts < fromMs)) return false;
  }
  if (filters.to) {
    const toMs = new Date(filters.to).getTime();
    const ts = new Date(log.scannedAt).getTime();
    if (!Number.isNaN(toMs) && (Number.isNaN(ts) || ts > toMs)) return false;
  }
  return true;
}

export const RfidAuditLogPanel: React.FC<RfidAuditLogPanelProps> = ({
  state,
  user,
  onRefresh,
}) => {
  const today = getLagosToday();

  const [staffFilter, setStaffFilter] = useState('');
  const [guestFilter, setGuestFilter] = useState('');
  const [timePreset, setTimePreset] = useState<TimePreset>('all');
  const [fromLocal, setFromLocal] = useState('');
  const [toLocal, setToLocal] = useState('');
  const [resultFilter, setResultFilter] = useState<'All' | 'Granted' | 'Denied'>('All');
  const [eventTypeFilter, setEventTypeFilter] = useState<'All' | RfidAccessEventType>('All');
  const [searchQuery, setSearchQuery] = useState('');

  const [logs, setLogs] = useState<RfidAccessLog[]>(state.rfidAccessLogs || []);
  const [allCount, setAllCount] = useState<number>((state.rfidAccessLogs || []).length);
  const [staffFacets, setStaffFacets] = useState<{ id: string; name: string; role: string }[]>([]);
  const [guestFacets, setGuestFacets] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const [liveEnabled, setLiveEnabled] = useState(true);
  const [streamStatus, setStreamStatus] = useState<'live' | 'reconnecting'>('live');
  const [queuedLiveCount, setQueuedLiveCount] = useState(0);
  const [lastSyncedAt, setLastSyncedAt] = useState<string>(new Date().toISOString());
  const [recentIncomingIds, setRecentIncomingIds] = useState<Record<string, boolean>>({});

  const liveEnabledRef = useRef(liveEnabled);
  liveEnabledRef.current = liveEnabled;

  const activeFilters = useMemo(
    () => ({
      staff: staffFilter,
      guest: guestFilter,
      from: toIsoBoundary(fromLocal) || '',
      to: toIsoBoundary(toLocal) || '',
      result: resultFilter,
      eventType: eventTypeFilter,
      q: searchQuery,
    }),
    [staffFilter, guestFilter, fromLocal, toLocal, resultFilter, eventTypeFilter, searchQuery]
  );

  const activeFiltersRef = useRef(activeFilters);
  activeFiltersRef.current = activeFilters;

  const fetchLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getRfidAccessLogs({
        staff: activeFiltersRef.current.staff || undefined,
        guest: activeFiltersRef.current.guest || undefined,
        from: activeFiltersRef.current.from || undefined,
        to: activeFiltersRef.current.to || undefined,
        result: activeFiltersRef.current.result,
        eventType: activeFiltersRef.current.eventType,
        q: activeFiltersRef.current.q || undefined,
        limit: 250,
      });
      setLogs(res.logs);
      setAllCount(res.allCount);
      setStaffFacets(res.staffMembers);
      setGuestFacets(res.guests);
      setLastSyncedAt(res.serverTime || new Date().toISOString());
      setQueuedLiveCount(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load RFID audit logs.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchLogs();
    }, 140);
    return () => window.clearTimeout(timer);
  }, [
    fetchLogs,
    activeFilters.staff,
    activeFilters.guest,
    activeFilters.from,
    activeFilters.to,
    activeFilters.result,
    activeFilters.eventType,
    activeFilters.q,
  ]);

  useEffect(() => {
    const unsubscribe = subscribeToRfidEvents({
      onConnectionChange: (status) => {
        setStreamStatus(status);
      },
      onRfidEvent: (incomingLog) => {
        if (!liveEnabledRef.current) {
          setQueuedLiveCount((prev) => prev + 1);
          return;
        }
        setLastSyncedAt(new Date().toISOString());
        setAllCount((prev) => prev + 1);
        if (incomingLog.guestName) {
          setGuestFacets((prev) =>
            prev.includes(incomingLog.guestName!)
              ? prev
              : [...prev, incomingLog.guestName!].sort((a, b) => a.localeCompare(b))
          );
        }
        if (matchesLogFilters(incomingLog, activeFiltersRef.current)) {
          setLogs((prev) => {
            if (prev.some((item) => item.id === incomingLog.id)) return prev;
            return [incomingLog, ...prev].slice(0, 250);
          });
          setRecentIncomingIds((prev) => ({ ...prev, [incomingLog.id]: true }));
          window.setTimeout(() => {
            setRecentIncomingIds((prev) => {
              const next = { ...prev };
              delete next[incomingLog.id];
              return next;
            });
          }, 5000);
        }
      },
      onSync: () => {
        if (liveEnabledRef.current) {
          void fetchLogs();
        }
      },
    });
    return unsubscribe;
  }, [fetchLogs]);

  const applyTimePreset = (preset: TimePreset) => {
    setTimePreset(preset);
    const now = new Date();
    if (preset === 'all') {
      setFromLocal('');
      setToLocal('');
      return;
    }
    if (preset === '1h') {
      const start = new Date(now.getTime() - 60 * 60 * 1000);
      setFromLocal(toLocalInputValue(start));
      setToLocal(toLocalInputValue(now));
      return;
    }
    if (preset === 'today') {
      setFromLocal(`${today}T00:00`);
      setToLocal(toLocalInputValue(now));
      return;
    }
    if (preset === '24h') {
      const start = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      setFromLocal(toLocalInputValue(start));
      setToLocal(toLocalInputValue(now));
      return;
    }
    if (preset === '7d') {
      const start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      setFromLocal(toLocalInputValue(start));
      setToLocal(toLocalInputValue(now));
    }
  };

  const resetFilters = () => {
    setStaffFilter('');
    setGuestFilter('');
    setTimePreset('all');
    setFromLocal('');
    setToLocal('');
    setResultFilter('All');
    setEventTypeFilter('All');
    setSearchQuery('');
  };

  const hasActiveFilters = Boolean(
    staffFilter ||
      guestFilter ||
      fromLocal ||
      toLocal ||
      resultFilter !== 'All' ||
      eventTypeFilter !== 'All' ||
      searchQuery.trim()
  );

  const staffOptions = useMemo(() => {
    const map = new Map<string, { id: string; name: string; role: string }>();
    for (const s of staffFacets) map.set(s.id, s);
    for (const s of state.staffUsers || []) {
      if (!map.has(s.id)) map.set(s.id, { id: s.id, name: s.name, role: s.role });
    }
    for (const log of state.rfidAccessLogs || []) {
      if (log.staffName) {
        const key = log.staffId || log.staffName;
        if (!map.has(key)) {
          map.set(key, {
            id: key,
            name: log.staffName,
            role: log.staffRole || 'Staff',
          });
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [staffFacets, state.staffUsers, state.rfidAccessLogs]);

  const guestOptions = useMemo(() => {
    const set = new Set<string>(guestFacets);
    for (const log of state.rfidAccessLogs || []) {
      if (log.guestName) set.add(log.guestName);
    }
    for (const r of state.reservations || []) {
      if (r.guestName) set.add(r.guestName);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [guestFacets, state.rfidAccessLogs, state.reservations]);

  const stats = useMemo(() => {
    let granted = 0;
    let denied = 0;
    const rooms = new Set<string>();
    for (const log of logs) {
      if (log.result === 'Granted') granted += 1;
      else denied += 1;
      if (log.roomNumber && log.roomNumber !== 'N/A') rooms.add(log.roomNumber);
    }
    return { total: logs.length, granted, denied, roomsAudited: rooms.size };
  }, [logs]);

  const handleToggleLive = () => {
    const next = !liveEnabled;
    setLiveEnabled(next);
    if (next && queuedLiveCount > 0) {
      void fetchLogs();
    }
  };

  const handleManualRefresh = async () => {
    await Promise.all([fetchLogs(), onRefresh()]);
  };

  const handlePrint = () => {
    printDocument({
      format: 'invoice',
      title: 'RFID Room Access Control Audit Trail',
      docRef: `RFID-AUDIT-${today}`,
      issuedBy: user.name,
      meta: [
        { label: 'Events Shown', value: `${logs.length} of ${allCount}` },
        { label: 'Staff Filter', value: staffOptions.find((s) => s.id === staffFilter)?.name || staffFilter || 'All Staff' },
        { label: 'Guest Filter', value: guestFilter || 'All Guests' },
        { label: 'Window', value: fromLocal || toLocal ? `${fromLocal || 'Start'} → ${toLocal || 'Now'}` : 'All Recorded' },
      ],
      columns: [
        { header: 'Timestamp (WAT)' },
        { header: 'Event Type' },
        { header: 'Room' },
        { header: 'Card UID' },
        { header: 'Guest' },
        { header: 'Staff Member' },
        { header: 'Result' },
        { header: 'Reason' },
      ],
      rows: logs.map((l) => [
        formatLagosDateTime(l.scannedAt),
        l.eventType || 'Door Scan',
        l.roomNumber,
        l.cardUid,
        l.guestName || '—',
        l.staffName ? `${l.staffName}${l.staffRole ? ` (${l.staffRole})` : ''}` : '—',
        l.result,
        l.reason,
      ]),
    });
  };

  const handleExportExcel = () => {
    exportToExcel(
      `gladmann_rfid_audit_log_${today}`,
      'RFID Audit Trail',
      [
        { header: 'Audit ID', value: (l) => l.id },
        { header: 'Timestamp (WAT)', value: (l) => formatLagosDateTime(l.scannedAt) },
        { header: 'ISO Timestamp', value: (l) => l.scannedAt },
        { header: 'Event Type', value: (l) => l.eventType || 'Door Scan' },
        { header: 'Card UID', value: (l) => l.cardUid },
        { header: 'Room', value: (l) => l.roomNumber },
        { header: 'Guest Name', value: (l) => l.guestName || '—' },
        { header: 'Staff Member', value: (l) => l.staffName || '—' },
        { header: 'Staff Role', value: (l) => l.staffRole || '—' },
        { header: 'Result', value: (l) => l.result },
        { header: 'Details / Reason', value: (l) => l.reason },
      ],
      logs
    );
  };

  return (
    <div className="bg-white border border-slate-200 rounded-lg">
      {/* Header & Live Stream Controls */}
      <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-sm font-semibold text-[#0B192C]">
              Real-Time RFID Room Access Audit Log
            </h3>
            <span className="text-slate-300">·</span>
            <span
              className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                !liveEnabled
                  ? 'text-amber-700'
                  : streamStatus === 'live'
                    ? 'text-emerald-700'
                    : 'text-amber-700'
              }`}
            >
              <Radio className="w-3.5 h-3.5" />
              {!liveEnabled
                ? `Stream Paused${queuedLiveCount > 0 ? ` (${queuedLiveCount} queued)` : ''}`
                : streamStatus === 'live'
                  ? 'Live Stream Connected'
                  : 'Reconnecting Stream...'}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
            Last synced: {formatLagosDateTime(lastSyncedAt)} WAT · Showing {logs.length} of {allCount} events
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleToggleLive}
            className="inline-flex items-center gap-1.5 h-8 px-3 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
          >
            {liveEnabled ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {liveEnabled ? 'Pause Live' : queuedLiveCount > 0 ? `Resume (${queuedLiveCount})` : 'Resume Live'}
          </button>
          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1.5 h-8 px-3 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={handlePrint}
            className="inline-flex items-center gap-1.5 h-8 px-3 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            Print
          </button>
          <button
            type="button"
            onClick={handleExportExcel}
            className="inline-flex items-center gap-1.5 h-8 px-3 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
            Excel
          </button>
        </div>
      </div>

      {/* Summary KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 border-b border-slate-200 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 bg-slate-50/50">
        <div className="px-5 py-3">
          <p className="text-[11px] uppercase tracking-wider text-slate-500 font-medium">
            Matching Events
          </p>
          <p className="text-lg font-bold text-[#0B192C] font-mono tabular-nums mt-0.5">
            {stats.total}
          </p>
        </div>
        <div className="px-5 py-3">
          <p className="text-[11px] uppercase tracking-wider text-slate-500 font-medium">
            Access Granted
          </p>
          <p className="text-lg font-bold text-emerald-700 font-mono tabular-nums mt-0.5 flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            {stats.granted}
          </p>
        </div>
        <div className="px-5 py-3">
          <p className="text-[11px] uppercase tracking-wider text-slate-500 font-medium">
            Access Denied / Revoked
          </p>
          <p className="text-lg font-bold text-rose-700 font-mono tabular-nums mt-0.5 flex items-center gap-1.5">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            {stats.denied}
          </p>
        </div>
        <div className="px-5 py-3">
          <p className="text-[11px] uppercase tracking-wider text-slate-500 font-medium">
            Rooms Audited
          </p>
          <p className="text-lg font-bold text-[#0B192C] font-mono tabular-nums mt-0.5">
            {stats.roomsAudited}
          </p>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="px-5 py-4 border-b border-slate-200 space-y-3 bg-white">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              Staff Member
            </label>
            <div className="relative">
              <UserCheck className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <select
                value={staffFilter}
                onChange={(e) => setStaffFilter(e.target.value)}
                aria-label="Filter by staff member"
                className="w-full h-9 pl-8 pr-2.5 border border-slate-300 rounded bg-white text-[#0B192C]"
              >
                <option value="">All Staff Members</option>
                {staffOptions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.role})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              Guest Name
            </label>
            <div className="relative">
              <Users className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                list="rfid-audit-guest-options"
                value={guestFilter}
                onChange={(e) => setGuestFilter(e.target.value)}
                placeholder="Filter by guest name..."
                aria-label="Filter by guest name"
                className="w-full h-9 pl-8 pr-2.5 border border-slate-300 rounded bg-white text-[#0B192C]"
              />
              <datalist id="rfid-audit-guest-options">
                {guestOptions.map((g) => (
                  <option key={g} value={g} />
                ))}
              </datalist>
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              Event Type
            </label>
            <select
              value={eventTypeFilter}
              onChange={(e) => setEventTypeFilter(e.target.value as 'All' | RfidAccessEventType)}
              aria-label="Filter by event type"
              className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white text-[#0B192C]"
            >
              {EVENT_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type === 'All' ? 'All Event Types' : type}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              Card UID, Room, or Reason
            </label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search UID, room 201, reason..."
                aria-label="Search RFID audit logs"
                className="w-full h-9 pl-8 pr-2.5 border border-slate-300 rounded bg-white text-[#0B192C]"
              />
            </div>
          </div>
        </div>

        {/* Timestamp Range & Result Controls */}
        <div className="flex flex-wrap items-end justify-between gap-3 pt-1 text-xs">
          <div className="flex flex-wrap items-end gap-2.5">
            <div>
              <span className="block text-[11px] font-medium text-slate-600 mb-1">
                Timestamp Window
              </span>
              <div className="inline-flex border border-slate-300 rounded overflow-hidden">
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: '1h', label: '1H' },
                    { id: 'today', label: 'Today' },
                    { id: '24h', label: '24H' },
                    { id: '7d', label: '7D' },
                  ] as const
                ).map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyTimePreset(preset.id)}
                    className={`h-8 px-2.5 text-xs font-medium border-r last:border-r-0 border-slate-300 cursor-pointer ${
                      timePreset === preset.id
                        ? 'bg-[#0B192C] text-white'
                        : 'bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                From Timestamp
              </label>
              <div className="relative">
                <Clock className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="datetime-local"
                  value={fromLocal}
                  onChange={(e) => {
                    setTimePreset('custom');
                    setFromLocal(e.target.value);
                  }}
                  aria-label="Filter from timestamp"
                  className="h-8 pl-8 pr-2 border border-slate-300 rounded bg-white font-mono text-[11px] text-[#0B192C]"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                To Timestamp
              </label>
              <input
                type="datetime-local"
                value={toLocal}
                onChange={(e) => {
                  setTimePreset('custom');
                  setToLocal(e.target.value);
                }}
                aria-label="Filter to timestamp"
                className="h-8 px-2.5 border border-slate-300 rounded bg-white font-mono text-[11px] text-[#0B192C]"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <div>
              <span className="block text-[11px] font-medium text-slate-600 mb-1">
                Result
              </span>
              <div className="inline-flex border border-slate-300 rounded overflow-hidden">
                {(['All', 'Granted', 'Denied'] as const).map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => setResultFilter(opt)}
                    className={`h-8 px-3 text-xs font-medium border-r last:border-r-0 border-slate-300 cursor-pointer ${
                      resultFilter === opt
                        ? 'bg-[#0B192C] text-white'
                        : 'bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {opt}
                  </button>
                ))}
              </div>
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 h-8 px-3 border border-slate-300 rounded text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Clear
              </button>
            )}
          </div>
        </div>
      </div>

      {error && (
        <div className="px-5 py-3 bg-rose-50 border-b border-rose-200 text-xs text-rose-800 flex items-center justify-between gap-2">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void fetchLogs()}
            className="font-semibold underline cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Audit Log Table */}
      <div className="overflow-x-auto">
        {loading && logs.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Loading RFID room access audit records...
          </div>
        ) : logs.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-semibold text-[#0B192C]">
              {hasActiveFilters
                ? 'No RFID access events match the active filters'
                : 'No RFID room access events recorded yet'}
            </p>
            <p className="text-xs text-slate-500">
              {hasActiveFilters
                ? 'Try widening the timestamp range or clearing the staff/guest filter.'
                : 'Door scans, keycard encodings, revocations, and auto-expiries will stream here in real time.'}
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="mt-2 inline-flex items-center gap-1.5 h-8 px-3 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Reset all filters
              </button>
            )}
          </div>
        ) : (
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-left text-slate-500">
                <th className="py-2.5 pl-4 pr-2 w-7" aria-label="Expand row" />
                <th className="py-2.5 pr-3">Timestamp (WAT)</th>
                <th className="py-2.5 pr-3">Event</th>
                <th className="py-2.5 pr-3">Room & Card UID</th>
                <th className="py-2.5 pr-3">Guest</th>
                <th className="py-2.5 pr-3">Staff Member</th>
                <th className="py-2.5 pr-3">Result</th>
                <th className="py-2.5 pr-4">Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {logs.map((log) => {
                const isExpanded = expandedId === log.id;
                const isNew = Boolean(recentIncomingIds[log.id]);
                const eventLabel = log.eventType || 'Door Scan';
                return (
                  <React.Fragment key={log.id}>
                    <tr
                      className={`h-10 transition-colors ${
                        isNew ? 'bg-emerald-50/60' : 'hover:bg-slate-50/70'
                      }`}
                    >
                      <td className="py-2 pl-4 pr-2">
                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? null : log.id)}
                          className="p-0.5 text-slate-400 hover:text-[#0B192C] cursor-pointer"
                          aria-label={isExpanded ? 'Collapse audit details' : 'Expand audit details'}
                        >
                          {isExpanded ? (
                            <ChevronDown className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </td>
                      <td className="py-2 pr-3 font-mono tabular-nums text-[11px] text-slate-600 whitespace-nowrap">
                        {formatLagosDateTime(log.scannedAt)}
                      </td>
                      <td className="py-2 pr-3 font-medium text-[#0B192C] whitespace-nowrap">
                        {eventLabel}
                      </td>
                      <td className="py-2 pr-3 font-mono tabular-nums whitespace-nowrap">
                        <span className="font-semibold text-[#0B192C]">
                          {log.roomNumber === 'N/A' ? 'N/A' : `Rm ${log.roomNumber}`}
                        </span>
                        <span className="text-slate-400 mx-1.5">·</span>
                        <span className="text-slate-600">{log.cardUid}</span>
                      </td>
                      <td className="py-2 pr-3 text-[#0B192C] whitespace-nowrap">
                        {log.guestName || <span className="text-slate-400">Unassigned</span>}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        {log.staffName ? (
                          <span>
                            <span className="font-medium text-[#0B192C]">{log.staffName}</span>
                            {log.staffRole && (
                              <span className="text-slate-500"> · {log.staffRole}</span>
                            )}
                          </span>
                        ) : (
                          <span className="text-slate-400">Door Reader</span>
                        )}
                      </td>
                      <td
                        className={`py-2 pr-3 font-semibold whitespace-nowrap ${
                          log.result === 'Granted' ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {log.result}
                      </td>
                      <td className="py-2 pr-4 text-slate-600 max-w-xs truncate" title={log.reason}>
                        {log.reason}
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr className="bg-slate-50/90">
                        <td colSpan={8} className="px-5 py-3 text-[11px] text-slate-600">
                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                            <div>
                              <span className="text-slate-400 block">Audit Event ID</span>
                              <span className="font-mono font-semibold text-[#0B192C]">{log.id}</span>
                            </div>
                            <div>
                              <span className="text-slate-400 block">Staff ID & Role</span>
                              <span className="font-medium text-[#0B192C]">
                                {log.staffName || 'Door Reader'}
                                {log.staffId ? ` (${log.staffId})` : ''}
                                {log.staffRole ? ` · ${log.staffRole}` : ''}
                              </span>
                            </div>
                            <div>
                              <span className="text-slate-400 block">ISO Timestamp</span>
                              <span className="font-mono text-[#0B192C]">{log.scannedAt}</span>
                            </div>
                            <div>
                              <span className="text-slate-400 block">Branch Scope</span>
                              <span className="font-mono text-[#0B192C]">{log.branchId || 'br_vi'}</span>
                            </div>
                            <div className="sm:col-span-2 lg:col-span-4">
                              <span className="text-slate-400 block">Full Audit Reason</span>
                              <span className="text-[#0B192C]">{log.reason}</span>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
