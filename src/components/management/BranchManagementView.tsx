import React, { useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  Building2,
  ChevronDown,
  ChevronRight,
  Plus,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { api } from '../../lib/api';
import { formatLagosDateTime, formatNgn, getLagosShiftDate } from '../../lib/format';
import type { DepartmentName, HotelBranch, ManagementStateSnapshot, StaffUser } from '../../types/hotel';

interface BranchManagementViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

const ALL_DEPTS: DepartmentName[] = [
  'Accommodation',
  'Front Desk',
  'Restaurant',
  'Bar',
  'Laundry',
  'Housekeeping',
  'Inventory',
  'Maintenance',
  'Finance',
  'Events/Hall',
  'Other Services',
];

export const BranchManagementView: React.FC<BranchManagementViewProps> = ({
  state,
  user,
  onRefresh,
}) => {
  const isSuperAdmin = user.role === 'Super Administrator';
  const isSupervisor = user.role === 'Supervisor';

  const [tab, setTab] = useState<'branches' | 'transfers'>(
    isSuperAdmin ? 'branches' : 'transfers'
  );
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [expandedBranchId, setExpandedBranchId] = useState<string | null>(null);
  const [expandedTransferId, setExpandedTransferId] = useState<string | null>(null);

  // Create Branch form
  const [branchForm, setBranchForm] = useState({
    code: '',
    name: '',
    city: '',
    address: '',
    phone: '',
    email: '',
    hallCount: 1,
    pendingExtensionRule: 'Enforce 2PM Cutoff Until Approved' as HotelBranch['pendingExtensionRule'],
    enabledDepartments: [...ALL_DEPTS],
  });

  // Executive Access form
  const execUsers = useMemo(
    () =>
      state.staffUsers.filter(
        (s) => s.role === 'Managing Director' || s.role === 'General Manager'
      ),
    [state.staffUsers]
  );
  const [execStaffId, setExecStaffId] = useState<string>(execUsers[0]?.id || '');
  const selectedExec = execUsers.find((e) => e.id === execStaffId) || execUsers[0];
  const [execBranchIds, setExecBranchIds] = useState<string[]>(
    selectedExec?.assignedBranchIds || state.branches.map((b) => b.id)
  );
  const [execCanReview, setExecCanReview] = useState<boolean>(
    selectedExec?.canReviewReports !== false
  );

  // Supervisor Transfers
  const [transferMode, setTransferMode] = useState<'staff' | 'guest'>('staff');
  const [staffTransferForm, setStaffTransferForm] = useState({
    staffId: '',
    toBranchId: state.branches[1]?.id || state.branches[0]?.id || 'br_abj',
    effectiveDate: getLagosShiftDate(),
    reason: '',
  });

  const activeReservations = useMemo(
    () => state.reservations.filter((r) => r.status === 'Checked In' || r.status === 'Confirmed'),
    [state.reservations]
  );
  const [guestTransferForm, setGuestTransferForm] = useState({
    reservationId: activeReservations[0]?.id || '',
    toBranchId: state.branches[1]?.id || 'br_abj',
    targetRoomId: '',
    reason: '',
  });

  const targetBranchAvailableRooms = useMemo(() => {
    return state.rooms.filter(
      (r) =>
        (r.branchId || 'br_vi') === guestTransferForm.toBranchId &&
        (r.status === 'Available' || r.status === 'Inspected')
    );
  }, [state.rooms, guestTransferForm.toBranchId]);

  const handleCreateBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      await api.createBranch(branchForm);
      setBranchForm({
        code: '',
        name: '',
        city: '',
        address: '',
        phone: '',
        email: '',
        hallCount: 1,
        pendingExtensionRule: 'Enforce 2PM Cutoff Until Approved',
        enabledDepartments: [...ALL_DEPTS],
      });
      await onRefresh();
      setFeedback({ type: 'ok', text: 'New Gladmann Hotel branch established and activated.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to create branch.' });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleBranch = async (branch: HotelBranch) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.updateBranch(branch.id, { active: !branch.active });
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `${branch.name} marked ${!branch.active ? 'Active' : 'Inactive'}.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to update branch.' });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleBranchDepartment = async (branch: HotelBranch, dept: DepartmentName) => {
    const currentlyOn = branch.enabledDepartments.includes(dept);
    setBusy(true);
    setFeedback(null);
    try {
      await api.toggleBranchDepartment(branch.id, {
        department: dept,
        enabled: !currentlyOn,
      });
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `${dept} on ${branch.code} turned ${!currentlyOn ? 'ON' : 'OFF'}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : `Unable to toggle ${dept}.`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateExtensionRule = async (
    branch: HotelBranch,
    pendingExtensionRule: HotelBranch['pendingExtensionRule']
  ) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.updateBranch(branch.id, { pendingExtensionRule });
      await onRefresh();
      setFeedback({ type: 'ok', text: `Updated 2:00 PM extension rule for ${branch.code}.` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to update rule.' });
    } finally {
      setBusy(false);
    }
  };

  const handleAssignExecutive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedExec) return;
    setBusy(true);
    setFeedback(null);
    try {
      await api.assignExecutiveBranches({
        staffId: selectedExec.id,
        assignedBranchIds: execBranchIds,
        canReviewReports: execCanReview,
      });
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Executive access saved for ${selectedExec.name} (${selectedExec.role}).`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to update executive access.' });
    } finally {
      setBusy(false);
    }
  };

  const handleStaffTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.transferStaffBranch(staffTransferForm);
      setStaffTransferForm({ ...staffTransferForm, reason: '' });
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Staff transfer ${res.transfer.transferRef} completed (${res.transfer.fromBranchName} → ${res.transfer.toBranchName}).`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Staff transfer failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleGuestTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.transferGuestBranch(guestTransferForm);
      setGuestTransferForm({ ...guestTransferForm, reason: '', targetRoomId: '' });
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Guest transfer ${res.transfer.transferRef} completed to ${res.transfer.toBranchName} Rm ${res.transfer.newRoomNumber}.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Guest transfer failed.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-[#0B192C]">
            Multi-Branch Governance &amp; Inter-Branch Transfers
          </h2>
          <p className="text-xs text-slate-500">
            {state.branches.length} hotel branches · Super Administrator manages branches &amp; executive access; Supervisors exclusively initiate &amp; approve staff/guest transfers.
          </p>
        </div>
        <div className="inline-flex border border-slate-300 rounded overflow-hidden text-xs">
          {isSuperAdmin && (
            <button
              type="button"
              onClick={() => setTab('branches')}
              className={`px-3.5 py-2 font-semibold cursor-pointer ${
                tab === 'branches' ? 'bg-[#0B192C] text-white' : 'bg-white text-slate-600'
              }`}
            >
              Branch Management
            </button>
          )}
          <button
            type="button"
            onClick={() => setTab('transfers')}
            className={`px-3.5 py-2 font-semibold cursor-pointer ${
              tab === 'transfers' ? 'bg-[#0B192C] text-white' : 'bg-white text-slate-600'
            }`}
          >
            Staff &amp; Guest Transfers ({state.branchTransfers.length})
          </button>
        </div>
      </div>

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

      {tab === 'branches' && isSuperAdmin && (
        <div className="space-y-6">
          {/* Branches List with Expandable Metrics */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Building2 className="w-4 h-4 text-[#C59B43]" />
                <h3 className="text-sm font-semibold text-[#0B192C]">Registered Hotel Branches</h3>
              </div>
              <span className="text-xs font-mono text-slate-500">
                Click row to configure 2PM cutoff rule &amp; view departments
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                    <th className="py-2.5 px-4 w-8"></th>
                    <th className="py-2.5 px-4 font-semibold">Branch</th>
                    <th className="py-2.5 px-4 font-semibold">City</th>
                    <th className="py-2.5 px-4 font-semibold text-right">Rooms</th>
                    <th className="py-2.5 px-4 font-semibold text-right">Staff</th>
                    <th className="py-2.5 px-4 font-semibold text-right">Revenue</th>
                    <th className="py-2.5 px-4 font-semibold">Status</th>
                    <th className="py-2.5 px-4 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {state.branches.map((b) => {
                    const isOpen = expandedBranchId === b.id;
                    const roomsCount = state.rooms.filter((r) => (r.branchId || 'br_vi') === b.id).length;
                    const staffCount = state.staffUsers.filter((s) => (s.branchId || 'br_vi') === b.id).length;
                    const rev = state.ledgerTransactions
                      .filter((t) => (t.branchId || 'br_vi') === b.id && t.txType === 'Revenue' && !t.voided)
                      .reduce((sum, t) => sum + t.amountNgn, 0);
                    return (
                      <React.Fragment key={b.id}>
                        <tr
                          onClick={() => setExpandedBranchId(isOpen ? null : b.id)}
                          className="hover:bg-slate-50 cursor-pointer"
                        >
                          <td className="py-3 px-4 text-slate-400">
                            {isOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                          </td>
                          <td className="py-3 px-4">
                            <p className="font-semibold text-[#0B192C]">{b.name}</p>
                            <p className="font-mono text-[11px] text-slate-500">{b.code}</p>
                          </td>
                          <td className="py-3 px-4 text-slate-600">{b.city}</td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums">{roomsCount}</td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums">{staffCount}</td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-[#0B192C]">
                            {formatNgn(rev)}
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`font-semibold ${
                                b.active ? 'text-emerald-700' : 'text-rose-700'
                              }`}
                            >
                              {b.active ? 'Active' : 'Deactivated'}
                            </span>
                          </td>
                          <td
                            className="py-3 px-4 text-right"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleToggleBranch(b)}
                              className="px-2.5 py-1 border border-slate-300 rounded text-[11px] font-medium hover:bg-slate-50 cursor-pointer"
                            >
                              {b.active ? 'Deactivate' : 'Activate'}
                            </button>
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className="bg-[#F8F9FA]">
                            <td colSpan={8} className="px-6 py-4 space-y-3">
                              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                                <div>
                                  <p className="text-slate-500">Address &amp; Contact</p>
                                  <p className="font-medium text-[#0B192C] mt-0.5">{b.address}</p>
                                  <p className="text-slate-600 font-mono text-[11px]">
                                    {b.phone} · {b.email}
                                  </p>
                                </div>
                                <div>
                                  <p className="text-slate-500 mb-1.5">
                                    Unit / Department Switches (Click to toggle ON/OFF)
                                  </p>
                                  <div className="flex flex-wrap gap-1.5">
                                    {ALL_DEPTS.map((dept) => {
                                      const isOn = b.enabledDepartments.includes(dept);
                                      return (
                                        <button
                                          key={dept}
                                          type="button"
                                          disabled={busy}
                                          onClick={() => handleToggleBranchDepartment(b, dept)}
                                          className={`px-2 py-1 rounded border text-[11px] font-semibold cursor-pointer transition-colors ${
                                            isOn
                                              ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                                              : 'bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100 line-through'
                                          }`}
                                        >
                                          {dept}: {isOn ? 'ON' : 'OFF'}
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                                <div>
                                  <label className="block text-slate-500 mb-1">
                                    Pending Stay Extension Auth Rule (2:00 PM Cutoff)
                                  </label>
                                  <select
                                    value={b.pendingExtensionRule}
                                    onChange={(e) =>
                                      handleUpdateExtensionRule(
                                        b,
                                        e.target.value as HotelBranch['pendingExtensionRule']
                                      )
                                    }
                                    className="w-full h-8 px-2 border border-slate-300 rounded bg-white text-xs"
                                  >
                                    <option value="Enforce 2PM Cutoff Until Approved">
                                      Enforce 2PM Cutoff Until Approved
                                    </option>
                                    <option value="Hold Keycard Until Reviewed">
                                      Hold Keycard Until Reviewed
                                    </option>
                                  </select>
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
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Create Branch Form */}
            <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-5">
              <div className="flex items-center gap-2 mb-4">
                <Plus className="w-4 h-4 text-[#C59B43]" />
                <h3 className="text-sm font-semibold text-[#0B192C]">Create New Hotel Branch</h3>
              </div>
              <form onSubmit={handleCreateBranch} className="space-y-3 text-xs">
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-slate-600 mb-1">Branch Code</label>
                    <input
                      type="text"
                      required
                      placeholder="PHC-GRA"
                      value={branchForm.code}
                      onChange={(e) => setBranchForm({ ...branchForm, code: e.target.value.toUpperCase() })}
                      className="w-full h-9 px-3 border border-slate-300 rounded font-mono"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-slate-600 mb-1">City / State</label>
                    <input
                      type="text"
                      required
                      placeholder="Port Harcourt"
                      value={branchForm.city}
                      onChange={(e) => setBranchForm({ ...branchForm, city: e.target.value })}
                      className="w-full h-9 px-3 border border-slate-300 rounded"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Branch Name</label>
                  <input
                    type="text"
                    required
                    placeholder="Gladmann Hotel New GRA Wing"
                    value={branchForm.name}
                    onChange={(e) => setBranchForm({ ...branchForm, name: e.target.value })}
                    className="w-full h-9 px-3 border border-slate-300 rounded"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-600 mb-1">Phone</label>
                    <input
                      type="text"
                      placeholder="+234 809..."
                      value={branchForm.phone}
                      onChange={(e) => setBranchForm({ ...branchForm, phone: e.target.value })}
                      className="w-full h-9 px-3 border border-slate-300 rounded"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Pending Extension Policy</label>
                    <select
                      value={branchForm.pendingExtensionRule}
                      onChange={(e) =>
                        setBranchForm({
                          ...branchForm,
                          pendingExtensionRule: e.target.value as HotelBranch['pendingExtensionRule'],
                        })
                      }
                      className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                    >
                      <option value="Enforce 2PM Cutoff Until Approved">
                        Enforce 2PM Cutoff Until Approved
                      </option>
                      <option value="Hold Keycard Until Reviewed">
                        Hold Keycard Until Reviewed
                      </option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Enabled Branch Departments</label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 pt-1">
                    {ALL_DEPTS.map((dept) => {
                      const checked = branchForm.enabledDepartments.includes(dept);
                      return (
                        <label key={dept} className="inline-flex items-center gap-1.5 text-slate-700">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              const next = e.target.checked
                                ? [...branchForm.enabledDepartments, dept]
                                : branchForm.enabledDepartments.filter((d) => d !== dept);
                              setBranchForm({ ...branchForm, enabledDepartments: next });
                            }}
                          />
                          {dept}
                        </label>
                      );
                    })}
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full h-10 bg-[#0B192C] hover:bg-[#132844] text-white font-semibold rounded cursor-pointer"
                >
                  {busy ? 'Creating Branch...' : 'Provision Hotel Branch'}
                </button>
              </form>
            </div>

            {/* Executive Branch Access Assignment */}
            <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-5">
              <div className="flex items-center gap-2 mb-4">
                <ShieldCheck className="w-4 h-4 text-[#C59B43]" />
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Assign MD &amp; GM Branch Access &amp; Review Rights
                </h3>
              </div>
              {execUsers.length === 0 ? (
                <p className="text-xs text-slate-500">
                  No Managing Director or General Manager accounts found.
                </p>
              ) : (
                <form onSubmit={handleAssignExecutive} className="space-y-4 text-xs">
                  <div>
                    <label className="block text-slate-600 mb-1">Executive User (MD / GM)</label>
                    <select
                      value={selectedExec?.id || ''}
                      onChange={(e) => {
                        const found = execUsers.find((u) => u.id === e.target.value);
                        setExecStaffId(e.target.value);
                        if (found) {
                          setExecBranchIds(found.assignedBranchIds || [found.branchId]);
                          setExecCanReview(found.canReviewReports !== false);
                        }
                      }}
                      className="w-full h-9 px-3 border border-slate-300 rounded bg-white"
                    >
                      {execUsers.map((eu) => (
                        <option key={eu.id} value={eu.id}>
                          {eu.name} — {eu.role} ({eu.staffCode})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-slate-600 mb-1.5">Permitted Branches</label>
                    <div className="space-y-2 border border-slate-200 rounded p-3 bg-[#F8F9FA]">
                      {state.branches.map((b) => {
                        const checked = execBranchIds.includes(b.id);
                        return (
                          <label key={b.id} className="flex items-center justify-between gap-2 cursor-pointer">
                            <span className="flex items-center gap-2 text-[#0B192C] font-medium">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) => {
                                  setExecBranchIds(
                                    e.target.checked
                                      ? [...execBranchIds, b.id]
                                      : execBranchIds.filter((id) => id !== b.id)
                                  );
                                }}
                              />
                              {b.name}
                            </span>
                            <span className="font-mono text-[11px] text-slate-500">{b.code}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <label className="flex items-center gap-2 text-[#0B192C] font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      checked={execCanReview}
                      onChange={(e) => setExecCanReview(e.target.checked)}
                    />
                    Allow executive to submit report reviews, acknowledgments, and comments (uncheck for View-Only)
                  </label>

                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full h-10 bg-[#0B192C] hover:bg-[#132844] text-white font-semibold rounded cursor-pointer"
                  >
                    Save Executive Branch Configuration
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'transfers' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Supervisor-Exclusive Transfer Form */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5">
            <div className="flex items-center justify-between gap-2 mb-4">
              <div className="flex items-center gap-2">
                <ArrowRightLeft className="w-4 h-4 text-[#C59B43]" />
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Initiate &amp; Approve Branch Transfer
                </h3>
              </div>
              <span className="text-[11px] font-mono text-slate-500">Supervisor Only</span>
            </div>

            {!isSupervisor ? (
              <div className="p-4 bg-[#F8F9FA] border border-slate-200 rounded text-xs text-slate-600 space-y-1">
                <p className="font-semibold text-[#0B192C]">Supervisor Exclusive Authority</p>
                <p>
                  Per Gladmann Hotel governance policy, only a Supervisor may initiate and approve staff or guest transfers between branches.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-2 border border-slate-300 rounded overflow-hidden text-xs">
                  <button
                    type="button"
                    onClick={() => setTransferMode('staff')}
                    className={`py-2 font-semibold cursor-pointer ${
                      transferMode === 'staff' ? 'bg-[#0B192C] text-white' : 'bg-white text-slate-600'
                    }`}
                  >
                    Staff Transfer
                  </button>
                  <button
                    type="button"
                    onClick={() => setTransferMode('guest')}
                    className={`py-2 font-semibold cursor-pointer ${
                      transferMode === 'guest' ? 'bg-[#0B192C] text-white' : 'bg-white text-slate-600'
                    }`}
                  >
                    Guest &amp; Folio Transfer
                  </button>
                </div>

                {transferMode === 'staff' ? (
                  <form onSubmit={handleStaffTransfer} className="space-y-3 text-xs">
                    <div>
                      <label className="block text-slate-600 mb-1">Select Staff Member</label>
                      <select
                        required
                        value={staffTransferForm.staffId}
                        onChange={(e) =>
                          setStaffTransferForm({ ...staffTransferForm, staffId: e.target.value })
                        }
                        className="w-full h-9 px-3 border border-slate-300 rounded bg-white"
                      >
                        <option value="">Select staff...</option>
                        {state.staffUsers
                          .filter(
                            (s) =>
                              s.active &&
                              s.role !== 'Managing Director' &&
                              s.role !== 'General Manager'
                          )
                          .map((s) => {
                            const bCode = state.branches.find((b) => b.id === s.branchId)?.code || 'VI';
                            return (
                              <option key={s.id} value={s.id}>
                                {s.name} ({s.staffCode} · Current: {bCode})
                              </option>
                            );
                          })}
                      </select>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-slate-600 mb-1">Receiving Branch</label>
                        <select
                          value={staffTransferForm.toBranchId}
                          onChange={(e) =>
                            setStaffTransferForm({ ...staffTransferForm, toBranchId: e.target.value })
                          }
                          className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                        >
                          {state.branches
                            .filter((b) => b.active)
                            .map((b) => (
                              <option key={b.id} value={b.id}>
                                {b.code} — {b.name}
                              </option>
                            ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-slate-600 mb-1">Effective Date</label>
                        <input
                          type="date"
                          required
                          value={staffTransferForm.effectiveDate}
                          onChange={(e) =>
                            setStaffTransferForm({ ...staffTransferForm, effectiveDate: e.target.value })
                          }
                          className="w-full h-9 px-2 border border-slate-300 rounded font-mono"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-slate-600 mb-1">Reason for Staff Transfer</label>
                      <textarea
                        rows={2}
                        required
                        value={staffTransferForm.reason}
                        onChange={(e) =>
                          setStaffTransferForm({ ...staffTransferForm, reason: e.target.value })
                        }
                        placeholder="State operational posting reason..."
                        className="w-full p-2 border border-slate-300 rounded"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy}
                      className="w-full h-10 bg-[#0B192C] text-white font-semibold rounded cursor-pointer"
                    >
                      Approve &amp; Execute Staff Transfer
                    </button>
                  </form>
                ) : (
                  <form onSubmit={handleGuestTransfer} className="space-y-3 text-xs">
                    <div>
                      <label className="block text-slate-600 mb-1">Select Active Guest / Reservation</label>
                      <select
                        required
                        value={guestTransferForm.reservationId}
                        onChange={(e) =>
                          setGuestTransferForm({ ...guestTransferForm, reservationId: e.target.value })
                        }
                        className="w-full h-9 px-3 border border-slate-300 rounded bg-white"
                      >
                        <option value="">Select active reservation...</option>
                        {activeReservations.map((r) => {
                          const bCode = state.branches.find((b) => b.id === (r.branchId || 'br_vi'))?.code || 'VI';
                          return (
                            <option key={r.id} value={r.id}>
                              {r.guestName} · Rm {r.roomNumber} ({bCode} · {r.bookingRef})
                            </option>
                          );
                        })}
                      </select>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-slate-600 mb-1">Receiving Branch</label>
                        <select
                          value={guestTransferForm.toBranchId}
                          onChange={(e) =>
                            setGuestTransferForm({
                              ...guestTransferForm,
                              toBranchId: e.target.value,
                              targetRoomId: '',
                            })
                          }
                          className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                        >
                          {state.branches
                            .filter((b) => b.active)
                            .map((b) => (
                              <option key={b.id} value={b.id}>
                                {b.code} — {b.name}
                              </option>
                            ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-slate-600 mb-1">Receiving Room</label>
                        <select
                          value={guestTransferForm.targetRoomId}
                          onChange={(e) =>
                            setGuestTransferForm({ ...guestTransferForm, targetRoomId: e.target.value })
                          }
                          className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                        >
                          <option value="">Auto-assign available room</option>
                          {targetBranchAvailableRooms.map((rm) => (
                            <option key={rm.id} value={rm.id}>
                              Rm {rm.roomNumber} ({rm.roomType})
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <div>
                      <label className="block text-slate-600 mb-1">Transfer Reason</label>
                      <textarea
                        rows={2}
                        required
                        value={guestTransferForm.reason}
                        onChange={(e) =>
                          setGuestTransferForm({ ...guestTransferForm, reason: e.target.value })
                        }
                        placeholder="State guest relocation / upgrade / itinerary transfer reason..."
                        className="w-full p-2 border border-slate-300 rounded"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy}
                      className="w-full h-10 bg-[#0B192C] text-white font-semibold rounded cursor-pointer"
                    >
                      Approve &amp; Transfer Guest Folio
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>

          {/* Transfer Audit History */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-[#C59B43]" />
                <h3 className="text-sm font-semibold text-[#0B192C]">Branch Transfer Audit Trail</h3>
              </div>
              <span className="text-xs font-mono text-slate-500">Original branch history preserved</span>
            </div>
            <div className="divide-y divide-slate-100">
              {state.branchTransfers.length === 0 ? (
                <p className="p-6 text-xs text-slate-500">No inter-branch transfers recorded yet.</p>
              ) : (
                state.branchTransfers.map((trf) => {
                  const open = expandedTransferId === trf.id;
                  return (
                    <div key={trf.id} className="p-4 text-xs">
                      <div
                        onClick={() => setExpandedTransferId(open ? null : trf.id)}
                        className="flex items-start justify-between gap-2 cursor-pointer"
                      >
                        <div className="flex items-start gap-2">
                          {open ? (
                            <ChevronDown className="w-4 h-4 text-slate-400 mt-0.5" />
                          ) : (
                            <ChevronRight className="w-4 h-4 text-slate-400 mt-0.5" />
                          )}
                          <div>
                            <p className="font-semibold text-[#0B192C]">
                              <span className="font-mono">{trf.transferRef}</span> · {trf.transferType} Transfer:{' '}
                              {trf.subjectName}
                            </p>
                            <p className="text-slate-600">
                              {trf.fromBranchName} → {trf.toBranchName}
                            </p>
                          </div>
                        </div>
                        <span className="font-semibold text-emerald-700 shrink-0">{trf.status}</span>
                      </div>
                      {open && (
                        <div className="mt-2.5 ml-6 p-3 bg-[#F8F9FA] border border-slate-200 rounded space-y-1">
                          <p>
                            <span className="text-slate-500">Reason:</span> {trf.reason}
                          </p>
                          <p className="font-mono text-[11px] text-slate-500">
                            Effective: {trf.effectiveDate} · Supervisor: {trf.approvedByName || trf.initiatedByName} · Logged:{' '}
                            {formatLagosDateTime(trf.createdAt)}
                          </p>
                          {trf.transferType === 'Guest' && (
                            <p className="font-mono text-[11px] text-[#0B192C]">
                              Assigned Room: {trf.newRoomNumber} · Carried Folio Balance:{' '}
                              {formatNgn(trf.transferredBalanceNgn || 0)}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
