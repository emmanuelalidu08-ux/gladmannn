import React, { useMemo, useState } from 'react';
import {
  Activity,
  ChevronRight,
  Clock,
  FileSpreadsheet,
  Filter,
  Printer,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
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
import { api } from '../../lib/api';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import {
  addDaysToLagosDate,
  formatLagosDateTime,
  formatNgn,
  getLagosMonthStart,
  getLagosToday,
  getLagosWeekStart,
} from '../../lib/format';
import type {
  ManagementStateSnapshot,
  OrderStatusAuditEntry,
  StaffUser,
} from '../../types/hotel';
import { DepartmentShiftSummaryMatrix } from './DepartmentShiftSummaryMatrix';

interface DashboardViewProps {
  state: ManagementStateSnapshot;
  user?: StaffUser;
  onNavigateTab: (tab: string) => void;
  onRefresh?: () => Promise<void>;
}

interface UnifiedTransactionRow {
  id: string;
  sourceKind: 'POS' | 'Laundry' | 'Folio' | 'Event' | 'Ledger';
  sourceEntityId: string;
  ref: string;
  department: string;
  salesPoint: string;
  lagosDate: string;
  createdAt: string;
  customerLabel: string;
  customerSub: string;
  itemsSummary: string;
  lineItems: Array<{ name: string; qty: number; unitPriceNgn: number; lineTotalNgn: number }>;
  totalAmountNgn: number;
  paymentStatus: 'Paid' | 'Pending' | 'Room Charge Pending' | 'Partial' | 'Voided' | 'Cancelled';
  paymentMethod: string;
  serviceStatus: string;
  isUnserved: boolean;
  staffId: string;
  staffName: string;
  notes?: string;
  statusHistory?: OrderStatusAuditEntry[];
}

const CHART_COLORS = ['#0B192C', '#C59B43', '#1E3A5F', '#475569', '#059669'];

const UNSERVED_POS_STATUSES = new Set(['Pending', 'Preparing']);
const UNSERVED_LAUNDRY_STATUSES = new Set(['Received', 'Washing', 'Ironing', 'Ready']);

export const DashboardView: React.FC<DashboardViewProps> = ({
  state,
  user,
  onNavigateTab,
  onRefresh,
}) => {
  const today = getLagosToday();
  const weekStart = getLagosWeekStart(today);
  const monthStart = getLagosMonthStart(today);

  const [viewMode, setViewMode] = useState<'overview' | 'transactions'>('overview');

  const [dateWindow, setDateWindow] = useState<'today' | 'week' | 'month' | 'all'>('month');
  const [departmentFilter, setDepartmentFilter] = useState<string>('All');
  const [salesPointFilter, setSalesPointFilter] = useState<string>('All');
  const [staffFilter, setStaffFilter] = useState<string>('All');
  const [txTypeFilter, setTxTypeFilter] = useState<string>('All');

  // Centralized Transactions Monitor Filters & Drawer
  const [txDeptFilter, setTxDeptFilter] = useState<string>('All');
  const [txServiceFilter, setTxServiceFilter] = useState<string>('All');
  const [txPayFilter, setTxPayFilter] = useState<string>('All');
  const [txStaffFilter, setTxStaffFilter] = useState<string>('All');
  const [txFromDate, setTxFromDate] = useState<string>('');
  const [txToDate, setTxToDate] = useState<string>('');
  const [txSearch, setTxSearch] = useState<string>('');
  const [selectedUnifiedId, setSelectedUnifiedId] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState<string>('');
  const [txActionBusy, setTxActionBusy] = useState(false);
  const [txFeedback, setTxFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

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

  // Unified Cross-Department Transaction Feed (Served + Unserved across ALL departments)
  const allUnifiedTransactions = useMemo<UnifiedTransactionRow[]>(() => {
    const rows: UnifiedTransactionRow[] = [];
    const toLagosDate = (iso: string) =>
      new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' });

    const pendingChargeByOrderRef = new Map(
      (state.pendingFolioCharges || []).map((c) => [c.sourceOrderRef, c])
    );
    const folioMap = new Map(state.folios.map((f) => [f.id, f]));

    // 1. Restaurant & Bar POS Orders (both unserved Pending/Preparing and Served/Settled/Cancelled/Voided)
    for (const o of state.posOrders) {
      const lagosDate = toLagosDate(o.createdAt);
      const isVoided = o.voidStatus === 'Voided';
      const isCancelled = o.status === 'Cancelled';
      const pendingChg = pendingChargeByOrderRef.get(o.orderRef);
      const isRoomChargePending =
        o.paymentMethod === 'Room Charge' &&
        (!pendingChg || pendingChg.status === 'Pending Front Desk Receipt');

      let paymentStatus: UnifiedTransactionRow['paymentStatus'] = 'Paid';
      if (isVoided) paymentStatus = 'Voided';
      else if (isCancelled) paymentStatus = 'Cancelled';
      else if (isRoomChargePending) paymentStatus = 'Room Charge Pending';

      const isUnserved = !isVoided && !isCancelled && UNSERVED_POS_STATUSES.has(o.status);

      rows.push({
        id: `pos_${o.id}`,
        sourceKind: 'POS',
        sourceEntityId: o.id,
        ref: o.orderRef,
        department: o.department,
        salesPoint: o.salesPoint,
        lagosDate,
        createdAt: o.createdAt,
        customerLabel: o.guestName || 'Walk-In Guest',
        customerSub: o.roomNumber ? `Room ${o.roomNumber}` : 'Walk-In / Table',
        itemsSummary: o.items.map((i) => `${i.qty}× ${i.name}`).join(', '),
        lineItems: o.items.map((i) => ({
          name: i.name,
          qty: i.qty,
          unitPriceNgn: i.unitPriceNgn,
          lineTotalNgn: i.lineTotalNgn,
        })),
        totalAmountNgn: o.totalNgn,
        paymentStatus,
        paymentMethod: o.paymentMethod,
        serviceStatus: isVoided ? 'Voided' : o.status,
        isUnserved,
        staffId: o.staffId,
        staffName: o.staffName,
        notes: pendingChg
          ? `Folio Queue ${pendingChg.chargeRef}: ${pendingChg.status}`
          : o.terminalPayment
            ? `${o.terminalPayment.terminalId} · ${o.terminalPayment.provider} · RRN ${o.terminalPayment.rrn}`
            : undefined,
        statusHistory: o.statusHistory,
      });
    }

    // 2. Laundry Desk Orders (Received/Washing/Ironing/Ready + Delivered/Cancelled/Voided)
    for (const l of state.laundryOrders) {
      const lagosDate = toLagosDate(l.createdAt);
      const isVoided = l.voidStatus === 'Voided';
      const isCancelled = l.status === 'Cancelled';
      const pendingChg = pendingChargeByOrderRef.get(l.orderRef);
      const isRoomChargePending =
        l.paymentMethod === 'Room Charge' &&
        (!pendingChg || pendingChg.status === 'Pending Front Desk Receipt');

      let paymentStatus: UnifiedTransactionRow['paymentStatus'] = 'Paid';
      if (isVoided) paymentStatus = 'Voided';
      else if (isCancelled) paymentStatus = 'Cancelled';
      else if (isRoomChargePending) paymentStatus = 'Room Charge Pending';

      const isUnserved = !isVoided && !isCancelled && UNSERVED_LAUNDRY_STATUSES.has(l.status);

      rows.push({
        id: `lnd_${l.id}`,
        sourceKind: 'Laundry',
        sourceEntityId: l.id,
        ref: l.orderRef,
        department: 'Laundry',
        salesPoint: 'Laundry Desk',
        lagosDate,
        createdAt: l.createdAt,
        customerLabel: l.guestName || 'Walk-In Guest',
        customerSub: l.roomNumber ? `Room ${l.roomNumber}` : 'Walk-In Laundry',
        itemsSummary: l.items
          .map((i) => `${i.qty}× ${i.name}${i.garmentNotes ? ` (${i.garmentNotes})` : ''}`)
          .join(', '),
        lineItems: l.items.map((i) => ({
          name: `${i.name}${i.garmentNotes ? ` (${i.garmentNotes})` : ''}`,
          qty: i.qty,
          unitPriceNgn: i.unitPriceNgn,
          lineTotalNgn: i.lineTotalNgn,
        })),
        totalAmountNgn: l.totalNgn,
        paymentStatus,
        paymentMethod: l.paymentMethod,
        serviceStatus: isVoided ? 'Voided' : l.status,
        isUnserved,
        staffId: l.staffId,
        staffName: l.staffName,
        notes: pendingChg
          ? `Folio Queue ${pendingChg.chargeRef}: ${pendingChg.status}`
          : l.terminalPayment
            ? `${l.terminalPayment.terminalId} · RRN ${l.terminalPayment.rrn}`
            : undefined,
        statusHistory: l.statusHistory,
      });
    }

    // 3. Folio Entries (Accommodation, Front Desk, Surcharges, Check-out Settlements, Finance City Ledger)
    const representedOrderRefs = new Set<string>([
      ...state.posOrders.map((p) => p.orderRef),
      ...state.laundryOrders.map((l) => l.orderRef),
    ]);
    const ledgerRefsFromFolios = new Set<string>();

    for (const fe of state.folioEntries) {
      if (representedOrderRefs.has(fe.transactionRef)) continue;
      ledgerRefsFromFolios.add(fe.transactionRef);
      const folio = folioMap.get(fe.folioId);
      const isVoided = fe.voidStatus === 'Voided';
      const lagosDate = toLagosDate(fe.createdAt);

      const serviceStatus = isVoided
        ? 'Voided'
        : fe.entryType === 'Payment'
          ? 'Settled'
          : fe.entryType === 'Refund'
            ? 'Refunded'
            : fe.entryType === 'Discount'
              ? 'Discounted'
              : folio?.status === 'Open' && folio.balanceNgn > 0
                ? 'Posted (Open Folio)'
                : 'Completed';

      const paymentStatus: UnifiedTransactionRow['paymentStatus'] = isVoided
        ? 'Voided'
        : fe.entryType === 'Payment' || fe.entryType === 'Discount'
          ? 'Paid'
          : folio && folio.balanceNgn <= 0
            ? 'Paid'
            : 'Pending';

      rows.push({
        id: `fe_${fe.id}`,
        sourceKind: 'Folio',
        sourceEntityId: fe.id,
        ref: fe.transactionRef,
        department: fe.department === 'Accommodation' ? 'Front Desk' : fe.department,
        salesPoint: fe.salesPoint,
        lagosDate,
        createdAt: fe.createdAt,
        customerLabel: folio?.guestName || 'Guest Folio',
        customerSub: folio
          ? `${folio.folioNumber} · Rm ${folio.roomNumber}${folio.corporateOrganizationName ? ` · ${folio.corporateOrganizationName}` : ''}`
          : fe.folioId,
        itemsSummary: fe.description,
        lineItems: [
          {
            name: fe.description,
            qty: 1,
            unitPriceNgn: fe.amountNgn,
            lineTotalNgn: fe.amountNgn,
          },
        ],
        totalAmountNgn: fe.amountNgn,
        paymentStatus,
        paymentMethod: fe.paymentMethod,
        serviceStatus,
        isUnserved: false,
        staffId: fe.staffId,
        staffName: fe.staffName,
        notes: fe.isCorporateSurcharge && fe.surchargeMeta
          ? `Corporate Surcharge (${fe.surchargeMeta.type})`
          : undefined,
      });
    }

    // 4. Events & Hall Bookings
    for (const ev of state.eventBookings || []) {
      const lagosDate = toLagosDate(ev.createdAt);
      const isUnserved =
        ev.status === 'Quotation' || ev.status === 'Deposit Paid' || ev.status === 'In Progress';
      const payStatus: UnifiedTransactionRow['paymentStatus'] =
        ev.status === 'Cancelled'
          ? 'Cancelled'
          : ev.outstandingBalanceNgn <= 0
            ? 'Paid'
            : ev.amountPaidNgn > 0
              ? 'Partial'
              : 'Pending';

      rows.push({
        id: `evt_${ev.id}`,
        sourceKind: 'Event',
        sourceEntityId: ev.id,
        ref: ev.eventRef,
        department: 'Events/Hall',
        salesPoint: ev.hallName,
        lagosDate,
        createdAt: ev.createdAt,
        customerLabel: ev.clientName,
        customerSub: `${ev.eventType}${ev.organizationName ? ` · ${ev.organizationName}` : ''} · ${ev.eventDate} (${ev.guestCount} guests)`,
        itemsSummary:
          ev.serviceLines.map((s) => `${s.category}: ${s.description}`).join(', ') || ev.eventType,
        lineItems: ev.serviceLines.map((s) => ({
          name: `${s.category} — ${s.description}`,
          qty: 1,
          unitPriceNgn: s.amountNgn,
          lineTotalNgn: s.amountNgn,
        })),
        totalAmountNgn: ev.totalCostNgn,
        paymentStatus: payStatus,
        paymentMethod: ev.amountPaidNgn > 0 ? 'Event Settlement' : 'Unpaid Quote',
        serviceStatus: ev.status,
        isUnserved,
        staffId: ev.createdByStaffId,
        staffName: ev.createdByName,
        notes: `Paid: ${formatNgn(ev.amountPaidNgn)} · Balance: ${formatNgn(ev.outstandingBalanceNgn)}`,
      });
    }

    // 5. Remaining Standalone Ledger Transactions (Corporate Group Payments, Direct Finance Entries)
    for (const ltx of state.ledgerTransactions) {
      if (
        representedOrderRefs.has(ltx.txRef) ||
        ledgerRefsFromFolios.has(ltx.txRef) ||
        ltx.txRef.startsWith('EVT-')
      ) {
        continue;
      }
      rows.push({
        id: `ltx_${ltx.id}`,
        sourceKind: 'Ledger',
        sourceEntityId: ltx.id,
        ref: ltx.txRef,
        department: ltx.department,
        salesPoint: ltx.salesPoint,
        lagosDate: ltx.dateLagos,
        createdAt: ltx.createdAt,
        customerLabel: ltx.corporateAccountId ? 'Corporate Account' : ltx.salesPoint,
        customerSub: ltx.txType,
        itemsSummary: ltx.description,
        lineItems: [
          {
            name: ltx.description,
            qty: 1,
            unitPriceNgn: ltx.amountNgn,
            lineTotalNgn: ltx.amountNgn,
          },
        ],
        totalAmountNgn: ltx.amountNgn,
        paymentStatus: ltx.voided ? 'Voided' : 'Paid',
        paymentMethod: ltx.paymentMethod,
        serviceStatus: ltx.voided ? 'Voided' : ltx.txType,
        isUnserved: false,
        staffId: ltx.staffId,
        staffName: ltx.staffName,
      });
    }

    return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [
    state.posOrders,
    state.laundryOrders,
    state.folioEntries,
    state.folios,
    state.pendingFolioCharges,
    state.eventBookings,
    state.ledgerTransactions,
  ]);

  const unservedCount = useMemo(
    () => allUnifiedTransactions.filter((t) => t.isUnserved).length,
    [allUnifiedTransactions]
  );

  const filteredUnifiedTransactions = useMemo(() => {
    const q = txSearch.trim().toLowerCase();
    return allUnifiedTransactions.filter((t) => {
      if (txDeptFilter !== 'All' && t.department !== txDeptFilter) return false;
      if (txServiceFilter === 'UNSERVED') {
        if (!t.isUnserved) return false;
      } else if (txServiceFilter !== 'All' && t.serviceStatus !== txServiceFilter) {
        return false;
      }
      if (txPayFilter !== 'All' && t.paymentStatus !== txPayFilter) return false;
      if (txStaffFilter !== 'All' && t.staffId !== txStaffFilter && t.staffName !== txStaffFilter) {
        return false;
      }
      if (txFromDate && t.lagosDate < txFromDate) return false;
      if (txToDate && t.lagosDate > txToDate) return false;
      if (q) {
        const hay = `${t.ref} ${t.department} ${t.salesPoint} ${t.customerLabel} ${t.customerSub} ${t.itemsSummary} ${t.staffName} ${t.serviceStatus} ${t.paymentMethod}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    allUnifiedTransactions,
    txDeptFilter,
    txServiceFilter,
    txPayFilter,
    txStaffFilter,
    txFromDate,
    txToDate,
    txSearch,
  ]);

  const selectedUnifiedTx = useMemo(
    () => allUnifiedTransactions.find((t) => t.id === selectedUnifiedId) || null,
    [allUnifiedTransactions, selectedUnifiedId]
  );

  const canManageOrderLifecycle =
    user?.role === 'Super Administrator' || user?.role === 'Administrator';

  const handleUpdateOrderLifecycle = async (
    tx: UnifiedTransactionRow,
    nextStatus: string,
    note?: string
  ) => {
    if (nextStatus === 'Cancelled' && (!note || note.trim().length < 4)) {
      setTxFeedback({
        type: 'err',
        text: 'Enter a clear cancellation reason (at least 4 characters) for the audit log.',
      });
      return;
    }
    setTxActionBusy(true);
    setTxFeedback(null);
    try {
      if (tx.sourceKind === 'POS') {
        await api.updatePosOrderStatus(tx.sourceEntityId, nextStatus, note?.trim());
      } else if (tx.sourceKind === 'Laundry') {
        await api.updateLaundryStatus(tx.sourceEntityId, nextStatus, note?.trim());
      }
      setCancelReason('');
      if (onRefresh) await onRefresh();
      setTxFeedback({
        type: 'ok',
        text: `${tx.ref} updated to ${nextStatus} and logged in Audit Trail.`,
      });
    } catch (err) {
      setTxFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to update transaction status.',
      });
    } finally {
      setTxActionBusy(false);
    }
  };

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
      (o) =>
        o.department === 'Restaurant' &&
        o.status !== 'Settled' &&
        o.status !== 'Cancelled' &&
        o.voidStatus !== 'Voided'
    ).length;
    const activeLaundryOrders = state.laundryOrders.filter(
      (o) => o.status !== 'Delivered' && o.status !== 'Cancelled' && o.voidStatus !== 'Voided'
    ).length;

    const barSales = state.posOrders
      .filter((o) => o.department === 'Bar' && o.status !== 'Cancelled' && o.voidStatus !== 'Voided')
      .reduce((s, o) => s + o.totalNgn, 0);
    const restaurantSales = state.posOrders
      .filter((o) => o.department === 'Restaurant' && o.status !== 'Cancelled' && o.voidStatus !== 'Voided')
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
      if (order.voidStatus === 'Voided' || order.status === 'Cancelled') continue;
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

  const handlePrintUnifiedTransactions = () => {
    printDocument({
      format: 'invoice',
      title: 'Centralized All-Department Transaction Register (Served & Unserved)',
      docRef: `ALLTX-${today}`,
      subtitle: `Dept: ${txDeptFilter} · Status: ${txServiceFilter} · Payment: ${txPayFilter}`,
      issuedBy: user?.name || 'Administrator',
      meta: [
        { label: 'Transactions Listed', value: String(filteredUnifiedTransactions.length) },
        {
          label: 'Unserved / Active Items',
          value: String(filteredUnifiedTransactions.filter((t) => t.isUnserved).length),
        },
      ],
      columns: [
        { header: 'Ref' },
        { header: 'Date (WAT)' },
        { header: 'Dept / Point' },
        { header: 'Guest / Customer' },
        { header: 'Items / Service' },
        { header: 'Payment' },
        { header: 'Service Status' },
        { header: 'Total (₦)', align: 'right' },
      ],
      rows: filteredUnifiedTransactions.map((t) => [
        t.ref,
        formatLagosDateTime(t.createdAt),
        `${t.department} · ${t.salesPoint}`,
        `${t.customerLabel} (${t.customerSub})`,
        t.itemsSummary,
        `${t.paymentStatus} (${t.paymentMethod})`,
        t.serviceStatus,
        formatNgn(t.totalAmountNgn),
      ]),
    });
  };

  const handleExportUnifiedTransactionsExcel = () => {
    exportToExcel(
      `gladmann_central_transactions_${today}`,
      'All Dept Transactions',
      [
        { header: 'Ref', value: (t) => t.ref },
        { header: 'Timestamp (WAT)', value: (t) => formatLagosDateTime(t.createdAt) },
        { header: 'Department', value: (t) => t.department },
        { header: 'Sales Point', value: (t) => t.salesPoint },
        { header: 'Guest / Customer', value: (t) => `${t.customerLabel} (${t.customerSub})` },
        { header: 'Items / Service', value: (t) => t.itemsSummary },
        { header: 'Total (NGN)', value: (t) => t.totalAmountNgn },
        { header: 'Payment Method', value: (t) => t.paymentMethod },
        { header: 'Payment Status', value: (t) => t.paymentStatus },
        { header: 'Service Status', value: (t) => t.serviceStatus },
        { header: 'Initiating Staff', value: (t) => t.staffName },
      ],
      filteredUnifiedTransactions
    );
  };

  const serviceStatusColor = (t: UnifiedTransactionRow) => {
    if (t.serviceStatus === 'Voided' || t.serviceStatus === 'Cancelled') return 'text-rose-700';
    if (t.isUnserved) return 'text-amber-700';
    return 'text-emerald-700';
  };

  return (
    <div className="space-y-6">
      {/* Mode Switcher: Overview & Analytics vs Centralized Transactions Monitor */}
      <div className="bg-white border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setViewMode('overview')}
            className={`px-3.5 py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
              viewMode === 'overview'
                ? 'bg-[#0B192C] text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            Overview &amp; Analytics
          </button>
          <button
            type="button"
            onClick={() => setViewMode('transactions')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
              viewMode === 'transactions'
                ? 'bg-[#0B192C] text-white'
                : unservedCount > 0
                  ? 'bg-amber-50 text-amber-900 border border-amber-200 hover:bg-amber-100'
                  : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            All Transactions Monitor ({allUnifiedTransactions.length})
            {unservedCount > 0 && (
              <span className="font-mono font-bold text-[#A8802B]">· {unservedCount} unserved</span>
            )}
          </button>
        </div>

        {unservedCount > 0 && viewMode === 'overview' && (
          <button
            type="button"
            onClick={() => {
              setTxServiceFilter('UNSERVED');
              setViewMode('transactions');
            }}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-800 hover:text-amber-950 underline cursor-pointer"
          >
            <Clock className="w-3.5 h-3.5" />
            {unservedCount} unserved order(s) across Bar / Kitchen / Laundry / Events — Inspect Now →
          </button>
        )}
      </div>

      {viewMode === 'transactions' ? (
        <div className="space-y-4">
          {txFeedback && (
            <div
              className={`px-4 py-3 rounded border text-xs flex justify-between items-center ${
                txFeedback.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-900'
              }`}
            >
              <span>{txFeedback.text}</span>
              <button
                type="button"
                onClick={() => setTxFeedback(null)}
                className="underline cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Centralized Summary Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-slate-500">Filtered Transactions</p>
              <p className="text-xl font-bold font-mono tabular-nums text-[#0B192C] mt-1">
                {filteredUnifiedTransactions.length}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Across all departments (served &amp; unserved)
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-slate-500">Unserved / Active Queue</p>
              <p className="text-xl font-bold font-mono tabular-nums text-amber-700 mt-1">
                {filteredUnifiedTransactions.filter((t) => t.isUnserved).length}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Pending, Preparing, Washing, Ready, Quoted
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-slate-500">Filtered Gross Value</p>
              <p className="text-xl font-bold font-mono tabular-nums text-[#0B192C] mt-1">
                {formatNgn(
                  filteredUnifiedTransactions
                    .filter((t) => t.paymentStatus !== 'Voided' && t.paymentStatus !== 'Cancelled')
                    .reduce((s, t) => s + t.totalAmountNgn, 0)
                )}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">Excludes voided &amp; cancelled lines</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-slate-500">Pending Payment / Room Post</p>
              <p className="text-xl font-bold font-mono tabular-nums text-rose-700 mt-1">
                {
                  filteredUnifiedTransactions.filter(
                    (t) =>
                      t.paymentStatus === 'Pending' ||
                      t.paymentStatus === 'Room Charge Pending' ||
                      t.paymentStatus === 'Partial'
                  ).length
                }
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">Unpaid or awaiting Front Desk post</p>
            </div>
          </div>

          {/* Comprehensive Filter Bar */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
              <div className="lg:col-span-2 relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={txSearch}
                  onChange={(e) => setTxSearch(e.target.value)}
                  placeholder="Search ref, guest, room, item, staff..."
                  className="w-full h-9 pl-8 pr-3 border border-slate-300 rounded bg-white"
                />
              </div>
              <select
                value={txDeptFilter}
                onChange={(e) => setTxDeptFilter(e.target.value)}
                className="h-9 px-2.5 border border-slate-300 rounded bg-white"
              >
                <option value="All">All Departments</option>
                <option value="Front Desk">Front Desk / Accommodation</option>
                <option value="Restaurant">Restaurant</option>
                <option value="Bar">Bar</option>
                <option value="Laundry">Laundry</option>
                <option value="Events/Hall">Events/Hall</option>
                <option value="Finance">Finance</option>
              </select>
              <select
                value={txServiceFilter}
                onChange={(e) => setTxServiceFilter(e.target.value)}
                className="h-9 px-2.5 border border-slate-300 rounded bg-white"
              >
                <option value="All">All Service Statuses</option>
                <option value="UNSERVED">Unserved / Active Only</option>
                <option value="Pending">Pending (POS)</option>
                <option value="Preparing">Preparing (POS)</option>
                <option value="Served">Served (POS)</option>
                <option value="Settled">Settled</option>
                <option value="Received">Received (Laundry)</option>
                <option value="Washing">Washing (Laundry)</option>
                <option value="Ironing">Ironing (Laundry)</option>
                <option value="Ready">Ready (Laundry)</option>
                <option value="Delivered">Delivered (Laundry)</option>
                <option value="Cancelled">Cancelled</option>
                <option value="Voided">Voided</option>
              </select>
              <select
                value={txPayFilter}
                onChange={(e) => setTxPayFilter(e.target.value)}
                className="h-9 px-2.5 border border-slate-300 rounded bg-white"
              >
                <option value="All">All Payment Statuses</option>
                <option value="Paid">Paid / Settled</option>
                <option value="Room Charge Pending">Room Charge Pending</option>
                <option value="Pending">Pending / Unpaid</option>
                <option value="Partial">Partial Payment</option>
                <option value="Cancelled">Cancelled</option>
                <option value="Voided">Voided</option>
              </select>
              <select
                value={txStaffFilter}
                onChange={(e) => setTxStaffFilter(e.target.value)}
                className="h-9 px-2.5 border border-slate-300 rounded bg-white"
              >
                <option value="All">All Initiating Staff</option>
                {state.staffUsers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-slate-500">Date (WAT):</span>
                <input
                  type="date"
                  value={txFromDate}
                  onChange={(e) => setTxFromDate(e.target.value)}
                  className="h-8 px-2 border border-slate-300 rounded font-mono"
                />
                <span className="text-slate-400">→</span>
                <input
                  type="date"
                  value={txToDate}
                  onChange={(e) => setTxToDate(e.target.value)}
                  className="h-8 px-2 border border-slate-300 rounded font-mono"
                />
                <button
                  type="button"
                  onClick={() => {
                    setTxDeptFilter('All');
                    setTxServiceFilter('All');
                    setTxPayFilter('All');
                    setTxStaffFilter('All');
                    setTxFromDate('');
                    setTxToDate('');
                    setTxSearch('');
                  }}
                  className="inline-flex items-center gap-1 h-8 px-2.5 border border-slate-300 rounded text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset
                </button>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePrintUnifiedTransactions}
                  className="inline-flex items-center gap-1.5 h-8 px-3 border border-slate-300 rounded font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print Register
                </button>
                <button
                  type="button"
                  onClick={handleExportUnifiedTransactionsExcel}
                  className="inline-flex items-center gap-1.5 h-8 px-3 bg-[#0B192C] text-white rounded font-semibold hover:bg-[#132844] cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-[#D6B265]" />
                  Export Excel
                </button>
              </div>
            </div>
          </div>

          {/* All-Department Transactions Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-[#F8F9FA] border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-3 px-3 font-semibold">Ref</th>
                    <th className="py-3 px-3 font-semibold">Dept / Point</th>
                    <th className="py-3 px-3 font-semibold">Date &amp; Time (WAT)</th>
                    <th className="py-3 px-3 font-semibold">Guest / Customer</th>
                    <th className="py-3 px-3 font-semibold">Items / Services</th>
                    <th className="py-3 px-3 font-semibold text-right">Total</th>
                    <th className="py-3 px-3 font-semibold">Payment</th>
                    <th className="py-3 px-3 font-semibold">Fulfilment</th>
                    <th className="py-3 px-3 font-semibold">Staff</th>
                    <th className="py-3 px-3 w-8" aria-label="Details" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredUnifiedTransactions.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-10 text-center text-slate-500">
                        <Filter className="w-5 h-5 mx-auto mb-1 text-slate-400" />
                        No departmental transactions match your filters.
                      </td>
                    </tr>
                  ) : (
                    filteredUnifiedTransactions.map((t) => (
                      <tr
                        key={t.id}
                        onClick={() => {
                          setSelectedUnifiedId(t.id);
                          setCancelReason('');
                        }}
                        className={`hover:bg-slate-50 cursor-pointer transition-colors ${
                          t.isUnserved ? 'bg-amber-50/40' : ''
                        }`}
                      >
                        <td className="py-2.5 px-3 font-mono font-semibold text-[#0B192C] whitespace-nowrap">
                          <span
                            className={
                              t.paymentStatus === 'Voided' || t.paymentStatus === 'Cancelled'
                                ? 'line-through text-rose-700'
                                : ''
                            }
                          >
                            {t.ref}
                          </span>
                        </td>
                        <td className="py-2.5 px-3">
                          <span className="font-semibold text-[#0B192C] block">{t.department}</span>
                          <span className="text-[11px] text-slate-500">{t.salesPoint}</span>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                          {formatLagosDateTime(t.createdAt)}
                        </td>
                        <td className="py-2.5 px-3">
                          <span className="font-medium text-[#0B192C] block">{t.customerLabel}</span>
                          <span className="text-[11px] font-mono text-slate-500">{t.customerSub}</span>
                        </td>
                        <td className="py-2.5 px-3 max-w-[220px]">
                          <span className="text-slate-700 line-clamp-2">{t.itemsSummary}</span>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-[#0B192C] whitespace-nowrap">
                          {formatNgn(t.totalAmountNgn)}
                        </td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`font-semibold block ${
                              t.paymentStatus === 'Paid'
                                ? 'text-emerald-700'
                                : t.paymentStatus === 'Voided' || t.paymentStatus === 'Cancelled'
                                  ? 'text-rose-700'
                                  : 'text-amber-700'
                            }`}
                          >
                            {t.paymentStatus}
                          </span>
                          <span className="text-[10px] text-slate-500">{t.paymentMethod}</span>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className={`font-semibold ${serviceStatusColor(t)}`}>
                            {t.serviceStatus}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-slate-700">{t.staffName}</td>
                        <td className="py-2.5 px-3 text-slate-400">
                          <ChevronRight className="w-4 h-4" />
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Transaction Detail & Audit Drawer */}
          {selectedUnifiedTx && (
            <div className="fixed inset-0 z-50 flex justify-end bg-black/40">
              <div className="w-full max-w-xl bg-white h-full overflow-y-auto shadow-2xl flex flex-col">
                <div className="px-6 py-4 bg-[#0B192C] text-white flex items-center justify-between sticky top-0 z-10">
                  <div>
                    <p className="text-[11px] font-mono text-[#D6B265]">
                      {selectedUnifiedTx.department.toUpperCase()} · {selectedUnifiedTx.ref}
                    </p>
                    <h3 className="text-lg font-semibold">{selectedUnifiedTx.customerLabel}</h3>
                    <p className="text-xs text-slate-300">
                      {selectedUnifiedTx.salesPoint} · {selectedUnifiedTx.customerSub}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedUnifiedId(null)}
                    className="p-2 text-slate-300 hover:text-white cursor-pointer"
                    aria-label="Close transaction detail"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <div className="p-6 space-y-5 text-xs flex-1">
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-[#F8F9FA] border border-slate-200 rounded p-3.5">
                    <div>
                      <span className="text-[11px] text-slate-500 block">Timestamp (WAT)</span>
                      <span className="font-mono font-semibold text-[#0B192C]">
                        {formatLagosDateTime(selectedUnifiedTx.createdAt)}
                      </span>
                    </div>
                    <div>
                      <span className="text-[11px] text-slate-500 block">Initiating Staff</span>
                      <span className="font-semibold text-[#0B192C]">
                        {selectedUnifiedTx.staffName}
                      </span>
                    </div>
                    <div>
                      <span className="text-[11px] text-slate-500 block">Total Amount</span>
                      <span className="font-mono font-bold text-sm text-[#0B192C]">
                        {formatNgn(selectedUnifiedTx.totalAmountNgn)}
                      </span>
                    </div>
                    <div>
                      <span className="text-[11px] text-slate-500 block">Payment Status</span>
                      <span className="font-semibold text-[#0B192C]">
                        {selectedUnifiedTx.paymentStatus} ({selectedUnifiedTx.paymentMethod})
                      </span>
                    </div>
                    <div>
                      <span className="text-[11px] text-slate-500 block">Fulfilment Status</span>
                      <span className={`font-bold ${serviceStatusColor(selectedUnifiedTx)}`}>
                        {selectedUnifiedTx.serviceStatus}
                      </span>
                    </div>
                    {selectedUnifiedTx.notes && (
                      <div className="col-span-2 sm:col-span-3">
                        <span className="text-[11px] text-slate-500 block">Reference / Audit Note</span>
                        <span className="font-mono text-slate-700">{selectedUnifiedTx.notes}</span>
                      </div>
                    )}
                  </div>

                  {/* Itemized Line Breakdown */}
                  <div>
                    <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-2">
                      Itemized Breakdown
                    </h4>
                    <div className="border border-slate-200 rounded overflow-hidden">
                      <table className="w-full text-xs">
                        <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                          <tr>
                            <th className="py-2 px-3 text-left">Item / Service</th>
                            <th className="py-2 px-3 text-right">Qty</th>
                            <th className="py-2 px-3 text-right">Unit Price</th>
                            <th className="py-2 px-3 text-right">Line Total</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {selectedUnifiedTx.lineItems.map((ln, idx) => (
                            <tr key={idx}>
                              <td className="py-2 px-3 font-medium text-[#0B192C]">{ln.name}</td>
                              <td className="py-2 px-3 text-right font-mono">{ln.qty}</td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums">
                                {formatNgn(ln.unitPriceNgn)}
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold">
                                {formatNgn(ln.lineTotalNgn)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Status Lifecycle Audit History */}
                  {selectedUnifiedTx.statusHistory && selectedUnifiedTx.statusHistory.length > 0 && (
                    <div>
                      <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-2">
                        Status Lifecycle &amp; Audit Trail
                      </h4>
                      <div className="border border-slate-200 rounded divide-y divide-slate-100">
                        {selectedUnifiedTx.statusHistory.map((h, idx) => (
                          <div key={`${selectedUnifiedTx.id}_sh_${idx}`} className="px-3 py-2 flex flex-wrap justify-between gap-2">
                            <div>
                              <span className="font-semibold text-[#0B192C]">
                                {h.status}
                              </span>
                              <span className="text-slate-600 block">
                                {h.actorName} ({h.actorRole}){h.note ? ` — ${h.note}` : ''}
                              </span>
                            </div>
                            <span className="font-mono text-[11px] text-slate-500">
                              {formatLagosDateTime(h.changedAt)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Admin Order Status & Cancellation Controls (POS / Laundry) */}
                  {canManageOrderLifecycle &&
                    (selectedUnifiedTx.sourceKind === 'POS' || selectedUnifiedTx.sourceKind === 'Laundry') &&
                    selectedUnifiedTx.serviceStatus !== 'Voided' &&
                    selectedUnifiedTx.serviceStatus !== 'Cancelled' && (
                      <div className="border border-slate-200 rounded-lg p-4 bg-slate-50 space-y-3">
                        <h4 className="text-[11px] font-bold uppercase tracking-wider text-[#0B192C]">
                          Administrator Fulfilment &amp; Cancellation Control
                        </h4>
                        <div className="flex flex-wrap gap-2">
                          {selectedUnifiedTx.sourceKind === 'POS' &&
                            ['Preparing', 'Served', 'Settled'].map((st) => (
                              <button
                                key={st}
                                type="button"
                                disabled={txActionBusy || selectedUnifiedTx.serviceStatus === st}
                                onClick={() => handleUpdateOrderLifecycle(selectedUnifiedTx, st)}
                                className="px-3 py-1.5 bg-[#0B192C] text-white rounded font-semibold disabled:opacity-40 cursor-pointer"
                              >
                                Mark {st}
                              </button>
                            ))}
                          {selectedUnifiedTx.sourceKind === 'Laundry' &&
                            ['Washing', 'Ironing', 'Ready', 'Delivered'].map((st) => (
                              <button
                                key={st}
                                type="button"
                                disabled={txActionBusy || selectedUnifiedTx.serviceStatus === st}
                                onClick={() => handleUpdateOrderLifecycle(selectedUnifiedTx, st)}
                                className="px-3 py-1.5 bg-[#0B192C] text-white rounded font-semibold disabled:opacity-40 cursor-pointer"
                              >
                                Mark {st}
                              </button>
                            ))}
                        </div>
                        <div className="pt-2 border-t border-slate-200 flex flex-wrap gap-2">
                          <input
                            type="text"
                            value={cancelReason}
                            onChange={(e) => setCancelReason(e.target.value)}
                            placeholder="Mandatory cancellation audit reason..."
                            className="flex-1 min-w-[200px] h-8 px-2.5 border border-rose-300 rounded bg-white"
                          />
                          <button
                            type="button"
                            disabled={txActionBusy}
                            onClick={() =>
                              handleUpdateOrderLifecycle(selectedUnifiedTx, 'Cancelled', cancelReason)
                            }
                            className="h-8 px-3 bg-rose-700 hover:bg-rose-800 text-white font-semibold rounded cursor-pointer"
                          >
                            Cancel Order
                          </button>
                        </div>
                      </div>
                    )}
                </div>
              </div>
            </div>
          )}
        </div>
      ) : (
        <>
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

          {/* Departmental 24-Hour Shift Summary Matrix */}
          {user && (
            <DepartmentShiftSummaryMatrix
              state={state}
              user={user}
              compact
              onOpenFullReport={() => onNavigateTab('dept_shift_summaries')}
            />
          )}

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
        </>
      )}
    </div>
  );
};
