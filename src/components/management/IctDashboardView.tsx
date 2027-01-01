import React, { useMemo, useState } from 'react';
import {
  Building2,
  KeyRound,
  MonitorCog,
  Power,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { api } from '../../lib/api';
import { formatLagosDateTime } from '../../lib/format';
import type {
  DepartmentName,
  HotelBranch,
  ManagementStateSnapshot,
  StaffUser,
} from '../../types/hotel';
import { RfidView, UsersView } from './OperationsViews';

interface IctDashboardViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

const TOGGLEABLE_DEPARTMENTS: Array<{
  name: DepartmentName;
  description: string;
}> = [
  { name: 'Front Desk', description: 'Check-in, check-out, room folio desk & walk-in bookings.' },
  { name: 'Accommodation', description: 'Room inventory, stays, extensions & room rate categories.' },
  { name: 'Restaurant', description: 'Main Restaurant POS ordering, kitchen queue & menu sales.' },
  { name: 'Bar', description: 'Sky Lounge Bar & Pool Bar POS outlets.' },
  { name: 'Laundry', description: 'Laundry Reception Desk & garment order tracking.' },
  { name: 'Housekeeping', description: 'Room turnover board, linen inventory & write-off requests.' },
  { name: 'Inventory', description: 'Central Store, requisitions, GRNs & bin cards.' },
  { name: 'Maintenance', description: 'Generators, fuel ledger, repairs & maintenance store.' },
  { name: 'Events/Hall', description: 'Event hall quotations, bookings & deposits.' },
  { name: 'Finance', description: 'Finance ledgers, shift reports & expense entries.' },
  { name: 'Other Services', description: 'Ancillary guest charges & additional services.' },
];

export const IctDashboardView: React.FC<IctDashboardViewProps> = ({
  state,
  user,
  onRefresh,
}) => {
  const isSuperAdmin = user.role === 'Super Administrator';
  const isIct = user.role === 'ICT';
  const [subTab, setSubTab] = useState<'units' | 'rfid' | 'users'>('units');
  const [selectedBranchId, setSelectedBranchId] = useState<string>(
    user.branchId || state.branches[0]?.id || 'br_vi'
  );
  const [reasonDrafts, setReasonDrafts] = useState<Record<string, string>>({});
  const [busyDept, setBusyDept] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const activeBranch: HotelBranch | undefined = useMemo(() => {
    const targetId = isSuperAdmin ? selectedBranchId : user.branchId || state.branches[0]?.id;
    return state.branches.find((b) => b.id === targetId) || state.branches[0];
  }, [isSuperAdmin, selectedBranchId, state.branches, user.branchId]);

  const branchStaffCount = useMemo(() => {
    if (!activeBranch) return 0;
    return state.staffUsers.filter((s) => (s.branchId || 'br_vi') === activeBranch.id).length;
  }, [activeBranch, state.staffUsers]);

  const activeKeycardsCount = useMemo(() => {
    if (!activeBranch) return 0;
    return state.rfidCards.filter(
      (c) => (c.branchId || 'br_vi') === activeBranch.id && c.status === 'Active'
    ).length;
  }, [activeBranch, state.rfidCards]);

  const enabledCount = activeBranch ? activeBranch.enabledDepartments.length : 0;

  const handleToggleDepartment = async (dept: DepartmentName, currentlyEnabled: boolean) => {
    if (!activeBranch) return;
    setBusyDept(dept);
    setFeedback(null);
    const reason = (reasonDrafts[dept] || '').trim();
    try {
      await api.toggleBranchDepartment(activeBranch.id, {
        department: dept,
        enabled: !currentlyEnabled,
        reason: reason || undefined,
      });
      setReasonDrafts((prev) => ({ ...prev, [dept]: '' }));
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `${dept} on ${activeBranch.code} (${activeBranch.name}) is now ${
          !currentlyEnabled ? 'ON (Active)' : 'OFF (Suspended)'
        }.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : `Failed to toggle ${dept}.`,
      });
    } finally {
      setBusyDept(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & KPI Strip */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#A8802B]">
              Information &amp; Communications Technology Control Desk
            </p>
            <h2
              style={{ fontFamily: 'var(--font-display)' }}
              className="text-xl font-semibold text-[#0B192C]"
            >
              ICT Systems, Unit Switches &amp; Access Control
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {isSuperAdmin
                ? 'Super Administrator can control all branches, unit switches, and user accounts. RFID keycard encoding & assignment is strictly restricted to ICT.'
                : `Scoped to assigned branch (${activeBranch?.code || user.branchId}). ICT manages RFID keycard encoding & assignment and cannot create or alter General Manager, Managing Director, or Super Administrator accounts.`}
            </p>
          </div>

          {isSuperAdmin && state.branches.length > 0 && (
            <div className="flex items-center gap-2 text-xs">
              <Building2 className="w-4 h-4 text-[#A8802B]" />
              <label className="text-slate-600 font-medium">Target Branch:</label>
              <select
                value={activeBranch?.id || ''}
                onChange={(e) => setSelectedBranchId(e.target.value)}
                className="h-9 px-2.5 border border-slate-300 rounded bg-white font-medium text-[#0B192C]"
              >
                {state.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} · {b.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Summary KPIs */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs pt-2">
          <div className="p-3.5 border border-slate-200 rounded">
            <div className="flex items-center justify-between text-slate-500">
              <span>Assigned Branch</span>
              <Building2 className="w-3.5 h-3.5 text-[#A8802B]" />
            </div>
            <p className="text-lg font-bold font-mono text-[#0B192C] mt-1">
              {activeBranch?.code || 'N/A'}
            </p>
            <p className="text-[11px] text-slate-500 truncate">{activeBranch?.name}</p>
          </div>
          <div className="p-3.5 border border-slate-200 rounded">
            <div className="flex items-center justify-between text-slate-500">
              <span>Active Units / Depts</span>
              <Power className="w-3.5 h-3.5 text-emerald-700" />
            </div>
            <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
              {enabledCount} / {TOGGLEABLE_DEPARTMENTS.length}
            </p>
            <p className="text-[11px] text-slate-500">
              {TOGGLEABLE_DEPARTMENTS.length - enabledCount} turned off
            </p>
          </div>
          <div className="p-3.5 border border-slate-200 rounded">
            <div className="flex items-center justify-between text-slate-500">
              <span>{isIct ? 'Active RFID Keycards' : 'RFID Keycard Control'}</span>
              <KeyRound className="w-3.5 h-3.5 text-[#A8802B]" />
            </div>
            <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
              {isIct ? activeKeycardsCount : 'ICT Only'}
            </p>
            <p className="text-[11px] text-slate-500">
              {isIct ? 'Issued door access keys' : 'Encoding restricted to ICT'}
            </p>
          </div>
          <div className="p-3.5 border border-slate-200 rounded">
            <div className="flex items-center justify-between text-slate-500">
              <span>Branch Staff Accounts</span>
              <Users className="w-3.5 h-3.5 text-[#0B192C]" />
            </div>
            <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
              {branchStaffCount}
            </p>
            <p className="text-[11px] text-slate-500">
              {isSuperAdmin ? 'All roles enabled' : 'GM/MD/Super Admin protected'}
            </p>
          </div>
        </div>

        {/* Sub-Tabs */}
        <div className="flex flex-wrap items-center gap-6 border-t border-slate-100 pt-3 text-xs">
          <button
            type="button"
            onClick={() => setSubTab('units')}
            className={`inline-flex items-center gap-1.5 pb-1.5 border-b-2 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              subTab === 'units'
                ? 'border-[#0B192C] text-[#0B192C]'
                : 'border-transparent text-slate-500 hover:text-[#0B192C]'
            }`}
          >
            <MonitorCog className="w-3.5 h-3.5" />
            Unit &amp; Department Switches ({enabledCount}/{TOGGLEABLE_DEPARTMENTS.length})
          </button>
          {isIct && (
            <button
              type="button"
              onClick={() => setSubTab('rfid')}
              className={`inline-flex items-center gap-1.5 pb-1.5 border-b-2 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                subTab === 'rfid'
                  ? 'border-[#0B192C] text-[#0B192C]'
                  : 'border-transparent text-slate-500 hover:text-[#0B192C]'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" />
              RFID Keycard Access ({activeKeycardsCount} Active)
            </button>
          )}
          <button
            type="button"
            onClick={() => setSubTab('users')}
            className={`inline-flex items-center gap-1.5 pb-1.5 border-b-2 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              subTab === 'users'
                ? 'border-[#0B192C] text-[#0B192C]'
                : 'border-transparent text-slate-500 hover:text-[#0B192C]'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            Branch User Accounts ({branchStaffCount})
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`px-4 py-3 rounded border text-xs flex items-center justify-between gap-3 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="underline cursor-pointer whitespace-nowrap"
          >
            Dismiss
          </button>
        </div>
      )}

      {subTab === 'units' && activeBranch && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
            <div>
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Department &amp; Unit Operational Switches — {activeBranch.code} · {activeBranch.name}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Turn any operational unit ON or OFF for this branch. Turning a unit OFF flags that workspace as suspended across staff dashboards while keeping historical data intact.
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 text-[11px] font-mono text-slate-600">
              <ShieldCheck className="w-3.5 h-3.5 text-[#A8802B]" />
              Authorized: Super Admin &amp; ICT
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {TOGGLEABLE_DEPARTMENTS.map(({ name, description }) => {
              const isOn = activeBranch.enabledDepartments.includes(name);
              const meta = activeBranch.departmentStatusMeta?.[name];
              const isBusy = busyDept === name;
              return (
                <div
                  key={name}
                  className={`border rounded-md p-4 flex flex-col justify-between gap-3 transition-colors ${
                    isOn
                      ? 'border-slate-200 bg-white'
                      : 'border-rose-200 bg-rose-50/40'
                  }`}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-[#0B192C]">{name}</p>
                        <p className="text-[11px] text-slate-500 mt-0.5">{description}</p>
                      </div>
                      <span
                        className={`px-2 py-0.5 text-[10px] font-mono font-bold rounded border shrink-0 whitespace-nowrap ${
                          isOn
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : 'bg-rose-100 text-rose-800 border-rose-300'
                        }`}
                      >
                        {isOn ? 'ON' : 'OFF'}
                      </span>
                    </div>

                    {meta && (
                      <p className="text-[10px] text-slate-500 font-mono pt-1">
                        Last changed by {meta.updatedByName} ·{' '}
                        {formatLagosDateTime(meta.updatedAt)}
                        {meta.reason ? ` — "${meta.reason}"` : ''}
                      </p>
                    )}
                  </div>

                  <div className="space-y-2 pt-2 border-t border-slate-100">
                    <input
                      type="text"
                      value={reasonDrafts[name] || ''}
                      onChange={(e) =>
                        setReasonDrafts((prev) => ({ ...prev, [name]: e.target.value }))
                      }
                      placeholder={`Optional reason to turn ${isOn ? 'OFF' : 'ON'}...`}
                      className="w-full h-8 px-2.5 border border-slate-300 rounded bg-white text-[11px]"
                    />
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleToggleDepartment(name, isOn)}
                      className={`w-full h-9 rounded text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors ${
                        isOn
                          ? 'border border-rose-300 text-rose-800 bg-white hover:bg-rose-50'
                          : 'bg-[#0B192C] text-white hover:bg-[#132844]'
                      }`}
                    >
                      <Power className="w-3.5 h-3.5" />
                      {isBusy
                        ? 'Updating...'
                        : isOn
                          ? `Turn Off ${name}`
                          : `Turn On ${name}`}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {subTab === 'rfid' && isIct && (
        <RfidView state={state} user={user} onRefresh={onRefresh} />
      )}

      {subTab === 'users' && (
        <UsersView state={state} user={user} onRefresh={onRefresh} />
      )}
    </div>
  );
};
