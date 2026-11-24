import React, { useMemo, useState } from 'react';
import {
  BarChart,
  Bar,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  FileSpreadsheet,
  Printer,
  ShieldAlert,
} from 'lucide-react';
import { api } from '../../lib/api';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import { formatLagosDateTime, formatNgn } from '../../lib/format';
import type { DepartmentName, ManagementStateSnapshot, StaffUser } from '../../types/hotel';

interface ExecutiveDashboardsViewProps {
  mode: 'md' | 'gm';
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

export const ExecutiveDashboardsView: React.FC<ExecutiveDashboardsViewProps> = ({
  mode,
  state,
  user,
  onRefresh,
}) => {
  const [selectedBranchId, setSelectedBranchId] = useState<string>('ALL');
  const [timeframe, setTimeframe] = useState<'Daily' | 'Weekly' | 'Monthly'>('Weekly');
  const [expandedDept, setExpandedDept] = useState<string | null>(null);
  const [expandedReviewId, setExpandedReviewId] = useState<string | null>(null);

  const [reportScope, setReportScope] = useState(
    mode === 'md'
      ? 'Consolidated Financial, Corporate Receivables & Audit Report'
      : 'Hotel Operational Performance & Service Delivery Report'
  );
  const [decision, setDecision] = useState<'Acknowledged' | 'Flagged for Action' | 'Approved'>('Acknowledged');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const branches = state.branches || [];
  const inScope = <T extends { branchId?: string }>(arr: T[]) =>
    selectedBranchId === 'ALL'
      ? arr
      : arr.filter((x) => (x.branchId || 'br_vi') === selectedBranchId);

  const scopedRooms = inScope(state.rooms);
  const scopedFolios = inScope(state.folios);
  const scopedLedger = inScope(state.ledgerTransactions);
  const scopedExpenses = inScope(state.expenses);
  const scopedInventory = inScope(state.inventoryItems);
  const scopedFindings = inScope(state.auditFindings);
  const scopedShifts = inScope(state.shiftReports);
  const scopedOrders = inScope(state.posOrders);
  const scopedLaundry = inScope(state.laundryOrders);
  const scopedCorporate = inScope(state.corporateAccounts || []);
  const scopedEvents = inScope(state.eventBookings || []);
  const scopedStaff = inScope(state.staffUsers);
  const scopedReviews = useMemo(() => {
    const all = state.executiveReviews || [];
    if (selectedBranchId === 'ALL') return all;
    return all.filter((r) => r.branchId === selectedBranchId || r.branchId === 'ALL');
  }, [state.executiveReviews, selectedBranchId]);

  const metrics = useMemo(() => {
    const revTxs = scopedLedger.filter((t) => t.txType === 'Revenue' && !t.voided);
    const totalRevenue = revTxs.reduce((s, t) => s + t.amountNgn, 0);
    const roomRevenue = revTxs
      .filter((t) => t.department === 'Accommodation' || t.department === 'Front Desk')
      .reduce((s, t) => s + t.amountNgn, 0);
    const totalExpenses = scopedExpenses.reduce((s, e) => s + e.amountNgn, 0);
    const occupiedRooms = scopedRooms.filter((r) => r.status === 'Occupied').length;
    const occRate = scopedRooms.length > 0 ? Math.round((occupiedRooms / scopedRooms.length) * 100) : 0;
    const outstandingGuestBalances = scopedFolios
      .filter((f) => f.status === 'Open' && f.balanceNgn > 0)
      .reduce((s, f) => s + f.balanceNgn, 0);
    const corporateBalances = scopedFolios
      .filter((f) => f.status === 'Open' && f.corporateAccountId && f.balanceNgn > 0)
      .reduce((s, f) => s + f.balanceNgn, 0);
    const storeValuation = scopedInventory.reduce(
      (s, i) => s + (i.storeStock + i.departmentStock) * i.unitCostNgn,
      0
    );
    const lowStockCount = scopedInventory.filter((i) => i.storeStock <= i.reorderLevel).length;
    const openAuditFindings = scopedFindings.filter((f) => f.status !== 'Cleared').length;
    const openShiftVariance = scopedShifts.reduce((s, sh) => s + Math.abs(sh.varianceNgn), 0);
    const posDeliveredPct =
      scopedOrders.length > 0
        ? Math.round(
            (scopedOrders.filter((o) => o.status === 'Served' || o.status === 'Settled').length /
              scopedOrders.length) *
              100
          )
        : 100;
    const cleanRoomsCount = scopedRooms.filter(
      (r) => r.status === 'Available' || r.status === 'Inspected' || r.status === 'Occupied'
    ).length;
    const roomReadinessPct =
      scopedRooms.length > 0 ? Math.round((cleanRoomsCount / scopedRooms.length) * 100) : 100;

    return {
      totalRevenue,
      roomRevenue,
      totalExpenses,
      netContribution: totalRevenue - totalExpenses,
      occupiedRooms,
      totalRooms: scopedRooms.length,
      occRate,
      outstandingGuestBalances,
      corporateBalances,
      storeValuation,
      lowStockCount,
      openAuditFindings,
      openShiftVariance,
      posDeliveredPct,
      roomReadinessPct,
    };
  }, [
    scopedLedger,
    scopedExpenses,
    scopedRooms,
    scopedFolios,
    scopedInventory,
    scopedFindings,
    scopedShifts,
    scopedOrders,
  ]);

  // Branch comparison dataset
  const branchComparison = useMemo(() => {
    return branches.map((b) => {
      const bRooms = state.rooms.filter((r) => (r.branchId || 'br_vi') === b.id);
      const bOcc = bRooms.filter((r) => r.status === 'Occupied').length;
      const bOccPct = bRooms.length > 0 ? Math.round((bOcc / bRooms.length) * 100) : 0;
      const bRev = state.ledgerTransactions
        .filter((t) => (t.branchId || 'br_vi') === b.id && t.txType === 'Revenue' && !t.voided)
        .reduce((s, t) => s + t.amountNgn, 0);
      const bExp = state.expenses
        .filter((e) => (e.branchId || 'br_vi') === b.id)
        .reduce((s, e) => s + e.amountNgn, 0);
      const bReceivable = state.folios
        .filter((f) => (f.branchId || 'br_vi') === b.id && f.status === 'Open' && f.balanceNgn > 0)
        .reduce((s, f) => s + f.balanceNgn, 0);
      return {
        branchId: b.id,
        code: b.code,
        name: b.name,
        city: b.city,
        roomsTotal: bRooms.length,
        occupied: bOcc,
        occupancyPct: bOccPct,
        revenueNgn: bRev,
        expensesNgn: bExp,
        receivablesNgn: bReceivable,
      };
    });
  }, [branches, state.rooms, state.ledgerTransactions, state.expenses, state.folios]);

  // Departmental breakdown
  const departmentalBreakdown = useMemo(() => {
    const depts: DepartmentName[] = [
      'Accommodation',
      'Front Desk',
      'Restaurant',
      'Bar',
      'Laundry',
      'Events/Hall',
      'Housekeeping',
      'Inventory',
      'Other Services',
    ];
    return depts
      .map((dept) => {
        const revTxs = scopedLedger.filter(
          (t) => t.department === dept && t.txType === 'Revenue' && !t.voided
        );
        const revenueNgn = revTxs.reduce((s, t) => s + t.amountNgn, 0);
        const expenseNgn = scopedExpenses
          .filter((e) => e.department === dept)
          .reduce((s, e) => s + e.amountNgn, 0);
        const shiftCount = scopedShifts.filter((sh) => sh.department === dept).length;
        const staffCount = scopedStaff.filter((st) => st.department === dept).length;
        return {
          department: dept,
          revenueNgn,
          expenseNgn,
          netNgn: revenueNgn - expenseNgn,
          txCount: revTxs.length,
          shiftCount,
          staffCount,
          recentTxs: revTxs.slice(0, 5),
        };
      })
      .filter((d) => d.revenueNgn > 0 || d.expenseNgn > 0 || d.staffCount > 0);
  }, [scopedLedger, scopedExpenses, scopedShifts, scopedStaff]);

  // Staff performance summary
  const staffPerformance = useMemo(() => {
    return scopedStaff
      .filter((s) => s.active)
      .map((s) => {
        const shifts = scopedShifts.filter((sh) => sh.staffId === s.id);
        const rev = scopedLedger
          .filter((t) => t.staffId === s.id && t.txType === 'Revenue' && !t.voided)
          .reduce((sum, t) => sum + t.amountNgn, 0);
        const variance = shifts.reduce((sum, sh) => sum + sh.varianceNgn, 0);
        return {
          id: s.id,
          staffCode: s.staffCode,
          name: s.name,
          role: s.role,
          department: s.department,
          branchCode: branches.find((b) => b.id === s.branchId)?.code || 'VI',
          shiftsCount: shifts.length,
          revenueProcessedNgn: rev,
          netVarianceNgn: variance,
        };
      })
      .sort((a, b) => b.revenueProcessedNgn - a.revenueProcessedNgn)
      .slice(0, 12);
  }, [scopedStaff, scopedShifts, scopedLedger, branches]);

  const canReview = user.role === 'Super Administrator' || user.canReviewReports !== false;

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!comment.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      await api.submitExecutiveReview({
        branchId: selectedBranchId,
        reportScope,
        decision,
        comment,
      });
      setComment('');
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: 'Executive review recorded and logged permanently to the security audit trail.',
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to submit review.' });
    } finally {
      setBusy(false);
    }
  };

  const handleExportStatement = () => {
    exportToExcel(
      `gladmann_${mode}_executive_statement_${selectedBranchId}`,
      mode === 'md' ? 'MD Financial Statement' : 'GM Operations Summary',
      [
        { header: 'Department', value: (d) => d.department },
        { header: 'Transactions', value: (d) => d.txCount },
        { header: 'Revenue (NGN)', value: (d) => d.revenueNgn },
        { header: 'Expenditure (NGN)', value: (d) => d.expenseNgn },
        { header: 'Net Contribution (NGN)', value: (d) => d.netNgn },
        { header: 'Active Staff', value: (d) => d.staffCount },
      ],
      departmentalBreakdown
    );
  };

  const handlePrintExecutive = () => {
    const scopeBranchName =
      selectedBranchId === 'ALL'
        ? 'Consolidated Group (All Assigned Branches)'
        : branches.find((b) => b.id === selectedBranchId)?.name || selectedBranchId;

    printDocument({
      format: 'invoice',
      title: mode === 'md' ? 'Managing Director Financial & Governance Brief' : 'General Manager Operational Brief',
      docRef: `EXEC-${mode.toUpperCase()}-${new Date().toISOString().slice(0, 10)}`,
      subtitle: `${scopeBranchName} · Horizon: ${timeframe}`,
      issuedBy: `${user.name} (${user.role})`,
      meta: [
        { label: 'Total Revenue', value: formatNgn(metrics.totalRevenue) },
        { label: 'Total Expenditure', value: formatNgn(metrics.totalExpenses) },
        { label: 'Room Occupancy', value: `${metrics.occRate}% (${metrics.occupiedRooms}/${metrics.totalRooms})` },
        { label: 'Outstanding Receivables', value: formatNgn(metrics.outstandingGuestBalances) },
      ],
      columns: [
        { header: 'Department' },
        { header: 'Transactions', align: 'right' },
        { header: 'Revenue (₦)', align: 'right' },
        { header: 'Expenditure (₦)', align: 'right' },
        { header: 'Net Margin (₦)', align: 'right' },
      ],
      rows: departmentalBreakdown.map((d) => [
        d.department,
        String(d.txCount),
        formatNgn(d.revenueNgn),
        formatNgn(d.expenseNgn),
        formatNgn(d.netNgn),
      ]),
      totals: [
        { label: 'Gross Revenue', value: formatNgn(metrics.totalRevenue) },
        { label: 'Corporate Account Receivables', value: formatNgn(metrics.corporateBalances) },
        { label: 'Net Operational Contribution', value: formatNgn(metrics.netContribution), emphasis: true },
      ],
    });
  };

  return (
    <div className="space-y-6">
      {/* Executive Header & Branch Scope Selector */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#A8802B]">
            {mode === 'md' ? 'Executive Finance & Group Governance' : 'Executive Hotel Operations & Service Quality'}
          </p>
          <h2
            style={{ fontFamily: 'var(--font-display)' }}
            className="text-2xl font-semibold text-[#0B192C]"
          >
            {mode === 'md' ? 'Managing Director Dashboard' : 'General Manager Dashboard'}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {branches.length} assigned branch(es) · Permission mode:{' '}
            <span className="font-semibold text-[#0B192C]">
              {canReview ? 'View + Report Review & Comment' : 'Read-Only Executive Access'}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="flex items-center gap-1.5 border border-slate-300 rounded px-2.5 h-9 bg-[#F8F9FA]">
            <Building2 className="w-3.5 h-3.5 text-slate-500" />
            <select
              value={selectedBranchId}
              onChange={(e) => setSelectedBranchId(e.target.value)}
              className="bg-transparent text-xs font-medium text-[#0B192C] focus:outline-none"
            >
              <option value="ALL">Consolidated Group ({branches.length} Branches)</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code} — {b.name}
                </option>
              ))}
            </select>
          </div>

          <div className="inline-flex border border-slate-300 rounded overflow-hidden">
            {(['Daily', 'Weekly', 'Monthly'] as const).map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => setTimeframe(tf)}
                className={`px-3 h-9 text-xs font-medium cursor-pointer ${
                  timeframe === tf ? 'bg-[#0B192C] text-white' : 'bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handlePrintExecutive}
            className="inline-flex items-center gap-1.5 px-3 h-9 border border-slate-300 rounded font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            Print Brief
          </button>
          <button
            type="button"
            onClick={handleExportStatement}
            className="inline-flex items-center gap-1.5 px-3 h-9 bg-[#0B192C] text-white rounded font-semibold hover:bg-[#132844] cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#D6B265]" />
            Download Statement
          </button>
        </div>
      </div>

      {/* KPI Row — Tailored by Executive Role */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs text-slate-500">Total Revenue ({timeframe})</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {formatNgn(metrics.totalRevenue)}
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            Room Revenue: <span className="font-mono font-semibold">{formatNgn(metrics.roomRevenue)}</span>
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs text-slate-500">Occupancy Rate &amp; Inventory</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {metrics.occRate}%
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            {metrics.occupiedRooms} of {metrics.totalRooms} rooms occupied · Readiness {metrics.roomReadinessPct}%
          </p>
        </div>

        {mode === 'md' ? (
          <>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Expenditure vs Net Margin</p>
              <p className="text-2xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
                {formatNgn(metrics.netContribution)}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                Expenses: <span className="font-mono">{formatNgn(metrics.totalExpenses)}</span>
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Guest &amp; Corporate Receivables</p>
              <p className="text-2xl font-bold font-mono tabular-nums text-amber-700 mt-1">
                {formatNgn(metrics.outstandingGuestBalances)}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                Corporate Accounts: <span className="font-mono">{formatNgn(metrics.corporateBalances)}</span>
              </p>
            </div>
          </>
        ) : (
          <>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Service Delivery &amp; SLA</p>
              <p className="text-2xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
                {metrics.posDeliveredPct}%
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                {scopedOrders.length} POS orders · {scopedLaundry.length} Laundry · {scopedEvents.length} Events
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Operational Issues &amp; Variances</p>
              <p className="text-2xl font-bold font-mono tabular-nums text-rose-700 mt-1">
                {metrics.openAuditFindings} Open
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                Shift Variance Exposure: <span className="font-mono">{formatNgn(metrics.openShiftVariance)}</span>
              </p>
            </div>
          </>
        )}
      </div>

      {/* MD Secondary Controls Strip OR GM Operations Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-slate-500 font-medium">Inventory Valuation &amp; Stock Alerts</p>
          <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {formatNgn(metrics.storeValuation)}
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            {scopedInventory.length} tracked SKUs · {metrics.lowStockCount} at/below reorder point
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-slate-500 font-medium">Active Corporate Contracts &amp; Events</p>
          <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {scopedCorporate.length} Accounts · {scopedEvents.length} Events
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            Event Outstanding: {formatNgn(scopedEvents.reduce((s, e) => s + e.outstandingBalanceNgn, 0))}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-slate-500 font-medium">Unresolved Audit &amp; Control Items</p>
          <p className="text-lg font-bold font-mono tabular-nums text-rose-700 mt-1">
            {metrics.openAuditFindings} Findings ·{' '}
            {(state.damagedStockReports || []).filter((d) => d.status === 'Pending Audit Approval').length} Stock Pending
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            Damaged/Expired write-offs await Auditor sign-off
          </p>
        </div>
      </div>

      {/* Branch-by-Branch Comparison Chart & Table */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-[#0B192C] mb-1">
            Branch Revenue &amp; Expenditure Comparison
          </h3>
          <p className="text-xs text-slate-500 mb-4">
            Logical branch separation across assigned Gladmann Hotel properties
          </p>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={branchComparison}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="code" tick={{ fontSize: 11, fill: '#475569' }} />
                <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
                <Tooltip formatter={(val) => formatNgn(Number(val ?? 0))} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="revenueNgn" name="Revenue (₦)" fill="#0B192C" radius={[3, 3, 0, 0]} />
                <Bar dataKey="expensesNgn" name="Expenses (₦)" fill="#C59B43" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-[#0B192C]">Branch-by-Branch Performance Ledger</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                  <th className="py-2.5 px-4 font-semibold">Branch</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Occupancy</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Revenue</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Receivables</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                {branchComparison.map((b) => (
                  <tr key={b.branchId} className="hover:bg-slate-50">
                    <td className="py-3 px-4 font-sans">
                      <p className="font-semibold text-[#0B192C]">{b.name}</p>
                      <p className="text-[11px] text-slate-500 font-mono">
                        {b.code} · {b.city}
                      </p>
                    </td>
                    <td className="py-3 px-4 text-right">
                      {b.occupancyPct}% ({b.occupied}/{b.roomsTotal})
                    </td>
                    <td className="py-3 px-4 text-right font-semibold text-[#0B192C]">
                      {formatNgn(b.revenueNgn)}
                    </td>
                    <td className="py-3 px-4 text-right text-amber-700">
                      {formatNgn(b.receivablesNgn)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Expandable Departmental Performance Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#0B192C]">Departmental Revenue &amp; Performance Breakdown</h3>
            <p className="text-xs text-slate-500">Click any department row to inspect supporting transactions</p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                <th className="py-2.5 px-4 font-semibold w-8"></th>
                <th className="py-2.5 px-4 font-semibold">Department</th>
                <th className="py-2.5 px-4 font-semibold text-right">Staff</th>
                <th className="py-2.5 px-4 font-semibold text-right">Shifts</th>
                <th className="py-2.5 px-4 font-semibold text-right">Revenue</th>
                <th className="py-2.5 px-4 font-semibold text-right">Expenditure</th>
                <th className="py-2.5 px-4 font-semibold text-right">Net Contribution</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {departmentalBreakdown.map((d) => {
                const isOpen = expandedDept === d.department;
                return (
                  <React.Fragment key={d.department}>
                    <tr
                      onClick={() => setExpandedDept(isOpen ? null : d.department)}
                      className="hover:bg-slate-50 cursor-pointer"
                    >
                      <td className="py-3 px-4 text-slate-400">
                        {isOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                      </td>
                      <td className="py-3 px-4 font-semibold text-[#0B192C]">{d.department}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{d.staffCount}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{d.shiftCount}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-[#0B192C]">
                        {formatNgn(d.revenueNgn)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-rose-700">
                        {formatNgn(d.expenseNgn)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-emerald-700">
                        {formatNgn(d.netNgn)}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="bg-[#F8F9FA]">
                        <td colSpan={7} className="px-6 py-3">
                          {d.recentTxs.length === 0 ? (
                            <p className="text-xs text-slate-500">No settled revenue ledger postings recorded yet.</p>
                          ) : (
                            <div className="space-y-1.5">
                              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                                Supporting Ledger Entries ({d.txCount} total)
                              </p>
                              {d.recentTxs.map((tx) => (
                                <div
                                  key={tx.id}
                                  className="flex flex-wrap justify-between gap-2 text-xs py-1 border-b border-slate-200 last:border-b-0"
                                >
                                  <span className="font-mono text-[#0B192C]">
                                    {tx.txRef} · {tx.salesPoint} · {tx.description}
                                  </span>
                                  <span className="font-mono font-semibold text-[#0B192C] tabular-nums">
                                    {formatNgn(tx.amountNgn)} · {tx.paymentMethod} · {tx.staffName}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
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

      {/* Staff Performance & Audit Exceptions */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-[#0B192C]">Staff Attendance &amp; Financial Performance Summary</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                  <th className="py-2.5 px-4 font-semibold">Staff</th>
                  <th className="py-2.5 px-4 font-semibold">Branch / Dept</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Shifts</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Processed</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Variance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {staffPerformance.map((st) => (
                  <tr key={st.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4">
                      <p className="font-semibold text-[#0B192C]">{st.name}</p>
                      <p className="text-[11px] text-slate-500 font-mono">
                        {st.staffCode} · {st.role}
                      </p>
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">
                      {st.branchCode} · {st.department}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">{st.shiftsCount}</td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-[#0B192C]">
                      {formatNgn(st.revenueProcessedNgn)}
                    </td>
                    <td
                      className={`py-2.5 px-4 text-right font-mono tabular-nums font-semibold ${
                        st.netVarianceNgn === 0 ? 'text-emerald-700' : 'text-rose-700'
                      }`}
                    >
                      {formatNgn(st.netVarianceNgn)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Unresolved Audit Findings */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-[#C59B43]" />
            <h3 className="text-sm font-semibold text-[#0B192C]">Audit Findings &amp; Control Exceptions</h3>
          </div>
          <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
            {scopedFindings.length === 0 ? (
              <p className="p-5 text-xs text-slate-500">No audit findings logged for selected scope.</p>
            ) : (
              scopedFindings.map((af) => (
                <div key={af.id} className="p-4 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-[#0B192C]">{af.auditRef}</span>
                    <span
                      className={`font-semibold ${
                        af.status === 'Cleared'
                          ? 'text-emerald-700'
                          : af.severity === 'High'
                            ? 'text-rose-700'
                            : 'text-amber-700'
                      }`}
                    >
                      {af.severity} · {af.status}
                    </span>
                  </div>
                  <p className="font-semibold text-[#0B192C]">{af.title}</p>
                  <p className="text-slate-600">{af.notes}</p>
                  <p className="text-[11px] text-slate-400">
                    {af.department} · Auditor: {af.auditorName}
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Executive Report Review, Acknowledgment & Audit Log */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center gap-2 mb-3">
            <ClipboardCheck className="w-4 h-4 text-[#C59B43]" />
            <h3 className="text-sm font-semibold text-[#0B192C]">Report Review &amp; Executive Sign-Off</h3>
          </div>

          {!canReview ? (
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded p-3">
              Your executive account is set to View-Only by the Super Administrator. Contact the Super Administrator to enable report-review permissions.
            </p>
          ) : (
            <form onSubmit={handleSubmitReview} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-600 mb-1">Report Scope</label>
                <input
                  type="text"
                  required
                  value={reportScope}
                  onChange={(e) => setReportScope(e.target.value)}
                  className="w-full h-9 px-3 border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Executive Decision</label>
                <select
                  value={decision}
                  onChange={(e) => setDecision(e.target.value as any)}
                  className="w-full h-9 px-3 border border-slate-300 rounded bg-white"
                >
                  <option value="Acknowledged">Acknowledged</option>
                  <option value="Approved">Approved</option>
                  <option value="Flagged for Action">Flagged for Action</option>
                </select>
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Executive Observation / Directive</label>
                <textarea
                  rows={3}
                  required
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="Record executive review notes, cost directives, or compliance questions..."
                  className="w-full p-2.5 border border-slate-300 rounded"
                />
              </div>
              {feedback && (
                <p
                  className={`p-2.5 rounded border ${
                    feedback.type === 'ok'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-rose-50 border-rose-200 text-rose-800'
                  }`}
                >
                  {feedback.text}
                </p>
              )}
              <button
                type="submit"
                disabled={busy}
                className="w-full h-10 bg-[#0B192C] hover:bg-[#132844] text-white font-semibold rounded cursor-pointer"
              >
                {busy ? 'Recording Audit Sign-Off...' : 'Record Report Review (Audit-Logged)'}
              </button>
            </form>
          )}
        </div>

        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#0B192C]">Executive Report Review Log</h3>
            <span className="text-xs font-mono text-slate-500">{scopedReviews.length} entries</span>
          </div>
          <div className="divide-y divide-slate-100">
            {scopedReviews.map((rev) => {
              const open = expandedReviewId === rev.id;
              return (
                <div key={rev.id} className="p-4 text-xs">
                  <div
                    onClick={() => setExpandedReviewId(open ? null : rev.id)}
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
                          <span className="font-mono">{rev.reviewRef}</span> · {rev.reportScope}
                        </p>
                        <p className="text-slate-500">
                          {rev.executiveName} ({rev.executiveRole}) · {rev.branchName}
                        </p>
                      </div>
                    </div>
                    <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 shrink-0">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {rev.decision}
                    </span>
                  </div>
                  {open && (
                    <div className="mt-2.5 ml-6 p-3 bg-[#F8F9FA] border border-slate-200 rounded space-y-1">
                      <p className="text-[#0B192C]">{rev.comment}</p>
                      <p className="text-[11px] font-mono text-slate-400">
                        Logged: {formatLagosDateTime(rev.createdAt)} WAT
                      </p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
