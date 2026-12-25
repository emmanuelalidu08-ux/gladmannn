import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ClipboardList,
  ExternalLink,
  FileSpreadsheet,
  Printer,
} from 'lucide-react';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import {
  formatLagosDateTime,
  formatNgn,
  formatShiftWindow,
  getLagosShiftDate,
  getLagosShiftDateFromIso,
} from '../../lib/format';
import { getSupervisorScope } from '../../lib/supervisorScope';
import type { DepartmentName, ManagementStateSnapshot, StaffUser } from '../../types/hotel';
import { ShiftRecordsPanel } from './ShiftRecordsPanel';
import { ShiftSummaryReport } from './ShiftSummaryReport';

export const ALL_HOTEL_SHIFT_DEPARTMENTS: DepartmentName[] = [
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

interface DepartmentShiftSummaryMatrixProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  /** Default date filter ('': All Dates, or YYYY-MM-DD). */
  defaultDateFilter?: string;
  /** Compact heading style for embedding inside dashboards. */
  compact?: boolean;
  /** Optional quick link button to jump to the full Shift Summaries tab. */
  onOpenFullReport?: () => void;
}

export const DepartmentShiftSummaryMatrix: React.FC<DepartmentShiftSummaryMatrixProps> = ({
  state,
  user,
  defaultDateFilter = '',
  compact = false,
  onOpenFullReport,
}) => {
  const shiftToday = getLagosShiftDate();
  const [shiftDateFilter, setShiftDateFilter] = useState<string>(defaultDateFilter);
  const [expandedDept, setExpandedDept] = useState<DepartmentName | null>(null);

  const isSupervisor = user.role === 'Supervisor';
  const supScope = useMemo(
    () => (isSupervisor ? getSupervisorScope(user.supervisorUnit) : null),
    [isSupervisor, user.supervisorUnit]
  );

  const visibleDepartments = useMemo<DepartmentName[]>(() => {
    if (!supScope || supScope.canViewAllFinance) {
      return ALL_HOTEL_SHIFT_DEPARTMENTS;
    }
    return supScope.departments.filter((d) =>
      ALL_HOTEL_SHIFT_DEPARTMENTS.includes(d)
    );
  }, [supScope]);

  const rows = useMemo(() => {
    return visibleDepartments.map((dept) => {
      const deptShifts = state.shiftReports.filter((sh) => {
        if (sh.department !== dept) return false;
        if (shiftDateFilter && sh.shiftDate !== shiftDateFilter) return false;
        return true;
      });
      const deptRevTxs = state.ledgerTransactions.filter((t) => {
        if (t.txType !== 'Revenue' || t.voided) return false;
        if (t.department !== dept) return false;
        const tDate = getLagosShiftDateFromIso(t.createdAt, t.dateLagos);
        if (shiftDateFilter && tDate !== shiftDateFilter) return false;
        return true;
      });
      const deptExp = state.expenses
        .filter((e) => {
          if (e.department !== dept) return false;
          const eDate = getLagosShiftDateFromIso(e.createdAt, e.dateLagos);
          if (shiftDateFilter && eDate !== shiftDateFilter) return false;
          return true;
        })
        .reduce((s, e) => s + e.amountNgn, 0);

      const expectedDrawer = deptShifts.reduce(
        (s, sh) => s + sh.expectedCashNgn + sh.expectedPosNgn + sh.expectedTransferNgn,
        0
      );
      const declaredDrawer = deptShifts.reduce(
        (s, sh) => s + sh.declaredCashNgn + sh.declaredPosNgn + sh.declaredTransferNgn,
        0
      );
      const varianceNgn = deptShifts.reduce((s, sh) => s + sh.varianceNgn, 0);
      const ledgerRevNgn = deptRevTxs.reduce((s, t) => s + t.amountNgn, 0);
      const corporateCompNgn = deptRevTxs
        .filter((t) => t.paymentMethod === 'Corporate Account' || t.paymentMethod === 'Complimentary')
        .reduce((s, t) => s + t.amountNgn, 0);
      const reconciledCount = deptShifts.filter(
        (sh) => sh.status === 'Reconciled' || sh.status === 'Reviewed'
      ).length;
      const pendingCount = deptShifts.filter(
        (sh) => sh.status === 'Submitted' || sh.status === 'Open'
      ).length;
      const mvCount = state.inventoryMovements.filter((mv) => {
        if (mv.department !== dept) return false;
        const mDate = mv.shiftDate || getLagosShiftDateFromIso(mv.createdAt, shiftToday);
        if (shiftDateFilter && mDate !== shiftDateFilter) return false;
        return true;
      }).length;

      return {
        department: dept,
        shifts: deptShifts,
        shiftsCount: deptShifts.length,
        reconciledCount,
        pendingCount,
        expectedDrawer,
        declaredDrawer,
        varianceNgn,
        ledgerRevNgn,
        corporateCompNgn,
        expensesNgn: deptExp,
        mvCount,
      };
    });
  }, [
    visibleDepartments,
    state.shiftReports,
    state.ledgerTransactions,
    state.expenses,
    state.inventoryMovements,
    shiftDateFilter,
    shiftToday,
  ]);

  const totals = useMemo(() => {
    return rows.reduce(
      (acc, r) => ({
        shiftsCount: acc.shiftsCount + r.shiftsCount,
        reconciledCount: acc.reconciledCount + r.reconciledCount,
        pendingCount: acc.pendingCount + r.pendingCount,
        expectedDrawer: acc.expectedDrawer + r.expectedDrawer,
        declaredDrawer: acc.declaredDrawer + r.declaredDrawer,
        varianceNgn: acc.varianceNgn + r.varianceNgn,
        ledgerRevNgn: acc.ledgerRevNgn + r.ledgerRevNgn,
        corporateCompNgn: acc.corporateCompNgn + r.corporateCompNgn,
        expensesNgn: acc.expensesNgn + r.expensesNgn,
        mvCount: acc.mvCount + r.mvCount,
      }),
      {
        shiftsCount: 0,
        reconciledCount: 0,
        pendingCount: 0,
        expectedDrawer: 0,
        declaredDrawer: 0,
        varianceNgn: 0,
        ledgerRevNgn: 0,
        corporateCompNgn: 0,
        expensesNgn: 0,
        mvCount: 0,
      }
    );
  }, [rows]);

  const scopeTitle =
    supScope && !supScope.canViewAllFinance
      ? `${supScope.unit} Shift Summary`
      : 'Departmental 24-Hour Shift Summary';

  const handlePrint = () => {
    printDocument({
      format: 'invoice',
      title: scopeTitle,
      docRef: `SHF-${shiftDateFilter || 'ALL'}`,
      subtitle: `${shiftDateFilter ? `Shift Date: ${shiftDateFilter}` : 'All Recorded Dates'} · 07:30 AM – 07:30 AM WAT`,
      issuedBy: user.name,
      meta: [
        { label: 'Departments Covered', value: String(rows.length) },
        { label: 'Total Shifts', value: String(totals.shiftsCount) },
        { label: 'Verified / Pending', value: `${totals.reconciledCount} / ${totals.pendingCount}` },
        { label: 'Total Dept Revenue', value: formatNgn(totals.ledgerRevNgn) },
        { label: 'Total Variance', value: formatNgn(totals.varianceNgn) },
        { label: 'Total Expenses', value: formatNgn(totals.expensesNgn) },
      ],
      columns: [
        { header: 'Department' },
        { header: 'Shifts', align: 'right' },
        { header: 'Expected', align: 'right' },
        { header: 'Declared', align: 'right' },
        { header: 'Variance', align: 'right' },
        { header: 'Revenue', align: 'right' },
        { header: 'Expenses', align: 'right' },
      ],
      rows: rows.map((r) => [
        r.department,
        String(r.shiftsCount),
        formatNgn(r.expectedDrawer),
        formatNgn(r.declaredDrawer),
        formatNgn(r.varianceNgn),
        formatNgn(r.ledgerRevNgn),
        formatNgn(r.expensesNgn),
      ]),
    });
  };

  const handleExport = () => {
    exportToExcel(
      `gladmann_shift_summary_${shiftDateFilter || 'all'}`,
      'Dept Shift Summary',
      [
        { header: 'Department', value: (d) => d.department },
        { header: 'Shifts', value: (d) => d.shiftsCount },
        { header: 'Reconciled', value: (d) => d.reconciledCount },
        { header: 'Open/Submitted', value: (d) => d.pendingCount },
        { header: 'Expected Drawer (NGN)', value: (d) => d.expectedDrawer },
        { header: 'Declared Drawer (NGN)', value: (d) => d.declaredDrawer },
        { header: 'Variance (NGN)', value: (d) => d.varianceNgn },
        { header: 'Ledger Revenue (NGN)', value: (d) => d.ledgerRevNgn },
        { header: 'Corporate/Comp (NGN)', value: (d) => d.corporateCompNgn },
        { header: 'Expenses (NGN)', value: (d) => d.expensesNgn },
        { header: 'Stock Moves', value: (d) => d.mvCount },
      ],
      rows
    );
  };

  return (
    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className={`px-5 ${compact ? 'py-3.5' : 'py-4'} border-b border-slate-200 flex flex-wrap items-center justify-between gap-3`}>
        <div className="flex items-start gap-2.5">
          <ClipboardList className="w-4 h-4 text-[#A8802B] shrink-0 mt-0.5" />
          <div>
            <h3 className="text-sm font-semibold text-[#0B192C]">
              {scopeTitle} ({shiftDateFilter || 'All Dates'})
            </h3>
            <p className="text-[11px] text-slate-500">
              {supScope && !supScope.canViewAllFinance
                ? `Scoped to ${supScope.departments.join(', ')} · Click any row to inspect individual shifts.`
                : 'Cash drawer, ledger revenue, corporate/complimentary volume, expenses, stock moves, and verification status per department. Click a row to expand individual shifts.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <input
            type="date"
            value={shiftDateFilter}
            onChange={(e) => setShiftDateFilter(e.target.value)}
            aria-label="Filter shift summary by date"
            className="h-8 px-2.5 border border-slate-300 rounded font-mono bg-white text-[#0B192C]"
          />
          <button
            type="button"
            onClick={() => setShiftDateFilter(shiftDateFilter === shiftToday ? '' : shiftToday)}
            className="h-8 px-2.5 border border-slate-300 rounded font-medium text-[#0B192C] hover:bg-slate-50 cursor-pointer whitespace-nowrap"
          >
            {shiftDateFilter === shiftToday ? 'All Dates' : "Today's Shift"}
          </button>
          <button
            type="button"
            onClick={handlePrint}
            className="inline-flex items-center gap-1 h-8 px-2.5 border border-slate-300 rounded font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer whitespace-nowrap"
          >
            <Printer className="w-3.5 h-3.5" />
            Print
          </button>
          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1 h-8 px-2.5 border border-slate-300 rounded font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer whitespace-nowrap"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
            Excel
          </button>
          {onOpenFullReport && (
            <button
              type="button"
              onClick={onOpenFullReport}
              className="inline-flex items-center gap-1 h-8 px-3 bg-[#0B192C] hover:bg-[#132844] text-white rounded font-semibold cursor-pointer whitespace-nowrap"
            >
              Full Reports
              <ExternalLink className="w-3 h-3 text-[#D6B265]" />
            </button>
          )}
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
              <th className="py-2.5 px-4 font-semibold">Department</th>
              <th className="py-2.5 px-3 font-semibold text-right">Shifts</th>
              <th className="py-2.5 px-3 font-semibold text-right">Expected Drawer</th>
              <th className="py-2.5 px-3 font-semibold text-right">Declared Drawer</th>
              <th className="py-2.5 px-3 font-semibold text-right">Variance</th>
              <th className="py-2.5 px-3 font-semibold text-right">Dept Revenue</th>
              <th className="py-2.5 px-3 font-semibold text-right">Corp / Comp</th>
              <th className="py-2.5 px-3 font-semibold text-right">Expenses</th>
              <th className="py-2.5 px-3 font-semibold text-right">Stock Moves</th>
              <th className="py-2.5 px-4 font-semibold text-right">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
            {rows.map((row) => {
              const isExpanded = expandedDept === row.department;
              return (
                <React.Fragment key={row.department}>
                  <tr
                    onClick={() => setExpandedDept(isExpanded ? null : row.department)}
                    className="hover:bg-slate-50 cursor-pointer"
                  >
                    <td className="py-2.5 px-4 font-sans font-semibold text-[#0B192C] whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5">
                        {isExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                        )}
                        {row.department}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right">{row.shiftsCount}</td>
                    <td className="py-2.5 px-3 text-right">{formatNgn(row.expectedDrawer)}</td>
                    <td className="py-2.5 px-3 text-right">{formatNgn(row.declaredDrawer)}</td>
                    <td
                      className={`py-2.5 px-3 text-right font-semibold ${
                        row.varianceNgn === 0 ? 'text-emerald-700' : 'text-rose-700'
                      }`}
                    >
                      {formatNgn(row.varianceNgn)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-semibold text-[#0B192C]">
                      {formatNgn(row.ledgerRevNgn)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-slate-600">
                      {formatNgn(row.corporateCompNgn)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-rose-700">
                      {formatNgn(row.expensesNgn)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-slate-600">{row.mvCount}</td>
                    <td className="py-2.5 px-4 text-right font-sans whitespace-nowrap">
                      {row.shiftsCount === 0 ? (
                        <span className="text-slate-400">
                          {row.mvCount > 0 ? `${row.mvCount} stock moves` : 'Ledger-only'}
                        </span>
                      ) : (
                        <span
                          className={
                            row.pendingCount > 0
                              ? 'font-semibold text-amber-700'
                              : 'font-semibold text-emerald-700'
                          }
                        >
                          {row.reconciledCount} verified · {row.pendingCount} pending
                        </span>
                      )}
                    </td>
                  </tr>

                  {isExpanded && (
                    <tr className="bg-slate-50/70">
                      <td colSpan={10} className="px-6 py-3 font-sans">
                        {row.shifts.length === 0 ? (
                          <p className="text-[11px] text-slate-500 italic">
                            No cashier shift reports submitted for {row.department}{' '}
                            {shiftDateFilter ? `on ${shiftDateFilter}` : 'yet'}.
                          </p>
                        ) : (
                          <div className="space-y-2">
                            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                              {row.department} Shift Reports ({row.shifts.length})
                            </p>
                            <div className="overflow-x-auto border border-slate-200 rounded bg-white">
                              <table className="w-full text-[11px]">
                                <thead>
                                  <tr className="border-b border-slate-200 text-left text-slate-500 bg-slate-50">
                                    <th className="py-1.5 px-3 font-semibold">Ref</th>
                                    <th className="py-1.5 px-3 font-semibold">Shift Window</th>
                                    <th className="py-1.5 px-3 font-semibold">Staff</th>
                                    <th className="py-1.5 px-3 font-semibold">Sales Point</th>
                                    <th className="py-1.5 px-3 font-semibold text-right">Expected</th>
                                    <th className="py-1.5 px-3 font-semibold text-right">Declared</th>
                                    <th className="py-1.5 px-3 font-semibold text-right">Variance</th>
                                    <th className="py-1.5 px-3 font-semibold text-right">Status</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                                  {row.shifts.map((sh) => {
                                    const exp =
                                      sh.expectedCashNgn + sh.expectedPosNgn + sh.expectedTransferNgn;
                                    const dec =
                                      sh.declaredCashNgn + sh.declaredPosNgn + sh.declaredTransferNgn;
                                    return (
                                      <tr key={sh.id} className="hover:bg-slate-50">
                                        <td className="py-1.5 px-3 font-semibold text-[#0B192C]">
                                          {sh.shiftRef}
                                        </td>
                                        <td className="py-1.5 px-3 font-sans text-slate-600 whitespace-nowrap">
                                          {formatShiftWindow(sh.shiftDate)}
                                        </td>
                                        <td className="py-1.5 px-3 font-sans text-[#0B192C]">
                                          {sh.staffName}
                                        </td>
                                        <td className="py-1.5 px-3 font-sans text-slate-600">
                                          {sh.salesPoint || sh.department}
                                        </td>
                                        <td className="py-1.5 px-3 text-right">{formatNgn(exp)}</td>
                                        <td className="py-1.5 px-3 text-right">{formatNgn(dec)}</td>
                                        <td
                                          className={`py-1.5 px-3 text-right font-semibold ${
                                            sh.varianceNgn === 0 ? 'text-emerald-700' : 'text-rose-700'
                                          }`}
                                        >
                                          {formatNgn(sh.varianceNgn)}
                                        </td>
                                        <td className="py-1.5 px-3 text-right font-sans">
                                          <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold whitespace-nowrap">
                                            {sh.status}
                                          </span>
                                          {sh.submittedAt && (
                                            <span className="block text-[9px] text-slate-400 font-mono mt-0.5">
                                              {formatLagosDateTime(sh.submittedAt)}
                                            </span>
                                          )}
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>

          {rows.length > 1 && (
            <tfoot>
              <tr className="bg-slate-50 border-t-2 border-slate-300 font-mono tabular-nums font-bold text-[#0B192C]">
                <td className="py-2.5 px-4 font-sans uppercase text-[11px] tracking-wider">
                  Total ({rows.length} Depts)
                </td>
                <td className="py-2.5 px-3 text-right">{totals.shiftsCount}</td>
                <td className="py-2.5 px-3 text-right">{formatNgn(totals.expectedDrawer)}</td>
                <td className="py-2.5 px-3 text-right">{formatNgn(totals.declaredDrawer)}</td>
                <td
                  className={`py-2.5 px-3 text-right ${
                    totals.varianceNgn === 0 ? 'text-emerald-700' : 'text-rose-700'
                  }`}
                >
                  {formatNgn(totals.varianceNgn)}
                </td>
                <td className="py-2.5 px-3 text-right">{formatNgn(totals.ledgerRevNgn)}</td>
                <td className="py-2.5 px-3 text-right text-slate-700">
                  {formatNgn(totals.corporateCompNgn)}
                </td>
                <td className="py-2.5 px-3 text-right text-rose-700">
                  {formatNgn(totals.expensesNgn)}
                </td>
                <td className="py-2.5 px-3 text-right">{totals.mvCount}</td>
                <td className="py-2.5 px-4 text-right font-sans text-[11px] whitespace-nowrap">
                  {totals.reconciledCount} verified · {totals.pendingCount} pending
                </td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
};

interface DepartmentShiftSummariesViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

/**
 * Full dedicated Department Shift Summaries workspace accessible to Admins,
 * Executives, Auditors, and every Departmental Supervisor (strictly scoped).
 */
export const DepartmentShiftSummariesView: React.FC<DepartmentShiftSummariesViewProps> = ({
  state,
  user,
  onRefresh,
}) => {
  const isSupervisor = user.role === 'Supervisor';
  const supScope = useMemo(
    () => (isSupervisor ? getSupervisorScope(user.supervisorUnit) : null),
    [isSupervisor, user.supervisorUnit]
  );

  const shiftPanelScope: 'pos' | 'front_desk' | 'all' =
    supScope?.unit === 'Front Desk & Rooms'
      ? 'front_desk'
      : supScope?.unit === 'Restaurant & Bar POS'
        ? 'pos'
        : 'all';

  const showSalesSheet =
    !supScope ||
    supScope.canViewAllFinance ||
    supScope.unit === 'Restaurant & Bar POS' ||
    supScope.unit === 'Laundry Desk';

  const salesSheetUnitFilter: 'Restaurant & Bar' | 'Laundry' | undefined =
    supScope?.unit === 'Restaurant & Bar POS'
      ? 'Restaurant & Bar'
      : supScope?.unit === 'Laundry Desk'
        ? 'Laundry'
        : undefined;

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <h2 className="text-base font-semibold text-[#0B192C]">
          {supScope && !supScope.canViewAllFinance
            ? `${supScope.unit} — Department Shift Summaries`
            : 'All-Department 24-Hour Shift Summaries'}
        </h2>
        <p className="text-xs text-slate-500 mt-0.5">
          {supScope && !supScope.canViewAllFinance
            ? `Review shift reconciliations, drawer variance, expenses, and itemized receipts for ${supScope.departments.join(', ')} (07:30 AM – 07:30 AM WAT).`
            : 'Unified 24-hour shift rollup (07:30 AM – 07:30 AM WAT) across every hotel department, with full drill-down into staff shifts and printable itemized shift sheets.'}
        </p>
      </div>

      <DepartmentShiftSummaryMatrix state={state} user={user} />

      <ShiftRecordsPanel
        state={state}
        user={user}
        scope={shiftPanelScope}
        onRefresh={onRefresh}
      />

      {showSalesSheet && (
        <ShiftSummaryReport
          state={state}
          user={user}
          unitFilter={salesSheetUnitFilter}
        />
      )}
    </div>
  );
};
