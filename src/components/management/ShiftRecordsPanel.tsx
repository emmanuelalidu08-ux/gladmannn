import React, { useMemo, useState } from 'react';
import {
  AlertOctagon,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Edit3,
  FileSpreadsheet,
  PlusCircle,
  Printer,
} from 'lucide-react';
import { api } from '../../lib/api';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import {
  formatLagosDateTime,
  formatNgn,
  formatShiftWindow,
  getLagosShiftDate,
  getLagosShiftDateFromIso,
} from '../../lib/format';
import { getSupervisorScope, isStaffInSupervisorScope } from '../../lib/supervisorScope';
import type { ManagementStateSnapshot, ShiftReport, ShiftType, StaffUser } from '../../types/hotel';

interface ShiftRecordsPanelProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  scope: 'pos' | 'front_desk' | 'all';
  onRefresh: () => Promise<void>;
}

interface UnifiedReceiptRow {
  id: string;
  receiptRef: string;
  timestamp: string;
  shiftDate: string;
  department: string;
  branchId: string;
  itemSummary: string;
  qty: number;
  unitPriceNgn: number;
  totalNgn: number;
  channel: string;
  guestName: string;
  staffId: string;
  staffName: string;
  status: string;
  flagged?: boolean;
  flagComment?: string;
  details: Array<{ label: string; value: string }>;
}

