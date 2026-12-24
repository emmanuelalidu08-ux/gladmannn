import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  FileSpreadsheet,
  Lock,
  Printer,
  Send,
  X,
} from 'lucide-react';
import { api } from '../../lib/api';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import { formatLagosDateTime, formatNgn, getLagosToday } from '../../lib/format';
import {
  getPendingHandoversForUser,
  HANDOVER_INVENTORY_UNITS,
  HANDOVER_POS_UNITS,
} from '../../lib/shiftHandover';
import {
  getSupervisorScope,
  getWaiterAllowedUnits,
  isLaundryReceptionist,
} from '../../lib/supervisorScope';
import type {
  HandoverModuleScope,
  ManagementStateSnapshot,
  OperationalUnitName,
  ShiftHandover,
  StaffUser,
} from '../../types/hotel';

function getAllowedUnitsForUser(
  user: StaffUser,
  scopeFilter?: HandoverModuleScope
): OperationalUnitName[] {
  const allPosOrInv: OperationalUnitName[] = [
    ...HANDOVER_POS_UNITS,
    ...HANDOVER_INVENTORY_UNITS,
  ];
  let base: OperationalUnitName[] = allPosOrInv;

  if (scopeFilter === 'POS') base = [...HANDOVER_POS_UNITS];
  else if (scopeFilter === 'Inventory') base = [...HANDOVER_INVENTORY_UNITS];

  if (user.role === 'Supervisor') {
    const supScope = getSupervisorScope(user.supervisorUnit);
    const filtered = base.filter((u) => supScope.operationalUnits.includes(u));
    return filtered.length > 0 ? filtered : base;
  }
  if (user.role === 'Waiter') {
    const allowed = getWaiterAllowedUnits(user);
    return base.filter((u) => allowed.includes(u));
  }
  if (user.role === 'Inventory') {
    return base.filter((u) => u === 'Inventory & Store');
  }
  if (user.role === 'Receptionist') {
    return isLaundryReceptionist(user) ? base.filter((u) => u === 'Laundry Desk') : [];
  }
  return base;
}

function buildAutoShiftSummary(
  state: ManagementStateSnapshot,
  user: StaffUser,
  moduleScope: HandoverModuleScope,
  unit: OperationalUnitName
): { summary: string; stockNotes: string; pendingTasks: string } {
  const today = getLagosToday();
  if (moduleScope === 'Inventory') {
    const pendingReqs = state.stockRequisitions.filter(
      (r) => r.status === 'Pending' || r.status === 'Partially Released'
    );
    const lowStore = state.inventoryItems.filter(
      (i) => (i.storeStock ?? i.currentStock) <= i.reorderLevel
    );
    const todayGrns = state.inventoryMovements.filter(
      (m) => m.movementType === 'Restock' && m.createdAt.startsWith(today)
    );
    return {
      summary: `Central Store shift report by ${user.name} (${today}): ${todayGrns.length} GRN receipt line(s) posted today. ${pendingReqs.length} departmental requisition(s) awaiting Store verification/release.`,
      stockNotes:
        lowStore.length > 0
          ? `Low Central Store alerts on: ${lowStore.map((i) => `${i.name} (${i.storeStock} ${i.unit})`).join(', ')}.`
          : 'All Central Store SKUs above minimum reorder thresholds; cold-room and bin card balances verified.',
      pendingTasks:
        pendingReqs.length > 0
          ? `Review and release pending requisition items: ${pendingReqs.map((r) => r.reqRef).join(', ')}.`
          : 'Monitor incoming department requisitions and scheduled supplier deliveries.',
    };
  }

  if (unit === 'Laundry Desk') {
    const activeLaundry = state.laundryOrders.filter(
      (l) => l.status !== 'Delivered' && l.voidStatus !== 'Voided'
    );
    const todayTotal = state.laundryOrders
      .filter((l) => l.createdAt.startsWith(today) && l.voidStatus !== 'Voided')
      .reduce((s, o) => s + o.totalNgn, 0);
    return {
      summary: `Laundry Desk shift summary by ${user.name} (${today}): ${formatNgn(todayTotal)} billed today across Laundry dockets. ${activeLaundry.length} active garment docket(s) in progress.`,
      stockNotes: 'Laundry presses, tagging station, and eco solvent floor stock inspected and secured.',
      pendingTasks:
        activeLaundry.length > 0
          ? `Complete processing/delivery for: ${activeLaundry.slice(0, 4).map((l) => l.orderRef).join(', ')}.`
          : 'All current guest laundry dockets ready or delivered.',
    };
  }

  const spMap: Record<string, string> = {
    'Main Restaurant': 'Main Restaurant',
    Bar: 'Sky Lounge Bar',
    'Pool Bar': 'Pool Bar',
  };
  const spName = spMap[unit] || 'Main Restaurant';
  const unitOrders = state.posOrders.filter(
    (o) => o.salesPoint === spName && o.createdAt.startsWith(today) && o.voidStatus !== 'Voided'
  );
  const unitTotal = unitOrders.reduce((s, o) => s + o.totalNgn, 0);
  const openOrders = unitOrders.filter((o) => o.status !== 'Settled');
  return {
    summary: `${spName} POS shift summary by ${user.name} (${today}): ${unitOrders.length} orders totalling ${formatNgn(unitTotal)}. All card slips and cash receipts reconciled against shift ledger.`,
    stockNotes: `${spName} POS terminals online with thermal paper; bar/kitchen floor par checked.`,
    pendingTasks:
      openOrders.length > 0
        ? `Close open table/room tickets: ${openOrders.slice(0, 4).map((o) => o.orderRef).join(', ')}.`
        : 'Confirm incoming store requisition deliveries for next cover.',
  };
}

