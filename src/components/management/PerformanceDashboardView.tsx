import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, FileSpreadsheet, Printer } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import {
  addDaysToLagosDate,
  formatNgn,
  getLagosShiftDate,
  getLagosShiftDateFromIso,
} from '../../lib/format';
import { getSupervisorScope } from '../../lib/supervisorScope';
import type { ManagementStateSnapshot, StaffUser } from '../../types/hotel';
import { DepartmentShiftSummaryMatrix } from './DepartmentShiftSummaryMatrix';

interface PerformanceDashboardViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
}

const INVENTORY_DEPARTMENTS = ['Restaurant', 'Bar', 'Housekeeping', 'Laundry'] as const;

export const PerformanceDashboardView: React.FC<PerformanceDashboardViewProps> = ({
  state,
  user,
}) => {
  const shiftToday = getLagosShiftDate();
  const isSupervisor = user.role === 'Supervisor';
  const supScope = useMemo(
    () => (isSupervisor ? getSupervisorScope(user.supervisorUnit) : null),
    [isSupervisor, user.supervisorUnit]
  );

  const showOccupancy = !supScope || supScope.canViewOccupancy;
  const showRevenue = !supScope || supScope.canViewRevenue;
  const showInventory = !supScope || supScope.canViewInventoryTrends;

  const allowedDeptFilterOptions = useMemo<string[]>(() => {
    if (!supScope || supScope.canViewAllFinance) {
      return ['Accommodation', 'Restaurant', 'Bar', 'Laundry', 'Housekeeping'];
    }
    if (supScope.canAccessCentralStoreAll) {
      return ['Restaurant', 'Bar', 'Laundry', 'Housekeeping'];
    }
    return supScope.departments.filter((d) =>
      ['Accommodation', 'Front Desk', 'Restaurant', 'Bar', 'Laundry', 'Housekeeping'].includes(d)
    );
  }, [supScope]);

  const singleLockedDept =
    supScope && !supScope.canViewAllFinance && allowedDeptFilterOptions.length === 1
      ? allowedDeptFilterOptions[0]
      : null;

  const [lookbackDays, setLookbackDays] = useState<7 | 14 | 30>(7);
  const [departmentFilter, setDepartmentFilter] = useState<string>(() => singleLockedDept || 'All');
  const [revenueBreakdown, setRevenueBreakdown] = useState<'department' | 'channel'>('department');
  const [expandedShiftDate, setExpandedShiftDate] = useState<string | null>(null);

  const windowStart = useMemo(
    () => addDaysToLagosDate(shiftToday, -(lookbackDays - 1)),
    [shiftToday, lookbackDays]
  );

  // Daily 24h shift dates from windowStart..shiftToday
  const shiftDays = useMemo(() => {
    const arr: string[] = [];
    for (let i = -(lookbackDays - 1); i <= 0; i++) {
      arr.push(addDaysToLagosDate(shiftToday, i));
    }
    return arr;
  }, [shiftToday, lookbackDays]);

  // 1. Occupancy Rates Series & Category Utilization
  const occupancyData = useMemo(() => {
    const totalRooms = Math.max(1, state.rooms.length);
    const activeReservations = state.reservations.filter(
      (r) => r.status === 'Checked In' || r.status === 'Checked Out' || r.status === 'Confirmed'
    );

    const dailySeries = shiftDays.map((dateStr) => {
      const occupiedNights = activeReservations.filter(
        (r) => r.checkInDate <= dateStr && r.checkOutDate > dateStr
      ).length;
      const clampedOccupied = Math.min(totalRooms, occupiedNights);
      const availableNights = Math.max(0, totalRooms - clampedOccupied);
      const occupancyPct = Math.round((clampedOccupied / totalRooms) * 100);
      const dayAccommodationRev = state.ledgerTransactions
        .filter(
          (t) =>
            t.txType === 'Revenue' &&
            !t.voided &&
            t.department === 'Accommodation' &&
            getLagosShiftDateFromIso(t.createdAt, t.dateLagos) === dateStr
        )
        .reduce((sum, t) => sum + t.amountNgn, 0);

      return {
        shiftDate: dateStr,
        label: dateStr.slice(5),
        occupancyPct,
        occupiedNights: clampedOccupied,
        availableNights,
        accommodationRev: dayAccommodationRev,
      };
    });

    const avgOccupancyPct =
      dailySeries.length > 0
        ? Math.round(dailySeries.reduce((s, d) => s + d.occupancyPct, 0) / dailySeries.length)
        : 0;

    const categoryBreakdown = state.categories.map((cat) => {
      const catRooms = state.rooms.filter((r) => r.categoryId === cat.id);
      const occupiedNow = catRooms.filter((r) => r.status === 'Occupied').length;
      const reservedNow = catRooms.filter((r) => r.status === 'Reserved').length;
      const totalCat = Math.max(1, catRooms.length);
      const occPct = Math.round((occupiedNow / totalCat) * 100);
      return {
        category: cat.name,
        code: cat.code,
        totalRooms: catRooms.length,
        occupiedNow,
        reservedNow,
        occupancyPct: occPct,
        baseRateNgn: cat.baseRateNgn,
      };
    });

    const totalOccupiedRoomNights = dailySeries.reduce((s, d) => s + d.occupiedNights, 0);
    const totalAvailableRoomNights = dailySeries.length * totalRooms;

    return {
      totalRooms: state.rooms.length,
      currentOccupied: state.rooms.filter((r) => r.status === 'Occupied').length,
      avgOccupancyPct,
      totalOccupiedRoomNights,
      totalAvailableRoomNights,
      dailySeries,
      categoryBreakdown,
    };
  }, [state.rooms, state.reservations, state.categories, state.ledgerTransactions, shiftDays]);

  // 2. Daily Revenue Series (grouped by 24h 07:30 - 07:30 WAT shift date)
  const revenueData = useMemo(() => {
    const matchesScopedDept = (dept: string) => {
      if (departmentFilter !== 'All') return dept === departmentFilter;
      if (supScope && !supScope.canViewAllFinance) {
        return supScope.departments.includes(dept as any);
      }
      return true;
    };

    const dailySeries = shiftDays.map((dateStr) => {
      const dayTxs = state.ledgerTransactions.filter((t) => {
        if (t.txType !== 'Revenue' || t.voided) return false;
        if (!matchesScopedDept(t.department)) return false;
        return getLagosShiftDateFromIso(t.createdAt, t.dateLagos) === dateStr;
      });

      const accommodation = dayTxs
        .filter((t) => t.department === 'Accommodation' || t.department === 'Front Desk')
        .reduce((s, t) => s + t.amountNgn, 0);
      const restaurant = dayTxs
        .filter((t) => t.department === 'Restaurant')
        .reduce((s, t) => s + t.amountNgn, 0);
      const bar = dayTxs.filter((t) => t.department === 'Bar').reduce((s, t) => s + t.amountNgn, 0);
      const laundry = dayTxs
        .filter((t) => t.department === 'Laundry' || t.department === 'Other Services')
        .reduce((s, t) => s + t.amountNgn, 0);

      const posSales = dayTxs
        .filter((t) => t.paymentMethod === 'POS')
        .reduce((s, t) => s + t.amountNgn, 0);
      const transferSales = dayTxs
        .filter((t) => t.paymentMethod === 'Bank Transfer')
        .reduce((s, t) => s + t.amountNgn, 0);
      const cashSales = dayTxs
        .filter((t) => t.paymentMethod === 'Cash')
        .reduce((s, t) => s + t.amountNgn, 0);

      const totalRevenue = dayTxs.reduce((s, t) => s + t.amountNgn, 0);

      const expenses = state.expenses
        .filter((e) => {
          if (!matchesScopedDept(e.department)) return false;
          return getLagosShiftDateFromIso(e.createdAt, e.dateLagos) === dateStr;
        })
        .reduce((s, e) => s + e.amountNgn, 0);

      return {
        shiftDate: dateStr,
        label: dateStr.slice(5),
        accommodation,
        restaurant,
        bar,
        laundry,
        posSales,
        transferSales,
        cashSales,
        totalRevenue,
        expenses,
        netSurplus: totalRevenue - expenses,
      };
    });

    const totalRevenue = dailySeries.reduce((s, d) => s + d.totalRevenue, 0);
    const totalExpenses = dailySeries.reduce((s, d) => s + d.expenses, 0);
    const totalRoomRev = dailySeries.reduce((s, d) => s + d.accommodation, 0);
    const adr =
      occupancyData.totalOccupiedRoomNights > 0
        ? Math.round(totalRoomRev / occupancyData.totalOccupiedRoomNights)
        : 0;
    const revPar =
      occupancyData.totalAvailableRoomNights > 0
        ? Math.round(totalRoomRev / occupancyData.totalAvailableRoomNights)
        : 0;

    return {
      dailySeries,
      totalRevenue,
      totalExpenses,
      netSurplus: totalRevenue - totalExpenses,
      adr,
      revPar,
    };
  }, [
    shiftDays,
    state.ledgerTransactions,
    state.expenses,
    departmentFilter,
    supScope,
    occupancyData.totalOccupiedRoomNights,
    occupancyData.totalAvailableRoomNights,
  ]);

  const scopedInvDepartments = useMemo(() => {
    if (!supScope || supScope.canAccessCentralStoreAll || supScope.canViewAllFinance) {
      return [...INVENTORY_DEPARTMENTS];
    }
    return INVENTORY_DEPARTMENTS.filter((d) => supScope.inventoryDepartments.includes(d));
  }, [supScope]);

  // 3. Departmental Inventory Movement Trends
  const inventoryTrendData = useMemo(() => {
    const relevantMovements = state.inventoryMovements.filter((mv) => {
      if (departmentFilter !== 'All') return mv.department === departmentFilter;
      return scopedInvDepartments.includes(mv.department as any);
    });

    const dailyMovementSeries = shiftDays.map((dateStr) => {
      const dayMoves = relevantMovements.filter(
        (mv) => getLagosShiftDateFromIso(mv.createdAt) === dateStr
      );
      let restocked = 0;
      let storeReleased = 0;
      let consumed = 0;
      let adjusted = 0;

      for (const mv of dayMoves) {
        if (mv.movementType === 'Restock') {
          restocked += Math.abs(mv.quantityDelta);
        } else if (mv.movementType === 'Store Release') {
          if (mv.location === 'Department' || mv.quantityDelta > 0) {
            storeReleased += Math.abs(mv.quantityDelta);
          }
        } else if (mv.movementType === 'Deduction') {
          consumed += Math.abs(mv.quantityDelta);
        } else if (mv.movementType === 'Adjustment') {
          adjusted += Math.abs(mv.quantityDelta);
        }
      }

      return {
        shiftDate: dateStr,
        label: dateStr.slice(5),
        restocked,
        storeReleased,
        consumed,
        adjusted,
        txCount: dayMoves.length,
      };
    });

    const activeInvDepts =
      departmentFilter !== 'All'
        ? scopedInvDepartments.filter((d) => d === departmentFilter)
        : scopedInvDepartments;

    const byDepartment = activeInvDepts.map((dept) => {
      const deptItems = state.inventoryItems.filter((i) => i.department === dept);
      const storeUnits = deptItems.reduce((s, i) => s + (i.storeStock ?? i.currentStock ?? 0), 0);
      const deptFloorUnits = deptItems.reduce((s, i) => s + (i.departmentStock ?? 0), 0);
      const deptMoves = state.inventoryMovements.filter((mv) => {
        if (mv.department !== dept) return false;
        const d = getLagosShiftDateFromIso(mv.createdAt);
        return d >= windowStart && d <= shiftToday;
      });
      const releasedUnits = deptMoves
        .filter((m) => m.movementType === 'Store Release' && (m.location === 'Department' || m.quantityDelta > 0))
        .reduce((s, m) => s + Math.abs(m.quantityDelta), 0);
      const consumedUnits = deptMoves
        .filter((m) => m.movementType === 'Deduction')
        .reduce((s, m) => s + Math.abs(m.quantityDelta), 0);
      const restockedUnits = deptMoves
        .filter((m) => m.movementType === 'Restock')
        .reduce((s, m) => s + Math.abs(m.quantityDelta), 0);
      const lowAlerts = deptItems.filter(
        (i) =>
          (i.storeStock ?? i.currentStock) <= i.reorderLevel ||
          (i.departmentStock ?? 0) <= (i.departmentReorderLevel ?? 5)
      ).length;

      return {
        department: dept,
        storeUnits,
        deptFloorUnits,
        releasedUnits,
        consumedUnits,
        restockedUnits,
        lowAlerts,
        valuationNgn: deptItems.reduce(
          (s, i) => s + ((i.storeStock ?? i.currentStock) + (i.departmentStock ?? 0)) * i.unitCostNgn,
          0
        ),
      };
    });

    const totalConsumed = dailyMovementSeries.reduce((s, d) => s + d.consumed, 0);
    const totalReleased = dailyMovementSeries.reduce((s, d) => s + d.storeReleased, 0);
    const totalRestocked = dailyMovementSeries.reduce((s, d) => s + d.restocked, 0);

    return {
      dailyMovementSeries,
      byDepartment,
      totalConsumed,
      totalReleased,
      totalRestocked,
    };
  }, [
    state.inventoryMovements,
    state.inventoryItems,
    shiftDays,
    departmentFilter,
    scopedInvDepartments,
    windowStart,
    shiftToday,
  ]);

  // Combined Daily 24h Shift Table rows (latest first)
  const combinedShiftRows = useMemo(() => {
    return shiftDays
      .map((dateStr, idx) => {
        const occ = occupancyData.dailySeries[idx];
        const rev = revenueData.dailySeries[idx];
        const inv = inventoryTrendData.dailyMovementSeries[idx];
        return {
          shiftDate: dateStr,
          occupancyPct: occ?.occupancyPct ?? 0,
          occupiedNights: occ?.occupiedNights ?? 0,
          totalRevenue: rev?.totalRevenue ?? 0,
          accommodation: rev?.accommodation ?? 0,
          fbRev: (rev?.restaurant ?? 0) + (rev?.bar ?? 0),
          restaurant: rev?.restaurant ?? 0,
          bar: rev?.bar ?? 0,
          laundry: rev?.laundry ?? 0,
          posSales: rev?.posSales ?? 0,
          transferSales: rev?.transferSales ?? 0,
          cashSales: rev?.cashSales ?? 0,
          expenses: rev?.expenses ?? 0,
          netSurplus: rev?.netSurplus ?? 0,
          invConsumed: inv?.consumed ?? 0,
          invReleased: inv?.storeReleased ?? 0,
          invRestocked: inv?.restocked ?? 0,
        };
      })
      .reverse();
  }, [shiftDays, occupancyData.dailySeries, revenueData.dailySeries, inventoryTrendData.dailyMovementSeries]);

  const expandedShiftDetail = useMemo(() => {
    if (!expandedShiftDate) return null;
    const dateStr = expandedShiftDate;
    const matchesScopedDept = (dept: string) => {
      if (departmentFilter !== 'All') {
        if (departmentFilter === 'Accommodation') {
          return dept === 'Accommodation' || dept === 'Front Desk';
        }
        return dept === departmentFilter;
      }
      if (supScope && !supScope.canViewAllFinance) {
        return supScope.departments.includes(dept as any);
      }
      return true;
    };

    const dayRevenueTxs = state.ledgerTransactions.filter(
      (t) =>
        t.txType === 'Revenue' &&
        !t.voided &&
        matchesScopedDept(t.department) &&
        getLagosShiftDateFromIso(t.createdAt, t.dateLagos) === dateStr
    );

    const channelTotals = {
      Cash: dayRevenueTxs.filter((t) => t.paymentMethod === 'Cash').reduce((s, t) => s + t.amountNgn, 0),
      POS: dayRevenueTxs.filter((t) => t.paymentMethod === 'POS').reduce((s, t) => s + t.amountNgn, 0),
      'Bank Transfer': dayRevenueTxs.filter((t) => t.paymentMethod === 'Bank Transfer').reduce((s, t) => s + t.amountNgn, 0),
      'Corporate Account': dayRevenueTxs.filter((t) => t.paymentMethod === 'Corporate Account').reduce((s, t) => s + t.amountNgn, 0),
      Complimentary: dayRevenueTxs.filter((t) => t.paymentMethod === 'Complimentary').reduce((s, t) => s + t.amountNgn, 0),
    };

    const dayExpenses = state.expenses.filter(
      (e) =>
        matchesScopedDept(e.department) &&
        getLagosShiftDateFromIso(e.createdAt, e.dateLagos) === dateStr
    );

    const dayShifts = state.shiftReports.filter(
      (sh) =>
        sh.shiftDate === dateStr &&
        (departmentFilter === 'All' || matchesScopedDept(sh.department))
    );

    const activeStays = state.reservations.filter(
      (r) =>
        (r.status === 'Checked In' || r.status === 'Checked Out' || r.status === 'Confirmed') &&
        r.checkInDate <= dateStr &&
        r.checkOutDate > dateStr
    );

    const dayMovements = state.inventoryMovements.filter((mv) => {
      if (departmentFilter !== 'All' && mv.department !== departmentFilter) return false;
      if (departmentFilter === 'All' && !scopedInvDepartments.includes(mv.department as any)) return false;
      return (mv.shiftDate || getLagosShiftDateFromIso(mv.createdAt)) === dateStr;
    });

    return {
      dateStr,
      dayRevenueTxs,
      channelTotals,
      dayExpenses,
      dayShifts,
      activeStays,
      dayMovements,
    };
  }, [
    expandedShiftDate,
    departmentFilter,
    supScope,
    state.ledgerTransactions,
    state.expenses,
    state.shiftReports,
    state.reservations,
    state.inventoryMovements,
    scopedInvDepartments,
  ]);

  const handlePrintPerformanceReport = () => {
    printDocument({
      format: 'invoice',
      title: 'Hotel Performance Analytics Report',
      docRef: `PERF-${shiftToday}`,
      subtitle: `${lookbackDays}-Day Rolling 24h Shift Window (07:30 - 07:30 WAT) · Department: ${departmentFilter}`,
      meta: [
        { label: 'Average Occupancy', value: `${occupancyData.avgOccupancyPct}% (${occupancyData.currentOccupied}/${occupancyData.totalRooms} live)` },
        { label: 'ADR / RevPAR', value: `${formatNgn(revenueData.adr)} / ${formatNgn(revenueData.revPar)}` },
        { label: 'Scoped Revenue', value: formatNgn(revenueData.totalRevenue) },
        { label: 'Scoped Expenses', value: formatNgn(revenueData.totalExpenses) },
        { label: 'Net Operating Surplus', value: formatNgn(revenueData.netSurplus) },
        { label: 'Inventory Units Moved', value: `+${inventoryTrendData.totalRestocked} In / ${inventoryTrendData.totalReleased} Rel / -${inventoryTrendData.totalConsumed} Used` },
      ],
      columns: [
        { header: '24h Shift Date' },
        { header: 'Occ %', align: 'right' },
        { header: 'Rooms', align: 'right' },
        { header: 'Revenue (₦)', align: 'right' },
        { header: 'Expenses (₦)', align: 'right' },
        { header: 'Inv Used / Rel', align: 'right' },
      ],
      rows: combinedShiftRows.map((r) => [
        r.shiftDate,
        `${r.occupancyPct}%`,
        `${r.occupiedNights}/${occupancyData.totalRooms}`,
        formatNgn(r.totalRevenue),
        formatNgn(r.expenses),
        `-${r.invConsumed} / +${r.invReleased}`,
      ]),
      footerNote: 'Calculated on Gladmann Hotel 24-hour operational shift boundaries (07:30 AM – 07:30 AM WAT).',
    });
  };

  const handleExportPerformanceExcel = () => {
    exportToExcel(
      `gladmann_performance_${lookbackDays}d_${shiftToday}`,
      'Performance Analytics',
      [
        { header: '24h Shift Date (07:30-07:30 WAT)', value: (r) => r.shiftDate },
        { header: 'Occupancy Rate (%)', value: (r) => r.occupancyPct },
        { header: 'Occupied Rooms', value: (r) => r.occupiedNights },
        { header: 'Accommodation Rev (NGN)', value: (r) => r.accommodation },
        { header: 'Restaurant & Bar Rev (NGN)', value: (r) => r.fbRev },
        { header: 'Laundry Rev (NGN)', value: (r) => r.laundry },
        { header: 'Total Revenue (NGN)', value: (r) => r.totalRevenue },
        { header: 'Expenses (NGN)', value: (r) => r.expenses },
        { header: 'Net Surplus (NGN)', value: (r) => r.netSurplus },
        { header: 'Inventory Consumed (Units)', value: (r) => r.invConsumed },
        { header: 'Store Releases to Dept (Units)', value: (r) => r.invReleased },
        { header: 'Central Store Restocks (Units)', value: (r) => r.invRestocked },
      ],
      combinedShiftRows
    );
  };

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-[#0B192C]">
            {supScope ? `${supScope.unit} Performance Dashboard` : 'Hotel Performance Dashboard'}
          </h2>
          <p className="text-xs text-slate-500">
            {supScope
              ? `Scoped exclusively to ${supScope.unit} (${supScope.departments.join(', ')}) · 24-hour shift cycle (07:30 AM – 07:30 AM WAT).`
              : 'Occupancy rates, 24-hour shift revenue (07:30 AM – 07:30 AM WAT), and departmental Central Store vs Floor inventory movement trends.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="flex items-center border border-slate-200 rounded overflow-hidden">
            {([7, 14, 30] as const).map((days) => (
              <button
                key={days}
                type="button"
                onClick={() => setLookbackDays(days)}
                className={`px-3 h-9 font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  lookbackDays === days
                    ? 'bg-[#0B192C] text-white'
                    : 'bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                {days}D Shift Trend
              </button>
            ))}
          </div>

          <select
            value={departmentFilter}
            onChange={(e) => setDepartmentFilter(e.target.value)}
            disabled={Boolean(singleLockedDept)}
            className="h-9 px-2.5 border border-slate-300 rounded bg-white text-[#0B192C] disabled:bg-slate-100"
          >
            {!singleLockedDept && (
              <option value="All">
                {supScope && !supScope.canViewAllFinance
                  ? `All ${supScope.unit}`
                  : 'All Departments'}
              </option>
            )}
            {allowedDeptFilterOptions.map((dept) => (
              <option key={dept} value={dept}>
                {dept}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={handlePrintPerformanceReport}
            className="inline-flex items-center gap-1.5 h-9 px-3 border border-slate-300 rounded font-semibold text-[#0B192C] hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            Print Report
          </button>

          <button
            type="button"
            onClick={handleExportPerformanceExcel}
            className="inline-flex items-center gap-1.5 h-9 px-3 border border-slate-300 rounded font-semibold text-[#0B192C] hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
            Export Excel
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {showOccupancy && (
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Avg Occupancy ({lookbackDays}D)</p>
            <p className="text-xl font-bold font-mono tabular-nums text-[#0B192C] mt-1">
              {occupancyData.avgOccupancyPct}%
            </p>
            <p className="text-[11px] text-slate-500 font-mono tabular-nums mt-1">
              Live: {occupancyData.currentOccupied}/{occupancyData.totalRooms} rooms occupied
            </p>
          </div>
        )}

        {showOccupancy && (
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">ADR / RevPAR ({lookbackDays}D)</p>
            <p className="text-xl font-bold font-mono tabular-nums text-[#A8802B] mt-1">
              {formatNgn(revenueData.adr)}
            </p>
            <p className="text-[11px] text-slate-500 font-mono tabular-nums mt-1">
              RevPAR: {formatNgn(revenueData.revPar)} · {occupancyData.totalOccupiedRoomNights} room-nights
            </p>
          </div>
        )}

        {showRevenue && (
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">
              {supScope && !supScope.canViewAllFinance ? `${supScope.unit} Revenue` : 'Daily Shift Revenue'} ({lookbackDays}D)
            </p>
            <p className="text-xl font-bold font-mono tabular-nums text-[#0B192C] mt-1">
              {formatNgn(revenueData.totalRevenue)}
            </p>
            <p className="text-[11px] text-slate-500 font-mono tabular-nums mt-1">
              Exp: {formatNgn(revenueData.totalExpenses)} · Net: {formatNgn(revenueData.netSurplus)}
            </p>
          </div>
        )}

        {showInventory && (
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">
              {supScope && !supScope.canAccessCentralStoreAll ? `${supScope.unit} Stock Flow` : 'Inventory Movements'} ({lookbackDays}D)
            </p>
            <p className="text-xl font-bold font-mono tabular-nums text-[#0B192C] mt-1">
              {inventoryTrendData.totalConsumed + inventoryTrendData.totalReleased + inventoryTrendData.totalRestocked} units
            </p>
            <p className="text-[11px] text-slate-500 font-mono tabular-nums mt-1">
              +{inventoryTrendData.totalRestocked} store · {inventoryTrendData.totalReleased} rel · -{inventoryTrendData.totalConsumed} used
            </p>
          </div>
        )}
      </div>

      {/* Row 1: Occupancy Rate Trend + Category Occupancy */}
      {showOccupancy && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div>
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Occupancy Rate &amp; Room-Night Utilization
              </h3>
              <p className="text-xs text-slate-500">
                Daily occupied vs available rooms paired with Occupancy % curve
              </p>
            </div>
            <span className="text-[11px] font-mono text-slate-500">07:30 – 07:30 WAT</span>
          </div>
          <div className="h-68 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={occupancyData.dailySeries}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748B' }} />
                <YAxis
                  yAxisId="rooms"
                  allowDecimals={false}
                  tick={{ fontSize: 11, fill: '#64748B' }}
                />
                <YAxis
                  yAxisId="pct"
                  orientation="right"
                  domain={[0, 100]}
                  tick={{ fontSize: 11, fill: '#A8802B' }}
                  tickFormatter={(v) => `${v}%`}
                />
                <Tooltip
                  formatter={(value, name) =>
                    name === 'Occupancy %' ? `${Number(value ?? 0)}%` : `${Number(value ?? 0)} rooms`
                  }
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar
                  yAxisId="rooms"
                  dataKey="occupiedNights"
                  name="Occupied Rooms"
                  stackId="rooms"
                  fill="#0B192C"
                  radius={[0, 0, 0, 0]}
                />
                <Bar
                  yAxisId="rooms"
                  dataKey="availableNights"
                  name="Available Rooms"
                  stackId="rooms"
                  fill="#CBD5E1"
                  radius={[3, 3, 0, 0]}
                />
                <Line
                  yAxisId="pct"
                  type="monotone"
                  dataKey="occupancyPct"
                  name="Occupancy %"
                  stroke="#C59B43"
                  strokeWidth={2.5}
                  dot={{ r: 3 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5">
          <div className="mb-4">
            <h3 className="text-sm font-semibold text-[#0B192C]">
              Live Occupancy by Room Category
            </h3>
            <p className="text-xs text-slate-500">
              Current in-house utilization rate across suite classes
            </p>
          </div>
          <div className="h-48 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={occupancyData.categoryBreakdown} layout="vertical" margin={{ left: 10, right: 16 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis
                  type="number"
                  domain={[0, 100]}
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  tickFormatter={(v) => `${v}%`}
                />
                <YAxis
                  type="category"
                  dataKey="code"
                  width={48}
                  tick={{ fontSize: 11, fill: '#0B192C', fontWeight: 600 }}
                />
                <Tooltip formatter={(val) => `${Number(val ?? 0)}%`} />
                <Bar dataKey="occupancyPct" name="Occupied %" radius={[0, 4, 4, 0]}>
                  {occupancyData.categoryBreakdown.map((c, idx) => (
                    <Cell key={c.code} fill={idx % 2 === 0 ? '#0B192C' : '#C59B43'} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="mt-3 pt-3 border-t border-slate-100 space-y-1.5 text-xs">
            {occupancyData.categoryBreakdown.map((c) => (
              <div key={c.code} className="flex items-center justify-between">
                <span className="text-slate-700 font-medium">{c.category}</span>
                <span className="font-mono tabular-nums text-slate-600">
                  {c.occupiedNow}/{c.totalRooms} occ · {c.reservedNow} res · {formatNgn(c.baseRateNgn)}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
      )}

      {/* Row 2: Daily Revenue Trend (24h Shift) */}
      {showRevenue && (
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h3 className="text-sm font-semibold text-[#0B192C]">
              Daily 24h Shift Revenue vs Expenses ({lookbackDays}-Day WAT Trend)
            </h3>
            <p className="text-xs text-slate-500">
              Revenue aggregated by 07:30 AM – 07:30 AM WAT shift cycle
            </p>
          </div>
          <div className="flex items-center border border-slate-200 rounded overflow-hidden text-xs">
            <button
              type="button"
              onClick={() => setRevenueBreakdown('department')}
              className={`px-3 py-1.5 font-medium cursor-pointer ${
                revenueBreakdown === 'department'
                  ? 'bg-[#0B192C] text-white'
                  : 'bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              By Department
            </button>
            <button
              type="button"
              onClick={() => setRevenueBreakdown('channel')}
              className={`px-3 py-1.5 font-medium cursor-pointer ${
                revenueBreakdown === 'channel'
                  ? 'bg-[#0B192C] text-white'
                  : 'bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              By Payment Channel
            </button>
          </div>
        </div>

        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={revenueData.dailySeries}>
              <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
              <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748B' }} />
              <YAxis
                tick={{ fontSize: 11, fill: '#64748B' }}
                tickFormatter={(v) => `₦${Math.round(v / 1000)}k`}
              />
              <Tooltip formatter={(val) => formatNgn(Number(val ?? 0))} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              {revenueBreakdown === 'department' ? (
                <>
                  {(!supScope || supScope.canViewAllFinance || supScope.departments.includes('Accommodation')) && (
                    <Bar dataKey="accommodation" name="Accommodation" stackId="rev" fill="#0B192C" />
                  )}
                  {(!supScope || supScope.canViewAllFinance || supScope.departments.includes('Restaurant')) && (
                    <Bar dataKey="restaurant" name="Restaurant" stackId="rev" fill="#C59B43" />
                  )}
                  {(!supScope || supScope.canViewAllFinance || supScope.departments.includes('Bar')) && (
                    <Bar dataKey="bar" name="Bar" stackId="rev" fill="#1E3A5F" />
                  )}
                  {(!supScope || supScope.canViewAllFinance || supScope.departments.includes('Laundry')) && (
                    <Bar dataKey="laundry" name="Laundry" stackId="rev" fill="#059669" radius={[3, 3, 0, 0]} />
                  )}
                </>
              ) : (
                <>
                  <Bar dataKey="posSales" name="POS Card" stackId="ch" fill="#0B192C" />
                  <Bar dataKey="transferSales" name="Bank Transfer" stackId="ch" fill="#C59B43" />
                  <Bar dataKey="cashSales" name="Cash" stackId="ch" fill="#059669" radius={[3, 3, 0, 0]} />
                </>
              )}
              <Line
                type="monotone"
                dataKey="expenses"
                name="Expenses"
                stroke="#E11D48"
                strokeWidth={2}
                dot={{ r: 3 }}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>
      )}

      {/* Row 3: Departmental Inventory Movement Trends */}
      {showInventory && (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5">
          <div className="mb-4">
            <h3 className="text-sm font-semibold text-[#0B192C]">
              Inventory Movement Velocity (Restock vs Store Release vs Usage)
            </h3>
            <p className="text-xs text-slate-500">
              Daily unit volume flowing from Central Store to departmental stock and POS deductions
            </p>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={inventoryTrendData.dailyMovementSeries}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748B' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748B' }} />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="restocked" name="Central Store Restock" fill="#059669" radius={[3, 3, 0, 0]} />
                <Bar dataKey="storeReleased" name="Released to Dept" fill="#C59B43" radius={[3, 3, 0, 0]} />
                <Line
                  type="monotone"
                  dataKey="consumed"
                  name="Dept Consumed / Deducted"
                  stroke="#0B192C"
                  strokeWidth={2.5}
                  dot={{ r: 3 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5">
          <div className="mb-4">
            <h3 className="text-sm font-semibold text-[#0B192C]">
              Central Store vs Department Floor Stock
            </h3>
            <p className="text-xs text-slate-500">
              Current stock split and {lookbackDays}D net usage by department
            </p>
          </div>
          <div className="h-48 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={inventoryTrendData.byDepartment}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="department" tick={{ fontSize: 11, fill: '#64748B' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748B' }} />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="storeUnits" name="Central Store" fill="#0B192C" radius={[3, 3, 0, 0]} />
                <Bar dataKey="deptFloorUnits" name="Dept Floor Stock" fill="#C59B43" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="mt-3 pt-3 border-t border-slate-100 space-y-1.5 text-xs">
            {inventoryTrendData.byDepartment.map((d) => (
              <div key={d.department} className="flex items-center justify-between">
                <span className="font-medium text-[#0B192C]">{d.department}</span>
                <span className="font-mono tabular-nums text-slate-600">
                  Store {d.storeUnits} · Floor {d.deptFloorUnits} · Used -{d.consumedUnits}
                  {d.lowAlerts > 0 ? ` · ${d.lowAlerts} low` : ''}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
      )}

      {/* Daily 24h Shift Performance Ledger Table */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div>
            <h3 className="text-sm font-semibold text-[#0B192C]">
              24-Hour Shift Performance Breakdown (07:30 AM – 07:30 AM WAT)
            </h3>
            <p className="text-xs text-slate-500">
              Click any 24h shift date row to inspect room stays, payment channels, recorded staff shifts, expenses, and stock movements.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500">
            {windowStart} to {shiftToday}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-left text-slate-500">
                <th className="py-2 pr-2 w-7" aria-label="Expand shift row" />
                <th className="py-2 pr-3 font-medium">24h Shift Date</th>
                {showOccupancy && <th className="py-2 px-2 font-medium text-right">Occupancy</th>}
                {showRevenue && (!supScope || supScope.canViewAllFinance || supScope.departments.includes('Accommodation')) && (
                  <th className="py-2 px-2 font-medium text-right">Accommodation</th>
                )}
                {showRevenue && (!supScope || supScope.canViewAllFinance || supScope.departments.includes('Restaurant') || supScope.departments.includes('Bar')) && (
                  <th className="py-2 px-2 font-medium text-right">Restaurant &amp; Bar</th>
                )}
                {showRevenue && (!supScope || supScope.canViewAllFinance || supScope.departments.includes('Laundry')) && (
                  <th className="py-2 px-2 font-medium text-right">Laundry</th>
                )}
                {showRevenue && <th className="py-2 px-2 font-medium text-right">Total Revenue</th>}
                {showRevenue && <th className="py-2 px-2 font-medium text-right">Expenses</th>}
                {showInventory && <th className="py-2 pl-2 font-medium text-right">Inv (In / Rel / Used)</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {combinedShiftRows.map((row) => {
                const isExpanded = expandedShiftDate === row.shiftDate;
                return (
                  <React.Fragment key={row.shiftDate}>
                    <tr
                      onClick={() => setExpandedShiftDate(isExpanded ? null : row.shiftDate)}
                      className={`h-10 cursor-pointer transition-colors ${
                        isExpanded ? 'bg-slate-50' : 'hover:bg-slate-50/80'
                      }`}
                    >
                      <td className="py-2 pr-2">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setExpandedShiftDate(isExpanded ? null : row.shiftDate);
                          }}
                          className="p-0.5 text-slate-500 hover:text-[#0B192C] cursor-pointer"
                          aria-label={isExpanded ? `Collapse ${row.shiftDate}` : `Expand ${row.shiftDate}`}
                        >
                          {isExpanded ? (
                            <ChevronDown className="w-4 h-4 text-[#0B192C]" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                        </button>
                      </td>
                      <td className="py-2 pr-3 font-semibold text-[#0B192C]">{row.shiftDate}</td>
                      {showOccupancy && (
                        <td className="py-2 px-2 text-right">
                          {row.occupancyPct}% ({row.occupiedNights}/{occupancyData.totalRooms})
                        </td>
                      )}
                      {showRevenue && (!supScope || supScope.canViewAllFinance || supScope.departments.includes('Accommodation')) && (
                        <td className="py-2 px-2 text-right">{formatNgn(row.accommodation)}</td>
                      )}
                      {showRevenue && (!supScope || supScope.canViewAllFinance || supScope.departments.includes('Restaurant') || supScope.departments.includes('Bar')) && (
                        <td className="py-2 px-2 text-right">{formatNgn(row.fbRev)}</td>
                      )}
                      {showRevenue && (!supScope || supScope.canViewAllFinance || supScope.departments.includes('Laundry')) && (
                        <td className="py-2 px-2 text-right">{formatNgn(row.laundry)}</td>
                      )}
                      {showRevenue && (
                        <td className="py-2 px-2 text-right font-semibold text-[#0B192C]">
                          {formatNgn(row.totalRevenue)}
                        </td>
                      )}
                      {showRevenue && (
                        <td className="py-2 px-2 text-right text-rose-700">{formatNgn(row.expenses)}</td>
                      )}
                      {showInventory && (
                        <td className="py-2 pl-2 text-right text-slate-600">
                          +{row.invRestocked} / {row.invReleased} / -{row.invConsumed}
                        </td>
                      )}
                    </tr>

                    {isExpanded && expandedShiftDetail && expandedShiftDetail.dateStr === row.shiftDate && (
                      <tr className="bg-[#F8F9FA] font-sans">
                        <td colSpan={9} className="px-4 py-4 border-t border-slate-200">
                          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                            {showRevenue && (
                              <div className="space-y-3">
                                <div>
                                  <p className="font-semibold text-[#0B192C] mb-1.5">
                                    Revenue &amp; Channel Breakdown ({row.shiftDate})
                                  </p>
                                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5 py-2 border-y border-slate-200 font-mono tabular-nums">
                                    <span>Cash: <strong className="text-[#0B192C]">{formatNgn(expandedShiftDetail.channelTotals.Cash)}</strong></span>
                                    <span>POS: <strong className="text-[#0B192C]">{formatNgn(expandedShiftDetail.channelTotals.POS)}</strong></span>
                                    <span>Transfer: <strong className="text-[#0B192C]">{formatNgn(expandedShiftDetail.channelTotals['Bank Transfer'])}</strong></span>
                                    <span>Corporate: <strong className="text-[#0B192C]">{formatNgn(expandedShiftDetail.channelTotals['Corporate Account'])}</strong></span>
                                    <span>Comp: <strong className="text-[#0B192C]">{formatNgn(expandedShiftDetail.channelTotals.Complimentary)}</strong></span>
                                    <span>Net Surplus: <strong className={row.netSurplus >= 0 ? 'text-emerald-700' : 'text-rose-700'}>{formatNgn(row.netSurplus)}</strong></span>
                                  </div>
                                </div>

                                <div>
                                  <p className="font-semibold text-[#0B192C] mb-1">
                                    Recorded Staff Shifts ({expandedShiftDetail.dayShifts.length})
                                  </p>
                                  {expandedShiftDetail.dayShifts.length === 0 ? (
                                    <p className="text-slate-500">No individual shift reports logged for this date.</p>
                                  ) : (
                                    <div className="space-y-1">
                                      {expandedShiftDetail.dayShifts.map((sh) => (
                                        <div key={sh.id} className="flex flex-wrap items-center justify-between gap-2 py-1 border-b border-slate-200/70">
                                          <span>
                                            <span className="font-mono font-semibold text-[#0B192C]">{sh.shiftRef}</span>{' '}
                                            · {sh.staffName} · <span className="text-slate-500">{sh.salesPoint}</span>
                                          </span>
                                          <span className="font-mono tabular-nums">
                                            Declared {formatNgn(sh.declaredCashNgn + sh.declaredPosNgn + sh.declaredTransferNgn)}{' '}
                                            · <span className={sh.varianceNgn === 0 ? 'text-emerald-700' : 'text-rose-700'}>Var {formatNgn(sh.varianceNgn)}</span>{' '}
                                            · <span className="text-slate-500">{sh.status}</span>
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>

                                <div>
                                  <p className="font-semibold text-[#0B192C] mb-1">
                                    Transactions ({expandedShiftDetail.dayRevenueTxs.length} rev · {expandedShiftDetail.dayExpenses.length} exp)
                                  </p>
                                  {expandedShiftDetail.dayRevenueTxs.length === 0 && expandedShiftDetail.dayExpenses.length === 0 ? (
                                    <p className="text-slate-500">No ledger revenue or expense postings recorded.</p>
                                  ) : (
                                    <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                                      {expandedShiftDetail.dayRevenueTxs.slice(0, 8).map((tx) => (
                                        <div key={tx.id} className="flex items-center justify-between gap-2 text-[11px]">
                                          <span className="truncate text-slate-700">
                                            <span className="font-mono text-slate-500">{tx.txRef}</span> · {tx.department} · {tx.description} ({tx.paymentMethod})
                                          </span>
                                          <span className="font-mono font-semibold text-emerald-700 shrink-0">
                                            +{formatNgn(tx.amountNgn)}
                                          </span>
                                        </div>
                                      ))}
                                      {expandedShiftDetail.dayExpenses.map((ex) => (
                                        <div key={ex.id} className="flex items-center justify-between gap-2 text-[11px]">
                                          <span className="truncate text-slate-700">
                                            <span className="font-mono text-slate-500">{ex.expenseRef}</span> · {ex.department} · {ex.description} ({ex.paymentMethod})
                                          </span>
                                          <span className="font-mono font-semibold text-rose-700 shrink-0">
                                            -{formatNgn(ex.amountNgn)}
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              </div>
                            )}

                            <div className="space-y-3">
                              {showOccupancy && (
                                <div>
                                  <p className="font-semibold text-[#0B192C] mb-1">
                                    Active Room Stays on {row.shiftDate} ({expandedShiftDetail.activeStays.length} / {occupancyData.totalRooms} rooms)
                                  </p>
                                  {expandedShiftDetail.activeStays.length === 0 ? (
                                    <p className="text-slate-500">No occupied rooms logged for this shift date.</p>
                                  ) : (
                                    <div className="max-h-32 overflow-y-auto space-y-1 pr-1">
                                      {expandedShiftDetail.activeStays.map((st) => (
                                        <div key={st.id} className="flex items-center justify-between gap-2 py-0.5 border-b border-slate-200/70 text-[11px]">
                                          <span>
                                            <span className="font-mono font-semibold text-[#0B192C]">Rm {st.roomNumber}</span> · {st.guestName} ({st.bookingRef})
                                          </span>
                                          <span className="font-mono text-slate-600">
                                            {formatNgn(st.nightlyRateNgn)}/nt · {st.status}
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              )}

                              {showInventory && (
                                <div>
                                  <p className="font-semibold text-[#0B192C] mb-1">
                                    Inventory Movements on {row.shiftDate} ({expandedShiftDetail.dayMovements.length})
                                  </p>
                                  {expandedShiftDetail.dayMovements.length === 0 ? (
                                    <p className="text-slate-500">No inventory movements recorded on this shift date.</p>
                                  ) : (
                                    <div className="max-h-40 overflow-y-auto space-y-1 pr-1">
                                      {expandedShiftDetail.dayMovements.map((mv) => (
                                        <div key={mv.id} className="flex items-center justify-between gap-2 py-0.5 border-b border-slate-200/70 text-[11px]">
                                          <span className="truncate text-slate-700">
                                            <span className="font-mono text-slate-500">{mv.reference}</span> · {mv.itemName} ({mv.movementType} · {mv.staffName})
                                          </span>
                                          <span className={`font-mono font-semibold shrink-0 ${mv.quantityDelta < 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
                                            {mv.quantityDelta > 0 ? `+${mv.quantityDelta}` : mv.quantityDelta} → {mv.newStock}
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              )}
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

      {/* Role-scoped Departmental 24-Hour Shift Summary */}
      <DepartmentShiftSummaryMatrix state={state} user={user} compact />
    </div>
  );
};