export const ShiftRecordsPanel: React.FC<ShiftRecordsPanelProps> = ({
  state,
  user,
  scope,
  onRefresh,
}) => {
  const today = getLagosShiftDate();
  const [dateFilter, setDateFilter] = useState<string>('');
  const [staffFilter, setStaffFilter] = useState<string>('All');
  const [deptFilter, setDeptFilter] = useState<string>('All');
  const [shiftTypeFilter, setShiftTypeFilter] = useState<ShiftType>('All');
  const [branchFilter, setBranchFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('All');

  const [expandedShiftId, setExpandedShiftId] = useState<string | null>(null);
  const [expandedReceiptId, setExpandedReceiptId] = useState<string | null>(null);

  const [shiftInputs, setShiftInputs] = useState<
    Record<string, { cash: number; pos: number; transfer: number; other: number; notes: string }>
  >({});

  // Review / Flag / Adjustment states
  const [reviewComments, setReviewComments] = useState<Record<string, string>>({});
  const [flagDraft, setFlagDraft] = useState<{ shiftId: string; txRef: string; comment: string } | null>(null);
  const [adjustDraft, setAdjustDraft] = useState<{
    shiftId: string;
    field: 'declaredCashNgn' | 'declaredPosNgn' | 'declaredTransferNgn' | 'declaredOtherNgn';
    newValueNgn: number;
    reason: string;
  } | null>(null);

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const supScope = useMemo(
    () => (user.role === 'Supervisor' ? getSupervisorScope(user.supervisorUnit) : null),
    [user.role, user.supervisorUnit]
  );

  const isMultiDeptAuthorized =
    user.role === 'Super Administrator' ||
    user.role === 'Administrator' ||
    user.role === 'Auditor' ||
    user.role === 'Managing Director' ||
    user.role === 'General Manager' ||
    Boolean(supScope?.canViewAllFinance);

  const canReviewOrFlag =
    user.role === 'Auditor' ||
    user.role === 'Supervisor' ||
    user.role === 'Super Administrator' ||
    user.role === 'Administrator';

  const canAdjustCollections =
    user.role === 'Auditor' ||
    user.role === 'Supervisor' ||
    user.role === 'Super Administrator';

  const scopeTitle =
    scope === 'pos'
      ? 'Restaurant & Bar Departmental Shift Report'
      : scope === 'front_desk'
        ? 'Front Desk Departmental Shift Report'
        : supScope && !supScope.canViewAllFinance
          ? `${supScope.unit} Shift Reconciliation Report`
          : 'Departmental Staff Shift & Reconciliation Report';

  const scopedShiftsBase = useMemo(() => {
    return state.shiftReports.filter((sh) => {
      if (scope === 'pos') return sh.department === 'Restaurant' || sh.department === 'Bar';
      if (scope === 'front_desk') return sh.department === 'Front Desk' || sh.department === 'Accommodation';
      if (supScope && !supScope.canViewAllFinance) return supScope.departments.includes(sh.department);
      return true;
    });
  }, [state.shiftReports, scope, supScope]);

  const allowedDeptOptions = useMemo(() => {
    if (scope === 'pos') return ['Restaurant', 'Bar'];
    if (scope === 'front_desk') return ['Front Desk', 'Accommodation'];
    if (supScope && !supScope.canViewAllFinance) {
      return supScope.departments;
    }
    return [
      'Front Desk',
      'Accommodation',
      'Restaurant',
      'Bar',
      'Laundry',
      'Events/Hall',
      'Housekeeping',
      'Inventory',
      'Maintenance',
      'Finance',
    ];
  }, [scope, supScope]);

  const staffOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of state.staffUsers) {
      if (scope === 'pos' && (s.role === 'Waiter' || s.department === 'Restaurant' || s.department === 'Bar')) {
        map.set(s.id, `${s.name} (${s.staffCode})`);
      } else if (scope === 'front_desk' && (s.role === 'Receptionist' || s.department === 'Front Desk')) {
        map.set(s.id, `${s.name} (${s.staffCode})`);
      } else if (supScope && !supScope.canViewAllFinance) {
        if (s.id === user.id || isStaffInSupervisorScope(s, supScope)) {
          map.set(s.id, `${s.name} (${s.staffCode})`);
        }
      } else {
        map.set(s.id, `${s.name} (${s.staffCode})`);
      }
    }
    for (const sh of scopedShiftsBase) {
      if (!map.has(sh.staffId)) map.set(sh.staffId, sh.staffName);
    }
    return Array.from(map.entries()).map(([id, label]) => ({ id, label }));
  }, [state.staffUsers, scopedShiftsBase, scope, supScope, user.id]);

  // A. Filtered Shifts
  const filteredShifts = useMemo(() => {
    return scopedShiftsBase.filter((sh) => {
      if (branchFilter !== 'ALL' && (sh.branchId || 'br_vi') !== branchFilter) return false;
      if (dateFilter && sh.shiftDate !== dateFilter) return false;
      if (staffFilter !== 'All' && sh.staffId !== staffFilter) return false;
      if (deptFilter !== 'All' && sh.department !== deptFilter) return false;
      if (shiftTypeFilter !== 'All' && (sh.shiftType || '24h Shift') !== shiftTypeFilter) return false;
      if (statusFilter !== 'All' && sh.status !== statusFilter) return false;
      return true;
    });
  }, [scopedShiftsBase, branchFilter, dateFilter, staffFilter, deptFilter, shiftTypeFilter, statusFilter]);

  // Unified Transaction Receipts & Ledger matching active filters
  const filteredTransactions = useMemo(() => {
    return state.ledgerTransactions.filter((t) => {
      if (branchFilter !== 'ALL' && (t.branchId || 'br_vi') !== branchFilter) return false;
      if (dateFilter && getLagosShiftDateFromIso(t.createdAt, t.dateLagos) !== dateFilter) return false;
      if (staffFilter !== 'All' && t.staffId !== staffFilter) return false;
      if (scope === 'pos' && t.department !== 'Restaurant' && t.department !== 'Bar') return false;
      if (scope === 'front_desk' && t.department !== 'Front Desk' && t.department !== 'Accommodation') {
        return false;
      }
      if (deptFilter !== 'All' && t.department !== deptFilter) return false;
      if (supScope && !supScope.canViewAllFinance && !supScope.departments.includes(t.department)) {
        return false;
      }
      return true;
    });
  }, [state.ledgerTransactions, branchFilter, dateFilter, staffFilter, scope, deptFilter, supScope]);

  const unifiedReceipts = useMemo<UnifiedReceiptRow[]>(() => {
    const rows: UnifiedReceiptRow[] = [];

    for (const tx of filteredTransactions) {
      const matchedPos = state.posOrders.find((p) => p.orderRef === tx.description.match(/POS-\S+/)?.[0]);
      const matchedFolio = tx.folioId ? state.folios.find((f) => f.id === tx.folioId) : null;
      rows.push({
        id: tx.id,
        receiptRef: tx.txRef,
        timestamp: tx.createdAt,
        shiftDate: getLagosShiftDateFromIso(tx.createdAt, tx.dateLagos),
        department: tx.department,
        branchId: tx.branchId || 'br_vi',
        itemSummary: tx.description,
        qty: matchedPos ? matchedPos.items.reduce((s, i) => s + i.qty, 0) : 1,
        unitPriceNgn: tx.amountNgn,
        totalNgn: tx.amountNgn,
        channel: tx.paymentMethod === 'Room Charge' ? 'Guest Folio' : tx.paymentMethod,
        guestName: matchedFolio?.guestName || matchedPos?.guestName || 'Walk-In / Counter',
        staffId: tx.staffId,
        staffName: tx.staffName,
        status: tx.voided ? 'Voided' : tx.txType,
        flagged: tx.flaggedForAudit,
        flagComment: tx.flagComment,
        details: [
          { label: 'Sales Point', value: tx.salesPoint },
          { label: 'Shift Date', value: tx.dateLagos },
          ...(tx.terminalPayment
            ? [
                {
                  label: 'POS Terminal',
                  value: `${tx.terminalPayment.provider} · ${tx.terminalPayment.terminalId} · RRN ${tx.terminalPayment.rrn}`,
                },
              ]
            : []),
          ...(matchedPos
            ? matchedPos.items.map((it) => ({
                label: `${it.qty}x ${it.name}`,
                value: formatNgn(it.lineTotalNgn),
              }))
            : []),
        ],
      });
    }

    // Include Room Charge POS & Laundry postings (which sit on Folios rather than immediate drawer cash)
    for (const ord of state.posOrders) {
      if (ord.paymentMethod !== 'Room Charge' || ord.voidStatus === 'Voided') continue;
      if (branchFilter !== 'ALL' && (ord.branchId || 'br_vi') !== branchFilter) continue;
      const sDate = getLagosShiftDateFromIso(ord.createdAt);
      if (dateFilter && sDate !== dateFilter) continue;
      if (staffFilter !== 'All' && ord.staffId !== staffFilter) continue;
      if (deptFilter !== 'All' && ord.department !== deptFilter) continue;
      if (scope === 'front_desk') continue;
      if (supScope && !supScope.canViewAllFinance && !supScope.departments.includes(ord.department)) continue;
      rows.push({
        id: `posrc_${ord.id}`,
        receiptRef: ord.orderRef,
        timestamp: ord.createdAt,
        shiftDate: sDate,
        department: ord.department,
        branchId: ord.branchId || 'br_vi',
        itemSummary: ord.items.map((i) => `${i.qty}x ${i.name}`).join(', '),
        qty: ord.items.reduce((s, i) => s + i.qty, 0),
        unitPriceNgn: ord.items[0]?.unitPriceNgn || ord.totalNgn,
        totalNgn: ord.totalNgn,
        channel: 'Guest Folio',
        guestName: `${ord.guestName || 'Guest'} (Rm ${ord.roomNumber || '—'})`,
        staffId: ord.staffId,
        staffName: ord.staffName,
        status: ord.folioChargeStatus || ord.status,
        details: ord.items.map((i) => ({ label: `${i.qty}x ${i.name}`, value: formatNgn(i.lineTotalNgn) })),
      });
    }

    return rows.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  }, [filteredTransactions, state.posOrders, state.folios, branchFilter, dateFilter, staffFilter, deptFilter, scope, supScope]);

  // C. Sales Summary Cards (Gross, Discounts, Refunds/Voids, Net, Collected Cash/POS/Transfer, Outstanding Folio/Corporate)
  const salesSummary = useMemo(() => {
    const revenue = filteredTransactions
      .filter((t) => t.txType === 'Revenue' && !t.voided)
      .reduce((s, t) => s + t.amountNgn, 0);
    const discounts = filteredTransactions
      .filter((t) => t.txType === 'Discount')
      .reduce((s, t) => s + t.amountNgn, 0);
    const refunds = filteredTransactions
      .filter((t) => t.txType === 'Refund' || t.txType === 'Void' || t.voided)
      .reduce((s, t) => s + t.amountNgn, 0);

    const folioRoomChargeCredit = unifiedReceipts
      .filter((r) => r.channel === 'Guest Folio' && r.status !== 'Voided')
      .reduce((s, r) => s + r.totalNgn, 0);
    const corporateCredit = filteredTransactions
      .filter((t) => t.paymentMethod === 'Corporate Account' && t.txType === 'Revenue' && !t.voided)
      .reduce((s, t) => s + t.amountNgn, 0);
    const immediateCollected = filteredTransactions
      .filter(
        (t) =>
          t.txType === 'Revenue' &&
          !t.voided &&
          ['Cash', 'POS', 'Bank Transfer', 'Other'].includes(t.paymentMethod)
      )
      .reduce((s, t) => s + t.amountNgn, 0);

    const grossSales = revenue + folioRoomChargeCredit + discounts;
    const netSales = Math.max(0, grossSales - discounts - refunds);

    return {
      grossSales,
      discounts,
      refunds,
      netSales,
      immediateCollected,
      outstandingFolioCorporate: folioRoomChargeCredit + corporateCredit,
    };
  }, [filteredTransactions, unifiedReceipts]);

  // D. Channel Breakdown Matrix
  const channelBreakdown = useMemo(() => {
    const map: Record<string, { count: number; amountNgn: number }> = {
      Cash: { count: 0, amountNgn: 0 },
      POS: { count: 0, amountNgn: 0 },
      'Bank Transfer': { count: 0, amountNgn: 0 },
      'Guest Folio': { count: 0, amountNgn: 0 },
      'Corporate Account': { count: 0, amountNgn: 0 },
      Complimentary: { count: 0, amountNgn: 0 },
      Other: { count: 0, amountNgn: 0 },
    };

    for (const r of unifiedReceipts) {
      if (r.status === 'Voided' || r.status === 'Refund' || r.status === 'Expense') continue;
      const key = map[r.channel] ? r.channel : 'Other';
      map[key].count += 1;
      map[key].amountNgn += r.totalNgn;
    }

    const totalAmount = Object.values(map).reduce((s, v) => s + v.amountNgn, 0);
    const totalCount = Object.values(map).reduce((s, v) => s + v.count, 0);
    return { map, totalAmount, totalCount };
  }, [unifiedReceipts]);

  // B. Item Sales & Stock Movement Table (B/F Qty | Qty Received | Qty Sold/Issued | Balance)
  const itemStockMovements = useMemo(() => {
    const targetDate = dateFilter || today;
    return state.inventoryItems
      .filter((item) => {
        if (branchFilter !== 'ALL' && (item.branchId || 'br_vi') !== branchFilter) return false;
        if (scope === 'pos' && item.department !== 'Restaurant' && item.department !== 'Bar') return false;
        if (scope === 'front_desk' && item.department !== 'Front Desk') return false;
        if (deptFilter !== 'All' && item.department !== deptFilter) return false;
        if (supScope && !supScope.canViewAllFinance && !supScope.inventoryDepartments.includes(item.department)) {
          return false;
        }
        return true;
      })
      .map((item) => {
        const movementsOnDay = state.inventoryMovements.filter(
          (mv) => mv.itemId === item.id && getLagosShiftDateFromIso(mv.createdAt) === targetDate
        );
        const receivedQty = movementsOnDay
          .filter(
            (m) =>
              (m.movementType === 'Restock' || m.movementType === 'Store Release') &&
              m.quantityDelta > 0
          )
          .reduce((s, m) => s + m.quantityDelta, 0);
        const soldOrIssuedQty = movementsOnDay
          .filter((m) => m.quantityDelta < 0)
          .reduce((s, m) => s + Math.abs(m.quantityDelta), 0);
        const currentBalance = item.storeStock + item.departmentStock;
        const broughtForward = Math.max(0, currentBalance - receivedQty + soldOrIssuedQty);
        return {
          id: item.id,
          sku: item.sku,
          itemName: item.name,
          category: item.category || item.department,
          unit: item.unit,
          bfQty: broughtForward,
          receivedQty,
          soldIssuedQty: soldOrIssuedQty,
          balanceQty: currentBalance,
        };
      });
  }, [state.inventoryItems, state.inventoryMovements, dateFilter, today, branchFilter, scope, deptFilter, supScope]);

  // F. Reconciliation Totals
  const reconTotals = useMemo(() => {
    return filteredShifts.reduce(
      (acc, sh) => {
        const expCol =
          sh.expectedCashNgn +
          sh.expectedPosNgn +
          sh.expectedTransferNgn +
          (sh.expectedOtherNgn || 0);
        const decCol =
          sh.declaredCashNgn +
          sh.declaredPosNgn +
          sh.declaredTransferNgn +
          (sh.declaredOtherNgn || 0);
        acc.expectedCollections += expCol;
        acc.declaredCollections += decCol;
        acc.folioCorporateCredit += (sh.expectedFolioNgn || 0) + (sh.expectedCorporateNgn || 0);
        acc.variance += sh.varianceNgn;
        return acc;
      },
      { expectedCollections: 0, declaredCollections: 0, folioCorporateCredit: 0, variance: 0 }
    );
  }, [filteredShifts]);

  const handleOpenShift = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const salesPoint =
        scope === 'pos'
          ? user.salesPoint === 'Sky Lounge Bar' || user.salesPoint === 'Pool Bar'
            ? user.salesPoint
            : 'Main Restaurant'
          : scope === 'front_desk'
            ? 'Front Desk'
            : user.salesPoint || 'Front Desk';
      await api.openShiftReport({ salesPoint });
      await onRefresh();
      setDateFilter(today);
      setFeedback({ type: 'ok', text: `Active 24-hour shift verified for ${user.name} (${today}).` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to open shift.' });
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitShift = async (sh: ShiftReport) => {
    const val = shiftInputs[sh.id] || {
      cash: sh.expectedCashNgn,
      pos: sh.expectedPosNgn,
      transfer: sh.expectedTransferNgn,
      other: sh.expectedOtherNgn || 0,
      notes: '',
    };
    setBusy(true);
    setFeedback(null);
    try {
      await api.submitShiftReport(sh.id, {
        declaredCashNgn: val.cash,
        declaredPosNgn: val.pos,
        declaredTransferNgn: val.transfer,
        notes: val.notes,
      });
      await onRefresh();
      setFeedback({ type: 'ok', text: `Shift ${sh.shiftRef} reconciled and submitted.` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Shift submission failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleReviewShift = async (
    sh: ShiftReport,
    decision: 'Reviewed' | 'Clarification Requested'
  ) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.reviewShiftRecord(sh.id, {
        decision,
        comment: reviewComments[sh.id] || `${decision} during operational shift audit.`,
      });
      await onRefresh();
      setFeedback({ type: 'ok', text: `Shift ${sh.shiftRef} marked ${decision}.` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to review shift.' });
    } finally {
      setBusy(false);
    }
  };

  const handleFlagReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!flagDraft) return;
    setBusy(true);
    setFeedback(null);
    try {
      await api.flagShiftTransaction(flagDraft.shiftId, {
        txRef: flagDraft.txRef,
        comment: flagDraft.comment,
      });
      setFlagDraft(null);
      await onRefresh();
      setFeedback({ type: 'ok', text: 'Transaction flagged and escalated to Internal Audit findings.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Flagging failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleApplyAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustDraft) return;
    setBusy(true);
    setFeedback(null);
    try {
      await api.adjustShiftCollection(adjustDraft.shiftId, {
        field: adjustDraft.field,
        newValueNgn: adjustDraft.newValueNgn,
        reason: adjustDraft.reason,
      });
      setAdjustDraft(null);
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: 'Authorized shift adjustment logged cleanly in adjustment history and security audit.',
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Adjustment failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handlePrintFullShiftReport = () => {
    printDocument({
      format: 'invoice',
      title: scopeTitle,
      docRef: `SHF-RPT-${dateFilter || today}`,
      subtitle: `Shift Window: 07:30 AM – 07:30 AM WAT · Shift Type: ${shiftTypeFilter} · Receipts: ${unifiedReceipts.length}`,
      issuedBy: user.name,
      meta: [
        { label: 'Gross Sales', value: formatNgn(salesSummary.grossSales) },
        { label: 'Net Sales', value: formatNgn(salesSummary.netSales) },
        { label: 'Direct Cash/POS/Transfer', value: formatNgn(salesSummary.immediateCollected) },
        { label: 'Folio & Corporate Postings', value: formatNgn(salesSummary.outstandingFolioCorporate) },
      ],
      columns: [
        { header: 'Channel' },
        { header: 'Count', align: 'right' },
        { header: 'Amount (₦)', align: 'right' },
      ],
      rows: Object.entries(channelBreakdown.map).map(([ch, data]) => [
        ch,
        String(data.count),
        formatNgn(data.amountNgn),
      ]),
      totals: [
        { label: 'Expected Drawer Collections', value: formatNgn(reconTotals.expectedCollections) },
        { label: 'Declared Drawer Collections', value: formatNgn(reconTotals.declaredCollections) },
        { label: 'Net Cash/POS/Transfer Variance', value: formatNgn(reconTotals.variance), emphasis: true },
      ],
      footerNote:
        'Guest Folio & Corporate Account charges are billed to guest ledgers and excluded from physical cash drawer collections.',
    });
  };

  const handleExportExcel = () => {
    exportToExcel(
      `gladmann_shift_report_${dateFilter || today}`,
      'Shift Receipts & Channels',
      [
        { header: 'Receipt Ref', value: (r) => r.receiptRef },
        { header: 'Shift Date', value: (r) => r.shiftDate },
        { header: 'Department', value: (r) => r.department },
        { header: 'Item / Service', value: (r) => r.itemSummary },
        { header: 'Qty', value: (r) => r.qty },
        { header: 'Total (NGN)', value: (r) => r.totalNgn },
        { header: 'Payment Channel', value: (r) => r.channel },
        { header: 'Guest', value: (r) => r.guestName },
        { header: 'Staff', value: (r) => r.staffName },
        { header: 'Status', value: (r) => r.status },
      ],
      unifiedReceipts
    );
  };

  return (
    <div className="space-y-6">
      {/* SECTION A: Filters & Selection */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-[#0B192C]">{scopeTitle}</h3>
            <p className="text-xs text-slate-500">
              24-hour operational window (07:30 AM – 07:30 AM WAT) · Operational stock movement, channel breakdown &amp; variance audit.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              disabled={busy}
              onClick={handleOpenShift}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#C59B43] text-[#0B192C] font-semibold rounded cursor-pointer"
            >
              <PlusCircle className="w-3.5 h-3.5" />
              Open Today&apos;s Shift
            </button>
            <button
              type="button"
              onClick={handlePrintFullShiftReport}
              className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 rounded font-semibold hover:bg-slate-50 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Report
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 rounded font-semibold hover:bg-slate-50 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
              Export Excel
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 text-xs pt-3 border-t border-slate-100">
          {state.branches.length > 1 && (
            <div>
              <label className="block text-slate-600 mb-1">Branch</label>
              <select
                value={branchFilter}
                onChange={(e) => setBranchFilter(e.target.value)}
                className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
              >
                <option value="ALL">All Assigned Branches</option>
                {state.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} — {b.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {isMultiDeptAuthorized && (
            <div>
              <label className="block text-slate-600 mb-1">Department</label>
              <select
                value={deptFilter}
                onChange={(e) => setDeptFilter(e.target.value)}
                className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
              >
                <option value="All">All Authorized Depts</option>
                {allowedDeptOptions.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-slate-600 mb-1">Staff Member</label>
            <select
              value={staffFilter}
              onChange={(e) => setStaffFilter(e.target.value)}
              className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
            >
              <option value="All">All Staff</option>
              {staffOptions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-slate-600 mb-1">Shift Date</label>
            <input
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className="w-full h-9 px-2 border border-slate-300 rounded font-mono bg-white"
            />
          </div>

          <div>
            <label className="block text-slate-600 mb-1">Shift Type</label>
            <select
              value={shiftTypeFilter}
              onChange={(e) => setShiftTypeFilter(e.target.value as ShiftType)}
              className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
            >
              <option value="All">All Shift Windows</option>
              <option value="24h Shift">24h Shift (07:30–07:30)</option>
              <option value="Morning">Morning</option>
              <option value="Afternoon">Afternoon</option>
              <option value="Night">Night</option>
            </select>
          </div>

          <div>
            <label className="block text-slate-600 mb-1">Status</label>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
            >
              <option value="All">All Statuses</option>
              <option value="Open">Open</option>
              <option value="Submitted">Submitted</option>
              <option value="Reconciled">Reconciled</option>
              <option value="Reviewed">Reviewed</option>
              <option value="Clarification Requested">Clarification Requested</option>
            </select>
          </div>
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

      {/* SECTION C: Sales Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-slate-500">Gross Sales</p>
          <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {formatNgn(salesSummary.grossSales)}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-slate-500">Discounts</p>
          <p className="text-lg font-bold font-mono tabular-nums text-amber-700 mt-1">
            {formatNgn(salesSummary.discounts)}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-slate-500">Refunds &amp; Voids</p>
          <p className="text-lg font-bold font-mono tabular-nums text-rose-700 mt-1">
            {formatNgn(salesSummary.refunds)}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-slate-500">Net Sales</p>
          <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {formatNgn(salesSummary.netSales)}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-slate-500">Drawer / Bank Collected</p>
          <p className="text-lg font-bold font-mono tabular-nums text-emerald-700 mt-1">
            {formatNgn(salesSummary.immediateCollected)}
          </p>
          <p className="text-[10px] text-slate-400">Cash + POS + Transfer</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-slate-500">Folio / Corporate Credit</p>
          <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {formatNgn(salesSummary.outstandingFolioCorporate)}
          </p>
          <p className="text-[10px] text-slate-400">Billed to ledgers</p>
        </div>
      </div>

      {/* SECTION D & SECTION B: Channel Breakdown + Item Stock Movement */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200">
            <h4 className="text-sm font-semibold text-[#0B192C]">Transaction Channel Breakdown</h4>
            <p className="text-[11px] text-slate-500">Distinguishes collected channels from folio &amp; corporate postings</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                  <th className="py-2.5 px-4 font-semibold">Payment Channel</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Tx Count</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Amount (₦)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                {Object.entries(channelBreakdown.map).map(([ch, val]) => (
                  <tr key={ch}>
                    <td className="py-2.5 px-4 font-sans font-medium text-[#0B192C]">{ch}</td>
                    <td className="py-2.5 px-4 text-right text-slate-600">{val.count}</td>
                    <td className="py-2.5 px-4 text-right font-semibold text-[#0B192C]">
                      {formatNgn(val.amountNgn)}
                    </td>
                  </tr>
                ))}
                <tr className="bg-[#F8F9FA] font-bold">
                  <td className="py-2.5 px-4 font-sans text-[#0B192C]">Total Shift Volume</td>
                  <td className="py-2.5 px-4 text-right">{channelBreakdown.totalCount}</td>
                  <td className="py-2.5 px-4 text-right text-[#0B192C]">
                    {formatNgn(channelBreakdown.totalAmount)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* SECTION B: Item Sales & Stock Movement Table */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h4 className="text-sm font-semibold text-[#0B192C]">
                Item Sales &amp; Stock Movement ({dateFilter || today})
              </h4>
              <p className="text-[11px] text-slate-500">B/F Qty · Qty Received · Qty Sold/Issued · Closing Balance</p>
            </div>
          </div>
          <div className="overflow-x-auto max-h-72 overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                <tr>
                  <th className="py-2 px-3 font-semibold">Item</th>
                  <th className="py-2 px-3 font-semibold">Category</th>
                  <th className="py-2 px-3 font-semibold text-right">B/F Qty</th>
                  <th className="py-2 px-3 font-semibold text-right">Received</th>
                  <th className="py-2 px-3 font-semibold text-right">Sold / Issued</th>
                  <th className="py-2 px-3 font-semibold text-right">Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                {itemStockMovements.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-5 px-4 text-center font-sans text-slate-500">
                      No departmental stock items tracked for this filter.
                    </td>
                  </tr>
                ) : (
                  itemStockMovements.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50">
                      <td className="py-2 px-3 font-sans">
                        <p className="font-semibold text-[#0B192C]">{row.itemName}</p>
                        <p className="font-mono text-[10px] text-slate-400">
                          {row.sku} · {row.unit}
                        </p>
                      </td>
                      <td className="py-2 px-3 font-sans text-slate-600">{row.category}</td>
                      <td className="py-2 px-3 text-right">{row.bfQty}</td>
                      <td className="py-2 px-3 text-right text-emerald-700">+{row.receivedQty}</td>
                      <td className="py-2 px-3 text-right text-amber-700">-{row.soldIssuedQty}</td>
                      <td className="py-2 px-3 text-right font-bold text-[#0B192C]">{row.balanceQty}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* SECTION E: Expandable Transaction Receipts */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h4 className="text-sm font-semibold text-[#0B192C]">Shift Transaction Receipts</h4>
            <p className="text-[11px] text-slate-500">Click any receipt to inspect item lines, POS terminal slip, or flag suspicious activity</p>
          </div>
          <span className="text-xs font-mono text-slate-500">{unifiedReceipts.length} receipts</span>
        </div>
        <div className="overflow-x-auto max-h-96 overflow-y-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-left text-slate-500">
              <tr>
                <th className="py-2 px-3 w-8"></th>
                <th className="py-2 px-3 font-semibold">Receipt #</th>
                <th className="py-2 px-3 font-semibold">Time</th>
                <th className="py-2 px-3 font-semibold">Item / Service</th>
                <th className="py-2 px-3 font-semibold text-right">Qty</th>
                <th className="py-2 px-3 font-semibold text-right">Total</th>
                <th className="py-2 px-3 font-semibold">Channel</th>
                <th className="py-2 px-3 font-semibold">Guest / Account</th>
                <th className="py-2 px-3 font-semibold">Staff</th>
                <th className="py-2 px-3 font-semibold">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {unifiedReceipts.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-6 px-4 text-center text-slate-500">
                    No receipts recorded for the selected filters.
                  </td>
                </tr>
              ) : (
                unifiedReceipts.slice(0, 60).map((r) => {
                  const open = expandedReceiptId === r.id;
                  const matchingShift = filteredShifts.find(
                    (s) => s.staffId === r.staffId && s.shiftDate === r.shiftDate
                  ) || filteredShifts[0];
                  return (
                    <React.Fragment key={r.id}>
                      <tr
                        onClick={() => setExpandedReceiptId(open ? null : r.id)}
                        className={`cursor-pointer ${r.flagged ? 'bg-rose-50/70' : 'hover:bg-slate-50'}`}
                      >
                        <td className="py-2 px-3 text-slate-400">
                          {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                        </td>
                        <td className="py-2 px-3 font-mono font-semibold text-[#0B192C]">{r.receiptRef}</td>
                        <td className="py-2 px-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                          {formatLagosDateTime(r.timestamp)}
                        </td>
                        <td className="py-2 px-3 text-[#0B192C] max-w-[220px] truncate">{r.itemSummary}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{r.qty}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold">
                          {formatNgn(r.totalNgn)}
                        </td>
                        <td className="py-2 px-3 font-medium text-[#0B192C]">{r.channel}</td>
                        <td className="py-2 px-3 text-slate-600">{r.guestName}</td>
                        <td className="py-2 px-3 text-slate-600">{r.staffName}</td>
                        <td className="py-2 px-3">
                          <span
                            className={`font-semibold ${
                              r.flagged || r.status === 'Voided'
                                ? 'text-rose-700'
                                : 'text-emerald-700'
                            }`}
                          >
                            {r.flagged ? 'Flagged' : r.status}
                          </span>
                        </td>
                      </tr>
                      {open && (
                        <tr className="bg-[#F8F9FA]">
                          <td colSpan={10} className="px-6 py-3 space-y-2">
                            <div className="flex flex-wrap justify-between gap-2 text-xs">
                              <div className="space-y-1">
                                {r.details.map((d, i) => (
                                  <p key={i} className="font-mono text-[11px] text-slate-700">
                                    <span className="text-slate-500">{d.label}:</span> {d.value}
                                  </p>
                                ))}
                                {r.flagComment && (
                                  <p className="text-rose-700 font-semibold">
                                    Audit Flag Note: {r.flagComment}
                                  </p>
                                )}
                              </div>
                              {canReviewOrFlag && matchingShift && !r.flagged && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setFlagDraft({
                                      shiftId: matchingShift.id,
                                      txRef: r.receiptRef,
                                      comment: '',
                                    })
                                  }
                                  className="inline-flex items-center gap-1.5 px-3 h-8 border border-rose-300 text-rose-700 rounded text-xs font-semibold hover:bg-rose-50 cursor-pointer h-fit"
                                >
                                  <AlertOctagon className="w-3.5 h-3.5" />
                                  Flag Transaction
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Inline Flag Transaction Form */}
      {flagDraft && (
        <form
          onSubmit={handleFlagReceipt}
          className="bg-rose-50 border border-rose-200 rounded-lg p-4 space-y-2 text-xs"
        >
          <p className="font-semibold text-rose-900">
            Flag Transaction {flagDraft.txRef} for Audit Investigation
          </p>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              required
              placeholder="Explain discrepancy or suspicious receipt issue..."
              value={flagDraft.comment}
              onChange={(e) => setFlagDraft({ ...flagDraft, comment: e.target.value })}
              className="flex-1 min-w-[240px] h-9 px-3 border border-rose-300 rounded bg-white"
            />
            <button
              type="submit"
              disabled={busy}
              className="px-4 h-9 bg-rose-700 text-white font-semibold rounded cursor-pointer"
            >
              Confirm Audit Flag
            </button>
            <button
              type="button"
              onClick={() => setFlagDraft(null)}
              className="px-3 h-9 border border-rose-300 bg-white rounded cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* SECTION F & G: Shift Reconciliation, Variance, Review & Authorized Adjustments */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="text-sm font-semibold text-[#0B192C]">
              Shift Reconciliation, Variance &amp; Authorized Review Log
            </h4>
            <p className="text-[11px] text-slate-500">
              Expected Drawer Collections: <span className="font-mono font-semibold">{formatNgn(reconTotals.expectedCollections)}</span> · Declared:{' '}
              <span className="font-mono font-semibold">{formatNgn(reconTotals.declaredCollections)}</span> · Folio/Corp Postings:{' '}
              <span className="font-mono font-semibold">{formatNgn(reconTotals.folioCorporateCredit)}</span> · Variance:{' '}
              <span className={`font-mono font-bold ${reconTotals.variance === 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                {formatNgn(reconTotals.variance)}
              </span>
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500">{filteredShifts.length} shifts</span>
        </div>

        <div className="divide-y divide-slate-100">
          {filteredShifts.map((sh) => {
            const open = expandedShiftId === sh.id;
            const expCollections =
              sh.expectedCashNgn + sh.expectedPosNgn + sh.expectedTransferNgn + (sh.expectedOtherNgn || 0);
            const decCollections =
              sh.declaredCashNgn + sh.declaredPosNgn + sh.declaredTransferNgn + (sh.declaredOtherNgn || 0);
            const canSubmit =
              sh.status === 'Open' &&
              (sh.staffId === user.id ||
                user.role === 'Super Administrator' ||
                user.role === 'Administrator' ||
                user.role === 'Supervisor');
            const input = shiftInputs[sh.id] || {
              cash: sh.expectedCashNgn,
              pos: sh.expectedPosNgn,
              transfer: sh.expectedTransferNgn,
              other: sh.expectedOtherNgn || 0,
              notes: '',
            };

            return (
              <div key={sh.id} className="p-4 text-xs">
                <div
                  onClick={() => setExpandedShiftId(open ? null : sh.id)}
                  className="flex flex-wrap items-center justify-between gap-3 cursor-pointer"
                >
                  <div className="flex items-start gap-2">
                    {open ? (
                      <ChevronDown className="w-4 h-4 text-slate-400 mt-0.5" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-slate-400 mt-0.5" />
                    )}
                    <div>
                      <p className="font-semibold text-[#0B192C]">
                        <span className="font-mono">{sh.shiftRef}</span> · {sh.staffName} ({sh.department} · {sh.salesPoint})
                      </p>
                      <p className="font-mono text-[11px] text-slate-500">
                        {formatShiftWindow(sh.shiftDate)} · {sh.shiftType || '24h Shift'}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-4 font-mono tabular-nums">
                    <div className="text-right">
                      <span className="text-[10px] text-slate-400 block">Expected / Declared</span>
                      <span className="font-semibold text-[#0B192C]">
                        {formatNgn(expCollections)} / {formatNgn(decCollections)}
                      </span>
                    </div>
                    <div className="text-right">
                      <span className="text-[10px] text-slate-400 block">Variance</span>
                      <span
                        className={`font-bold ${
                          sh.varianceNgn === 0 ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {formatNgn(sh.varianceNgn)}
                      </span>
                    </div>
                    <span className="font-sans font-semibold text-[#0B192C]">{sh.status}</span>
                  </div>
                </div>

                {open && (
                  <div className="mt-3 ml-6 p-4 bg-[#F8F9FA] border border-slate-200 rounded space-y-4">
                    {/* Expected vs Declared Breakdown */}
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 font-mono tabular-nums">
                      <div>
                        <span className="text-[11px] text-slate-500 block">Cash (Exp / Dec)</span>
                        <span className="font-semibold">
                          {formatNgn(sh.expectedCashNgn)} / {formatNgn(sh.declaredCashNgn)}
                        </span>
                      </div>
                      <div>
                        <span className="text-[11px] text-slate-500 block">POS (Exp / Dec)</span>
                        <span className="font-semibold">
                          {formatNgn(sh.expectedPosNgn)} / {formatNgn(sh.declaredPosNgn)}
                        </span>
                      </div>
                      <div>
                        <span className="text-[11px] text-slate-500 block">Transfer (Exp / Dec)</span>
                        <span className="font-semibold">
                          {formatNgn(sh.expectedTransferNgn)} / {formatNgn(sh.declaredTransferNgn)}
                        </span>
                      </div>
                      <div>
                        <span className="text-[11px] text-slate-500 block">Folio Credit</span>
                        <span className="font-semibold text-[#0B192C]">
                          {formatNgn(sh.expectedFolioNgn || 0)}
                        </span>
                      </div>
                      <div>
                        <span className="text-[11px] text-slate-500 block">Corporate Credit</span>
                        <span className="font-semibold text-[#0B192C]">
                          {formatNgn(sh.expectedCorporateNgn || 0)}
                        </span>
                      </div>
                    </div>

                    {canSubmit && (
                      <div className="p-3 bg-white border border-slate-200 rounded space-y-2">
                        <p className="font-semibold text-[#0B192C]">Submit Shift Declarations</p>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          <div>
                            <label className="block text-[11px] text-slate-500">Declared Cash</label>
                            <input
                              type="number"
                              value={input.cash}
                              onChange={(e) =>
                                setShiftInputs({ ...shiftInputs, [sh.id]: { ...input, cash: Number(e.target.value) } })
                              }
                              className="w-full h-8 px-2 border border-slate-300 rounded font-mono"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-500">Declared POS</label>
                            <input
                              type="number"
                              value={input.pos}
                              onChange={(e) =>
                                setShiftInputs({ ...shiftInputs, [sh.id]: { ...input, pos: Number(e.target.value) } })
                              }
                              className="w-full h-8 px-2 border border-slate-300 rounded font-mono"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-500">Declared Transfer</label>
                            <input
                              type="number"
                              value={input.transfer}
                              onChange={(e) =>
                                setShiftInputs({ ...shiftInputs, [sh.id]: { ...input, transfer: Number(e.target.value) } })
                              }
                              className="w-full h-8 px-2 border border-slate-300 rounded font-mono"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-500">Shift Notes</label>
                            <input
                              type="text"
                              value={input.notes}
                              onChange={(e) =>
                                setShiftInputs({ ...shiftInputs, [sh.id]: { ...input, notes: e.target.value } })
                              }
                              className="w-full h-8 px-2 border border-slate-300 rounded"
                            />
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleSubmitShift(sh)}
                          className="px-4 h-8 bg-[#0B192C] text-white font-semibold rounded cursor-pointer"
                        >
                          Submit &amp; Lock Shift Declaration
                        </button>
                      </div>
                    )}

                    {/* Section G: Review, Clarification & Authorized Adjustments */}
                    {canReviewOrFlag && (
                      <div className="p-3 bg-white border border-slate-200 rounded space-y-2.5">
                        <p className="font-semibold text-[#0B192C]">
                          Supervisor / Auditor Review &amp; Authorized Adjustment Controls
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <input
                            type="text"
                            placeholder="Review observation or clarification request..."
                            value={reviewComments[sh.id] || ''}
                            onChange={(e) =>
                              setReviewComments({ ...reviewComments, [sh.id]: e.target.value })
                            }
                            className="flex-1 min-w-[200px] h-8 px-2.5 border border-slate-300 rounded"
                          />
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleReviewShift(sh, 'Reviewed')}
                            className="inline-flex items-center gap-1 px-3 h-8 bg-emerald-700 text-white font-semibold rounded cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Mark Reviewed
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleReviewShift(sh, 'Clarification Requested')}
                            className="px-3 h-8 border border-amber-400 text-amber-800 font-semibold rounded cursor-pointer"
                          >
                            Request Clarification
                          </button>
                          {canAdjustCollections && (
                            <button
                              type="button"
                              onClick={() =>
                                setAdjustDraft({
                                  shiftId: sh.id,
                                  field: 'declaredCashNgn',
                                  newValueNgn: sh.declaredCashNgn,
                                  reason: '',
                                })
                              }
                              className="inline-flex items-center gap-1 px-3 h-8 border border-slate-300 text-[#0B192C] font-semibold rounded cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              Authorized Adjustment
                            </button>
                          )}
                        </div>
                        {sh.reviewComment && (
                          <p className="text-[11px] text-slate-600">
                            Latest Review ({sh.reviewedByName}): {sh.reviewComment}
                          </p>
                        )}
                      </div>
                    )}

                    {/* Adjustment Audit Log */}
                    {sh.adjustments && sh.adjustments.length > 0 && (
                      <div className="space-y-1">
                        <p className="text-[11px] font-semibold text-slate-500">
                          Authorized Shift Adjustments History
                        </p>
                        {sh.adjustments.map((adj) => (
                          <p key={adj.id} className="font-mono text-[11px] text-slate-700">
                            {adj.adjustmentRef} · {adj.field}: {formatNgn(adj.previousValueNgn)} →{' '}
                            {formatNgn(adj.newValueNgn)} ({adj.reason}) — by {adj.adjustedByName} ({adj.adjustedByRole})
                          </p>
                        ))}
                      </div>
                    )}

                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          printDocument({
                            format: 'docket',
                            title: 'Shift Handover Docket',
                            docRef: sh.shiftRef,
                            subtitle: `${sh.department} · ${sh.salesPoint}`,
                            issuedBy: user.name,
                            meta: [
                              { label: 'Staff', value: sh.staffName },
                              { label: 'Shift Date', value: sh.shiftDate },
                              { label: 'Status', value: sh.status },
                            ],
                            columns: [
                              { header: 'Channel' },
                              { header: 'Expected', align: 'right' },
                              { header: 'Declared', align: 'right' },
                            ],
                            rows: [
                              ['Cash', formatNgn(sh.expectedCashNgn), formatNgn(sh.declaredCashNgn)],
                              ['POS', formatNgn(sh.expectedPosNgn), formatNgn(sh.declaredPosNgn)],
                              ['Transfer', formatNgn(sh.expectedTransferNgn), formatNgn(sh.declaredTransferNgn)],
                            ],
                            totals: [
                              { label: 'Variance', value: formatNgn(sh.varianceNgn), emphasis: true },
                            ],
                          })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 bg-white rounded text-[11px] cursor-pointer"
                      >
                        <Printer className="w-3 h-3" />
                        Print Docket
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Authorized Shift Adjustment Modal / Inline Drawer */}
      {adjustDraft && (
        <form
          onSubmit={handleApplyAdjustment}
          className="bg-white border border-[#0B192C] rounded-lg p-4 space-y-3 text-xs"
        >
          <p className="font-semibold text-[#0B192C]">
            Record Authorized Shift Collection Adjustment (Audit-Logged)
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <select
              value={adjustDraft.field}
              onChange={(e) =>
                setAdjustDraft({ ...adjustDraft, field: e.target.value as any })
              }
              className="h-9 px-2 border border-slate-300 rounded bg-white"
            >
              <option value="declaredCashNgn">Declared Cash (₦)</option>
              <option value="declaredPosNgn">Declared POS (₦)</option>
              <option value="declaredTransferNgn">Declared Bank Transfer (₦)</option>
              <option value="declaredOtherNgn">Declared Other (₦)</option>
            </select>
            <input
              type="number"
              min={0}
              required
              value={adjustDraft.newValueNgn}
              onChange={(e) =>
                setAdjustDraft({ ...adjustDraft, newValueNgn: Number(e.target.value) })
              }
              className="h-9 px-3 border border-slate-300 rounded font-mono"
            />
            <input
              type="text"
              required
              placeholder="Mandatory authorization reason..."
              value={adjustDraft.reason}
              onChange={(e) => setAdjustDraft({ ...adjustDraft, reason: e.target.value })}
              className="h-9 px-3 border border-slate-300 rounded"
            />
          </div>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={busy}
              className="px-4 h-8 bg-[#0B192C] text-white font-semibold rounded cursor-pointer"
            >
              Apply Audited Adjustment
            </button>
            <button
              type="button"
              onClick={() => setAdjustDraft(null)}
              className="px-3 h-8 border border-slate-300 rounded cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
