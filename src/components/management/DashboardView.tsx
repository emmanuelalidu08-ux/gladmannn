import React, { useMemo, useState } from 'react';
import { FileSpreadsheet, Printer } from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import {
  addDaysToLagosDate,
  formatNgn,
  getLagosMonthStart,
  getLagosToday,
  getLagosWeekStart,
} from '../../lib/format';
import type { ManagementStateSnapshot } from '../../types/hotel';

interface DashboardViewProps {
  state: ManagementStateSnapshot;
  onNavigateTab: (tab: string) => void;
}

const CHART_COLORS = ['#0B192C', '#C59B43', '#1E3A5F', '#475569', '#059669'];

export const DashboardView: React.FC<DashboardViewProps> = ({ state, onNavigateTab }) => {
  const today = getLagosToday();
  const weekStart = getLagosWeekStart(today);
  const monthStart = getLagosMonthStart(today);

  const [dateWindow, setDateWindow] = useState<'today' | 'week' | 'month' | 'all'>('month');
  const [departmentFilter, setDepartmentFilter] = useState<string>('All');
  const [salesPointFilter, setSalesPointFilter] = useState<string>('All');
  const [staffFilter, setStaffFilter] = useState<string>('All');
  const [txTypeFilter, setTxTypeFilter] = useState<string>('All');

  const filteredTx = useMemo(() => {
    return state.ledgerTransactions.filter((tx) => {
      if (dateWindow === 'today' && tx.dateLagos !== today) return false;
      if (dateWindow === 'week' && tx.dateLagos < weekStart) return false;
      if (dateWindow === 'month' && tx.dateLagos < monthStart) return false;
      if (departmentFilter !== 'All' && tx.department !== departmentFilter) return false;
      if (salesPointFilter !== 'All' && tx.salesPoint !== salesPointFilter) return false;
      if (staffFilter !== 'All' && tx.staffId !== staffFilter) return false;
      if (txTypeFilter !== 'All' && tx.txType !== txTypeFilter) return false;
      return true;
    });
  }, [
    state.ledgerTransactions,
    dateWindow,
    today,
    weekStart,
    monthStart,
    departmentFilter,
    salesPointFilter,
    staffFilter,
    txTypeFilter,
  ]);

  const financial = useMemo(() => {
    const revAll = state.ledgerTransactions.filter((t) => t.txType === 'Revenue' && !t.voided);
    const revToday = revAll.filter((t) => t.dateLagos === today).reduce((s, t) => s + t.amountNgn, 0);
    const revWeek = revAll.filter((t) => t.dateLagos >= weekStart).reduce((s, t) => s + t.amountNgn, 0);
    const revMonth = revAll.filter((t) => t.dateLagos >= monthStart).reduce((s, t) => s + t.amountNgn, 0);

    const scopedRev = filteredTx.filter((t) => t.txType === 'Revenue' && !t.voided);
    const cashSales = scopedRev.filter((t) => t.paymentMethod === 'Cash').reduce((s, t) => s + t.amountNgn, 0);
    const posSales = scopedRev.filter((t) => t.paymentMethod === 'POS').reduce((s, t) => s + t.amountNgn, 0);
    const transferSales = scopedRev
      .filter((t) => t.paymentMethod === 'Bank Transfer')
      .reduce((s, t) => s + t.amountNgn, 0);

    const discounts = filteredTx
      .filter((t) => t.txType === 'Discount' && !t.voided)
      .reduce((s, t) => s + t.amountNgn, 0);
    const refunds = filteredTx
      .filter((t) => t.txType === 'Refund' || t.txType === 'Void')
      .reduce((s, t) => s + t.amountNgn, 0);
    const expenses = state.expenses
      .filter((e) => {
        if (dateWindow === 'today' && e.dateLagos !== today) return false;
        if (dateWindow === 'week' && e.dateLagos < weekStart) return false;
        if (dateWindow === 'month' && e.dateLagos < monthStart) return false;
        if (departmentFilter !== 'All' && e.department !== departmentFilter) return false;
        return true;
      })
      .reduce((s, e) => s + e.amountNgn, 0);

    const purchaseCommitments = state.purchaseCommitments
      .filter((p) => p.status === 'Pending' || p.status === 'Approved')
      .reduce((s, p) => s + p.amountNgn, 0);

    const outstandingGuestBalances = state.folios
      .filter((f) => f.status === 'Open' && f.balanceNgn > 0)
      .reduce((s, f) => s + f.balanceNgn, 0);

    const byDepartmentMap = new Map<string, number>();
    const bySalesPointMap = new Map<string, number>();
    for (const tx of scopedRev) {
      byDepartmentMap.set(tx.department, (byDepartmentMap.get(tx.department) || 0) + tx.amountNgn);
      bySalesPointMap.set(tx.salesPoint, (bySalesPointMap.get(tx.salesPoint) || 0) + tx.amountNgn);
    }

    return {
      revToday,
      revWeek,
      revMonth,
      cashSales,
      posSales,
      transferSales,
      discounts,
      refunds,
      expenses,
      purchaseCommitments,
      outstandingGuestBalances,
      byDepartment: Array.from(byDepartmentMap.entries()).map(([name, amount]) => ({ name, amount })),
      bySalesPoint: Array.from(bySalesPointMap.entries()).map(([name, amount]) => ({ name, amount })),
    };
  }, [state, filteredTx, today, weekStart, monthStart, dateWindow, departmentFilter]);

  const ops = useMemo(() => {
    const totalRooms = state.rooms.length;
    const occupiedRooms = state.rooms.filter((r) => r.status === 'Occupied').length;
    const availableRooms = state.rooms.filter((r) => r.status === 'Available' || r.status === 'Inspected').length;
    const reservedRooms = state.rooms.filter((r) => r.status === 'Reserved').length;
    const maintenanceRooms = state.rooms.filter(
      (r) => r.status === 'Under Maintenance' || r.status === 'Out of Service'
    ).length;

    const currentCheckIns = state.reservations.filter((r) => r.status === 'Checked In').length;
    const expectedCheckOuts = state.reservations.filter(
      (r) => r.status === 'Checked In' && r.checkOutDate === today
    ).length;
    const occupancyPct = totalRooms > 0 ? Math.round((occupiedRooms / totalRooms) * 100) : 0;

    const activeRestaurantOrders = state.posOrders.filter(
      (o) => o.department === 'Restaurant' && o.status !== 'Settled' && o.voidStatus !== 'Voided'
    ).length;
    const activeLaundryOrders = state.laundryOrders.filter(
      (o) => o.status !== 'Delivered' && o.voidStatus !== 'Voided'
    ).length;

    const barSales = state.posOrders
      .filter((o) => o.department === 'Bar' && o.voidStatus !== 'Voided')
      .reduce((s, o) => s + o.totalNgn, 0);
    const restaurantSales = state.posOrders
      .filter((o) => o.department === 'Restaurant' && o.voidStatus !== 'Voided')
      .reduce((s, o) => s + o.totalNgn, 0);

    const pendingRequisitions = state.stockRequisitions.filter((r) => r.status === 'Pending').length;
    const lowInventoryAlerts = state.inventoryItems.filter(
      (i) =>
        (i.storeStock ?? i.currentStock) <= i.reorderLevel ||
        (i.departmentStock ?? 0) <= (i.departmentReorderLevel ?? 5)
    ).length;
    const pendingApprovals = state.approvals.filter((a) => a.status === 'Pending').length;
    const unsubmittedShifts = state.shiftReports.filter((s) => s.status === 'Open').length;

    return {
      totalRooms,
      occupiedRooms,
      availableRooms,
      reservedRooms,
      maintenanceRooms,
      currentCheckIns,
      expectedCheckOuts,
      occupancyPct,
      activeRestaurantOrders,
      activeLaundryOrders,
      barSales,
      restaurantSales,
      pendingRequisitions,
      lowInventoryAlerts,
      pendingApprovals,
      unsubmittedShifts,
    };
  }, [state, today]);

  // Daily/Weekly revenue series for Recharts (7-day rolling window in Africa/Lagos)
  const revenueSeries = useMemo(() => {
    const days: Array<{ date: string; label: string; revenue: number; expenses: number }> = [];
    for (let i = -6; i <= 0; i++) {
      const dateStr = addDaysToLagosDate(today, i);
      const dayRev = state.ledgerTransactions
        .filter((t) => t.dateLagos === dateStr && t.txType === 'Revenue' && !t.voided)
        .reduce((s, t) => s + t.amountNgn, 0);
      const dayExp = state.expenses
        .filter((e) => e.dateLagos === dateStr)
        .reduce((s, e) => s + e.amountNgn, 0);
      days.push({
        date: dateStr,
        label: dateStr.slice(5),
        revenue: dayRev,
        expenses: dayExp,
      });
    }
    return days;
  }, [state.ledgerTransactions, state.expenses, today]);

  const occupancySeries = useMemo(() => {
    const days: Array<{ label: string; occupancyPct: number }> = [];
    const total = Math.max(1, state.rooms.length);
    for (let i = -6; i <= 0; i++) {
      const dateStr = addDaysToLagosDate(today, i);
      const activeOnDay = state.reservations.filter(
        (r) =>
          (r.status === 'Checked In' || r.status === 'Checked Out' || r.status === 'Confirmed') &&
          r.checkInDate <= dateStr &&
          r.checkOutDate > dateStr
      ).length;
      days.push({
        label: dateStr.slice(5),
        occupancyPct: Math.min(100, Math.round((activeOnDay / total) * 100)),
      });
    }
    return days;
  }, [state.reservations, state.rooms.length, today]);

  const paymentDistribution = useMemo(() => {
    return [
      { name: 'POS Card', value: financial.posSales },
      { name: 'Bank Transfer', value: financial.transferSales },
      { name: 'Cash', value: financial.cashSales },
    ].filter((d) => d.value > 0);
  }, [financial]);

  const productPerformance = useMemo(() => {
    const map = new Map<string, { name: string; qty: number; revenue: number }>();
    for (const order of state.posOrders) {
      if (order.voidStatus === 'Voided') continue;
      for (const item of order.items) {
        const curr = map.get(item.name) || { name: item.name, qty: 0, revenue: 0 };
        curr.qty += item.qty;
        curr.revenue += item.lineTotalNgn;
        map.set(item.name, curr);
      }
    }
    return Array.from(map.values()).sort((a, b) => b.revenue - a.revenue).slice(0, 6);
  }, [state.posOrders]);

  const staffPerformance = useMemo(() => {
    const map = new Map<string, { name: string; txCount: number; totalNgn: number }>();
    for (const tx of filteredTx.filter((t) => t.txType === 'Revenue' && !t.voided)) {
      const curr = map.get(tx.staffName) || { name: tx.staffName, txCount: 0, totalNgn: 0 };
      curr.txCount += 1;
      curr.totalNgn += tx.amountNgn;
      map.set(tx.staffName, curr);
    }
    return Array.from(map.values()).sort((a, b) => b.totalNgn - a.totalNgn);
  }, [filteredTx]);

  const inventoryConsumption = useMemo(() => {
    const map = new Map<string, { name: string; consumed: number; restocked: number }>();
    for (const mv of state.inventoryMovements) {
      const curr = map.get(mv.itemName) || { name: mv.itemName, consumed: 0, restocked: 0 };
      if (mv.quantityDelta < 0) curr.consumed += Math.abs(mv.quantityDelta);
      else curr.restocked += mv.quantityDelta;
      map.set(mv.itemName, curr);
    }
    return Array.from(map.values());
  }, [state.inventoryMovements]);

  const handlePrintExecutiveReport = () => {
    printDocument({
      format: 'invoice',
      title: 'Executive Financial & Operations Summary',
      docRef: `MGMT-${today}`,
      subtitle: `Window: ${dateWindow.toUpperCase()} · Department: ${departmentFilter} · Sales Point: ${salesPointFilter}`,
      meta: [
        { label: 'Revenue Today', value: formatNgn(financial.revToday) },
        { label: 'Revenue This Week', value: formatNgn(financial.revWeek) },
        { label: 'Revenue This Month', value: formatNgn(financial.revMonth) },
        { label: 'Room Occupancy', value: `${ops.occupancyPct}% (${ops.occupiedRooms}/${ops.totalRooms})` },
        { label: 'Open Guest Balances', value: formatNgn(financial.outstandingGuestBalances) },
        { label: 'Expenses (Window)', value: formatNgn(financial.expenses) },
      ],
      columns: [
        { header: 'Department' },
        { header: 'Revenue (₦)', align: 'right' },
      ],
      rows: financial.byDepartment.map((d) => [d.name, formatNgn(d.amount)]),
      totals: [
        { label: 'POS Card Sales', value: formatNgn(financial.posSales) },
        { label: 'Bank Transfers', value: formatNgn(financial.transferSales) },
        { label: 'Cash Sales', value: formatNgn(financial.cashSales) },
        {
          label: 'Total Scoped Revenue',
          value: formatNgn(financial.posSales + financial.transferSales + financial.cashSales),
          emphasis: true,
        },
      ],
    });
  };

  const handleExportFilteredLedger = () => {
    exportToExcel(
      `gladmann_dashboard_ledger_${dateWindow}_${today}`,
      'Ledger Transactions',
      [
        { header: 'Tx Ref', value: (t) => t.txRef },
        { header: 'Date (WAT)', value: (t) => t.dateLagos },
        { header: 'Department', value: (t) => t.department },
        { header: 'Sales Point', value: (t) => t.salesPoint },
        { header: 'Type', value: (t) => t.txType },
        { header: 'Payment Method', value: (t) => t.paymentMethod },
        { header: 'Amount (NGN)', value: (t) => t.amountNgn },
        { header: 'Description', value: (t) => t.description },
        { header: 'Staff', value: (t) => t.staffName },
      ],
      filteredTx
    );
  };

  return (
    <div className="space-y-6">
      {/* Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2">
          {(['today', 'week', 'month', 'all'] as const).map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => setDateWindow(w)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                dateWindow === w
                  ? 'bg-[#0B192C] text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {w === 'today' ? 'Today' : w === 'week' ? 'This Week' : w === 'month' ? 'This Month' : 'All Ledger'}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={departmentFilter}
            onChange={(e) => setDepartmentFilter(e.target.value)}
            className="h-9 px-2.5 border border-slate-300 rounded-md text-xs bg-white text-[#0B192C]"
          >
            <option value="All">All Departments</option>
            <option value="Accommodation">Accommodation</option>
            <option value="Restaurant">Restaurant</option>
            <option value="Bar">Bar</option>
            <option value="Laundry">Laundry</option>
          </select>

          <select
            value={salesPointFilter}
            onChange={(e) => setSalesPointFilter(e.target.value)}
            className="h-9 px-2.5 border border-slate-300 rounded-md text-xs bg-white text-[#0B192C]"
          >
            <option value="All">All Sales Points</option>
            <option value="Front Desk">Front Desk</option>
            <option value="Online Booking">Online Booking</option>
            <option value="Main Restaurant">Main Restaurant</option>
            <option value="Sky Lounge Bar">Sky Lounge Bar</option>
            <option value="Pool Bar">Pool Bar</option>
            <option value="Laundry Desk">Laundry Desk</option>
          </select>

          <select
            value={staffFilter}
            onChange={(e) => setStaffFilter(e.target.value)}
            className="h-9 px-2.5 border border-slate-300 rounded-md text-xs bg-white text-[#0B192C]"
          >
            <option value="All">All Staff</option>
            {state.staffUsers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>

          <select
            value={txTypeFilter}
            onChange={(e) => setTxTypeFilter(e.target.value)}
            className="h-9 px-2.5 border border-slate-300 rounded-md text-xs bg-white text-[#0B192C]"
          >
            <option value="All">All Types</option>
            <option value="Revenue">Revenue</option>
            <option value="Discount">Discounts</option>
            <option value="Refund">Refunds</option>
            <option value="Expense">Expenses</option>
          </select>

          <button
            type="button"
            onClick={handlePrintExecutiveReport}
            className="inline-flex items-center gap-1.5 h-9 px-3 border border-slate-300 rounded-md text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            Print Report
          </button>

          <button
            type="button"
            onClick={handleExportFilteredLedger}
            className="inline-flex items-center gap-1.5 h-9 px-3 border border-slate-300 rounded-md text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
            Export Excel
          </button>
        </div>
      </div>

      {/* Primary Financial KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs text-slate-500 mb-1">Revenue Today</p>
          <p className="text-xl font-bold font-mono tabular-nums text-[#0B192C]">
            {formatNgn(financial.revToday)}
          </p>
          <p className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            Week: {formatNgn(financial.revWeek)}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs text-slate-500 mb-1">Revenue This Month</p>
          <p className="text-xl font-bold font-mono tabular-nums text-[#0B192C]">
            {formatNgn(financial.revMonth)}
          </p>
          <p className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            Expenses: {formatNgn(financial.expenses)}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs text-slate-500 mb-1">Outstanding Guest Balances</p>
          <p className="text-xl font-bold font-mono tabular-nums text-[#A8802B]">
            {formatNgn(financial.outstandingGuestBalances)}
          </p>
          <p className="text-xs text-slate-500 mt-1">
            {state.folios.filter((f) => f.status === 'Open').length} open folios
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs text-slate-500 mb-1">Room Occupancy</p>
          <p className="text-xl font-bold font-mono tabular-nums text-[#0B192C]">
            {ops.occupancyPct}%
          </p>
          <p className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            {ops.occupiedRooms}/{ops.totalRooms} occupied · {ops.availableRooms} available
          </p>
        </div>
      </div>

      {/* Detailed Financial & Operational Matrix */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-[#0B192C] mb-4 pb-2 border-b border-slate-100">
            Financial Channels &amp; Commitments (Filtered Scope)
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-xs">
            <div>
              <p className="text-slate-500">Cash Sales</p>
              <p className="text-sm font-semibold font-mono tabular-nums text-[#0B192C] mt-0.5">
                {formatNgn(financial.cashSales)}
              </p>
            </div>
            <div>
              <p className="text-slate-500">POS Card Sales</p>
              <p className="text-sm font-semibold font-mono tabular-nums text-[#0B192C] mt-0.5">
                {formatNgn(financial.posSales)}
              </p>
            </div>
            <div>
              <p className="text-slate-500">Bank Transfers</p>
              <p className="text-sm font-semibold font-mono tabular-nums text-[#0B192C] mt-0.5">
                {formatNgn(financial.transferSales)}
              </p>
            </div>
            <div>
              <p className="text-slate-500">Discounts Granted</p>
              <p className="text-sm font-semibold font-mono tabular-nums text-amber-700 mt-0.5">
                {formatNgn(financial.discounts)}
              </p>
            </div>
            <div>
              <p className="text-slate-500">Refunds Issued</p>
              <p className="text-sm font-semibold font-mono tabular-nums text-rose-700 mt-0.5">
                {formatNgn(financial.refunds)}
              </p>
            </div>
            <div>
              <p className="text-slate-500">Purchase Commitments</p>
              <p className="text-sm font-semibold font-mono tabular-nums text-[#0B192C] mt-0.5">
                {formatNgn(financial.purchaseCommitments)}
              </p>
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <div>
              <p className="font-semibold text-slate-700 mb-2">Revenue by Department</p>
              <div className="space-y-1.5">
                {financial.byDepartment.length === 0 ? (
                  <p className="text-slate-400">No revenue in filter</p>
                ) : (
                  financial.byDepartment.map((d) => (
                    <div key={d.name} className="flex justify-between">
                      <span className="text-slate-600">{d.name}</span>
                      <span className="font-mono tabular-nums font-medium text-[#0B192C]">
                        {formatNgn(d.amount)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
            <div>
              <p className="font-semibold text-slate-700 mb-2">Revenue by Sales Point</p>
              <div className="space-y-1.5">
                {financial.bySalesPoint.length === 0 ? (
                  <p className="text-slate-400">No revenue in filter</p>
                ) : (
                  financial.bySalesPoint.map((s) => (
                    <div key={s.name} className="flex justify-between">
                      <span className="text-slate-600">{s.name}</span>
                      <span className="font-mono tabular-nums font-medium text-[#0B192C]">
                        {formatNgn(s.amount)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-[#0B192C] mb-4 pb-2 border-b border-slate-100">
            Live Operational Pulse
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
            <div>
              <p className="text-slate-500">Total Rooms</p>
              <p className="text-base font-bold font-mono tabular-nums text-[#0B192C]">{ops.totalRooms}</p>
            </div>
            <div>
              <p className="text-slate-500">Reserved Rooms</p>
              <p className="text-base font-bold font-mono tabular-nums text-amber-700">{ops.reservedRooms}</p>
            </div>
            <div>
              <p className="text-slate-500">Maintenance</p>
              <p className="text-base font-bold font-mono tabular-nums text-rose-700">{ops.maintenanceRooms}</p>
            </div>
            <div>
              <p className="text-slate-500">Current Check-Ins</p>
              <p className="text-base font-bold font-mono tabular-nums text-[#0B192C]">{ops.currentCheckIns}</p>
            </div>
            <div>
              <p className="text-slate-500">Expected Check-Outs</p>
              <p className="text-base font-bold font-mono tabular-nums text-[#0B192C]">{ops.expectedCheckOuts}</p>
            </div>
            <div>
              <p className="text-slate-500">Restaurant Orders</p>
              <p className="text-base font-bold font-mono tabular-nums text-[#0B192C]">
                {ops.activeRestaurantOrders} active
              </p>
            </div>
            <div>
              <p className="text-slate-500">Laundry Orders</p>
              <p className="text-base font-bold font-mono tabular-nums text-[#0B192C]">
                {ops.activeLaundryOrders} active
              </p>
            </div>
            <div>
              <p className="text-slate-500">Bar / Dining Sales</p>
              <p className="text-xs font-mono tabular-nums font-semibold text-[#0B192C] mt-0.5">
                {formatNgn(ops.barSales + ops.restaurantSales)}
              </p>
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-3">
            <button
              type="button"
              onClick={() => onNavigateTab('inventory')}
              className="text-left p-2.5 rounded border border-slate-200 hover:bg-slate-50 transition-colors cursor-pointer"
            >
              <p className="text-[11px] text-slate-500">Low Inventory</p>
              <p className="text-sm font-bold font-mono tabular-nums text-rose-700">
                {ops.lowInventoryAlerts} alerts
              </p>
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('inventory')}
              className="text-left p-2.5 rounded border border-slate-200 hover:bg-slate-50 transition-colors cursor-pointer"
            >
              <p className="text-[11px] text-slate-500">Stock Requisitions</p>
              <p className="text-sm font-bold font-mono tabular-nums text-amber-700">
                {ops.pendingRequisitions} pending
              </p>
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('finance')}
              className="text-left p-2.5 rounded border border-slate-200 hover:bg-slate-50 transition-colors cursor-pointer"
            >
              <p className="text-[11px] text-slate-500">Pending Approvals</p>
              <p className="text-sm font-bold font-mono tabular-nums text-amber-700">
                {ops.pendingApprovals} waiting
              </p>
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('finance')}
              className="text-left p-2.5 rounded border border-slate-200 hover:bg-slate-50 transition-colors cursor-pointer"
            >
              <p className="text-[11px] text-slate-500">Unsubmitted Shifts</p>
              <p className="text-sm font-bold font-mono tabular-nums text-[#0B192C]">
                {ops.unsubmittedShifts} open
              </p>
            </button>
          </div>
        </div>
      </div>

      {/* Recharts Analytics Row 1 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-semibold text-[#0B192C]">Daily Revenue vs Expenses (7-Day Trend)</h3>
            <span className="text-xs font-mono text-slate-500">Africa/Lagos · NGN</span>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={revenueSeries}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748B' }} />
                <YAxis tick={{ fontSize: 11, fill: '#64748B' }} tickFormatter={(v) => `₦${Math.round(v / 1000)}k`} />
                <Tooltip formatter={(val) => formatNgn(Number(val ?? 0))} />
                <Area type="monotone" dataKey="revenue" name="Revenue" stroke="#0B192C" fill="#0B192C" fillOpacity={0.14} strokeWidth={2} />
                <Area type="monotone" dataKey="expenses" name="Expenses" stroke="#C59B43" fill="#C59B43" fillOpacity={0.18} strokeWidth={2} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-[#0B192C] mb-4">Payment Method Distribution</h3>
          <div className="h-64 w-full">
            {paymentDistribution.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-400">
                No settled revenue in selected filter
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={paymentDistribution}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    innerRadius={52}
                    outerRadius={82}
                    paddingAngle={2}
                  >
                    {paymentDistribution.map((entry, idx) => (
                      <Cell key={entry.name} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(val) => formatNgn(Number(val ?? 0))} />
                </PieChart>
              </ResponsiveContainer>
            )}
          </div>
          <div className="flex flex-wrap justify-center gap-4 text-xs mt-1">
            {paymentDistribution.map((p, i) => (
              <div key={p.name} className="flex items-center gap-1.5">
                <span
                  className="w-2.5 h-2.5 rounded-sm inline-block"
                  style={{ backgroundColor: CHART_COLORS[i % CHART_COLORS.length] }}
                />
                <span className="text-slate-600">{p.name}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Recharts Analytics Row 2 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-[#0B192C] mb-4">Departmental Revenue Comparison</h3>
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={financial.byDepartment}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#64748B' }} />
                <YAxis tick={{ fontSize: 11, fill: '#64748B' }} tickFormatter={(v) => `₦${Math.round(v / 1000)}k`} />
                <Tooltip formatter={(val) => formatNgn(Number(val ?? 0))} />
                <Bar dataKey="amount" name="Revenue" fill="#0B192C" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-[#0B192C] mb-4">Room Occupancy Trend (%)</h3>
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={occupancySeries}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748B' }} />
                <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#64748B' }} tickFormatter={(v) => `${v}%`} />
                <Tooltip formatter={(val) => `${Number(val ?? 0)}%`} />
                <Line type="monotone" dataKey="occupancyPct" name="Occupancy" stroke="#C59B43" strokeWidth={2.5} dot={{ r: 3 }} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Product, Staff & Inventory Performance Tables */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-[#0B192C] mb-3">Product Sales Performance</h3>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 text-left">
                <th className="py-2 font-medium">Item</th>
                <th className="py-2 font-medium text-right">Qty</th>
                <th className="py-2 font-medium text-right">Sales</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {productPerformance.map((item) => (
                <tr key={item.name} className="h-9">
                  <td className="py-1.5 pr-2 text-[#0B192C] truncate max-w-[160px]">{item.name}</td>
                  <td className="py-1.5 text-right font-mono tabular-nums text-slate-600">{item.qty}</td>
                  <td className="py-1.5 text-right font-mono tabular-nums font-medium text-[#0B192C]">
                    {formatNgn(item.revenue)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-[#0B192C] mb-3">Staff Sales Performance</h3>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 text-left">
                <th className="py-2 font-medium">Staff Member</th>
                <th className="py-2 font-medium text-right">Tx</th>
                <th className="py-2 font-medium text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {staffPerformance.map((st) => (
                <tr key={st.name} className="h-9">
                  <td className="py-1.5 pr-2 text-[#0B192C]">{st.name}</td>
                  <td className="py-1.5 text-right font-mono tabular-nums text-slate-600">{st.txCount}</td>
                  <td className="py-1.5 text-right font-mono tabular-nums font-medium text-[#0B192C]">
                    {formatNgn(st.totalNgn)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-[#0B192C] mb-3">Inventory Consumption &amp; Restock</h3>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 text-left">
                <th className="py-2 font-medium">Stock Item</th>
                <th className="py-2 font-medium text-right">Used</th>
                <th className="py-2 font-medium text-right">In</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {inventoryConsumption.map((iv) => (
                <tr key={iv.name} className="h-9">
                  <td className="py-1.5 pr-2 text-[#0B192C] truncate max-w-[160px]">{iv.name}</td>
                  <td className="py-1.5 text-right font-mono tabular-nums text-rose-700">-{iv.consumed}</td>
                  <td className="py-1.5 text-right font-mono tabular-nums text-emerald-700">+{iv.restocked}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
