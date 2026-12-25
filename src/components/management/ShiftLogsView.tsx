import React, { useMemo, useState } from 'react';
import {
  CheckSquare,
  ClipboardCheck,
  Edit3,
  FileSpreadsheet,
  Printer,
  RotateCcw,
  UserPlus,
} from 'lucide-react';
import { api } from '../../lib/api';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import {
  formatLagosDateTime,
  getLagosShiftDate,
  OPERATIONAL_UNITS,
  SHIFT_PERIODS,
} from '../../lib/format';
import {
  getEffectiveStaffUnit,
  getSupervisorScope,
  isStaffInSupervisorScope,
} from '../../lib/supervisorScope';
import type {
  ManagementStateSnapshot,
  OperationalUnitName,
  ShiftLogEntry,
  StaffUser,
  SupervisorUnit,
} from '../../types/hotel';
import { DepartmentShiftSummaryMatrix } from './DepartmentShiftSummaryMatrix';

interface ShiftLogsViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

function defaultUnitForUser(user: StaffUser): OperationalUnitName {
  if (user.assignedUnit && OPERATIONAL_UNITS.includes(user.assignedUnit)) {
    return user.assignedUnit;
  }
  const supMap: Partial<Record<SupervisorUnit, OperationalUnitName>> = {
    'Front Desk & Rooms': 'Front Desk',
    'Restaurant & Bar POS': 'Main Restaurant',
    'Laundry Desk': 'Laundry Desk',
    Housekeeping: 'Housekeeping',
    'Inventory & Store': 'Inventory & Store',
    'Finance & Accounts': 'Finance & Accounts',
  };
  if (user.supervisorUnit && supMap[user.supervisorUnit]) {
    return supMap[user.supervisorUnit]!;
  }
  return 'Front Desk';
}

function getEffectiveUnit(staff: StaffUser): OperationalUnitName {
  return getEffectiveStaffUnit(staff);
}