function handlePrintHandover(hov: ShiftHandover, format: 'docket' | 'invoice') {
  printDocument({
    format,
    title: format === 'docket' ? 'Shift Handover Docket' : 'Official Digital Shift Handover Report',
    docRef: hov.handoverRef,
    subtitle: `${hov.moduleScope} Module · ${hov.unit} (${hov.department})`,
    issuedAt: formatLagosDateTime(hov.submittedAt),
    issuedBy: hov.outgoingStaffName,
    meta: [
      { label: 'Shift Date & Window', value: `${hov.shiftDate} · ${hov.shiftPeriod}` },
      { label: 'Outgoing Staff', value: `${hov.outgoingStaffName} (${hov.outgoingStaffRole})` },
      { label: 'Designated Incoming', value: hov.incomingStaffName || 'Next Incoming Shift Staff' },
      { label: 'Status', value: hov.status },
      {
        label: 'Acknowledged By',
        value: hov.acknowledgedByName
          ? `${hov.acknowledgedByName} at ${formatLagosDateTime(hov.acknowledgedAt || hov.submittedAt)}`
          : 'Pending Incoming Receipt',
      },
    ],
    columns: [
      { header: 'Handover Section' },
      { header: 'Recorded Details' },
    ],
    rows: [
      ['Outgoing Summary Report', hov.summaryReport],
      ['Cash Float / Till Handed Over', formatNgn(hov.cashFloatNgn)],
      ['Stock, Keys & Equipment Status', hov.stockAndEquipmentStatus || 'Nominal / Verified'],
      ['Pending Tasks for Incoming Shift', hov.pendingTasks || 'None recorded'],
      [
        'Incoming Acknowledgment Note',
        hov.status === 'Acknowledged'
          ? `${hov.acknowledgmentNote}${hov.discrepancyFlagged ? ' [DISCREPANCY FLAGGED]' : ''}`
          : 'Awaiting incoming staff acknowledgment',
      ],
    ],
    totals: [
      { label: 'Verified Handover Cash Float', value: formatNgn(hov.cashFloatNgn), emphasis: true },
    ],
    footerNote: 'Gladmann Hotel Dual-Custody Digital Shift Handover Control.',
  });
}

// -----------------------------------------------------------------------------
// MANDATORY INCOMING ACKNOWLEDGMENT GATE (BLOCKS POS / INVENTORY UNTIL SIGNED)
// -----------------------------------------------------------------------------
interface ShiftHandoverGateProps {
  handover: ShiftHandover;
  user: StaffUser;
  moduleLabel: string;
  onRefresh: () => Promise<void>;
}

