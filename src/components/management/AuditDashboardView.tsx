import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileSpreadsheet,
  Printer,
  RotateCcw,
  ShieldAlert,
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
import type {
  AuditFinding,
  DepartmentName,
  ManagementStateSnapshot,
  ShiftReport,
  StaffUser,
} from '../../types/hotel';
import { DamagedStockView } from './DamagedStockView';

interface AuditDashboardViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

const AUDIT_CATEGORIES: AuditFinding['category'][] = [
  'Shift Variance',
  'Revenue & Discount',
  'Folio Integrity',
  'Inventory Control',
  'RFID & Access',
  'General Audit',
];

const AUDIT_DEPARTMENTS: DepartmentName[] = [
  'Finance',
  'Front Desk',
  'Accommodation',
  'Restaurant',
  'Bar',
  'Laundry',
  'Housekeeping',
  'Inventory',
];

interface LiveExceptionItem {
  id: string;
  category: AuditFinding['category'];
  severity: AuditFinding['severity'];
  department: DepartmentName;
  targetRef: string;
  title: string;
  detail: string;
  shiftDate: string;
}

export const AuditDashboardView: React.FC<AuditDashboardViewProps> = ({
  state,
  user,
  onRefresh,
}) => {
  const shiftToday = getLagosShiftDate();
  const [auditSection, setAuditSection] = useState<'overview' | 'damaged_stock'>('overview');
  const [expandedFindingId, setExpandedFindingId] = useState<string | null>(null);
  const [expandedLedgerId, setExpandedLedgerId] = useState<string | null>(null);
  const [shiftDateFilter, setShiftDateFilter] = useState<string>('');
  const [departmentFilter, setDepartmentFilter] = useState<string>('All');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [trailTab, setTrailTab] = useState<'ledger' | 'inventory' | 'rfid_activity'>('ledger');

  // Audit Finding Form state
  const [findingShiftDate, setFindingShiftDate] = useState<string>(shiftToday);
  const [findingCategory, setFindingCategory] = useState<AuditFinding['category']>('Shift Variance');
  const [findingSeverity, setFindingSeverity] = useState<AuditFinding['severity']>('Medium');
  const [findingDept, setFindingDept] = useState<DepartmentName>('Front Desk');
  const [findingTargetRef, setFindingTargetRef] = useState<string>('');
  const [findingTitle, setFindingTitle] = useState<string>('');
  const [findingNotes, setFindingNotes] = useState<string>('');
  const [findingStatus, setFindingStatus] = useState<AuditFinding['status']>('Open');

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const pendingDamagedCount = (state.damagedStockReports || []).filter(
    (r) => r.status === 'Pending Audit Approval'
  ).length;

  const canMutateAudit =
    user.role === 'Auditor' || user.role === 'Super Administrator' || user.role === 'Administrator';

  const auditFindings = state.auditFindings || [];

  // Filtered collections
  const filteredShifts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return state.shiftReports.filter((sh) => {
      if (shiftDateFilter && sh.shiftDate !== shiftDateFilter) return false;
      if (departmentFilter !== 'All' && sh.department !== departmentFilter) return false;
      if (q) {
        const hay = `${sh.shiftRef} ${sh.staffName} ${sh.salesPoint} ${sh.department} ${sh.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [state.shiftReports, shiftDateFilter, departmentFilter, searchQuery]);

  const filteredLedger = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return state.ledgerTransactions.filter((tx) => {
      const txShiftDate = getLagosShiftDateFromIso(tx.createdAt, tx.dateLagos);
      if (shiftDateFilter && txShiftDate !== shiftDateFilter) return false;
      if (departmentFilter !== 'All' && tx.department !== departmentFilter) return false;
      if (q) {
        const hay = `${tx.txRef} ${tx.description} ${tx.staffName} ${tx.salesPoint} ${tx.paymentMethod}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [state.ledgerTransactions, shiftDateFilter, departmentFilter, searchQuery]);

  const filteredExpenses = useMemo(() => {
    return state.expenses.filter((e) => {
      const expShiftDate = getLagosShiftDateFromIso(e.createdAt, e.dateLagos);
      if (shiftDateFilter && expShiftDate !== shiftDateFilter) return false;
      if (departmentFilter !== 'All' && e.department !== departmentFilter) return false;
      return true;
    });
  }, [state.expenses, shiftDateFilter, departmentFilter]);

  const filteredMovements = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return state.inventoryMovements.filter((mv) => {
      const mvDate = getLagosShiftDateFromIso(mv.createdAt);
      if (shiftDateFilter && mvDate !== shiftDateFilter) return false;
      if (departmentFilter !== 'All' && mv.department !== departmentFilter) return false;
      if (q) {
        const hay = `${mv.itemName} ${mv.reference} ${mv.staffName} ${mv.movementType}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [state.inventoryMovements, shiftDateFilter, departmentFilter, searchQuery]);

  const filteredFindings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return auditFindings.filter((f) => {
      if (shiftDateFilter && f.shiftDate !== shiftDateFilter) return false;
      if (departmentFilter !== 'All' && f.department !== departmentFilter) return false;
      if (q) {
        const hay = `${f.auditRef} ${f.targetRef} ${f.title} ${f.notes} ${f.auditorName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [auditFindings, shiftDateFilter, departmentFilter, searchQuery]);

  // Automated Live Exception & Control Monitor
  const liveExceptions = useMemo<LiveExceptionItem[]>(() => {
    const items: LiveExceptionItem[] = [];

    for (const sh of state.shiftReports) {
      if (sh.varianceNgn !== 0) {
        items.push({
          id: `exc_var_${sh.id}`,
          category: 'Shift Variance',
          severity: Math.abs(sh.varianceNgn) >= 10000 ? 'High' : 'Medium',
          department: sh.department,
          targetRef: sh.shiftRef,
          title: `Cash/POS Shift Variance (${formatNgn(sh.varianceNgn)})`,
          detail: `${sh.staffName} (${sh.salesPoint}) on ${sh.shiftDate} · Status: ${sh.status}`,
          shiftDate: sh.shiftDate,
        });
      }
      if (sh.status === 'Open' && sh.shiftDate < shiftToday) {
        items.push({
          id: `exc_open_${sh.id}`,
          category: 'Shift Variance',
          severity: 'High',
          department: sh.department,
          targetRef: sh.shiftRef,
          title: `Overdue Unsubmitted 24h Shift (${sh.shiftDate})`,
          detail: `${sh.staffName} at ${sh.salesPoint} has not closed shift past 07:30 WAT rollover.`,
          shiftDate: sh.shiftDate,
        });
      }
    }

    for (const pc of state.pendingFolioCharges) {
      if (pc.status === 'Pending Front Desk Receipt') {
        items.push({
          id: `exc_pfc_${pc.id}`,
          category: 'Folio Integrity',
          severity: 'Medium',
          department: pc.department,
          targetRef: pc.chargeRef,
          title: `Pending Room Charge (${formatNgn(pc.amountNgn)}) for Rm ${pc.roomNumber}`,
          detail: `${pc.sourceOrderRef} by ${pc.submittedByName} awaiting Front Desk folio confirmation.`,
          shiftDate: getLagosShiftDateFromIso(pc.createdAt),
        });
      }
    }

    for (const ap of state.approvals) {
      if (ap.status === 'Pending') {
        items.push({
          id: `exc_apr_${ap.id}`,
          category: 'Revenue & Discount',
          severity: ap.amountNgn >= 100000 ? 'High' : 'Medium',
          department: ap.department,
          targetRef: ap.reqRef,
          title: `Pending ${ap.requestType}: ${ap.title}`,
          detail: `${formatNgn(ap.amountNgn)} requested by ${ap.requestedByName}.`,
          shiftDate: getLagosShiftDateFromIso(ap.createdAt),
        });
      }
    }

    for (const tx of state.ledgerTransactions) {
      if (tx.txType === 'Refund') {
        items.push({
          id: `exc_ref_${tx.id}`,
          category: 'Revenue & Discount',
          severity: 'Low',
          department: tx.department,
          targetRef: tx.txRef,
          title: `Refund Issued (${formatNgn(tx.amountNgn)})`,
          detail: `${tx.description} · Processed by ${tx.staffName}`,
          shiftDate: getLagosShiftDateFromIso(tx.createdAt, tx.dateLagos),
        });
      }
    }

    for (const rm of state.rooms) {
      if (rm.status === 'Occupied') {
        const activeKey = state.rfidCards.find(
          (c) => c.roomId === rm.id && c.status === 'Active'
        );
        if (!activeKey) {
          items.push({
            id: `exc_rfid_rm_${rm.id}`,
            category: 'RFID & Access',
            severity: 'Medium',
            department: 'Front Desk',
            targetRef: `RM-${rm.roomNumber}`,
            title: `Occupied Room ${rm.roomNumber} Without Active RFID Keycard`,
            detail: 'Verify keycard issuance on Front Desk folio & RFID registry.',
            shiftDate: shiftToday,
          });
        }
      }
    }

    for (const rlog of state.rfidAccessLogs.slice(0, 10)) {
      if (rlog.result === 'Denied') {
        items.push({
          id: `exc_rlog_${rlog.id}`,
          category: 'RFID & Access',
          severity: 'Low',
          department: 'Front Desk',
          targetRef: rlog.cardUid,
          title: `Denied RFID Door Scan — Rm ${rlog.roomNumber}`,
          detail: `${rlog.reason} (${formatLagosDateTime(rlog.scannedAt)})`,
          shiftDate: getLagosShiftDateFromIso(rlog.scannedAt),
        });
      }
    }

    for (const inv of state.inventoryItems) {
      const storeQty = inv.storeStock ?? inv.currentStock ?? 0;
      const floorQty = inv.departmentStock ?? 0;
      if (storeQty <= inv.reorderLevel || floorQty <= (inv.departmentReorderLevel ?? 5)) {
        items.push({
          id: `exc_inv_${inv.id}`,
          category: 'Inventory Control',
          severity: storeQty <= inv.reorderLevel ? 'High' : 'Low',
          department: inv.department,
          targetRef: inv.sku,
          title: `Low Stock Control Alert: ${inv.name}`,
          detail: `Central Store: ${storeQty} (min ${inv.reorderLevel}) · Dept Floor: ${floorQty} ${inv.unit}`,
          shiftDate: shiftToday,
        });
      }
    }

    for (const v of state.voidRequests || []) {
      if (v.status === 'Pending Void') {
        items.push({
          id: `exc_void_${v.id}`,
          category: 'Revenue & Discount',
          severity: 'High',
          department: v.department,
          targetRef: v.voidRef,
          title: `Pending Void Flag (${formatNgn(v.amountNgn)}) · ${v.sourceRef}`,
          detail: `${v.sourceType} flagged by ${v.flaggedByName}: ${v.flagReason}`,
          shiftDate: getLagosShiftDateFromIso(v.createdAt),
        });
      }
    }

    for (const rc of state.recipeCostings || []) {
      if (
        rc.status === 'Pending Approvals' &&
        !rc.approvals?.auditor?.approved &&
        !rc.approvals?.auditor?.rejected
      ) {
        items.push({
          id: `exc_cost_${rc.id}`,
          category: 'Revenue & Discount',
          severity: 'Medium',
          department: rc.department,
          targetRef: rc.costRef,
          title: `R&B Cost Control Awaiting Auditor Sign-off: ${rc.menuItemName}`,
          detail: `Portion Cost ${formatNgn(rc.totalCostPerPortionNgn)} → Proposed Price ${formatNgn(rc.proposedSellingPriceNgn)}`,
          shiftDate: getLagosShiftDateFromIso(rc.updatedAt),
        });
      }
    }

    return items.filter((it) => {
      if (shiftDateFilter && it.shiftDate !== shiftDateFilter) return false;
      if (departmentFilter !== 'All' && it.department !== departmentFilter) return false;
      return true;
    });
  }, [
    state.shiftReports,
    state.pendingFolioCharges,
    state.approvals,
    state.ledgerTransactions,
    state.rooms,
    state.rfidCards,
    state.rfidAccessLogs,
    state.inventoryItems,
    state.voidRequests,
    state.recipeCostings,
    shiftToday,
    shiftDateFilter,
    departmentFilter,
  ]);

  // Audit Metrics Summary
  const auditMetrics = useMemo(() => {
    const ledgerRevenue = filteredLedger
      .filter((t) => t.txType === 'Revenue' && !t.voided)
      .reduce((s, t) => s + t.amountNgn, 0);
    const discountsAndRefunds = filteredLedger
      .filter((t) => (t.txType === 'Discount' && !t.voided) || t.txType === 'Refund' || t.txType === 'Void')
      .reduce((s, t) => s + t.amountNgn, 0);
    const expensesTotal = filteredExpenses.reduce((s, e) => s + e.amountNgn, 0);
    const shiftVarianceTotal = filteredShifts.reduce((s, sh) => s + sh.varianceNgn, 0);
    const awaitingAuditSignoff = filteredShifts.filter((sh) => sh.status === 'Submitted').length;
    const pendingFolioTotal = state.pendingFolioCharges
      .filter((c) => c.status === 'Pending Front Desk Receipt')
      .reduce((s, c) => s + c.amountNgn, 0);
    const openFindingsCount = filteredFindings.filter((f) => f.status !== 'Cleared').length;

    return {
      ledgerRevenue,
      discountsAndRefunds,
      expensesTotal,
      shiftVarianceTotal,
      awaitingAuditSignoff,
      pendingFolioTotal,
      openFindingsCount,
    };
  }, [
    filteredLedger,
    filteredExpenses,
    filteredShifts,
    state.pendingFolioCharges,
    filteredFindings,
  ]);

  const prefillFindingFromException = (ex: LiveExceptionItem) => {
    setFindingShiftDate(ex.shiftDate);
    setFindingCategory(ex.category);
    setFindingSeverity(ex.severity);
    setFindingDept(ex.department);
    setFindingTargetRef(ex.targetRef);
    setFindingTitle(ex.title);
    setFindingNotes(ex.detail);
    setFindingStatus('Open');
    setFeedback(null);
  };

  const handleCreateAuditFinding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!findingTitle.trim() || !findingNotes.trim()) {
      setFeedback({ type: 'err', text: 'Provide both a finding title and verification notes.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.createAuditFinding({
        shiftDate: findingShiftDate,
        category: findingCategory,
        severity: findingSeverity,
        targetRef: findingTargetRef.trim() || 'GENERAL',
        department: findingDept,
        title: findingTitle.trim(),
        notes: findingNotes.trim(),
        status: findingStatus,
      });
      await onRefresh();
      setFindingTargetRef('');
      setFindingTitle('');
      setFindingNotes('');
      setFeedback({
        type: 'ok',
        text: `Logged audit finding ${res.finding?.auditRef || ''} under ${findingDept}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to save audit finding.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateFindingStatus = async (
    finding: AuditFinding,
    nextStatus: AuditFinding['status']
  ) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.updateAuditFinding(finding.id, { status: nextStatus });
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `${finding.auditRef} marked ${nextStatus}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update audit finding.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleReconcileShift = async (sh: ShiftReport) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.reconcileShift(sh.id, `Verified on ${shiftToday} 24h audit check`);
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Shift ${sh.shiftRef} (${sh.staffName}) marked Reconciled by Audit.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to reconcile shift.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePrintAuditReport = () => {
    printDocument({
      format: 'invoice',
      title: '24-Hour Night & Internal Audit Report',
      docRef: `AUD-RPT-${shiftDateFilter || shiftToday}`,
      subtitle: `Shift Cycle: 07:30 AM – 07:30 AM WAT · Filter Date: ${shiftDateFilter || 'All Dates'} · Department: ${departmentFilter}`,
      issuedBy: `${user.name} (${user.role})`,
      meta: [
        { label: 'Audited Revenue', value: formatNgn(auditMetrics.ledgerRevenue) },
        { label: 'Expenses Recorded', value: formatNgn(auditMetrics.expensesTotal) },
        { label: 'Discounts & Refunds', value: formatNgn(auditMetrics.discountsAndRefunds) },
        { label: 'Net Shift Variance', value: formatNgn(auditMetrics.shiftVarianceTotal) },
        { label: 'Pending Folio Queue', value: formatNgn(auditMetrics.pendingFolioTotal) },
        { label: 'Open Audit Findings', value: String(auditMetrics.openFindingsCount) },
      ],
      columns: [
        { header: 'Ref' },
        { header: 'Shift Date' },
        { header: 'Category' },
        { header: 'Department' },
        { header: 'Finding & Notes' },
        { header: 'Status' },
      ],
      rows: filteredFindings.map((f) => [
        f.auditRef,
        f.shiftDate,
        f.category,
        f.department,
        `${f.title} (${f.targetRef}) — ${f.notes}`,
        f.status,
      ]),
      footerNote: 'Official Gladmann Hotel Internal Audit & 24h Shift Verification Sheet.',
    });
  };

  const handleExportAuditExcel = () => {
    exportToExcel(
      `gladmann_audit_register_${shiftDateFilter || 'all'}`,
      'Audit Findings & Shifts',
      [
        { header: 'Audit Ref', value: (f) => f.auditRef },
        { header: '24h Shift Date', value: (f) => f.shiftDate },
        { header: 'Category', value: (f) => f.category },
        { header: 'Severity', value: (f) => f.severity },
        { header: 'Target Ref', value: (f) => f.targetRef },
        { header: 'Department', value: (f) => f.department },
        { header: 'Title', value: (f) => f.title },
        { header: 'Notes', value: (f) => f.notes },
        { header: 'Status', value: (f) => f.status },
        { header: 'Auditor', value: (f) => f.auditorName },
        { header: 'Resolved By', value: (f) => f.resolvedByName || '' },
      ],
      filteredFindings
    );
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

      {/* Header & Filter Toolbar */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#0B192C]">
              Internal Audit &amp; 24-Hour Shift Control Dashboard
            </h2>
            <p className="text-xs text-slate-500">
              Independent verification of 07:30 AM – 07:30 AM WAT shift settlements, folio integrity, discounts, stock write-offs, and RFID access logs.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded text-xs">
              <button
                type="button"
                onClick={() => setAuditSection('overview')}
                className={`px-3 py-1.5 rounded font-semibold cursor-pointer ${
                  auditSection === 'overview' ? 'bg-[#0B192C] text-white' : 'text-slate-600'
                }`}
              >
                Audit &amp; Shift Overview
              </button>
              <button
                type="button"
                onClick={() => setAuditSection('damaged_stock')}
                className={`px-3 py-1.5 rounded font-semibold cursor-pointer ${
                  auditSection === 'damaged_stock'
                    ? 'bg-[#0B192C] text-white'
                    : pendingDamagedCount > 0
                      ? 'bg-amber-100 text-amber-900'
                      : 'text-slate-600'
                }`}
              >
                Damaged &amp; Expired Write-Offs ({pendingDamagedCount})
              </button>
            </div>
            <button
              type="button"
              onClick={handlePrintAuditReport}
              className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 text-[#0B192C] text-xs font-semibold rounded hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Audit Report
            </button>
            <button
              type="button"
              onClick={handleExportAuditExcel}
              className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 text-[#0B192C] text-xs font-semibold rounded hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
              Export Excel
            </button>
          </div>
        </div>
      </div>

      {auditSection === 'damaged_stock' ? (
        <DamagedStockView state={state} user={user} onRefresh={onRefresh} />
      ) : (
        <>
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            {/* KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
          <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
            <p className="text-slate-500">Audited Revenue</p>
            <p className="text-base font-bold font-mono tabular-nums text-[#0B192C]">
              {formatNgn(auditMetrics.ledgerRevenue)}
            </p>
            <p className="text-[11px] text-slate-500 font-mono">
              Exp: {formatNgn(auditMetrics.expensesTotal)}
            </p>
          </div>
          <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
            <p className="text-slate-500">Shift Net Variance</p>
            <p
              className={`text-base font-bold font-mono tabular-nums ${
                auditMetrics.shiftVarianceTotal === 0 ? 'text-emerald-700' : 'text-rose-700'
              }`}
            >
              {formatNgn(auditMetrics.shiftVarianceTotal)}
            </p>
            <p className="text-[11px] text-slate-500 font-mono">
              {auditMetrics.awaitingAuditSignoff} shifts awaiting reconciliation
            </p>
          </div>
          <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
            <p className="text-slate-500">Pending Folio Queue</p>
            <p className="text-base font-bold font-mono tabular-nums text-amber-700">
              {formatNgn(auditMetrics.pendingFolioTotal)}
            </p>
            <p className="text-[11px] text-slate-500 font-mono">
              {state.pendingFolioCharges.filter((c) => c.status === 'Pending Front Desk Receipt').length} unposted charges
            </p>
          </div>
          <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
            <p className="text-slate-500">Discounts &amp; Refunds</p>
            <p className="text-base font-bold font-mono tabular-nums text-[#0B192C]">
              {formatNgn(auditMetrics.discountsAndRefunds)}
            </p>
            <p className="text-[11px] text-slate-500 font-mono">
              {state.approvals.filter((a) => a.status === 'Pending').length} pending approvals
            </p>
          </div>
          <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded col-span-2 lg:col-span-1">
            <p className="text-slate-500">Control Findings</p>
            <p className="text-base font-bold font-mono tabular-nums text-rose-700">
              {auditMetrics.openFindingsCount} open / {liveExceptions.length} live flags
            </p>
            <p className="text-[11px] text-slate-500 font-mono">
              {filteredFindings.filter((f) => f.status === 'Cleared').length} cleared
            </p>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs pt-3 border-t border-slate-100">
          <div>
            <label className="block text-slate-600 mb-1">24h Shift Date (07:30 - 07:30 WAT)</label>
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                value={shiftDateFilter}
                onChange={(e) => setShiftDateFilter(e.target.value)}
                className="flex-1 min-w-0 h-9 px-2.5 border border-slate-300 rounded bg-white font-mono"
              />
              <button
                type="button"
                onClick={() => setShiftDateFilter(shiftDateFilter === shiftToday ? '' : shiftToday)}
                className="h-9 px-2.5 border border-slate-300 rounded text-[11px] font-medium text-[#0B192C] hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {shiftDateFilter === shiftToday ? 'All' : 'Current Shift'}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-slate-600 mb-1">Department Scope</label>
            <select
              value={departmentFilter}
              onChange={(e) => setDepartmentFilter(e.target.value)}
              className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white"
            >
              <option value="All">All Departments</option>
              {AUDIT_DEPARTMENTS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-slate-600 mb-1">Search Refs / Staff / Notes</label>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="SHF, TX, AUD, staff name..."
              className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white"
            />
          </div>

          <div className="flex items-end">
            <button
              type="button"
              onClick={() => {
                setShiftDateFilter('');
                setDepartmentFilter('All');
                setSearchQuery('');
              }}
              className="w-full h-9 inline-flex items-center justify-center gap-1.5 border border-slate-300 rounded text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset Audit Filters
            </button>
          </div>
        </div>
      </div>

      {/* Main Split: Live Exceptions + Log Finding Form (Left) | 24h Shift Reconciliation & Audit Register (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 space-y-6">
          {/* Automated Exception Monitor */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Automated Exception &amp; Control Monitor
                </h3>
                <p className="text-xs text-slate-500">
                  Real-time anomalies across shifts, folios, inventory &amp; RFID locks
                </p>
              </div>
              <ShieldAlert className="w-4 h-4 text-[#A8802B] shrink-0" />
            </div>

            {liveExceptions.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-500">
                No active exceptions detected in the current audit filter.
              </div>
            ) : (
              <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
                {liveExceptions.map((ex) => {
                  const sevClass =
                    ex.severity === 'High'
                      ? 'bg-rose-50 border-rose-200 text-rose-800'
                      : ex.severity === 'Medium'
                        ? 'bg-amber-50 border-amber-200 text-amber-800'
                        : 'bg-slate-100 border-slate-200 text-slate-700';

                  return (
                    <div
                      key={ex.id}
                      className="p-3 border border-slate-200 rounded bg-[#F8F9FA] text-xs space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-[#0B192C]">
                          {ex.targetRef} · {ex.department}
                        </span>
                        <span className={`px-2 py-0.5 border rounded text-[10px] font-semibold ${sevClass}`}>
                          {ex.severity}
                        </span>
                      </div>
                      <p className="font-semibold text-[#0B192C]">{ex.title}</p>
                      <p className="text-slate-600">{ex.detail}</p>
                      {canMutateAudit && (
                        <div className="pt-1">
                          <button
                            type="button"
                            onClick={() => prefillFindingFromException(ex)}
                            className="text-[11px] font-semibold text-[#0B192C] underline hover:text-[#A8802B] cursor-pointer"
                          >
                            Log Audit Finding from Flag →
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Log Audit Finding Form */}
          {canMutateAudit && (
            <form
              onSubmit={handleCreateAuditFinding}
              className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs"
            >
              <div className="pb-2 border-b border-slate-100">
                <h3 className="text-sm font-semibold text-[#0B192C]">Record Audit Finding</h3>
                <p className="text-xs text-slate-500">
                  Log exceptions, discrepancies, or verified control sign-offs.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-600 mb-1">24h Shift Date</label>
                  <input
                    type="date"
                    required
                    value={findingShiftDate}
                    onChange={(e) => setFindingShiftDate(e.target.value)}
                    className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Category</label>
                  <select
                    value={findingCategory}
                    onChange={(e) => setFindingCategory(e.target.value as AuditFinding['category'])}
                    className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white"
                  >
                    {AUDIT_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-slate-600 mb-1">Department</label>
                  <select
                    value={findingDept}
                    onChange={(e) => setFindingDept(e.target.value as DepartmentName)}
                    className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                  >
                    {AUDIT_DEPARTMENTS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Severity</label>
                  <select
                    value={findingSeverity}
                    onChange={(e) => setFindingSeverity(e.target.value as AuditFinding['severity'])}
                    className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                  >
                    <option value="Low">Low</option>
                    <option value="Medium">Medium</option>
                    <option value="High">High</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Initial Status</label>
                  <select
                    value={findingStatus}
                    onChange={(e) => setFindingStatus(e.target.value as AuditFinding['status'])}
                    className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                  >
                    <option value="Open">Open</option>
                    <option value="Cleared">Cleared</option>
                    <option value="Escalated">Escalated</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-slate-600 mb-1">Target Reference (Shift / Folio / Order / SKU)</label>
                <input
                  type="text"
                  value={findingTargetRef}
                  onChange={(e) => setFindingTargetRef(e.target.value)}
                  placeholder="e.g., SHF-2611-FD-YD, FOL-2611-0102"
                  className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono"
                />
              </div>

              <div>
                <label className="block text-slate-600 mb-1">Finding Title</label>
                <input
                  type="text"
                  required
                  value={findingTitle}
                  onChange={(e) => setFindingTitle(e.target.value)}
                  placeholder="Summary of discrepancy or audit check..."
                  className="w-full h-9 px-2.5 border border-slate-300 rounded"
                />
              </div>

              <div>
                <label className="block text-slate-600 mb-1">Auditor Verification Notes</label>
                <textarea
                  required
                  rows={3}
                  value={findingNotes}
                  onChange={(e) => setFindingNotes(e.target.value)}
                  placeholder="Document evidence, terminal totals, or corrective action required..."
                  className="w-full p-2.5 border border-slate-300 rounded resize-y"
                />
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full h-10 bg-[#0B192C] text-white font-semibold rounded hover:bg-[#132844] transition-colors cursor-pointer disabled:opacity-60"
              >
                Save Audit Finding
              </button>
            </form>
          )}
        </div>

        {/* Right Column: 24h Shift Verification + Findings Register */}
        <div className="lg:col-span-7 space-y-6">
          {/* 24h Shift Settlement Verification Table */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  24-Hour Shift Settlement Verification (07:30 – 07:30 WAT)
                </h3>
                <p className="text-xs text-slate-500">
                  Verify cashier/waiter submitted totals against ledger expectations and sign off shifts.
                </p>
              </div>
              <span className="text-xs font-mono text-slate-500">{filteredShifts.length} shifts</span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-slate-500">
                    <th className="py-2 pr-2 font-medium">Shift &amp; Window</th>
                    <th className="py-2 px-2 font-medium">Staff / Unit</th>
                    <th className="py-2 px-2 font-medium text-right">Expected</th>
                    <th className="py-2 px-2 font-medium text-right">Declared</th>
                    <th className="py-2 px-2 font-medium text-right">Variance</th>
                    <th className="py-2 pl-2 font-medium text-right">Audit Sign-Off</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredShifts.map((sh) => {
                    const exp = sh.expectedCashNgn + sh.expectedPosNgn + sh.expectedTransferNgn;
                    const dec = sh.declaredCashNgn + sh.declaredPosNgn + sh.declaredTransferNgn;
                    const statusClass =
                      sh.status === 'Reconciled'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : sh.status === 'Submitted'
                          ? 'bg-sky-50 border-sky-200 text-sky-800'
                          : 'bg-amber-50 border-amber-200 text-amber-800';

                    return (
                      <tr key={sh.id} className="align-middle">
                        <td className="py-2.5 pr-2">
                          <span className="font-mono font-bold text-[#0B192C] block">{sh.shiftRef}</span>
                          <span className="font-mono text-[11px] text-slate-500">
                            {formatShiftWindow(sh.shiftDate)}
                          </span>
                        </td>
                        <td className="py-2.5 px-2">
                          <span className="font-medium text-[#0B192C] block">{sh.staffName}</span>
                          <span className="text-[11px] text-slate-500">
                            {sh.department} · {sh.salesPoint}
                          </span>
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                          {formatNgn(exp)}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                          {sh.status === 'Open' ? '—' : formatNgn(dec)}
                        </td>
                        <td
                          className={`py-2.5 px-2 text-right font-mono tabular-nums font-semibold ${
                            sh.varianceNgn === 0 ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          {sh.status === 'Open' ? '—' : formatNgn(sh.varianceNgn)}
                        </td>
                        <td className="py-2.5 pl-2 text-right">
                          <div className="inline-flex items-center gap-1.5 justify-end">
                            <span className={`px-2 py-0.5 border rounded text-[11px] font-semibold ${statusClass}`}>
                              {sh.status}
                            </span>
                            {canMutateAudit && sh.status === 'Submitted' && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleReconcileShift(sh)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#0B192C] text-white rounded text-[11px] font-medium hover:bg-[#132844] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                              >
                                <CheckCircle2 className="w-3 h-3" />
                                Reconcile
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Audit Findings & Sign-Off Register */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Audit Findings &amp; Control Register ({filteredFindings.length})
              </h3>
            </div>

            {filteredFindings.length === 0 ? (
              <p className="text-xs text-slate-500 py-6 text-center">
                No audit findings match your current filters.
              </p>
            ) : (
              <div className="space-y-2.5">
                {filteredFindings.map((f) => {
                  const statusTone =
                    f.status === 'Cleared'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : f.status === 'Escalated'
                        ? 'bg-rose-50 border-rose-200 text-rose-800'
                        : 'bg-amber-50 border-amber-200 text-amber-800';
                  const open = expandedFindingId === f.id;

                  return (
                    <div
                      key={f.id}
                      className="border border-slate-200 rounded p-4 text-xs space-y-2 bg-white"
                    >
                      <div
                        onClick={() => setExpandedFindingId(open ? null : f.id)}
                        className="flex flex-wrap items-start justify-between gap-2 cursor-pointer"
                      >
                        <div className="flex items-start gap-2">
                          {open ? (
                            <ChevronDown className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
                          ) : (
                            <ChevronRight className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
                          )}
                          <div>
                            <div className="flex flex-wrap items-center gap-2 font-mono text-slate-500">
                              <span className="font-bold text-[#0B192C]">{f.auditRef}</span>
                              <span aria-hidden="true">·</span>
                              <span>{f.shiftDate}</span>
                              <span aria-hidden="true">·</span>
                              <span>{f.targetRef}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-sans font-medium text-[#0B192C]">{f.department}</span>
                            </div>
                            <h4 className="text-sm font-semibold text-[#0B192C] mt-0.5">{f.title}</h4>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span className="px-2 py-0.5 border border-slate-200 bg-slate-50 rounded text-[11px] font-medium text-slate-700">
                            {f.severity}
                          </span>
                          <span className={`px-2 py-0.5 border rounded text-[11px] font-semibold ${statusTone}`}>
                            {f.status}
                          </span>
                        </div>
                      </div>

                      {open && (
                        <div className="ml-6 pt-2 border-t border-slate-100 space-y-2">
                          <p className="text-slate-700 leading-relaxed whitespace-pre-line">{f.notes}</p>

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                            <span className="text-[11px] text-slate-500">
                              Auditor: <strong className="text-[#0B192C]">{f.auditorName}</strong> ·{' '}
                              <span className="font-mono">{formatLagosDateTime(f.createdAt)}</span>
                              {f.resolvedByName && ` · Cleared by ${f.resolvedByName}`}
                            </span>

                            {canMutateAudit && (
                              <div className="flex items-center gap-1.5">
                                {f.status !== 'Cleared' && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => handleUpdateFindingStatus(f, 'Cleared')}
                                    className="px-2.5 py-1 bg-emerald-700 text-white rounded text-[11px] font-medium hover:bg-emerald-800 whitespace-nowrap shrink-0 cursor-pointer"
                                  >
                                    Mark Cleared
                                  </button>
                                )}
                                {f.status !== 'Escalated' && f.status !== 'Cleared' && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => handleUpdateFindingStatus(f, 'Escalated')}
                                    className="px-2.5 py-1 bg-rose-700 text-white rounded text-[11px] font-medium hover:bg-rose-800 whitespace-nowrap shrink-0 cursor-pointer"
                                  >
                                    Escalate
                                  </button>
                                )}
                                {f.status !== 'Open' && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => handleUpdateFindingStatus(f, 'Open')}
                                    className="px-2.5 py-1 border border-slate-300 text-slate-700 rounded text-[11px] font-medium hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                                  >
                                    Reopen
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Immutable Audit Trail Drill-Downs */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-sm font-semibold text-[#0B192C]">
              Immutable Operational Audit Trail
            </h3>
            <p className="text-xs text-slate-500">
              Inspect filtered financial ledger postings, inventory stock movements, and RFID / staff logs.
            </p>
          </div>
          <div className="flex items-center border border-slate-200 rounded overflow-hidden text-xs">
            <button
              type="button"
              onClick={() => setTrailTab('ledger')}
              className={`px-3 py-1.5 font-medium cursor-pointer ${
                trailTab === 'ledger' ? 'bg-[#0B192C] text-white' : 'bg-white text-slate-600'
              }`}
            >
              Financial Ledger ({filteredLedger.length})
            </button>
            <button
              type="button"
              onClick={() => setTrailTab('inventory')}
              className={`px-3 py-1.5 font-medium cursor-pointer ${
                trailTab === 'inventory' ? 'bg-[#0B192C] text-white' : 'bg-white text-slate-600'
              }`}
            >
              Inventory Movements ({filteredMovements.length})
            </button>
            <button
              type="button"
              onClick={() => setTrailTab('rfid_activity')}
              className={`px-3 py-1.5 font-medium cursor-pointer ${
                trailTab === 'rfid_activity' ? 'bg-[#0B192C] text-white' : 'bg-white text-slate-600'
              }`}
            >
              RFID &amp; Activity ({state.rfidAccessLogs.length + state.activityLogs.length})
            </button>
          </div>
        </div>

        {trailTab === 'ledger' && (
          <div className="overflow-x-auto max-h-80 overflow-y-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-left text-slate-500">
                  <th className="py-2 pr-2 font-medium">Tx Ref</th>
                  <th className="py-2 px-2 font-medium">24h Shift Date</th>
                  <th className="py-2 px-2 font-medium">Department / Sales Point</th>
                  <th className="py-2 px-2 font-medium">Type / Method</th>
                  <th className="py-2 px-2 font-medium">Description &amp; Staff</th>
                  <th className="py-2 pl-2 font-medium text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredLedger.map((tx) => {
                  const open = expandedLedgerId === tx.id;
                  return (
                    <React.Fragment key={tx.id}>
                      <tr
                        onClick={() => setExpandedLedgerId(open ? null : tx.id)}
                        className={`h-10 cursor-pointer hover:bg-slate-50 ${tx.voided ? 'bg-rose-50/40 text-slate-400' : ''}`}
                      >
                        <td className="py-2 pr-2 font-mono font-semibold text-[#0B192C] whitespace-nowrap">
                          <span className="inline-flex items-center gap-1">
                            {open ? (
                              <ChevronDown className="w-3 h-3 text-slate-400" />
                            ) : (
                              <ChevronRight className="w-3 h-3 text-slate-400" />
                            )}
                            <span className={tx.voided ? 'line-through text-rose-700' : ''}>{tx.txRef}</span>
                          </span>
                          {tx.voided && <span className="block text-[10px] font-semibold text-rose-700 pl-4">VOIDED</span>}
                        </td>
                        <td className="py-2 px-2 font-mono text-slate-600 whitespace-nowrap">
                          {getLagosShiftDateFromIso(tx.createdAt, tx.dateLagos)}
                        </td>
                        <td className="py-2 px-2">
                          {tx.department} · {tx.salesPoint}
                        </td>
                        <td className="py-2 px-2 font-mono text-[11px]">
                          <span>
                            {tx.txType} · {tx.paymentMethod}
                          </span>
                          {tx.terminalPayment && (
                            <span className="block text-[10px] text-slate-500">
                              {tx.terminalPayment.terminalId} · {tx.terminalPayment.rrn}
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-2 text-slate-600">
                          {tx.description} <span className="text-slate-400">({tx.staffName})</span>
                        </td>
                        <td
                          className={`py-2 pl-2 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                            tx.voided
                              ? 'line-through text-rose-700'
                              : tx.txType === 'Revenue'
                                ? 'text-[#0B192C]'
                                : 'text-rose-700'
                          }`}
                        >
                          {formatNgn(tx.amountNgn)}
                        </td>
                      </tr>
                      {open && (
                        <tr className="bg-[#F8F9FA]">
                          <td colSpan={6} className="px-6 py-2.5 text-[11px] text-slate-600 font-mono">
                            Posted: {formatLagosDateTime(tx.createdAt)} · Staff ID: {tx.staffId}
                            {tx.folioId ? ` · Folio ID: ${tx.folioId}` : ''}
                            {tx.terminalPayment
                              ? ` · Terminal: ${tx.terminalPayment.provider} (${tx.terminalPayment.authCode}, ${tx.terminalPayment.cardScheme} ${tx.terminalPayment.maskedPan})`
                              : ''}
                            {tx.voidRef ? ` · Void Ref: ${tx.voidRef}` : ''}
                            {tx.flagComment ? ` · Audit Flag: ${tx.flagComment}` : ''}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {trailTab === 'inventory' && (
          <div className="overflow-x-auto max-h-80 overflow-y-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-left text-slate-500">
                  <th className="py-2 pr-2 font-medium">Reference</th>
                  <th className="py-2 px-2 font-medium">24h Shift Date</th>
                  <th className="py-2 px-2 font-medium">Item &amp; Department</th>
                  <th className="py-2 px-2 font-medium">Location / Type</th>
                  <th className="py-2 px-2 font-medium text-right">Delta</th>
                  <th className="py-2 pl-2 font-medium text-right">Stock After</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredMovements.map((mv) => (
                  <tr key={mv.id} className="h-10">
                    <td className="py-2 pr-2 font-mono font-semibold text-[#0B192C]">
                      {mv.reference}
                    </td>
                    <td className="py-2 px-2 font-mono text-slate-600">
                      {getLagosShiftDateFromIso(mv.createdAt)}
                    </td>
                    <td className="py-2 px-2">
                      <span className="font-medium text-[#0B192C]">{mv.itemName}</span>
                      <span className="block text-[11px] text-slate-500">
                        {mv.department} · {mv.staffName}
                      </span>
                    </td>
                    <td className="py-2 px-2 text-slate-600">
                      {mv.location || 'Store/Dept'} · {mv.movementType}
                    </td>
                    <td
                      className={`py-2 px-2 text-right font-mono tabular-nums font-semibold ${
                        mv.quantityDelta >= 0 ? 'text-emerald-700' : 'text-rose-700'
                      }`}
                    >
                      {mv.quantityDelta >= 0 ? `+${mv.quantityDelta}` : mv.quantityDelta}
                    </td>
                    <td className="py-2 pl-2 text-right font-mono tabular-nums text-slate-700">
                      {mv.previousStock} → {mv.newStock}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {trailTab === 'rfid_activity' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-xs">
            <div>
              <h4 className="font-semibold text-[#0B192C] mb-2">Recent RFID Door Scans</h4>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded max-h-72 overflow-y-auto">
                {state.rfidAccessLogs.map((r) => (
                  <div key={r.id} className="p-2.5 flex items-center justify-between gap-2">
                    <div>
                      <p className="font-mono font-semibold text-[#0B192C]">
                        {r.cardUid} · Rm {r.roomNumber}
                      </p>
                      <p className="text-slate-500">{r.reason}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <span
                        className={`px-2 py-0.5 border rounded text-[11px] font-semibold ${
                          r.result === 'Granted'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-rose-50 border-rose-200 text-rose-800'
                        }`}
                      >
                        {r.result}
                      </span>
                      <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                        {formatLagosDateTime(r.scannedAt)}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h4 className="font-semibold text-[#0B192C] mb-2">Recent Staff Activity Log</h4>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded max-h-72 overflow-y-auto">
                {state.activityLogs.slice(0, 20).map((a) => (
                  <div key={a.id} className="p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#0B192C]">
                        {a.action} · {a.department}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400">
                        {formatLagosDateTime(a.createdAt)}
                      </span>
                    </div>
                    <p className="text-slate-600 mt-0.5">{a.details}</p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {a.actorName} ({a.actorRole})
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
          </>
        )}
    </div>
  );
};