export const ShiftLogsView: React.FC<ShiftLogsViewProps> = ({ state, user, onRefresh }) => {
  const today = getLagosShiftDate();
  const isSupervisor = user.role === 'Supervisor';
  const supScope = useMemo(
    () => (isSupervisor ? getSupervisorScope(user.supervisorUnit) : null),
    [isSupervisor, user.supervisorUnit]
  );
  const allowedUnits = useMemo<OperationalUnitName[]>(
    () => (supScope ? supScope.operationalUnits : OPERATIONAL_UNITS),
    [supScope]
  );
  const singleLockedUnit = supScope && allowedUnits.length === 1 ? allowedUnits[0] : null;

  const shiftLogs = useMemo(() => {
    const raw = state.shiftLogs || [];
    if (!supScope) return raw;
    return raw.filter((l) => supScope.operationalUnits.includes(l.unit));
  }, [state.shiftLogs, supScope]);

  const activeStaff = useMemo(() => {
    const raw = state.staffUsers.filter((s) => s.active);
    if (!supScope) return raw;
    return raw.filter((s) => s.id === user.id || isStaffInSupervisorScope(s, supScope));
  }, [state.staffUsers, supScope, user.id]);

  // Filter state
  const [dateFilter, setDateFilter] = useState<string>('');
  const [personnelFilter, setPersonnelFilter] = useState<string>('All');
  const [unitFilter, setUnitFilter] = useState<string>(() => singleLockedUnit || 'All');
  const [statusFilter, setStatusFilter] = useState<string>('All');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Create / Edit Shift Log state
  const [editingLogId, setEditingLogId] = useState<string | null>(null);
  const [logDate, setLogDate] = useState<string>(today);
  const [shiftPeriod, setShiftPeriod] = useState<string>(SHIFT_PERIODS[0]);
  const [unit, setUnit] = useState<OperationalUnitName>(() => {
    const def = defaultUnitForUser(user);
    return allowedUnits.includes(def) ? def : allowedUnits[0];
  });
  const [selectedStaffIds, setSelectedStaffIds] = useState<string[]>([]);
  const [syncStaffUnit, setSyncStaffUnit] = useState<boolean>(true);
  const [title, setTitle] = useState<string>('');
  const [activities, setActivities] = useState<string>('');
  const [handoverNotes, setHandoverNotes] = useState<string>('');
  const [logStatus, setLogStatus] = useState<'Active' | 'Handed Over' | 'Reviewed'>('Active');
  const [staffSearch, setStaffSearch] = useState<string>('');

  // Quick Unit Assignment state
  const [assignStaffId, setAssignStaffId] = useState<string>(() => activeStaff[0]?.id || '');
  const [assignUnit, setAssignUnit] = useState<OperationalUnitName>(() => {
    const def = defaultUnitForUser(user);
    return allowedUnits.includes(def) ? def : allowedUnits[0];
  });
  const [assignShift, setAssignShift] = useState<string>(SHIFT_PERIODS[0]);
  const [rosterUnitFilter, setRosterUnitFilter] = useState<string>(() => singleLockedUnit || 'All');

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const canManage =
    user.role === 'Super Administrator' ||
    user.role === 'Administrator' ||
    user.role === 'Supervisor';

  const personnelOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of activeStaff) {
      map.set(s.id, `${s.name} (${s.staffCode} · ${getEffectiveUnit(s)})`);
    }
    for (const log of shiftLogs) {
      log.assignedStaffIds.forEach((sid, idx) => {
        if (!map.has(sid)) {
          map.set(sid, log.assignedStaffNames[idx] || sid);
        }
      });
    }
    return Array.from(map.entries()).map(([id, label]) => ({ id, label }));
  }, [activeStaff, shiftLogs]);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return shiftLogs.filter((entry) => {
      if (dateFilter && entry.logDate !== dateFilter) return false;
      if (personnelFilter !== 'All' && !entry.assignedStaffIds.includes(personnelFilter)) return false;
      if (unitFilter !== 'All' && entry.unit !== unitFilter) return false;
      if (statusFilter !== 'All' && entry.status !== statusFilter) return false;
      if (q) {
        const hay = `${entry.logRef} ${entry.title} ${entry.activities} ${entry.handoverNotes} ${entry.unit} ${entry.assignedStaffNames.join(' ')} ${entry.recordedByName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [shiftLogs, dateFilter, personnelFilter, unitFilter, statusFilter, searchQuery]);

  const metrics = useMemo(() => {
    const uniquePersonnel = new Set<string>();
    let activeCount = 0;
    let handedOrReviewed = 0;
    for (const l of filteredLogs) {
      if (l.status === 'Active') activeCount++;
      else handedOrReviewed++;
      for (const sid of l.assignedStaffIds) uniquePersonnel.add(sid);
    }
    return {
      total: filteredLogs.length,
      active: activeCount,
      uniqueStaff: uniquePersonnel.size,
      completed: handedOrReviewed,
    };
  }, [filteredLogs]);

  const filteredPickableStaff = useMemo(() => {
    const q = staffSearch.trim().toLowerCase();
    if (!q) return activeStaff;
    return activeStaff.filter((s) =>
      `${s.name} ${s.staffCode} ${s.role} ${getEffectiveUnit(s)}`.toLowerCase().includes(q)
    );
  }, [activeStaff, staffSearch]);

  const filteredRoster = useMemo(() => {
    return activeStaff.filter((s) =>
      rosterUnitFilter === 'All' ? true : getEffectiveUnit(s) === rosterUnitFilter
    );
  }, [activeStaff, rosterUnitFilter]);

  const toggleStaffSelection = (staffId: string) => {
    setSelectedStaffIds((prev) =>
      prev.includes(staffId) ? prev.filter((id) => id !== staffId) : [...prev, staffId]
    );
  };

  const resetForm = () => {
    setEditingLogId(null);
    setLogDate(today);
    setShiftPeriod(SHIFT_PERIODS[0]);
    const def = defaultUnitForUser(user);
    setUnit(allowedUnits.includes(def) ? def : allowedUnits[0]);
    setSelectedStaffIds([]);
    setSyncStaffUnit(true);
    setTitle('');
    setActivities('');
    setHandoverNotes('');
    setLogStatus('Active');
  };

  const startEditingLog = (entry: ShiftLogEntry) => {
    setEditingLogId(entry.id);
    setLogDate(entry.logDate);
    setShiftPeriod(entry.shiftPeriod);
    setUnit(entry.unit);
    setSelectedStaffIds(entry.assignedStaffIds);
    setSyncStaffUnit(false);
    setTitle(entry.title);
    setActivities(entry.activities);
    setHandoverNotes(entry.handoverNotes);
    setLogStatus(entry.status);
    setFeedback(null);
  };

  const handleSaveShiftLog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedStaffIds.length === 0) {
      setFeedback({ type: 'err', text: 'Select at least one staff member to assign to this shift log.' });
      return;
    }
    if (!title.trim() || !activities.trim()) {
      setFeedback({ type: 'err', text: 'Enter both a log title and daily activities summary.' });
      return;
    }

    setBusy(true);
    setFeedback(null);
    try {
      if (editingLogId) {
        const res = await api.updateShiftLog(editingLogId, {
          logDate,
          shiftPeriod,
          unit,
          assignedStaffIds: selectedStaffIds,
          title: title.trim(),
          activities: activities.trim(),
          handoverNotes: handoverNotes.trim(),
          status: logStatus,
          syncStaffUnit,
        });
        await onRefresh();
        resetForm();
        setFeedback({
          type: 'ok',
          text: `Updated shift log ${res.shiftLog?.logRef || ''} for ${unit}.`,
        });
      } else {
        const res = await api.createShiftLog({
          logDate,
          shiftPeriod,
          unit,
          assignedStaffIds: selectedStaffIds,
          title: title.trim(),
          activities: activities.trim(),
          handoverNotes: handoverNotes.trim(),
          status: logStatus,
          syncStaffUnit,
        });
        await onRefresh();
        resetForm();
        setFeedback({
          type: 'ok',
          text: `Recorded shift log ${res.shiftLog?.logRef || ''} (${unit}) with assigned personnel.`,
        });
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to save shift log.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleQuickStatusUpdate = async (
    entry: ShiftLogEntry,
    nextStatus: 'Active' | 'Handed Over' | 'Reviewed'
  ) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.updateShiftLog(entry.id, { status: nextStatus });
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `${entry.logRef} marked ${nextStatus}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Status update failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAssignStaffUnit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignStaffId) {
      setFeedback({ type: 'err', text: 'Select a staff member to assign.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.assignStaffUnit({
        staffId: assignStaffId,
        unit: assignUnit,
        shiftAssignment: assignShift,
      });
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Assigned ${res.user.name} (${res.user.staffCode}) to ${assignUnit} · ${assignShift}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to assign staff unit.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePrintSingleLog = (entry: ShiftLogEntry, format: 'docket' | 'invoice') => {
    printDocument({
      format,
      title: format === 'docket' ? 'Shift Log Slip' : 'Supervisor Shift Activity & Handover Log',
      docRef: entry.logRef,
      subtitle: `${entry.unit} · ${entry.shiftPeriod}`,
      issuedAt: formatLagosDateTime(entry.createdAt),
      issuedBy: entry.recordedByName,
      meta: [
        { label: 'Shift Date', value: entry.logDate },
        { label: 'Operational Unit', value: entry.unit },
        { label: 'Assigned Personnel', value: entry.assignedStaffNames.join(', ') },
        { label: 'Log Status', value: entry.status },
        { label: 'Recorded By', value: `${entry.recordedByName} (${entry.recordedByRole})` },
        { label: 'Reviewed By', value: entry.reviewedByName || 'Pending Review' },
      ],
      columns: [{ header: 'Section' }, { header: 'Operational Details' }],
      rows: [
        ['Shift Title', entry.title],
        ['Daily Activities', entry.activities],
        ['Handover / Issues', entry.handoverNotes || 'No outstanding handover issues noted.'],
      ],
      footerNote: `Gladmann Hotel · Shift Operations Log (${entry.logRef})`,
    });
  };

  const handlePrintFilteredLogs = () => {
    printDocument({
      format: 'invoice',
      title: 'Supervisor Shift Logs & Unit Deployment Report',
      docRef: `SLG-RPT-${today}`,
      subtitle: `Date: ${dateFilter || 'All Dates'} · Unit: ${unitFilter} · Personnel: ${
        personnelFilter === 'All'
          ? 'All Staff'
          : state.staffUsers.find((s) => s.id === personnelFilter)?.name || personnelFilter
      }`,
      issuedBy: user.name,
      meta: [
        { label: 'Matching Logs', value: String(filteredLogs.length) },
        { label: 'Unique Staff Deployed', value: String(metrics.uniqueStaff) },
        { label: 'Active Shifts', value: String(metrics.active) },
        { label: 'Handed Over / Reviewed', value: String(metrics.completed) },
      ],
      columns: [
        { header: 'Ref' },
        { header: 'Date' },
        { header: 'Unit' },
        { header: 'Assigned Personnel' },
        { header: 'Title & Activities' },
        { header: 'Status' },
      ],
      rows: filteredLogs.map((l) => [
        l.logRef,
        l.logDate,
        l.unit,
        l.assignedStaffNames.join(', '),
        `${l.title} — ${l.activities}`,
        l.status,
      ]),
    });
  };

  const handleExportExcel = () => {
    exportToExcel(
      `gladmann_shift_logs_${dateFilter || 'all'}`,
      'Shift Logs',
      [
        { header: 'Log Ref', value: (l) => l.logRef },
        { header: 'Shift Date', value: (l) => l.logDate },
        { header: 'Shift Period', value: (l) => l.shiftPeriod },
        { header: 'Operational Unit', value: (l) => l.unit },
        { header: 'Assigned Personnel', value: (l) => l.assignedStaffNames.join(', ') },
        { header: 'Title', value: (l) => l.title },
        { header: 'Daily Activities', value: (l) => l.activities },
        { header: 'Handover Notes', value: (l) => l.handoverNotes },
        { header: 'Status', value: (l) => l.status },
        { header: 'Recorded By', value: (l) => l.recordedByName },
        { header: 'Reviewed By', value: (l) => l.reviewedByName || '' },
      ],
      filteredLogs
    );
  };

  const resetFilters = () => {
    setDateFilter('');
    setPersonnelFilter('All');
    setUnitFilter(singleLockedUnit || 'All');
    setStatusFilter('All');
    setSearchQuery('');
  };

  return (
    <div className="space-y-6">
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

      {/* Departmental Shift Summary (Scoped by role / supervisor unit) */}
      <DepartmentShiftSummaryMatrix state={state} user={user} compact />

      {/* KPI Strip + Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#0B192C]">
              Supervisor Shift Logs &amp; Unit Roster
            </h2>
            <p className="text-xs text-slate-500">
              24-hour shift cycle runs 07:30 AM – 07:30 AM WAT daily · Record unit activities, assign personnel to Front Desk, Bar, Restaurant, or support units, and filter logs by date or assigned staff.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handlePrintFilteredLogs}
              className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 text-[#0B192C] text-xs font-semibold rounded hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Shift Logs
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 text-[#0B192C] text-xs font-semibold rounded hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
              Export Excel
            </button>
          </div>
        </div>

        {/* Summary Metrics */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
            <p className="text-slate-500">Matching Shift Logs</p>
            <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C]">{metrics.total}</p>
          </div>
          <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
            <p className="text-slate-500">Active Shifts</p>
            <p className="text-lg font-bold font-mono tabular-nums text-amber-700">{metrics.active}</p>
          </div>
          <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
            <p className="text-slate-500">Assigned Personnel</p>
            <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C]">
              {metrics.uniqueStaff}
            </p>
          </div>
          <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
            <p className="text-slate-500">Handed Over / Reviewed</p>
            <p className="text-lg font-bold font-mono tabular-nums text-emerald-700">
              {metrics.completed}
            </p>
          </div>
        </div>

        {/* Filter Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 text-xs pt-3 border-t border-slate-100">
          <div>
            <label className="block text-slate-600 mb-1">Filter by Date</label>
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                className="flex-1 min-w-0 h-9 px-2 border border-slate-300 rounded bg-white font-mono"
              />
              <button
                type="button"
                onClick={() => setDateFilter(dateFilter === today ? '' : today)}
                className="h-9 px-2.5 border border-slate-300 rounded text-[11px] font-medium text-[#0B192C] hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {dateFilter === today ? 'All' : 'Today'}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-slate-600 mb-1">Filter by Assigned Personnel</label>
            <select
              value={personnelFilter}
              onChange={(e) => setPersonnelFilter(e.target.value)}
              className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white"
            >
              <option value="All">All Assigned Staff</option>
              {personnelOptions.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-slate-600 mb-1">Operational Unit</label>
            <select
              value={unitFilter}
              onChange={(e) => setUnitFilter(e.target.value)}
              disabled={Boolean(singleLockedUnit)}
              className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white disabled:bg-slate-100"
            >
              {!singleLockedUnit && (
                <option value="All">
                  {supScope ? `All ${supScope.unit} Units` : 'All Units'}
                </option>
              )}
              {allowedUnits.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-slate-600 mb-1">Log Status</label>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white"
            >
              <option value="All">All Statuses</option>
              <option value="Active">Active</option>
              <option value="Handed Over">Handed Over</option>
              <option value="Reviewed">Reviewed</option>
            </select>
          </div>

          <div>
            <label className="block text-slate-600 mb-1">Search Activities</label>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Title, note, ref..."
              className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white"
            />
          </div>

          <div className="flex items-end">
            <button
              type="button"
              onClick={resetFilters}
              className="w-full h-9 inline-flex items-center justify-center gap-1.5 border border-slate-300 rounded text-slate-700 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset ({filteredLogs.length})
            </button>
          </div>
        </div>
      </div>

      {/* Main Two-Column Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Log Activity Form + Unit Assignment Roster */}
        <div className="lg:col-span-5 space-y-6">
          {canManage && (
            <form
              onSubmit={handleSaveShiftLog}
              className="bg-white border border-slate-200 rounded-lg p-5 space-y-4 text-xs"
            >
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
                <div>
                  <h3 className="text-sm font-semibold text-[#0B192C]">
                    {editingLogId ? 'Edit & Reassign Shift Log' : 'Record Daily Shift Activity'}
                  </h3>
                  <p className="text-xs text-slate-500">
                    Log operational activities and assign personnel for this unit shift.
                  </p>
                </div>
                {editingLogId && (
                  <button
                    type="button"
                    onClick={resetForm}
                    className="px-2.5 py-1 border border-slate-300 rounded text-slate-600 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Cancel Edit
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-600 mb-1">Shift Date</label>
                  <input
                    type="date"
                    required
                    value={logDate}
                    onChange={(e) => setLogDate(e.target.value)}
                    className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Shift Period</label>
                  <select
                    value={shiftPeriod}
                    onChange={(e) => setShiftPeriod(e.target.value)}
                    className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white"
                  >
                    {SHIFT_PERIODS.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-600 mb-1">Operational Unit</label>
                  <select
                    value={unit}
                    onChange={(e) => setUnit(e.target.value as OperationalUnitName)}
                    disabled={Boolean(singleLockedUnit)}
                    className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white font-medium text-[#0B192C] disabled:bg-slate-100"
                  >
                    {allowedUnits.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Shift Status</label>
                  <select
                    value={logStatus}
                    onChange={(e) =>
                      setLogStatus(e.target.value as 'Active' | 'Handed Over' | 'Reviewed')
                    }
                    className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white"
                  >
                    <option value="Active">Active</option>
                    <option value="Handed Over">Handed Over</option>
                    <option value="Reviewed">Reviewed</option>
                  </select>
                </div>
              </div>

              {/* Staff Multi-Select Checklist */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-slate-600 font-medium">
                    Assign Staff to {unit} ({selectedStaffIds.length} selected)
                  </label>
                  <input
                    type="text"
                    value={staffSearch}
                    onChange={(e) => setStaffSearch(e.target.value)}
                    placeholder="Find staff..."
                    className="h-7 w-36 px-2 border border-slate-300 rounded text-[11px]"
                  />
                </div>
                <div className="max-h-44 overflow-y-auto border border-slate-200 rounded divide-y divide-slate-100">
                  {filteredPickableStaff.map((st) => {
                    const checked = selectedStaffIds.includes(st.id);
                    const effUnit = getEffectiveUnit(st);
                    return (
                      <label
                        key={st.id}
                        className={`flex items-center justify-between gap-2 px-3 py-2 cursor-pointer transition-colors ${
                          checked ? 'bg-[#0B192C]/5' : 'hover:bg-slate-50'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleStaffSelection(st.id)}
                            className="w-4 h-4 accent-[#0B192C] shrink-0"
                          />
                          <span className="truncate">
                            <span className="font-medium text-[#0B192C]">{st.name}</span>
                            <span className="text-slate-500"> · {st.role}</span>
                          </span>
                        </span>
                        <span className="font-mono text-[11px] text-slate-500 whitespace-nowrap shrink-0">
                          {effUnit}
                        </span>
                      </label>
                    );
                  })}
                </div>
                <label className="flex items-center gap-2 text-[11px] text-slate-600 cursor-pointer pt-0.5">
                  <input
                    type="checkbox"
                    checked={syncStaffUnit}
                    onChange={(e) => setSyncStaffUnit(e.target.checked)}
                    className="w-3.5 h-3.5 accent-[#0B192C]"
                  />
                  Update selected personnel&apos;s active unit roster to <strong className="text-[#0B192C]">{unit}</strong>
                </label>
              </div>

              <div>
                <label className="block text-slate-600 mb-1">Activity Log Title</label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g., Afternoon Bar Setup & VIP Table Brief"
                  className="w-full h-9 px-2.5 border border-slate-300 rounded"
                />
              </div>

              <div>
                <label className="block text-slate-600 mb-1">Daily Activities Recorded</label>
                <textarea
                  required
                  rows={3}
                  value={activities}
                  onChange={(e) => setActivities(e.target.value)}
                  placeholder="Detail completed inspections, guest service tasks, stock checks, or POS handovers..."
                  className="w-full p-2.5 border border-slate-300 rounded resize-y"
                />
              </div>

              <div>
                <label className="block text-slate-600 mb-1">Handover Notes &amp; Escalations (Optional)</label>
                <textarea
                  rows={2}
                  value={handoverNotes}
                  onChange={(e) => setHandoverNotes(e.target.value)}
                  placeholder="Pending actions for incoming shift supervisor or unit staff..."
                  className="w-full p-2.5 border border-slate-300 rounded resize-y"
                />
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full h-10 bg-[#0B192C] text-white font-semibold rounded hover:bg-[#132844] transition-colors cursor-pointer disabled:opacity-60"
              >
                {editingLogId ? 'Save Shift Log Updates' : 'Record Daily Shift Log'}
              </button>
            </form>
          )}

          {/* Direct Unit Assignment & Live Roster */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Unit Staff Assignment &amp; Roster
                </h3>
                <p className="text-xs text-slate-500">
                  Assign or reassign active staff members to operational hotel units.
                </p>
              </div>
              <UserPlus className="w-4 h-4 text-[#A8802B] shrink-0" />
            </div>

            {canManage && (
              <form onSubmit={handleAssignStaffUnit} className="space-y-3">
                <div>
                  <label className="block text-slate-600 mb-1">Staff Member</label>
                  <select
                    value={assignStaffId}
                    onChange={(e) => setAssignStaffId(e.target.value)}
                    className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white"
                  >
                    {activeStaff.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.staffCode} · {s.role})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-600 mb-1">Assign to Unit</label>
                    <select
                      value={assignUnit}
                      onChange={(e) => setAssignUnit(e.target.value as OperationalUnitName)}
                      disabled={Boolean(singleLockedUnit)}
                      className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white disabled:bg-slate-100"
                    >
                      {allowedUnits.map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Shift Window</label>
                    <select
                      value={assignShift}
                      onChange={(e) => setAssignShift(e.target.value)}
                      className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white"
                    >
                      {SHIFT_PERIODS.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full h-9 bg-[#C59B43] text-[#0B192C] font-semibold rounded hover:bg-[#b58c38] transition-colors cursor-pointer disabled:opacity-60"
                >
                  Assign Staff to Unit
                </button>
              </form>
            )}

            <div className="pt-2 border-t border-slate-100 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#0B192C]">Current Unit Roster ({filteredRoster.length})</span>
                <select
                  value={rosterUnitFilter}
                  onChange={(e) => setRosterUnitFilter(e.target.value)}
                  disabled={Boolean(singleLockedUnit)}
                  className="h-7 px-2 border border-slate-300 rounded text-[11px] bg-white disabled:bg-slate-100"
                >
                  {!singleLockedUnit && (
                    <option value="All">
                      {supScope ? `All ${supScope.unit} Units` : 'All Units'}
                    </option>
                  )}
                  {allowedUnits.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
              <div className="overflow-x-auto max-h-60 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-left text-slate-500">
                      <th className="py-1.5 pr-2">Staff</th>
                      <th className="py-1.5 pr-2">Assigned Unit</th>
                      <th className="py-1.5 text-right">Shift</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredRoster.map((s) => (
                      <tr key={s.id} className="h-9">
                        <td className="py-1.5 pr-2">
                          <span className="font-medium text-[#0B192C]">{s.name}</span>
                          <span className="block text-[11px] text-slate-500 font-mono">
                            {s.staffCode} · {s.role}
                          </span>
                        </td>
                        <td className="py-1.5 pr-2 font-medium text-[#0B192C]">
                          {getEffectiveUnit(s)}
                        </td>
                        <td className="py-1.5 text-right font-mono text-[11px] text-slate-600 whitespace-nowrap">
                          {s.shiftAssignment}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Shift Logs List */}
        <div className="lg:col-span-7 space-y-4">
          {filteredLogs.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg p-10 text-center space-y-3">
              <p className="text-sm font-semibold text-[#0B192C]">
                No shift logs match your current filters
              </p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Adjust the selected date, assigned personnel, or unit filter—or record a new daily shift activity log on the left.
              </p>
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1.5 px-4 py-2 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset Filters
              </button>
            </div>
          ) : (
            filteredLogs.map((entry) => {
              const statusTone =
                entry.status === 'Reviewed'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : entry.status === 'Handed Over'
                    ? 'bg-sky-50 border-sky-200 text-sky-800'
                    : 'bg-amber-50 border-amber-200 text-amber-800';

              return (
                <article
                  key={entry.id}
                  className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs"
                >
                  {/* Top Metadata Line (Zero-pill discipline) */}
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-slate-500 font-mono">
                        <span className="font-bold text-[#0B192C]">{entry.logRef}</span>
                        <span aria-hidden="true">·</span>
                        <span>{entry.logDate}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-sans font-semibold text-[#0B192C]">{entry.unit}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-sans">{entry.shiftPeriod}</span>
                      </div>
                      <h4 className="text-sm font-semibold text-[#0B192C]">{entry.title}</h4>
                    </div>

                    <span className={`px-2.5 py-1 border rounded font-semibold whitespace-nowrap ${statusTone}`}>
                      {entry.status}
                    </span>
                  </div>

                  {/* Assigned Personnel */}
                  <div className="bg-[#F8F9FA] border border-slate-200 rounded px-3 py-2 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-slate-500 font-medium">Assigned Personnel:</span>
                    <span className="font-semibold text-[#0B192C]">
                      {entry.assignedStaffNames.join(' · ')}
                    </span>
                  </div>

                  {/* Activities & Handover Notes */}
                  <div className="space-y-2 text-slate-700 leading-relaxed">
                    <p>{entry.activities}</p>
                    {entry.handoverNotes && (
                      <p className="text-slate-600 pt-1.5 border-t border-slate-100">
                        <span className="font-semibold text-[#0B192C]">Handover Notes: </span>
                        {entry.handoverNotes}
                      </p>
                    )}
                  </div>

                  {/* Footer Audit + Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100">
                    <div className="text-[11px] text-slate-500">
                      Recorded by <span className="font-medium text-[#0B192C]">{entry.recordedByName}</span> ({entry.recordedByRole}) ·{' '}
                      <span className="font-mono">{formatLagosDateTime(entry.createdAt)}</span>
                      {entry.reviewedByName && (
                        <span> · Reviewed by {entry.reviewedByName}</span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {canManage && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => startEditingLog(entry)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded text-[11px] font-medium text-[#0B192C] hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Edit3 className="w-3 h-3" />
                          Edit / Reassign
                        </button>
                      )}
                      {canManage && entry.status === 'Active' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleQuickStatusUpdate(entry, 'Handed Over')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#0B192C] text-white rounded text-[11px] font-medium hover:bg-[#132844] whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <CheckSquare className="w-3 h-3" />
                          Mark Handed Over
                        </button>
                      )}
                      {canManage && entry.status !== 'Reviewed' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleQuickStatusUpdate(entry, 'Reviewed')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-emerald-700 text-white rounded text-[11px] font-medium hover:bg-emerald-800 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <ClipboardCheck className="w-3 h-3" />
                          Mark Reviewed
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handlePrintSingleLog(entry, 'docket')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded text-[11px] font-medium text-[#0B192C] hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Printer className="w-3 h-3" />
                        Docket
                      </button>
                      <button
                        type="button"
                        onClick={() => handlePrintSingleLog(entry, 'invoice')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded text-[11px] font-medium text-[#0B192C] hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Printer className="w-3 h-3" />
                        Print Sheet
                      </button>
                    </div>
                  </div>
                </article>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