export const ShiftHandoverGate: React.FC<ShiftHandoverGateProps> = ({
  handover,
  user,
  moduleLabel,
  onRefresh,
}) => {
  const [note, setNote] = useState('');
  const [discrepancyFlagged, setDiscrepancyFlagged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleAcknowledge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (discrepancyFlagged && note.trim().length < 4) {
      setError('Enter details of the cash float, stock, or terminal discrepancy before unlocking.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.acknowledgeShiftHandover(handover.id, {
        acknowledgmentNote: note.trim() || undefined,
        discrepancyFlagged,
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to acknowledge handover.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto py-4">
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="bg-[#0B192C] text-white px-6 py-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded bg-[#C59B43] text-[#0B192C] flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <p className="text-[11px] font-mono text-[#D6B265]">
                MANDATORY SHIFT HANDOVER GATE · {handover.handoverRef}
              </p>
              <h2
                style={{ fontFamily: 'var(--font-display)' }}
                className="text-xl font-semibold text-white mt-0.5"
              >
                Acknowledge Incoming Shift to Unlock {moduleLabel}
              </h2>
              <p className="text-xs text-slate-300 mt-1">
                {user.name}, confirm receipt of the outgoing shift report, float, and station stock before{' '}
                {handover.moduleScope} operations open.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => handlePrintHandover(handover, 'docket')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-white/25 rounded text-xs font-semibold text-white hover:bg-white/10 cursor-pointer shrink-0"
          >
            <Printer className="w-3.5 h-3.5" />
            Print Handover
          </button>
        </div>

        <div className="p-6 space-y-5 text-xs">
          {error && (
            <div className="px-4 py-3 bg-rose-50 border border-rose-200 rounded text-rose-900">
              {error}
            </div>
          )}

          {/* Outgoing Metadata Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-[#F8F9FA] border border-slate-200 rounded p-4">
            <div>
              <p className="text-[11px] text-slate-500">Outgoing Staff</p>
              <p className="font-semibold text-[#0B192C] mt-0.5">{handover.outgoingStaffName}</p>
              <p className="text-[10px] text-slate-500">{handover.outgoingStaffRole}</p>
            </div>
            <div>
              <p className="text-[11px] text-slate-500">Unit &amp; Scope</p>
              <p className="font-semibold text-[#0B192C] mt-0.5">{handover.unit}</p>
              <p className="text-[10px] text-slate-500">{handover.moduleScope} Module</p>
            </div>
            <div>
              <p className="text-[11px] text-slate-500">Submitted (WAT)</p>
              <p className="font-mono font-semibold text-[#0B192C] mt-0.5">
                {formatLagosDateTime(handover.submittedAt)}
              </p>
              <p className="text-[10px] text-slate-500">{handover.shiftDate}</p>
            </div>
            <div>
              <p className="text-[11px] text-slate-500">Handover Float / Till</p>
              <p className="font-mono tabular-nums text-sm font-bold text-[#0B192C] mt-0.5">
                {formatNgn(handover.cashFloatNgn)}
              </p>
              <p className="text-[10px] text-slate-500">Verify physical count</p>
            </div>
          </div>

          {/* Outgoing Report Details */}
          <div className="space-y-3">
            <div className="border border-slate-200 rounded p-4">
              <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
                Outgoing Shift Summary Report
              </p>
              <p className="text-sm text-[#0B192C] leading-relaxed">{handover.summaryReport}</p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="border border-slate-200 rounded p-4">
                <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
                  Stock, Keys &amp; Equipment Condition
                </p>
                <p className="text-xs text-slate-700 leading-relaxed">
                  {handover.stockAndEquipmentStatus || 'No equipment notes provided.'}
                </p>
              </div>
              <div className="border border-slate-200 rounded p-4">
                <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
                  Pending Tasks &amp; Follow-Ups
                </p>
                <p className="text-xs text-slate-700 leading-relaxed">
                  {handover.pendingTasks || 'No pending follow-ups recorded.'}
                </p>
              </div>
            </div>
          </div>

          {/* Incoming Staff Acknowledgment Form */}
          <form onSubmit={handleAcknowledge} className="pt-4 border-t border-slate-200 space-y-3">
            <div>
              <label className="block text-slate-700 font-semibold mb-1">
                Incoming Staff Verification Note {discrepancyFlagged ? '(Required for Discrepancy)' : '(Optional)'}
              </label>
              <textarea
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Confirm cash float counted, keys/terminals received, and opening floor stock verified..."
                className="w-full p-3 border border-slate-300 rounded text-xs"
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded px-3 py-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={discrepancyFlagged}
                onChange={(e) => setDiscrepancyFlagged(e.target.checked)}
                className="rounded border-amber-400"
              />
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                Flag float variance or stock/equipment discrepancy (automatically alerts Auditor &amp; Supervisor)
              </span>
            </label>

            <button
              type="submit"
              disabled={busy}
              className="w-full min-h-[46px] bg-[#0B192C] hover:bg-[#132844] disabled:bg-slate-300 text-white text-sm font-semibold rounded-md flex items-center justify-center gap-2 cursor-pointer transition-colors"
            >
              <CheckCircle2 className="w-4 h-4 text-[#D6B265]" />
              {busy
                ? 'Recording Acknowledgment...'
                : `Acknowledge Receipt & Unlock ${moduleLabel}`}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};

// -----------------------------------------------------------------------------
// QUICK OUTGOING HANDOVER MODAL (ACCESSIBLE INSIDE POS, LAUNDRY & INVENTORY)
// -----------------------------------------------------------------------------
interface ShiftHandoverQuickModalProps {
  open: boolean;
  onClose: () => void;
  state: ManagementStateSnapshot;
  user: StaffUser;
  defaultScope: HandoverModuleScope;
  defaultUnit?: OperationalUnitName;
  onSuccess: (handoverRef: string) => void;
  onRefresh: () => Promise<void>;
}

export const ShiftHandoverQuickModal: React.FC<ShiftHandoverQuickModalProps> = ({
  open,
  onClose,
  state,
  user,
  defaultScope,
  defaultUnit,
  onSuccess,
  onRefresh,
}) => {
  const allowedUnits = useMemo(
    () => getAllowedUnitsForUser(user, defaultScope),
    [user, defaultScope]
  );
  const initialUnit =
    defaultUnit && allowedUnits.includes(defaultUnit)
      ? defaultUnit
      : allowedUnits[0] || (defaultScope === 'Inventory' ? 'Inventory & Store' : 'Main Restaurant');

  const [unit, setUnit] = useState<OperationalUnitName>(initialUnit);
  const [incomingStaffId, setIncomingStaffId] = useState<string>('');
  const [cashFloatNgn, setCashFloatNgn] = useState<number>(defaultScope === 'Inventory' ? 15000 : 25000);
  const [summaryReport, setSummaryReport] = useState('');
  const [stockAndEquipmentStatus, setStockAndEquipmentStatus] = useState('');
  const [pendingTasks, setPendingTasks] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const incomingCandidates = useMemo(
    () =>
      state.staffUsers.filter(
        (s) =>
          s.active &&
          s.id !== user.id &&
          ['Waiter', 'Receptionist', 'Inventory', 'Supervisor', 'Administrator', 'Super Administrator'].includes(
            s.role
          )
      ),
    [state.staffUsers, user.id]
  );

  if (!open) return null;

  const handleAutoFill = () => {
    const draft = buildAutoShiftSummary(state, user, defaultScope, unit);
    setSummaryReport(draft.summary);
    setStockAndEquipmentStatus(draft.stockNotes);
    setPendingTasks(draft.pendingTasks);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (summaryReport.trim().length < 8) {
      setError('Enter a clear outgoing shift summary report before submitting.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.createShiftHandover({
        moduleScope: defaultScope,
        unit,
        incomingStaffId: incomingStaffId || null,
        cashFloatNgn,
        summaryReport: summaryReport.trim(),
        stockAndEquipmentStatus: stockAndEquipmentStatus.trim(),
        pendingTasks: pendingTasks.trim(),
      });
      await onRefresh();
      onSuccess(res.handover.handoverRef);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit shift handover.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-lg max-w-xl w-full overflow-hidden">
        <div className="px-5 py-4 bg-[#0B192C] text-white flex items-center justify-between gap-3">
          <div>
            <p className="text-[11px] font-mono text-[#D6B265]">
              DIGITAL SHIFT HANDOVER · {defaultScope.toUpperCase()}
            </p>
            <h3 className="text-base font-semibold">Submit Outgoing Shift Summary Report</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-300 hover:text-white cursor-pointer"
            aria-label="Close handover modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-3 text-xs">
          {error && (
            <div className="px-3 py-2 bg-rose-50 border border-rose-200 rounded text-rose-900">
              {error}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 bg-[#F8F9FA] border border-slate-200 rounded px-3 py-2">
            <span className="text-slate-600">
              Incoming staff must acknowledge this report to unlock {defaultScope}.
            </span>
            <button
              type="button"
              onClick={handleAutoFill}
              className="px-2.5 py-1 bg-white border border-slate-300 rounded font-semibold text-[#0B192C] hover:bg-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Auto-fill Live Totals
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div>
              <label className="block text-slate-600 mb-1">Operational Unit</label>
              <select
                value={unit}
                onChange={(e) => setUnit(e.target.value as OperationalUnitName)}
                className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
              >
                {allowedUnits.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Incoming Staff Member</label>
              <select
                value={incomingStaffId}
                onChange={(e) => setIncomingStaffId(e.target.value)}
                className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
              >
                <option value="">Any Incoming Shift Staff</option>
                {incomingCandidates.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.role})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Cash Float Handed Over (₦)</label>
              <input
                type="number"
                min={0}
                value={cashFloatNgn}
                onChange={(e) => setCashFloatNgn(Math.max(0, Number(e.target.value)))}
                className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono text-right"
              />
            </div>
          </div>

          <div>
            <label className="block text-slate-600 font-medium mb-1">Outgoing Summary Report *</label>
            <textarea
              required
              rows={3}
              value={summaryReport}
              onChange={(e) => setSummaryReport(e.target.value)}
              placeholder="Summarize shift sales/orders settled, POS terminal EOD batch, physical stock checks, and cash float balance..."
              className="w-full p-2.5 border border-slate-300 rounded"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label className="block text-slate-600 mb-1">Stock, Keys &amp; Equipment Status</label>
              <input
                type="text"
                value={stockAndEquipmentStatus}
                onChange={(e) => setStockAndEquipmentStatus(e.target.value)}
                placeholder="e.g. Terminals online, keys sealed"
                className="w-full h-9 px-2.5 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Pending Tasks for Next Shift</label>
              <input
                type="text"
                value={pendingTasks}
                onChange={(e) => setPendingTasks(e.target.value)}
                placeholder="e.g. Track REQ-2611-01 store release"
                className="w-full h-9 px-2.5 border border-slate-300 rounded"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 border border-slate-300 rounded text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="h-9 px-4 bg-[#0B192C] hover:bg-[#132844] disabled:bg-slate-300 text-white font-semibold rounded inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5 text-[#D6B265]" />
              {busy ? 'Submitting...' : 'Submit Digital Shift Handover'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

// -----------------------------------------------------------------------------
// DEDICATED SHIFT HANDOVER HUB TAB
// -----------------------------------------------------------------------------
interface ShiftHandoverViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

export const ShiftHandoverView: React.FC<ShiftHandoverViewProps> = ({
  state,
  user,
  onRefresh,
}) => {
  const today = getLagosToday();
  const isSupervisor = user.role === 'Supervisor';
  const supScope = useMemo(
    () => (isSupervisor ? getSupervisorScope(user.supervisorUnit) : null),
    [isSupervisor, user.supervisorUnit]
  );

  const canSubmitPos =
    user.role === 'Super Administrator' ||
    user.role === 'Administrator' ||
    user.role === 'Waiter' ||
    isLaundryReceptionist(user) ||
    (isSupervisor &&
      Boolean(
        supScope?.operationalUnits.some((u) => HANDOVER_POS_UNITS.includes(u))
      ));

  const canSubmitInventory =
    user.role === 'Super Administrator' ||
    user.role === 'Administrator' ||
    user.role === 'Inventory' ||
    (isSupervisor &&
      Boolean(supScope?.operationalUnits.includes('Inventory & Store')));

  const canSubmitAny = canSubmitPos || canSubmitInventory;

  const [moduleScope, setModuleScope] = useState<HandoverModuleScope>(() =>
    canSubmitInventory && !canSubmitPos ? 'Inventory' : 'POS'
  );
  const allowedUnits = useMemo(
    () => getAllowedUnitsForUser(user, moduleScope),
    [user, moduleScope]
  );
  const [unit, setUnit] = useState<OperationalUnitName>(
    () => allowedUnits[0] || (moduleScope === 'Inventory' ? 'Inventory & Store' : 'Main Restaurant')
  );
  const [incomingStaffId, setIncomingStaffId] = useState<string>('');
  const [cashFloatNgn, setCashFloatNgn] = useState<number>(25000);
  const [summaryReport, setSummaryReport] = useState('');
  const [stockAndEquipmentStatus, setStockAndEquipmentStatus] = useState('');
  const [pendingTasks, setPendingTasks] = useState('');

  const [ackTargetId, setAckTargetId] = useState<string | null>(null);
  const [ackNote, setAckNote] = useState('');
  const [ackDiscrepancy, setAckDiscrepancy] = useState(false);

  const [filterScope, setFilterScope] = useState<'All' | HandoverModuleScope>('All');
  const [filterStatus, setFilterStatus] = useState<
    'All' | 'Pending Acknowledgment' | 'Acknowledged'
  >('All');

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const handovers = state.shiftHandovers || [];
  const pendingForMe = useMemo(
    () => getPendingHandoversForUser(handovers, user),
    [handovers, user]
  );

  const incomingCandidates = useMemo(
    () =>
      state.staffUsers.filter(
        (s) =>
          s.active &&
          s.id !== user.id &&
          ['Waiter', 'Receptionist', 'Inventory', 'Supervisor', 'Administrator', 'Super Administrator'].includes(
            s.role
          )
      ),
    [state.staffUsers, user.id]
  );

  const filteredHandovers = useMemo(() => {
    return handovers.filter((h) => {
      if (filterScope !== 'All' && h.moduleScope !== filterScope) return false;
      if (filterStatus !== 'All' && h.status !== filterStatus) return false;
      return true;
    });
  }, [handovers, filterScope, filterStatus]);

  const handleScopeChange = (nextScope: HandoverModuleScope) => {
    setModuleScope(nextScope);
    const units = getAllowedUnitsForUser(user, nextScope);
    setUnit(units[0] || (nextScope === 'Inventory' ? 'Inventory & Store' : 'Main Restaurant'));
    setCashFloatNgn(nextScope === 'Inventory' ? 15000 : 25000);
  };

  const handleAutoFill = () => {
    const draft = buildAutoShiftSummary(state, user, moduleScope, unit);
    setSummaryReport(draft.summary);
    setStockAndEquipmentStatus(draft.stockNotes);
    setPendingTasks(draft.pendingTasks);
  };

  const handleSubmitHandover = async (e: React.FormEvent) => {
    e.preventDefault();
    if (summaryReport.trim().length < 8) {
      setFeedback({ type: 'err', text: 'Enter a summary report of at least 8 characters.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.createShiftHandover({
        moduleScope,
        unit,
        incomingStaffId: incomingStaffId || null,
        cashFloatNgn,
        summaryReport: summaryReport.trim(),
        stockAndEquipmentStatus: stockAndEquipmentStatus.trim(),
        pendingTasks: pendingTasks.trim(),
      });
      setSummaryReport('');
      setStockAndEquipmentStatus('');
      setPendingTasks('');
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Shift Handover ${res.handover.handoverRef} submitted. Incoming staff must acknowledge receipt before accessing ${moduleScope}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to submit shift handover.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAcknowledgeRow = async (hov: ShiftHandover) => {
    if (ackDiscrepancy && ackNote.trim().length < 4) {
      setFeedback({ type: 'err', text: 'Describe the discrepancy in your verification note.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await api.acknowledgeShiftHandover(hov.id, {
        acknowledgmentNote: ackNote.trim() || undefined,
        discrepancyFlagged: ackDiscrepancy,
      });
      setAckTargetId(null);
      setAckNote('');
      setAckDiscrepancy(false);
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Acknowledged receipt of ${hov.handoverRef}. ${hov.moduleScope} module unlocked for ${hov.unit}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to acknowledge handover.',
      });
    } finally {
      setBusy(false);
    }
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

      {/* Pending Incoming Acknowledgments Awaiting User */}
      {pendingForMe.length > 0 && (
        <div className="bg-amber-50 border border-amber-300 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-[11px] font-mono font-bold text-amber-900">
                ACTION REQUIRED · {pendingForMe.length} HANDOVER(S) AWAITING YOUR ACKNOWLEDGMENT
              </p>
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Acknowledge Incoming Shift Handovers to Unlock POS / Inventory Access
              </h3>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {pendingForMe.map((hov) => {
              const isExpanded = ackTargetId === hov.id;
              return (
                <div
                  key={hov.id}
                  className="bg-white border border-amber-200 rounded-md p-4 space-y-3 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-mono font-bold text-[#0B192C]">
                        {hov.handoverRef} · {hov.moduleScope} ({hov.unit})
                      </p>
                      <p className="text-slate-500">
                        From {hov.outgoingStaffName} · {formatLagosDateTime(hov.submittedAt)}
                      </p>
                    </div>
                    <span className="font-mono font-bold text-[#0B192C]">
                      Float: {formatNgn(hov.cashFloatNgn)}
                    </span>
                  </div>

                  <p className="text-slate-700 leading-relaxed">{hov.summaryReport}</p>

                  {!isExpanded ? (
                    <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
                      <button
                        type="button"
                        onClick={() => {
                          setAckTargetId(hov.id);
                          setAckNote('');
                          setAckDiscrepancy(false);
                        }}
                        className="px-3 py-1.5 bg-[#0B192C] text-white font-semibold rounded cursor-pointer"
                      >
                        Review &amp; Acknowledge Receipt
                      </button>
                      <button
                        type="button"
                        onClick={() => handlePrintHandover(hov, 'docket')}
                        className="px-2.5 py-1.5 border border-slate-300 rounded text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                      >
                        Print Docket
                      </button>
                    </div>
                  ) : (
                    <div className="pt-2 border-t border-slate-200 space-y-2">
                      <textarea
                        rows={2}
                        value={ackNote}
                        onChange={(e) => setAckNote(e.target.value)}
                        placeholder="Verification note (float, keys, opening stock checked)..."
                        className="w-full p-2 border border-slate-300 rounded text-xs"
                      />
                      <label className="flex items-center gap-2 text-[11px] text-amber-900 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={ackDiscrepancy}
                          onChange={(e) => setAckDiscrepancy(e.target.checked)}
                        />
                        Flag discrepancy for Audit &amp; Supervisor review
                      </label>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleAcknowledgeRow(hov)}
                          className="px-3 py-1.5 bg-emerald-700 text-white font-semibold rounded cursor-pointer"
                        >
                          Confirm Receipt &amp; Unlock
                        </button>
                        <button
                          type="button"
                          onClick={() => setAckTargetId(null)}
                          className="px-2.5 py-1.5 border border-slate-300 rounded text-slate-600 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Outgoing Shift Handover Submission Form */}
        {canSubmitAny && (
          <form
            onSubmit={handleSubmitHandover}
            className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C] flex items-center gap-2">
                  <ArrowRightLeft className="w-4 h-4 text-[#C59B43]" />
                  Submit Outgoing Shift Handover
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Outgoing staff records shift summary &amp; float; incoming staff must acknowledge before
                  accessing POS or Inventory.
                </p>
              </div>
              <button
                type="button"
                onClick={handleAutoFill}
                className="px-2.5 py-1 border border-slate-300 rounded text-[11px] font-semibold text-[#0B192C] hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Auto-fill Totals
              </button>
            </div>

            {canSubmitPos && canSubmitInventory && (
              <div>
                <label className="block text-slate-600 mb-1">Gated Module Scope</label>
                <div className="grid grid-cols-2 gap-1 bg-slate-100 p-1 rounded">
                  {(['POS', 'Inventory'] as const).map((sc) => (
                    <button
                      key={sc}
                      type="button"
                      onClick={() => handleScopeChange(sc)}
                      className={`py-1.5 rounded font-semibold cursor-pointer ${
                        moduleScope === sc ? 'bg-[#0B192C] text-white' : 'text-slate-600'
                      }`}
                    >
                      {sc} Module
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className="block text-slate-600 mb-1">Operational Unit</label>
                <select
                  value={unit}
                  onChange={(e) => setUnit(e.target.value as OperationalUnitName)}
                  className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                >
                  {allowedUnits.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Incoming Staff Member</label>
                <select
                  value={incomingStaffId}
                  onChange={(e) => setIncomingStaffId(e.target.value)}
                  className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                >
                  <option value="">Any Incoming Shift Staff</option>
                  {incomingCandidates.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.role})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-slate-600 mb-1">Cash Float / Till Handed Over (₦)</label>
              <input
                type="number"
                min={0}
                value={cashFloatNgn}
                onChange={(e) => setCashFloatNgn(Math.max(0, Number(e.target.value)))}
                className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono text-right"
              />
            </div>

            <div>
              <label className="block text-slate-600 mb-1">Outgoing Summary Report *</label>
              <textarea
                required
                rows={3}
                value={summaryReport}
                onChange={(e) => setSummaryReport(e.target.value)}
                placeholder="Summarize settled transactions, shift variance check, physical inventory counts, and handover status..."
                className="w-full p-2.5 border border-slate-300 rounded"
              />
            </div>

            <div>
              <label className="block text-slate-600 mb-1">Stock, Keys &amp; Equipment Condition</label>
              <input
                type="text"
                value={stockAndEquipmentStatus}
                onChange={(e) => setStockAndEquipmentStatus(e.target.value)}
                placeholder="e.g. POS terminals charged, cold-room padlock sealed"
                className="w-full h-9 px-2.5 border border-slate-300 rounded"
              />
            </div>

            <div>
              <label className="block text-slate-600 mb-1">Pending Tasks / Follow-Ups</label>
              <input
                type="text"
                value={pendingTasks}
                onChange={(e) => setPendingTasks(e.target.value)}
                placeholder="e.g. Process morning Bar requisition REQ-2611-02"
                className="w-full h-9 px-2.5 border border-slate-300 rounded"
              />
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full h-10 bg-[#0B192C] hover:bg-[#132844] disabled:bg-slate-300 text-white font-semibold rounded inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5 text-[#D6B265]" />
              {busy ? 'Submitting...' : 'Submit Outgoing Handover'}
            </button>
          </form>
        )}

        {/* Shift Handover Audit Trail & History Ledger */}
        <div
          className={`${
            canSubmitAny ? 'lg:col-span-7' : 'lg:col-span-12'
          } bg-white border border-slate-200 rounded-lg p-5 space-y-4`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Digital Shift Handover Register ({filteredHandovers.length})
              </h3>
              <p className="text-xs text-slate-500">
                Dual-custody record of outgoing shift reports and incoming staff acknowledgments.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                value={filterScope}
                onChange={(e) => setFilterScope(e.target.value as any)}
                className="h-8 px-2 border border-slate-300 rounded bg-white"
              >
                <option value="All">All Modules</option>
                <option value="POS">POS Module</option>
                <option value="Inventory">Inventory Module</option>
              </select>
              <select
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value as any)}
                className="h-8 px-2 border border-slate-300 rounded bg-white"
              >
                <option value="All">All Statuses</option>
                <option value="Pending Acknowledgment">Pending Acknowledgment</option>
                <option value="Acknowledged">Acknowledged</option>
              </select>
              <button
                type="button"
                onClick={() =>
                  exportToExcel(
                    `gladmann_shift_handovers_${today}`,
                    'Shift Handovers',
                    [
                      { header: 'Ref', value: (h) => h.handoverRef },
                      { header: 'Shift Date', value: (h) => h.shiftDate },
                      { header: 'Module', value: (h) => h.moduleScope },
                      { header: 'Unit', value: (h) => h.unit },
                      { header: 'Outgoing Staff', value: (h) => h.outgoingStaffName },
                      { header: 'Designated Incoming', value: (h) => h.incomingStaffName || 'Next Shift' },
                      { header: 'Float (NGN)', value: (h) => h.cashFloatNgn },
                      { header: 'Summary Report', value: (h) => h.summaryReport },
                      { header: 'Status', value: (h) => h.status },
                      { header: 'Acknowledged By', value: (h) => h.acknowledgedByName || 'Pending' },
                      { header: 'Discrepancy', value: (h) => (h.discrepancyFlagged ? 'Flagged' : 'Clean') },
                    ],
                    filteredHandovers
                  )
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                Export Excel
              </button>
            </div>
          </div>

          <div className="space-y-3">
            {filteredHandovers.length === 0 ? (
              <div className="border border-slate-200 rounded p-8 text-center text-xs text-slate-500">
                No digital shift handovers match the selected filters.
              </div>
            ) : (
              filteredHandovers.map((hov) => {
                const isPending = hov.status === 'Pending Acknowledgment';
                const canAckThis =
                  isPending &&
                  hov.outgoingStaffId !== user.id &&
                  (!hov.incomingStaffId ||
                    hov.incomingStaffId === user.id ||
                    user.role === 'Administrator' ||
                    user.role === 'Super Administrator');
                const isInlineAck = ackTargetId === hov.id;

                return (
                  <div
                    key={hov.id}
                    className={`border rounded-md p-4 space-y-2.5 text-xs ${
                      isPending ? 'border-amber-300 bg-amber-50/30' : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-[#0B192C]">
                            {hov.handoverRef}
                          </span>
                          <span className="text-slate-400">·</span>
                          <span className="font-semibold text-[#0B192C]">
                            {hov.moduleScope} / {hov.unit}
                          </span>
                          <span className="text-slate-400">·</span>
                          <span className="font-mono text-slate-500">{hov.shiftDate}</span>
                        </div>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          Outgoing: <strong className="text-[#0B192C]">{hov.outgoingStaffName}</strong>{' '}
                          ({formatLagosDateTime(hov.submittedAt)}) · Target:{' '}
                          <strong className="text-[#0B192C]">
                            {hov.incomingStaffName || 'Next Incoming Staff'}
                          </strong>
                        </p>
                      </div>

                      <div className="text-right shrink-0">
                        <span
                          className={`font-semibold ${
                            isPending
                              ? 'text-amber-800'
                              : hov.discrepancyFlagged
                                ? 'text-rose-700'
                                : 'text-emerald-700'
                          }`}
                        >
                          {hov.status}
                          {hov.discrepancyFlagged ? ' · Discrepancy Flagged' : ''}
                        </span>
                        <span className="block font-mono tabular-nums font-bold text-[#0B192C] mt-0.5">
                          Float: {formatNgn(hov.cashFloatNgn)}
                        </span>
                      </div>
                    </div>

                    <p className="text-slate-700 leading-relaxed">{hov.summaryReport}</p>

                    {(hov.stockAndEquipmentStatus || hov.pendingTasks) && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-slate-100 text-[11px] text-slate-600">
                        <div>
                          <span className="font-semibold text-slate-700">Stock &amp; Equipment: </span>
                          {hov.stockAndEquipmentStatus || 'Nominal'}
                        </div>
                        <div>
                          <span className="font-semibold text-slate-700">Pending Tasks: </span>
                          {hov.pendingTasks || 'None'}
                        </div>
                      </div>
                    )}

                    {hov.status === 'Acknowledged' && (
                      <div className="bg-[#F8F9FA] border border-slate-200 rounded px-3 py-2 text-[11px] text-slate-700">
                        <span className="font-semibold text-emerald-800">
                          Acknowledged by {hov.acknowledgedByName}
                        </span>{' '}
                        ({formatLagosDateTime(hov.acknowledgedAt || hov.submittedAt)}):{' '}
                        {hov.acknowledgmentNote}
                      </div>
                    )}

                    {isInlineAck && (
                      <div className="bg-white border border-slate-200 rounded p-3 space-y-2">
                        <textarea
                          rows={2}
                          value={ackNote}
                          onChange={(e) => setAckNote(e.target.value)}
                          placeholder="Verification note..."
                          className="w-full p-2 border border-slate-300 rounded text-xs"
                        />
                        <label className="flex items-center gap-2 text-[11px] text-amber-900 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={ackDiscrepancy}
                            onChange={(e) => setAckDiscrepancy(e.target.checked)}
                          />
                          Flag discrepancy for Audit &amp; Supervisor review
                        </label>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleAcknowledgeRow(hov)}
                            className="px-3 py-1 bg-emerald-700 text-white font-semibold rounded cursor-pointer"
                          >
                            Confirm Acknowledgment
                          </button>
                          <button
                            type="button"
                            onClick={() => setAckTargetId(null)}
                            className="px-2.5 py-1 border border-slate-300 rounded text-slate-600 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                      {canAckThis && !isInlineAck && (
                        <button
                          type="button"
                          onClick={() => {
                            setAckTargetId(hov.id);
                            setAckNote('');
                            setAckDiscrepancy(false);
                          }}
                          className="px-3 py-1 bg-[#0B192C] text-white font-semibold rounded cursor-pointer"
                        >
                          Acknowledge Receipt
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handlePrintHandover(hov, 'docket')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded text-[11px] text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                      >
                        <Printer className="w-3 h-3" />
                        Docket
                      </button>
                      <button
                        type="button"
                        onClick={() => handlePrintHandover(hov, 'invoice')}
                        className="px-2.5 py-1 border border-slate-300 rounded text-[11px] text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                      >
                        Handover Sheet
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
