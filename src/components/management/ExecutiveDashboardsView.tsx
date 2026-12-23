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
  Image as ImageIcon,
  KeyRound,
  Lock,
  Printer,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import { api } from '../../lib/api';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import { formatLagosDateTime, formatNgn, getLagosShiftDate, getLagosShiftDateFromIso } from '../../lib/format';
import type {
  DepartmentName,
  MaintenancePurchaseRequest,
  ManagementStateSnapshot,
  StaffUser,
} from '../../types/hotel';
import { RfidAuditLogPanel } from './RfidAuditLogPanel';
import { DepartmentAttachmentsView } from './DepartmentAttachmentsView';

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
  const todayShift = getLagosShiftDate();
  const [execTab, setExecTab] = useState<
    'overview' | 'shift_report' | 'inventory_report' | 'rfid_daily' | 'attachments'
  >('overview');
  const [selectedRfidDay, setSelectedRfidDay] = useState<string>('');
  const [selectedBranchId, setSelectedBranchId] = useState<string>('ALL');
  const [timeframe, setTimeframe] = useState<'Daily' | 'Weekly' | 'Monthly'>('Weekly');
  const [expandedDept, setExpandedDept] = useState<string | null>(null);
  const [expandedReviewId, setExpandedReviewId] = useState<string | null>(null);

  // Shift Summary Report filters
  const [shiftReportDate, setShiftReportDate] = useState<string>('');
  const [shiftReportDept, setShiftReportDept] = useState<string>('All');
  const [shiftReportStatus, setShiftReportStatus] = useState<string>('All');
  const [expandedExecShiftId, setExpandedExecShiftId] = useState<string | null>(null);

  // Inventory Summary Report filters
  const [invReportDept, setInvReportDept] = useState<string>('All');
  const [invReportHealth, setInvReportHealth] = useState<'All' | 'Low' | 'Healthy'>('All');
  const [invReportSearch, setInvReportSearch] = useState<string>('');

  const [reportScope, setReportScope] = useState(
    mode === 'md'
      ? 'Consolidated Financial, Corporate Receivables & Audit Report'
      : 'Hotel Operational Performance & Service Delivery Report'
  );
  const [decision, setDecision] = useState<'Acknowledged' | 'Flagged for Action' | 'Approved'>('Acknowledged');
  const [comment, setComment] = useState('');
  const [mprComments, setMprComments] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Exclude deactivated branches everywhere on MD & GM dashboards
  const branches = useMemo(
    () => (state.branches || []).filter((b) => b.active !== false),
    [state.branches]
  );
  const activeBranchIds = useMemo(
    () => new Set(branches.map((b) => b.id)),
    [branches]
  );
  const effectiveBranchId =
    selectedBranchId === 'ALL' || activeBranchIds.has(selectedBranchId) ? selectedBranchId : 'ALL';

  const inScope = <T extends { branchId?: string }>(arr: T[]) =>
    effectiveBranchId === 'ALL'
      ? arr.filter((x) => activeBranchIds.has(x.branchId || 'br_vi'))
      : arr.filter((x) => (x.branchId || 'br_vi') === effectiveBranchId);

  const scopedRooms = inScope(state.rooms);
  const scopedFolios = inScope(state.folios);
  const scopedLedger = inScope(state.ledgerTransactions);
  const scopedExpenses = inScope(state.expenses);
  const scopedInventory = inScope(state.inventoryItems);
  const scopedMovements = inScope(state.inventoryMovements || []);
  const scopedPurchaseRequests = inScope(state.purchaseRequests || []);
  const scopedDamagedStock = inScope(state.damagedStockReports || []);
  const scopedFindings = inScope(state.auditFindings);
  const scopedShifts = inScope(state.shiftReports);
  const scopedOrders = inScope(state.posOrders);
  const scopedLaundry = inScope(state.laundryOrders);
  const scopedCorporate = inScope(state.corporateAccounts || []);
  const scopedEvents = inScope(state.eventBookings || []);
  const scopedStaff = inScope(state.staffUsers);
  const scopedReservations = inScope(state.reservations || []);
  const scopedRoomChanges = inScope(state.roomChanges || []);
  const scopedApprovals = inScope(state.approvals || []);
  const scopedGrns = inScope(state.goodsReceivedNotes || []);
  const scopedUtilities = inScope(state.utilityLogs || []);
  const scopedRepairs = inScope(state.maintenanceRepairs || []);
  const scopedMprs = inScope(state.maintenancePurchaseRequests || []);
  const scopedRfidCards = inScope(state.rfidCards || []);
  const scopedRfidLogs = inScope(state.rfidAccessLogs || []);
  const scopedDeptAttachments = inScope(state.departmentAttachments || []);

  const totalAttachmentCount = useMemo(() => {
    const repPhotos = scopedRepairs.reduce((s, r) => s + (r.attachments?.length || 0), 0);
    const utlPhotos = scopedUtilities.reduce((s, u) => s + (u.attachments?.length || 0), 0);
    const dmgPhotos = scopedDamagedStock.filter((d) => Boolean(d.evidenceDataUrl)).length;
    return repPhotos + utlPhotos + dmgPhotos + scopedDeptAttachments.length;
  }, [scopedRepairs, scopedUtilities, scopedDamagedStock, scopedDeptAttachments]);

  const rfidDailySummaries = useMemo(() => {
    const byDay = new Map<
      string,
      {
        day: string;
        total: number;
        issued: number;
        granted: number;
        denied: number;
        revokedOrLost: number;
        autoExpired: number;
        uniqueRooms: Set<string>;
      }
    >();

    for (const log of scopedRfidLogs) {
      const day = getLagosShiftDateFromIso(log.scannedAt);
      const existing = byDay.get(day) || {
        day,
        total: 0,
        issued: 0,
        granted: 0,
        denied: 0,
        revokedOrLost: 0,
        autoExpired: 0,
        uniqueRooms: new Set<string>(),
      };
      existing.total += 1;
      const ev = log.eventType || 'Door Scan';
      if (ev === 'Keycard Issued') existing.issued += 1;
      else if (ev === 'Keycard Revoked' || ev === 'Marked Lost') existing.revokedOrLost += 1;
      else if (ev === 'Auto-Expired') existing.autoExpired += 1;
      if (ev === 'Door Scan') {
        if (log.result === 'Granted') existing.granted += 1;
        else existing.denied += 1;
      }
      if (log.roomNumber) existing.uniqueRooms.add(log.roomNumber);
      byDay.set(day, existing);
    }

    return Array.from(byDay.values()).sort((a, b) => b.day.localeCompare(a.day));
  }, [scopedRfidLogs]);

  const activeRfidCardsCount = useMemo(
    () => scopedRfidCards.filter((c) => c.status === 'Active').length,
    [scopedRfidCards]
  );

  const selectedDayLogs = useMemo(() => {
    if (!selectedRfidDay) return [];
    return scopedRfidLogs
      .filter((log) => getLagosShiftDateFromIso(log.scannedAt) === selectedRfidDay)
      .sort((a, b) => new Date(b.scannedAt).getTime() - new Date(a.scannedAt).getTime());
  }, [scopedRfidLogs, selectedRfidDay]);

  const scopedReviews = useMemo(() => {
    const all = state.executiveReviews || [];
    if (effectiveBranchId === 'ALL') {
      return all.filter((r) => r.branchId === 'ALL' || activeBranchIds.has(r.branchId));
    }
    return all.filter((r) => r.branchId === effectiveBranchId || r.branchId === 'ALL');
  }, [state.executiveReviews, effectiveBranchId, activeBranchIds]);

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

  // Departmental breakdown across ALL hotel departments (Financial + Live Operational Summary)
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
      'Maintenance',
      'Finance',
      'Other Services',
    ];
    return depts
      .map((dept) => {
        const revTxs = scopedLedger.filter(
          (t) => t.department === dept && t.txType === 'Revenue' && !t.voided
        );
        const deptExpenses = scopedExpenses.filter((e) => e.department === dept);
        const revenueNgn = revTxs.reduce((s, t) => s + t.amountNgn, 0);
        const expenseNgn = deptExpenses.reduce((s, e) => s + e.amountNgn, 0);
        const shiftCount = scopedShifts.filter((sh) => sh.department === dept).length;
        const staffCount = scopedStaff.filter((st) => st.department === dept && st.active).length;

        let opSummary = `${shiftCount} shifts logged · ${revTxs.length} revenue postings`;
        const opHighlights: string[] = [];

        if (dept === 'Accommodation') {
          const occ = scopedRooms.filter((r) => r.status === 'Occupied').length;
          const avail = scopedRooms.filter(
            (r) => r.status === 'Available' || r.status === 'Inspected'
          ).length;
          const ooo = scopedRooms.filter(
            (r) => r.status === 'Under Maintenance' || r.status === 'Out of Service'
          ).length;
          opSummary = `${occ}/${scopedRooms.length} occupied (${metrics.occRate}%) · ${avail} ready · ${ooo} maintenance`;
          opHighlights.push(
            `Room Status: ${occ} Occupied, ${avail} Available/Inspected, ${ooo} Out of Order`
          );
        } else if (dept === 'Front Desk') {
          const activeCheckIns = scopedReservations.filter((r) => r.status === 'Checked In').length;
          const openFolios = scopedFolios.filter((f) => f.status === 'Open').length;
          opSummary = `${activeCheckIns} checked-in · ${openFolios} open folios · ${scopedRoomChanges.length} room transfers`;
          opHighlights.push(
            `Reservations: ${scopedReservations.length} total (${activeCheckIns} in-house) · Open Folios: ${openFolios}`
          );
        } else if (dept === 'Restaurant' || dept === 'Bar') {
          const deptOrders = scopedOrders.filter((o) => o.department === dept);
          const openTickets = deptOrders.filter(
            (o) => o.status !== 'Settled' && o.status !== 'Cancelled'
          ).length;
          opSummary = `${deptOrders.length} POS orders · ${openTickets} open tickets`;
          opHighlights.push(
            `${dept} POS Volume: ${deptOrders.length} orders · ${deptOrders.filter((o) => o.status === 'Settled').length} settled`
          );
        } else if (dept === 'Laundry') {
          const activeJobs = scopedLaundry.filter(
            (l) => l.status !== 'Delivered' && l.status !== 'Cancelled'
          ).length;
          opSummary = `${scopedLaundry.length} laundry tickets · ${activeJobs} active`;
          opHighlights.push(
            `Laundry Pipeline: ${activeJobs} garments in-process · ${scopedLaundry.filter((l) => l.status === 'Delivered').length} delivered`
          );
        } else if (dept === 'Events/Hall') {
          const outstanding = scopedEvents.reduce((s, e) => s + e.outstandingBalanceNgn, 0);
          opSummary = `${scopedEvents.length} bookings · ${formatNgn(outstanding)} outstanding`;
          opHighlights.push(
            `Events & Banquets: ${scopedEvents.length} bookings · Outstanding balance ${formatNgn(outstanding)}`
          );
        } else if (dept === 'Housekeeping') {
          const inspected = scopedRooms.filter((r) => r.status === 'Inspected').length;
          const cleaning = scopedRooms.filter((r) => r.status === 'Cleaning in Progress').length;
          const dirty = scopedRooms.filter((r) => r.status === 'Awaiting Cleaning').length;
          opSummary = `${inspected} inspected · ${cleaning} cleaning · ${dirty} awaiting housekeeping`;
          opHighlights.push(
            `Housekeeping Queue: ${inspected} Inspected, ${cleaning} Cleaning in Progress, ${dirty} Awaiting Cleaning`
          );
        } else if (dept === 'Inventory') {
          const pendingPr = scopedPurchaseRequests.filter(
            (p) => p.status === 'Pending' || p.status === 'Partially Approved'
          ).length;
          opSummary = `${scopedInventory.length} SKUs · ${metrics.lowStockCount} low stock · ${pendingPr} PRs · ${scopedGrns.length} GRNs`;
          opHighlights.push(
            `Stock Valuation: ${formatNgn(metrics.storeValuation)} · ${scopedMovements.length} logged movements · ${pendingPr} purchase requests open`
          );
        } else if (dept === 'Maintenance') {
          const elecKwh = scopedUtilities
            .filter((u) => u.category === 'Electricity')
            .reduce((s, u) => s + u.quantityDelta, 0);
          const gasRec = scopedUtilities
            .filter((u) => u.category === 'Cooking Gas' && u.entryType === 'Receipt')
            .reduce((s, u) => s + u.quantityDelta, 0);
          const gasUsed = scopedUtilities
            .filter((u) => u.category === 'Cooking Gas' && u.entryType !== 'Receipt')
            .reduce((s, u) => s + u.quantityDelta, 0);
          const fuelRec = scopedUtilities
            .filter((u) => u.category === 'Generator Fuel' && u.entryType === 'Receipt')
            .reduce((s, u) => s + u.quantityDelta, 0);
          const fuelUsed = scopedUtilities
            .filter((u) => u.category === 'Generator Fuel' && u.entryType !== 'Receipt')
            .reduce((s, u) => s + u.quantityDelta, 0);
          const activeRepairs = scopedRepairs.filter(
            (r) => r.status !== 'Completed' && r.status !== 'Verified by Audit'
          ).length;
          const pendingMprs = scopedMprs.filter(
            (m) => m.status !== 'Approved' && m.status !== 'Rejected'
          ).length;
          opSummary = `${elecKwh.toLocaleString()} kWh · Gas ${gasUsed}/${gasRec} kg · Fuel ${fuelUsed}/${fuelRec} L · ${activeRepairs} open repairs · ${pendingMprs} MPRs`;
          opHighlights.push(
            `Utilities Logged: ${elecKwh.toLocaleString()} kWh electricity · Cooking Gas received ${gasRec} kg / consumed ${gasUsed} kg · Gen Fuel received ${fuelRec} L / consumed ${fuelUsed} L`,
            `Repairs & Procurement: ${scopedRepairs.length} total repair jobs (${activeRepairs} active) · ${scopedMprs.length} purchase requests (${pendingMprs} pending approval)`
          );
        } else if (dept === 'Finance') {
          const pendingApr = scopedApprovals.filter((a) => a.status === 'Pending').length;
          opSummary = `${scopedCorporate.length} corporate accounts · ${scopedExpenses.length} expenses · ${pendingApr} pending approvals`;
          opHighlights.push(
            `Receivables: ${formatNgn(metrics.outstandingGuestBalances)} open folios (${formatNgn(metrics.corporateBalances)} corporate) · ${pendingApr} approval items`
          );
        }

        return {
          department: dept,
          revenueNgn,
          expenseNgn,
          netNgn: revenueNgn - expenseNgn,
          txCount: revTxs.length,
          shiftCount,
          staffCount,
          opSummary,
          opHighlights,
          recentTxs: revTxs.slice(0, 5),
          recentExpenses: deptExpenses.slice(0, 4),
        };
      })
      .filter(
        (d) =>
          d.department !== 'Other Services' ||
          d.revenueNgn > 0 ||
          d.expenseNgn > 0 ||
          d.staffCount > 0
      );
  }, [
    scopedLedger,
    scopedExpenses,
    scopedShifts,
    scopedStaff,
    scopedRooms,
    scopedReservations,
    scopedFolios,
    scopedRoomChanges,
    scopedOrders,
    scopedLaundry,
    scopedEvents,
    scopedInventory,
    scopedPurchaseRequests,
    scopedGrns,
    scopedMovements,
    scopedUtilities,
    scopedRepairs,
    scopedMprs,
    scopedApprovals,
    scopedCorporate,
    metrics.occRate,
    metrics.lowStockCount,
    metrics.storeValuation,
    metrics.outstandingGuestBalances,
    metrics.corporateBalances,
  ]);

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

  // Shift Summary Report analytics (scoped to active branches)
  const shiftSummaryReport = useMemo(() => {
    const filtered = scopedShifts.filter((sh) => {
      if (shiftReportDate && sh.shiftDate !== shiftReportDate) return false;
      if (shiftReportDept !== 'All' && sh.department !== shiftReportDept) return false;
      if (shiftReportStatus !== 'All' && sh.status !== shiftReportStatus) return false;
      return true;
    });

    const deptOrder: DepartmentName[] = [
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
    const byDepartment = deptOrder
      .map((dept) => {
        const list = filtered.filter((s) => s.department === dept);
        const revTxs = scopedLedger.filter((t) => {
          if (t.txType !== 'Revenue' || t.voided || t.department !== dept) return false;
          if (shiftReportDate && getLagosShiftDateFromIso(t.createdAt, t.dateLagos) !== shiftReportDate) {
            return false;
          }
          return true;
        });
        const expectedCash = list.reduce((s, sh) => s + sh.expectedCashNgn, 0);
        const expectedPos = list.reduce((s, sh) => s + sh.expectedPosNgn, 0);
        const expectedTrf = list.reduce((s, sh) => s + sh.expectedTransferNgn, 0);
        const declaredTotal = list.reduce(
          (s, sh) => s + sh.declaredCashNgn + sh.declaredPosNgn + sh.declaredTransferNgn,
          0
        );
        const varianceNgn = list.reduce((s, sh) => s + sh.varianceNgn, 0);
        const corpCompNgn = revTxs
          .filter((t) => t.paymentMethod === 'Corporate Account' || t.paymentMethod === 'Complimentary')
          .reduce((s, t) => s + t.amountNgn, 0);
        return {
          department: dept,
          shiftsCount: list.length,
          expectedCash,
          expectedPos,
          expectedTrf,
          expectedDrawerTotal: expectedCash + expectedPos + expectedTrf,
          declaredTotal,
          varianceNgn,
          corpCompNgn,
          reconciledCount: list.filter((s) => s.status === 'Reconciled' || s.status === 'Reviewed').length,
        };
      })
      .filter((d) => d.shiftsCount > 0 || d.corpCompNgn > 0);

    const expectedDrawerTotal = filtered.reduce(
      (s, sh) => s + sh.expectedCashNgn + sh.expectedPosNgn + sh.expectedTransferNgn,
      0
    );
    const declaredDrawerTotal = filtered.reduce(
      (s, sh) => s + sh.declaredCashNgn + sh.declaredPosNgn + sh.declaredTransferNgn,
      0
    );
    const netVarianceNgn = filtered.reduce((s, sh) => s + sh.varianceNgn, 0);
    const corporateAndCompTotal = scopedLedger
      .filter((t) => {
        if (t.txType !== 'Revenue' || t.voided) return false;
        if (t.paymentMethod !== 'Corporate Account' && t.paymentMethod !== 'Complimentary') return false;
        if (shiftReportDate && getLagosShiftDateFromIso(t.createdAt, t.dateLagos) !== shiftReportDate) return false;
        if (shiftReportDept !== 'All' && t.department !== shiftReportDept) return false;
        return true;
      })
      .reduce((s, t) => s + t.amountNgn, 0);

    return {
      shifts: filtered,
      byDepartment,
      expectedDrawerTotal,
      declaredDrawerTotal,
      netVarianceNgn,
      corporateAndCompTotal,
      reconciledCount: filtered.filter((s) => s.status === 'Reconciled' || s.status === 'Reviewed').length,
      pendingCount: filtered.filter((s) => s.status === 'Submitted' || s.status === 'Open').length,
    };
  }, [scopedShifts, scopedLedger, shiftReportDate, shiftReportDept, shiftReportStatus]);

  // Inventory Summary Report analytics (scoped to active branches)
  const inventorySummaryReport = useMemo(() => {
    const q = invReportSearch.trim().toLowerCase();
    const enriched = scopedInventory.map((item) => {
      const storeQty = item.storeStock ?? item.currentStock ?? 0;
      const floorQty = item.departmentStock ?? 0;
      const storeValNgn = storeQty * item.unitCostNgn;
      const floorValNgn = floorQty * item.unitCostNgn;
      const isStoreLow = storeQty <= item.reorderLevel;
      const isFloorLow = floorQty <= (item.departmentReorderLevel ?? 5);
      const isLow = isStoreLow || isFloorLow;
      return {
        ...item,
        storeQty,
        floorQty,
        totalQty: storeQty + floorQty,
        storeValNgn,
        floorValNgn,
        totalValNgn: storeValNgn + floorValNgn,
        isStoreLow,
        isFloorLow,
        isLow,
        branchCode: branches.find((b) => b.id === (item.branchId || 'br_vi'))?.code || 'VI',
      };
    });

    const filteredItems = enriched.filter((it) => {
      if (invReportDept !== 'All' && it.department !== invReportDept) return false;
      if (invReportHealth === 'Low' && !it.isLow) return false;
      if (invReportHealth === 'Healthy' && it.isLow) return false;
      if (q && !`${it.sku} ${it.name} ${it.department} ${it.category}`.toLowerCase().includes(q)) return false;
      return true;
    });

    const deptSet = Array.from(new Set(enriched.map((i) => i.department))).sort();
    const byDepartment = deptSet.map((dept) => {
      const dItems = enriched.filter((i) => i.department === dept);
      const dMoves = scopedMovements.filter((m) => m.department === dept);
      return {
        department: dept,
        skuCount: dItems.length,
        storeUnits: dItems.reduce((s, i) => s + i.storeQty, 0),
        floorUnits: dItems.reduce((s, i) => s + i.floorQty, 0),
        storeValNgn: dItems.reduce((s, i) => s + i.storeValNgn, 0),
        floorValNgn: dItems.reduce((s, i) => s + i.floorValNgn, 0),
        totalValNgn: dItems.reduce((s, i) => s + i.totalValNgn, 0),
        lowCount: dItems.filter((i) => i.isLow).length,
        restockedUnits: dMoves.filter((m) => m.movementType === 'Restock').reduce((s, m) => s + Math.abs(m.quantityDelta), 0),
        consumedUnits: dMoves.filter((m) => m.movementType === 'Deduction').reduce((s, m) => s + Math.abs(m.quantityDelta), 0),
      };
    });

    const totalStoreVal = filteredItems.reduce((s, i) => s + i.storeValNgn, 0);
    const totalFloorVal = filteredItems.reduce((s, i) => s + i.floorValNgn, 0);
    const lowStockCount = filteredItems.filter((i) => i.isLow).length;
    const pendingPrVal = scopedPurchaseRequests
      .filter((pr) => pr.status === 'Pending' || pr.status === 'Partially Approved')
      .reduce((s, pr) => s + pr.estimatedTotalNgn, 0);

    const recentMovements = scopedMovements
      .filter((mv) => invReportDept === 'All' || mv.department === invReportDept)
      .slice(0, 25);

    return {
      items: filteredItems,
      byDepartment,
      totalStoreVal,
      totalFloorVal,
      combinedVal: totalStoreVal + totalFloorVal,
      lowStockCount,
      pendingPrVal,
      recentMovements,
      deptOptions: deptSet,
    };
  }, [scopedInventory, scopedMovements, scopedPurchaseRequests, branches, invReportDept, invReportHealth, invReportSearch]);

  const isMdReadOnly = mode === 'md';
  const canReview =
    !isMdReadOnly && (user.role === 'Super Administrator' || user.canReviewReports !== false);

  const gmPendingMprs = useMemo(
    () =>
      scopedMprs.filter(
        (m) =>
          m.status !== 'Rejected' &&
          m.status !== 'Approved' &&
          m.currentStage === 'General Manager'
      ),
    [scopedMprs]
  );

  const handleReviewMpr = async (
    mpr: MaintenancePurchaseRequest,
    decisionChoice: 'Approve' | 'Reject'
  ) => {
    const note = (mprComments[mpr.id] || '').trim();
    if (decisionChoice === 'Reject' && !note) {
      setFeedback({
        type: 'err',
        text: 'Please provide a comment before rejecting a Maintenance Purchase Request.',
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await api.reviewMaintenancePurchaseRequest(mpr.id, {
        decision: decisionChoice,
        comment: note || (decisionChoice === 'Approve' ? 'Approved by General Manager' : ''),
      });
      setMprComments((prev) => ({ ...prev, [mpr.id]: '' }));
      await onRefresh();
      setFeedback({
        type: 'ok',
        text:
          decisionChoice === 'Approve'
            ? `${mpr.mprRef} approved and forwarded to Accountant (Admin-Finance) for disbursement.`
            : `${mpr.mprRef} rejected with audit note.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to review maintenance purchase request.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isMdReadOnly) return;
    if (!comment.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      await api.submitExecutiveReview({
        branchId: effectiveBranchId,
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
      `gladmann_${mode}_executive_statement_${effectiveBranchId}`,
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
      effectiveBranchId === 'ALL'
        ? 'Consolidated Group (All Assigned Active Branches)'
        : branches.find((b) => b.id === effectiveBranchId)?.name || effectiveBranchId;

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
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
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
              {branches.length} active assigned branch(es) · Permission mode:{' '}
              <span className="font-semibold text-[#0B192C]">
                {isMdReadOnly
                  ? 'Consolidated View-Only Access (All Departments)'
                  : canReview
                    ? 'View + Report Review & Comment'
                    : 'Read-Only Executive Access'}
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="flex items-center gap-1.5 border border-slate-300 rounded px-2.5 h-9 bg-[#F8F9FA]">
              <Building2 className="w-3.5 h-3.5 text-slate-500" />
              <select
                value={effectiveBranchId}
                onChange={(e) => setSelectedBranchId(e.target.value)}
                className="bg-transparent text-xs font-medium text-[#0B192C] focus:outline-none"
              >
                <option value="ALL">Consolidated Group ({branches.length} Active Branches)</option>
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
              className="inline-flex items-center gap-1.5 px-3 h-9 border border-slate-300 rounded font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Brief
            </button>
            <button
              type="button"
              onClick={handleExportStatement}
              className="inline-flex items-center gap-1.5 px-3 h-9 bg-[#0B192C] text-white rounded font-semibold hover:bg-[#132844] cursor-pointer whitespace-nowrap"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-[#D6B265]" />
              Download Statement
            </button>
          </div>
        </div>

        {/* Executive Section Navigation */}
        <div className="flex flex-wrap items-center gap-6 border-t border-slate-100 pt-3 text-xs">
          <button
            type="button"
            onClick={() => setExecTab('overview')}
            className={`pb-1.5 border-b-2 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              execTab === 'overview'
                ? 'border-[#0B192C] text-[#0B192C]'
                : 'border-transparent text-slate-500 hover:text-[#0B192C]'
            }`}
          >
            Executive Overview
          </button>
          <button
            type="button"
            onClick={() => setExecTab('shift_report')}
            className={`pb-1.5 border-b-2 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              execTab === 'shift_report'
                ? 'border-[#0B192C] text-[#0B192C]'
                : 'border-transparent text-slate-500 hover:text-[#0B192C]'
            }`}
          >
            Shift Summary Report ({scopedShifts.length})
          </button>
          <button
            type="button"
            onClick={() => setExecTab('inventory_report')}
            className={`pb-1.5 border-b-2 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              execTab === 'inventory_report'
                ? 'border-[#0B192C] text-[#0B192C]'
                : 'border-transparent text-slate-500 hover:text-[#0B192C]'
            }`}
          >
            Inventory Summary Report ({scopedInventory.length})
          </button>
          <button
            type="button"
            onClick={() => setExecTab('rfid_daily')}
            className={`pb-1.5 border-b-2 font-semibold transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 ${
              execTab === 'rfid_daily'
                ? 'border-[#0B192C] text-[#0B192C]'
                : 'border-transparent text-slate-500 hover:text-[#0B192C]'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5 text-[#A8802B]" />
            RFID Daily Log ({scopedRfidLogs.length})
          </button>
          <button
            type="button"
            onClick={() => setExecTab('attachments')}
            className={`pb-1.5 border-b-2 font-semibold transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 ${
              execTab === 'attachments'
                ? 'border-[#0B192C] text-[#0B192C]'
                : 'border-transparent text-slate-500 hover:text-[#0B192C]'
            }`}
          >
            <ImageIcon className="w-3.5 h-3.5 text-[#A8802B]" />
            Image Attachments ({totalAttachmentCount})
          </button>
        </div>
      </div>

      {execTab === 'rfid_daily' && (
        <div className="space-y-6">
          {/* Executive RFID Daily Summary Header */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-[#A8802B]" />
                  <h3 className="text-sm font-semibold text-[#0B192C]">
                    RFID Keycard Daily Log Tracking ({mode === 'md' ? 'MD View-Only Oversight' : 'GM Oversight'})
                  </h3>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Daily grouped keycard activity (WAT 07:30 AM – 07:30 AM operational day) across active branches, plus live filterable access log stream below.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() =>
                    printDocument({
                      format: 'invoice',
                      title: `${mode === 'md' ? 'Managing Director' : 'General Manager'} RFID Keycard Daily Summary`,
                      docRef: `RFID-DAILY-${todayShift}`,
                      subtitle: `Active Branch Scope: ${effectiveBranchId === 'ALL' ? 'Consolidated Active Branches' : effectiveBranchId}`,
                      issuedBy: `${user.name} (${user.role})`,
                      meta: [
                        { label: 'Total Events', value: String(scopedRfidLogs.length) },
                        { label: 'Active Cards', value: String(activeRfidCardsCount) },
                        { label: 'Days Tracked', value: String(rfidDailySummaries.length) },
                      ],
                      columns: [
                        { header: 'Day (WAT)' },
                        { header: 'Total Events', align: 'right' },
                        { header: 'Issued', align: 'right' },
                        { header: 'Door Granted', align: 'right' },
                        { header: 'Door Denied', align: 'right' },
                        { header: 'Revoked/Lost', align: 'right' },
                        { header: 'Auto-Expired', align: 'right' },
                        { header: 'Rooms', align: 'right' },
                      ],
                      rows: rfidDailySummaries.map((d) => [
                        d.day,
                        d.total,
                        d.issued,
                        d.granted,
                        d.denied,
                        d.revokedOrLost,
                        d.autoExpired,
                        d.uniqueRooms.size,
                      ]),
                    })
                  }
                  className="h-9 px-3 border border-slate-300 bg-white hover:bg-slate-50 rounded font-semibold text-[#0B192C] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print Daily Summary
                </button>
                <button
                  type="button"
                  onClick={() =>
                    exportToExcel(
                      `gladmann-rfid-daily-summary-${todayShift}`,
                      'RFID Daily Log',
                      [
                        { header: 'Operational Day (WAT)', value: (d) => d.day },
                        { header: 'Total Events', value: (d) => d.total },
                        { header: 'Keycards Issued', value: (d) => d.issued },
                        { header: 'Door Scans Granted', value: (d) => d.granted },
                        { header: 'Door Scans Denied', value: (d) => d.denied },
                        { header: 'Revoked / Lost', value: (d) => d.revokedOrLost },
                        { header: 'Auto-Expired', value: (d) => d.autoExpired },
                        { header: 'Unique Rooms Accessed', value: (d) => d.uniqueRooms.size },
                      ],
                      rfidDailySummaries
                    )
                  }
                  className="h-9 px-3 bg-[#0B192C] hover:bg-[#132844] text-white rounded font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-[#D6B265]" />
                  Export Excel
                </button>
              </div>
            </div>

            {/* KPI Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 text-xs">
              <div className="border border-slate-200 rounded p-3 bg-[#F8F9FA]">
                <p className="text-[11px] text-slate-500">Total Logged Events</p>
                <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-0.5">
                  {scopedRfidLogs.length}
                </p>
              </div>
              <div className="border border-slate-200 rounded p-3 bg-[#F8F9FA]">
                <p className="text-[11px] text-slate-500">Active Keycards Now</p>
                <p className="text-lg font-bold font-mono tabular-nums text-emerald-700 mt-0.5">
                  {activeRfidCardsCount}
                </p>
              </div>
              <div className="border border-slate-200 rounded p-3 bg-[#F8F9FA]">
                <p className="text-[11px] text-slate-500">Granted Door Scans</p>
                <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-0.5">
                  {scopedRfidLogs.filter((l) => (l.eventType || 'Door Scan') === 'Door Scan' && l.result === 'Granted').length}
                </p>
              </div>
              <div className="border border-slate-200 rounded p-3 bg-[#F8F9FA]">
                <p className="text-[11px] text-slate-500">Denied Door Scans</p>
                <p className="text-lg font-bold font-mono tabular-nums text-rose-700 mt-0.5">
                  {scopedRfidLogs.filter((l) => (l.eventType || 'Door Scan') === 'Door Scan' && l.result !== 'Granted').length}
                </p>
              </div>
              <div className="border border-slate-200 rounded p-3 bg-[#F8F9FA]">
                <p className="text-[11px] text-slate-500">Revoked / Lost / Expired</p>
                <p className="text-lg font-bold font-mono tabular-nums text-amber-700 mt-0.5">
                  {scopedRfidLogs.filter((l) => ['Keycard Revoked', 'Marked Lost', 'Auto-Expired'].includes(l.eventType || '')).length}
                </p>
              </div>
            </div>

            {/* Daily Breakdown Table */}
            <div className="overflow-x-auto border border-slate-200 rounded">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                    <th className="py-2.5 px-3 font-semibold">Operational Day (WAT)</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Total Events</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Issued</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Door Granted</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Door Denied</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Revoked / Lost</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Auto-Expired</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Rooms</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rfidDailySummaries.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-6 text-center text-slate-400">
                        No RFID keycard activity logged yet for the active branch scope.
                      </td>
                    </tr>
                  ) : (
                    rfidDailySummaries.map((d) => {
                      const isSelected = selectedRfidDay === d.day;
                      return (
                        <tr
                          key={d.day}
                          onClick={() => setSelectedRfidDay(isSelected ? '' : d.day)}
                          className={`cursor-pointer transition-colors ${
                            isSelected ? 'bg-[#C59B43]/10' : 'hover:bg-slate-50'
                          }`}
                        >
                          <td className="py-2.5 px-3 font-mono font-semibold text-[#0B192C]">
                            {d.day}
                            {d.day === todayShift && (
                              <span className="ml-2 text-[10px] font-sans font-semibold text-[#A8802B]">
                                Today
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-[#0B192C]">
                            {d.total}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-sky-700">
                            {d.issued}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700">
                            {d.granted}
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold ${
                              d.denied > 0 ? 'text-rose-700' : 'text-slate-400'
                            }`}
                          >
                            {d.denied}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-amber-700">
                            {d.revokedOrLost}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">
                            {d.autoExpired}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                            {d.uniqueRooms.size}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {selectedRfidDay && (
              <div className="border border-[#C59B43]/40 bg-[#F8F9FA] rounded p-4 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-semibold text-[#0B192C]">
                    Events on <span className="font-mono">{selectedRfidDay}</span> ({selectedDayLogs.length})
                  </p>
                  <button
                    type="button"
                    onClick={() => setSelectedRfidDay('')}
                    className="text-[11px] font-semibold text-slate-600 hover:text-[#0B192C] cursor-pointer"
                  >
                    Clear Day Selection
                  </button>
                </div>
                <div className="overflow-x-auto bg-white border border-slate-200 rounded">
                  <table className="w-full text-[11px]">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                        <th className="py-2 px-3 font-semibold">Timestamp (WAT)</th>
                        <th className="py-2 px-3 font-semibold">Event</th>
                        <th className="py-2 px-3 font-semibold">Room</th>
                        <th className="py-2 px-3 font-semibold">Card UID</th>
                        <th className="py-2 px-3 font-semibold">Guest / Staff</th>
                        <th className="py-2 px-3 font-semibold">Result</th>
                        <th className="py-2 px-3 font-semibold">Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {selectedDayLogs.map((log) => (
                        <tr key={log.id}>
                          <td className="py-2 px-3 font-mono whitespace-nowrap">{formatLagosDateTime(log.scannedAt)}</td>
                          <td className="py-2 px-3 font-medium text-[#0B192C]">{log.eventType || 'Door Scan'}</td>
                          <td className="py-2 px-3 font-mono">{log.roomNumber}</td>
                          <td className="py-2 px-3 font-mono text-slate-600">{log.cardUid}</td>
                          <td className="py-2 px-3">
                            {log.guestName || '—'}
                            {log.staffName ? ` · Staff: ${log.staffName}` : ''}
                          </td>
                          <td
                            className={`py-2 px-3 font-semibold ${
                              log.result === 'Granted' ? 'text-emerald-700' : 'text-rose-700'
                            }`}
                          >
                            {log.result}
                          </td>
                          <td className="py-2 px-3 text-slate-600">{log.reason || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          {/* Full Live Filterable RFID Audit Log Panel */}
          <RfidAuditLogPanel state={state} user={user} onRefresh={onRefresh} />
        </div>
      )}

      {execTab === 'attachments' && (
        <DepartmentAttachmentsView
          state={state}
          user={user}
          readOnly={isMdReadOnly}
          initialBranchId={effectiveBranchId}
          onRefresh={onRefresh}
        />
      )}

      {execTab === 'shift_report' && (
        <div className="space-y-6">
          {/* Shift Summary Report Toolbar */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Executive 24-Hour Shift Summary Report (07:30 AM – 07:30 AM WAT)
                </h3>
                <p className="text-xs text-slate-500">
                  Cash, POS, Bank Transfer, Corporate &amp; Complimentary collections vs declared shift totals across active branches.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() =>
                    printDocument({
                      format: 'invoice',
                      title: `${mode === 'md' ? 'Managing Director' : 'General Manager'} Shift Summary Report`,
                      docRef: `SHF-SUM-${shiftReportDate || todayShift}`,
                      subtitle: `Active Branch Scope: ${effectiveBranchId === 'ALL' ? 'Consolidated Active Branches' : effectiveBranchId}`,
                      issuedBy: `${user.name} (${user.role})`,
                      meta: [
                        { label: 'Shifts Count', value: String(shiftSummaryReport.shifts.length) },
                        { label: 'Expected Drawer', value: formatNgn(shiftSummaryReport.expectedDrawerTotal) },
                        { label: 'Declared Drawer', value: formatNgn(shiftSummaryReport.declaredDrawerTotal) },
                        { label: 'Net Variance', value: formatNgn(shiftSummaryReport.netVarianceNgn) },
                      ],
                      columns: [
                        { header: 'Shift Ref' },
                        { header: '24h Date' },
                        { header: 'Department' },
                        { header: 'Staff' },
                        { header: 'Expected (₦)', align: 'right' },
                        { header: 'Declared (₦)', align: 'right' },
                        { header: 'Variance (₦)', align: 'right' },
                        { header: 'Status' },
                      ],
                      rows: shiftSummaryReport.shifts.map((sh) => [
                        sh.shiftRef,
                        sh.shiftDate,
                        sh.department,
                        sh.staffName,
                        formatNgn(sh.expectedCashNgn + sh.expectedPosNgn + sh.expectedTransferNgn),
                        formatNgn(sh.declaredCashNgn + sh.declaredPosNgn + sh.declaredTransferNgn),
                        formatNgn(sh.varianceNgn),
                        sh.status,
                      ]),
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 h-9 border border-slate-300 rounded font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print Shift Report
                </button>
                <button
                  type="button"
                  onClick={() =>
                    exportToExcel(
                      `gladmann_${mode}_shift_summary_${shiftReportDate || todayShift}`,
                      'Shift Summary Report',
                      [
                        { header: 'Shift Ref', value: (s) => s.shiftRef },
                        { header: '24h Shift Date', value: (s) => s.shiftDate },
                        { header: 'Branch', value: (s) => branches.find((b) => b.id === (s.branchId || 'br_vi'))?.code || 'VI' },
                        { header: 'Department', value: (s) => s.department },
                        { header: 'Sales Point', value: (s) => s.salesPoint },
                        { header: 'Staff', value: (s) => s.staffName },
                        { header: 'Expected Cash (NGN)', value: (s) => s.expectedCashNgn },
                        { header: 'Expected POS (NGN)', value: (s) => s.expectedPosNgn },
                        { header: 'Expected Transfer (NGN)', value: (s) => s.expectedTransferNgn },
                        { header: 'Corporate Account (NGN)', value: (s) => s.expectedCorporateNgn || 0 },
                        { header: 'Declared Total (NGN)', value: (s) => s.declaredCashNgn + s.declaredPosNgn + s.declaredTransferNgn },
                        { header: 'Variance (NGN)', value: (s) => s.varianceNgn },
                        { header: 'Status', value: (s) => s.status },
                      ],
                      shiftSummaryReport.shifts
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 h-9 bg-[#0B192C] text-white rounded font-semibold hover:bg-[#132844] cursor-pointer whitespace-nowrap"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-[#D6B265]" />
                  Export Excel
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs pt-3 border-t border-slate-100">
              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  value={shiftReportDate}
                  onChange={(e) => setShiftReportDate(e.target.value)}
                  aria-label="Filter shift summary by date"
                  className="flex-1 h-9 px-2.5 border border-slate-300 rounded font-mono bg-white"
                />
                <button
                  type="button"
                  onClick={() => setShiftReportDate(shiftReportDate === todayShift ? '' : todayShift)}
                  className="h-9 px-2.5 border border-slate-300 rounded font-medium text-[#0B192C] hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                >
                  {shiftReportDate === todayShift ? 'All' : 'Today'}
                </button>
              </div>
              <select
                value={shiftReportDept}
                onChange={(e) => setShiftReportDept(e.target.value)}
                aria-label="Filter shift summary by department"
                className="h-9 px-2.5 border border-slate-300 rounded bg-white"
              >
                <option value="All">All Departments</option>
                <option value="Front Desk">Front Desk</option>
                <option value="Accommodation">Accommodation</option>
                <option value="Restaurant">Restaurant</option>
                <option value="Bar">Bar</option>
                <option value="Laundry">Laundry</option>
                <option value="Events/Hall">Events/Hall</option>
                <option value="Housekeeping">Housekeeping</option>
                <option value="Inventory">Inventory</option>
                <option value="Finance">Finance</option>
              </select>
              <select
                value={shiftReportStatus}
                onChange={(e) => setShiftReportStatus(e.target.value)}
                aria-label="Filter shift summary by status"
                className="h-9 px-2.5 border border-slate-300 rounded bg-white"
              >
                <option value="All">All Shift Statuses</option>
                <option value="Open">Open</option>
                <option value="Submitted">Submitted</option>
                <option value="Reconciled">Reconciled</option>
                <option value="Reviewed">Reviewed</option>
                <option value="Clarification Requested">Clarification Requested</option>
              </select>
              <button
                type="button"
                onClick={() => {
                  setShiftReportDate('');
                  setShiftReportDept('All');
                  setShiftReportStatus('All');
                }}
                className="h-9 px-3 border border-slate-300 rounded text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Reset Filters
              </button>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs pt-2">
              <div className="p-3 border border-slate-200 rounded">
                <p className="text-[11px] uppercase tracking-wider text-slate-500">Tracked Shifts</p>
                <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-0.5">
                  {shiftSummaryReport.shifts.length}
                </p>
                <p className="text-[11px] text-slate-500 font-mono">
                  {shiftSummaryReport.reconciledCount} verified · {shiftSummaryReport.pendingCount} pending
                </p>
              </div>
              <div className="p-3 border border-slate-200 rounded">
                <p className="text-[11px] uppercase tracking-wider text-slate-500">Expected Drawer</p>
                <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-0.5">
                  {formatNgn(shiftSummaryReport.expectedDrawerTotal)}
                </p>
                <p className="text-[11px] text-slate-500 font-mono">
                  Declared: {formatNgn(shiftSummaryReport.declaredDrawerTotal)}
                </p>
              </div>
              <div className="p-3 border border-slate-200 rounded">
                <p className="text-[11px] uppercase tracking-wider text-slate-500">Net Shift Variance</p>
                <p className={`text-lg font-bold font-mono tabular-nums mt-0.5 ${shiftSummaryReport.netVarianceNgn === 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                  {formatNgn(shiftSummaryReport.netVarianceNgn)}
                </p>
                <p className="text-[11px] text-slate-500">Drawer Cash/POS/Transfer delta</p>
              </div>
              <div className="p-3 border border-slate-200 rounded">
                <p className="text-[11px] uppercase tracking-wider text-slate-500">Corporate &amp; Complimentary</p>
                <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-0.5">
                  {formatNgn(shiftSummaryReport.corporateAndCompTotal)}
                </p>
                <p className="text-[11px] text-slate-500">Non-drawer ledger settlements</p>
              </div>
            </div>
          </div>

          {/* Departmental Shift Rollup */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-[#0B192C]">Departmental Shift Summary Rollup</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                    <th className="py-2.5 px-4 font-semibold">Department</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Shifts</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Cash</th>
                    <th className="py-2.5 px-3 font-semibold text-right">POS</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Transfer</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Declared Total</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Variance</th>
                    <th className="py-2.5 px-4 font-semibold text-right">Corp / Comp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                  {shiftSummaryReport.byDepartment.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-6 text-center text-slate-400 font-sans">
                        No shift summary records match the current filters.
                      </td>
                    </tr>
                  ) : (
                    shiftSummaryReport.byDepartment.map((d) => (
                      <tr key={d.department} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-sans font-semibold text-[#0B192C]">{d.department}</td>
                        <td className="py-2.5 px-3 text-right">{d.shiftsCount} ({d.reconciledCount} ok)</td>
                        <td className="py-2.5 px-3 text-right">{formatNgn(d.expectedCash)}</td>
                        <td className="py-2.5 px-3 text-right">{formatNgn(d.expectedPos)}</td>
                        <td className="py-2.5 px-3 text-right">{formatNgn(d.expectedTrf)}</td>
                        <td className="py-2.5 px-3 text-right font-semibold text-[#0B192C]">{formatNgn(d.declaredTotal)}</td>
                        <td className={`py-2.5 px-3 text-right font-semibold ${d.varianceNgn === 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                          {formatNgn(d.varianceNgn)}
                        </td>
                        <td className="py-2.5 px-4 text-right text-slate-600">{formatNgn(d.corpCompNgn)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Individual Shift Records */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-[#0B192C]">24-Hour Shift Reconciliation Register</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                    <th className="py-2.5 px-3 w-7" aria-label="Expand shift" />
                    <th className="py-2.5 px-3 font-semibold">Shift Ref &amp; Date</th>
                    <th className="py-2.5 px-3 font-semibold">Branch / Dept / Point</th>
                    <th className="py-2.5 px-3 font-semibold">Staff</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Expected</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Declared</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Variance</th>
                    <th className="py-2.5 px-4 font-semibold text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {shiftSummaryReport.shifts.map((sh) => {
                    const exp = sh.expectedCashNgn + sh.expectedPosNgn + sh.expectedTransferNgn;
                    const dec = sh.declaredCashNgn + sh.declaredPosNgn + sh.declaredTransferNgn;
                    const isOpen = expandedExecShiftId === sh.id;
                    const branchCode = branches.find((b) => b.id === (sh.branchId || 'br_vi'))?.code || 'VI';
                    return (
                      <React.Fragment key={sh.id}>
                        <tr
                          onClick={() => setExpandedExecShiftId(isOpen ? null : sh.id)}
                          className="hover:bg-slate-50 cursor-pointer"
                        >
                          <td className="py-2.5 px-3 text-slate-400">
                            {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                          </td>
                          <td className="py-2.5 px-3 font-mono">
                            <span className="font-bold text-[#0B192C]">{sh.shiftRef}</span>
                            <span className="block text-[11px] text-slate-500">{sh.shiftDate}</span>
                          </td>
                          <td className="py-2.5 px-3">
                            <span className="font-semibold text-[#0B192C]">{branchCode} · {sh.department}</span>
                            <span className="block text-[11px] text-slate-500">{sh.salesPoint}</span>
                          </td>
                          <td className="py-2.5 px-3 text-slate-700">{sh.staffName}</td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">{formatNgn(exp)}</td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">{sh.status === 'Open' ? '—' : formatNgn(dec)}</td>
                          <td className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold ${sh.varianceNgn === 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                            {sh.status === 'Open' ? '—' : formatNgn(sh.varianceNgn)}
                          </td>
                          <td className="py-2.5 px-4 text-right font-semibold text-[#0B192C]">{sh.status}</td>
                        </tr>
                        {isOpen && (
                          <tr className="bg-[#F8F9FA]">
                            <td colSpan={8} className="px-6 py-3 text-[11px] text-slate-600 space-y-1">
                              <div className="flex flex-wrap gap-x-6 gap-y-1 font-mono tabular-nums">
                                <span>Cash: Exp {formatNgn(sh.expectedCashNgn)} / Dec {formatNgn(sh.declaredCashNgn)}</span>
                                <span>POS: Exp {formatNgn(sh.expectedPosNgn)} / Dec {formatNgn(sh.declaredPosNgn)}</span>
                                <span>Transfer: Exp {formatNgn(sh.expectedTransferNgn)} / Dec {formatNgn(sh.declaredTransferNgn)}</span>
                                {(sh.expectedCorporateNgn || 0) > 0 && (
                                  <span>Corporate Account: {formatNgn(sh.expectedCorporateNgn || 0)}</span>
                                )}
                              </div>
                              {sh.notes && <p>Notes: {sh.notes}</p>}
                              {sh.reviewComment && <p className="text-[#0B192C]">Audit/Supervisor Comment: {sh.reviewComment}</p>}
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
        </div>
      )}

      {execTab === 'inventory_report' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Executive Inventory Valuation &amp; Stock Control Report
                </h3>
                <p className="text-xs text-slate-500">
                  Central Store vs departmental floor balances, valuation, reorder alerts, and tracked movements across active branches.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() =>
                    printDocument({
                      format: 'invoice',
                      title: `${mode === 'md' ? 'Managing Director' : 'General Manager'} Inventory Summary Report`,
                      docRef: `INV-SUM-${todayShift}`,
                      subtitle: `Active Branch Scope: ${effectiveBranchId === 'ALL' ? 'Consolidated Active Branches' : effectiveBranchId}`,
                      issuedBy: `${user.name} (${user.role})`,
                      meta: [
                        { label: 'Tracked SKUs', value: String(inventorySummaryReport.items.length) },
                        { label: 'Central Store Value', value: formatNgn(inventorySummaryReport.totalStoreVal) },
                        { label: 'Dept Floor Value', value: formatNgn(inventorySummaryReport.totalFloorVal) },
                        { label: 'Combined Valuation', value: formatNgn(inventorySummaryReport.combinedVal) },
                      ],
                      columns: [
                        { header: 'SKU' },
                        { header: 'Item' },
                        { header: 'Dept' },
                        { header: 'Store Qty', align: 'right' },
                        { header: 'Dept Qty', align: 'right' },
                        { header: 'Unit Cost', align: 'right' },
                        { header: 'Total Valuation', align: 'right' },
                        { header: 'Health' },
                      ],
                      rows: inventorySummaryReport.items.map((it) => [
                        it.sku,
                        it.name,
                        it.department,
                        `${it.storeQty} ${it.unit}`,
                        `${it.floorQty} ${it.unit}`,
                        formatNgn(it.unitCostNgn),
                        formatNgn(it.totalValNgn),
                        it.isLow ? 'Low Stock Alert' : 'Healthy',
                      ]),
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 h-9 border border-slate-300 rounded font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print Inventory Report
                </button>
                <button
                  type="button"
                  onClick={() =>
                    exportToExcel(
                      `gladmann_${mode}_inventory_summary_${todayShift}`,
                      'Inventory Summary Report',
                      [
                        { header: 'Branch', value: (i) => i.branchCode },
                        { header: 'SKU', value: (i) => i.sku },
                        { header: 'Item Name', value: (i) => i.name },
                        { header: 'Department', value: (i) => i.department },
                        { header: 'Central Store Qty', value: (i) => i.storeQty },
                        { header: 'Dept Floor Qty', value: (i) => i.floorQty },
                        { header: 'Total Units', value: (i) => i.totalQty },
                        { header: 'Unit Cost (NGN)', value: (i) => i.unitCostNgn },
                        { header: 'Store Valuation (NGN)', value: (i) => i.storeValNgn },
                        { header: 'Dept Valuation (NGN)', value: (i) => i.floorValNgn },
                        { header: 'Total Valuation (NGN)', value: (i) => i.totalValNgn },
                        { header: 'Stock Status', value: (i) => (i.isLow ? 'Low Stock Alert' : 'Healthy') },
                      ],
                      inventorySummaryReport.items
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 h-9 bg-[#0B192C] text-white rounded font-semibold hover:bg-[#132844] cursor-pointer whitespace-nowrap"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-[#D6B265]" />
                  Export Excel
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs pt-3 border-t border-slate-100">
              <input
                type="text"
                value={invReportSearch}
                onChange={(e) => setInvReportSearch(e.target.value)}
                placeholder="Search SKU, item name, category..."
                className="h-9 px-2.5 border border-slate-300 rounded bg-white"
              />
              <select
                value={invReportDept}
                onChange={(e) => setInvReportDept(e.target.value)}
                aria-label="Filter inventory report by department"
                className="h-9 px-2.5 border border-slate-300 rounded bg-white"
              >
                <option value="All">All Departments</option>
                {inventorySummaryReport.deptOptions.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
              <select
                value={invReportHealth}
                onChange={(e) => setInvReportHealth(e.target.value as 'All' | 'Low' | 'Healthy')}
                aria-label="Filter inventory report by health"
                className="h-9 px-2.5 border border-slate-300 rounded bg-white"
              >
                <option value="All">All Stock Levels</option>
                <option value="Low">Low / Reorder Alert Only</option>
                <option value="Healthy">Healthy Stock Only</option>
              </select>
              <button
                type="button"
                onClick={() => {
                  setInvReportSearch('');
                  setInvReportDept('All');
                  setInvReportHealth('All');
                }}
                className="h-9 px-3 border border-slate-300 rounded text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Reset Filters
              </button>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs pt-2">
              <div className="p-3 border border-slate-200 rounded">
                <p className="text-[11px] uppercase tracking-wider text-slate-500">Combined Stock Value</p>
                <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-0.5">
                  {formatNgn(inventorySummaryReport.combinedVal)}
                </p>
                <p className="text-[11px] text-slate-500">{inventorySummaryReport.items.length} filtered SKUs</p>
              </div>
              <div className="p-3 border border-slate-200 rounded">
                <p className="text-[11px] uppercase tracking-wider text-slate-500">Central Store Valuation</p>
                <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-0.5">
                  {formatNgn(inventorySummaryReport.totalStoreVal)}
                </p>
                <p className="text-[11px] text-slate-500">Main Store custody</p>
              </div>
              <div className="p-3 border border-slate-200 rounded">
                <p className="text-[11px] uppercase tracking-wider text-slate-500">Dept Floor Valuation</p>
                <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-0.5">
                  {formatNgn(inventorySummaryReport.totalFloorVal)}
                </p>
                <p className="text-[11px] text-slate-500">Active POS/Ops floor stock</p>
              </div>
              <div className="p-3 border border-slate-200 rounded">
                <p className="text-[11px] uppercase tracking-wider text-slate-500">Low Alerts &amp; Pending PRs</p>
                <p className="text-lg font-bold font-mono tabular-nums text-rose-700 mt-0.5">
                  {inventorySummaryReport.lowStockCount} Low SKUs
                </p>
                <p className="text-[11px] text-slate-500 font-mono">
                  Pending PR Value: {formatNgn(inventorySummaryReport.pendingPrVal)}
                </p>
              </div>
            </div>
          </div>

          {/* Departmental Valuation Matrix */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-[#0B192C]">Departmental Stock Valuation &amp; Turnover Summary</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                    <th className="py-2.5 px-4 font-semibold">Department</th>
                    <th className="py-2.5 px-3 font-semibold text-right">SKUs</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Store Qty</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Floor Qty</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Store Value</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Floor Value</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Total Valuation</th>
                    <th className="py-2.5 px-4 font-semibold text-right">Low Alerts</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                  {inventorySummaryReport.byDepartment.map((d) => (
                    <tr key={d.department} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4 font-sans font-semibold text-[#0B192C]">{d.department}</td>
                      <td className="py-2.5 px-3 text-right">{d.skuCount}</td>
                      <td className="py-2.5 px-3 text-right">{d.storeUnits}</td>
                      <td className="py-2.5 px-3 text-right">{d.floorUnits}</td>
                      <td className="py-2.5 px-3 text-right">{formatNgn(d.storeValNgn)}</td>
                      <td className="py-2.5 px-3 text-right">{formatNgn(d.floorValNgn)}</td>
                      <td className="py-2.5 px-3 text-right font-semibold text-[#0B192C]">{formatNgn(d.totalValNgn)}</td>
                      <td className={`py-2.5 px-4 text-right font-semibold ${d.lowCount > 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
                        {d.lowCount}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* SKU Register & Recent Movements */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200">
                <h3 className="text-sm font-semibold text-[#0B192C]">SKU Valuation &amp; Stock Register ({inventorySummaryReport.items.length})</h3>
              </div>
              <div className="overflow-x-auto max-h-96 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                      <th className="py-2 px-4 font-semibold">Item / SKU</th>
                      <th className="py-2 px-3 font-semibold text-right">Store</th>
                      <th className="py-2 px-3 font-semibold text-right">Floor</th>
                      <th className="py-2 px-3 font-semibold text-right">Value</th>
                      <th className="py-2 px-4 font-semibold text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {inventorySummaryReport.items.map((it) => (
                      <tr key={it.id} className="hover:bg-slate-50">
                        <td className="py-2 px-4">
                          <span className="font-semibold text-[#0B192C]">{it.name}</span>
                          <span className="block font-mono text-[11px] text-slate-500">
                            {it.branchCode} · {it.sku} · {it.department}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          {it.storeQty} <span className="text-slate-400">/{it.reorderLevel}</span>
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          {it.floorQty} <span className="text-slate-400">/{it.departmentReorderLevel ?? 5}</span>
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-[#0B192C]">
                          {formatNgn(it.totalValNgn)}
                        </td>
                        <td className={`py-2 px-4 text-right font-semibold ${it.isLow ? 'text-rose-700' : 'text-emerald-700'}`}>
                          {it.isLow ? 'Reorder' : 'Healthy'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200">
                <h3 className="text-sm font-semibold text-[#0B192C]">Recent Tracked Stock Movements</h3>
              </div>
              <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
                {inventorySummaryReport.recentMovements.length === 0 ? (
                  <p className="p-5 text-xs text-slate-500">No inventory movements recorded in scope.</p>
                ) : (
                  inventorySummaryReport.recentMovements.map((mv) => (
                    <div key={mv.id} className="p-3.5 text-xs space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#0B192C]">{mv.itemName}</span>
                        <span className={`font-mono font-semibold ${mv.quantityDelta >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                          {mv.quantityDelta > 0 ? `+${mv.quantityDelta}` : mv.quantityDelta} → {mv.newStock}
                        </span>
                      </div>
                      <p className="text-slate-600">
                        {mv.movementType} · {mv.department} · <span className="font-mono">{mv.reference}</span>
                      </p>
                      <p className="text-[11px] text-slate-400 font-mono">
                        {mv.shiftDate || getLagosShiftDateFromIso(mv.createdAt, todayShift)} · {mv.staffName} · {mv.shiftRef || '24H'}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {execTab === 'overview' && (
        <>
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
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
        <div
          onClick={() => setExecTab('inventory_report')}
          className="bg-white border border-slate-200 rounded-lg p-4 cursor-pointer hover:border-slate-300 transition-colors"
        >
          <p className="text-slate-500 font-medium">Inventory Summary Report →</p>
          <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {formatNgn(metrics.storeValuation)}
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            {scopedInventory.length} SKUs · {metrics.lowStockCount} low-stock alerts
          </p>
        </div>
        <div
          onClick={() => setExecTab('shift_report')}
          className="bg-white border border-slate-200 rounded-lg p-4 cursor-pointer hover:border-slate-300 transition-colors"
        >
          <p className="text-slate-500 font-medium">Shift Summary Report →</p>
          <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {scopedShifts.length} Shifts Logged
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            Variance Exposure: <span className="font-mono">{formatNgn(metrics.openShiftVariance)}</span>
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
            {scopedDamagedStock.filter((d) => d.status === 'Pending Audit Approval').length} Stock Pending
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            Damaged/Expired write-offs await Auditor sign-off
          </p>
        </div>
        <div
          onClick={() => setExecTab('rfid_daily')}
          className="bg-white border border-slate-200 rounded-lg p-4 cursor-pointer hover:border-[#C59B43] transition-colors"
        >
          <p className="text-slate-500 font-medium inline-flex items-center gap-1.5">
            <KeyRound className="w-3.5 h-3.5 text-[#A8802B]" />
            RFID Keycard Daily Log →
          </p>
          <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {scopedRfidLogs.length} Events · {activeRfidCardsCount} Active
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            {rfidDailySummaries.length} day(s) tracked ·{' '}
            {scopedRfidLogs.filter((l) => (l.eventType || 'Door Scan') === 'Door Scan' && l.result !== 'Granted').length} denied
          </p>
        </div>
        <div
          onClick={() => setExecTab('attachments')}
          className="bg-white border border-slate-200 rounded-lg p-4 cursor-pointer hover:border-[#C59B43] transition-colors"
        >
          <p className="text-slate-500 font-medium inline-flex items-center gap-1.5">
            <ImageIcon className="w-3.5 h-3.5 text-[#A8802B]" />
            All-Dept Image Attachments →
          </p>
          <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {totalAttachmentCount} Photo{totalAttachmentCount === 1 ? '' : 's'}
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            Repairs, Utility Logs, Damaged Stock &amp; Dept Records
          </p>
        </div>
      </div>

      {isMdReadOnly && (
        <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-start gap-2.5">
            <Lock className="w-4 h-4 text-[#A8802B] mt-0.5 shrink-0" />
            <div>
              <p className="font-semibold text-[#0B192C]">
                Managing Director — Strict View-Only Consolidated Department Oversight
              </p>
              <p className="text-slate-600 mt-0.5">
                Displaying live revenue, expenditure, room occupancy, inventory balances, housekeeping readiness, utility consumption, repairs, and audit trails across all {departmentalBreakdown.length} hotel departments. Mutation actions and executive approvals are disabled in MD view-only mode.
              </p>
            </div>
          </div>
          <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#0B192C] border border-slate-300 bg-white px-2.5 py-1 rounded">
            View-Only
          </span>
        </div>
      )}

      {!isMdReadOnly && gmPendingMprs.length > 0 && (
        <div className="bg-white border border-amber-200 rounded-lg p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Wrench className="w-4 h-4 text-[#C59B43]" />
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Maintenance Purchase Requests Awaiting General Manager Approval ({gmPendingMprs.length})
                </h3>
                <p className="text-xs text-slate-500">
                  Stage 2 of 3: Already verified by Internal Audit. Approve to forward to Accountant (Admin-Finance) for disbursement.
                </p>
              </div>
            </div>
          </div>

          {feedback && (
            <p
              className={`p-2.5 rounded border text-xs ${
                feedback.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}
            >
              {feedback.text}
            </p>
          )}

          <div className="space-y-3">
            {gmPendingMprs.map((mpr) => (
              <div
                key={mpr.id}
                className="border border-slate-200 rounded-md p-3.5 bg-[#F8F9FA] text-xs space-y-2"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="font-semibold text-[#0B192C]">
                      <span className="font-mono text-slate-600 mr-2">{mpr.mprRef}</span>
                      {mpr.itemName} ({mpr.quantity} {mpr.unit})
                    </p>
                    <p className="text-slate-600 mt-0.5">
                      Category: {mpr.category} · Urgency: <strong>{mpr.urgency}</strong> · Needed:{' '}
                      <span className="font-mono">{mpr.dateNeeded}</span>
                      {mpr.vendorName ? ` · Vendor: ${mpr.vendorName}` : ''}
                    </p>
                    <p className="text-slate-500 mt-0.5">
                      Requested by {mpr.requestedByName} · Reason: {mpr.reason}
                    </p>
                  </div>
                  <div className="text-right font-mono tabular-nums">
                    <p className="text-sm font-bold text-[#0B192C]">
                      {formatNgn(mpr.estimatedTotalNgn)}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {formatNgn(mpr.estimatedUnitCostNgn)} / {mpr.unit}
                    </p>
                  </div>
                </div>

                {user.role === 'General Manager' || user.role === 'Super Administrator' ? (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <input
                      type="text"
                      value={mprComments[mpr.id] || ''}
                      onChange={(e) =>
                        setMprComments((prev) => ({ ...prev, [mpr.id]: e.target.value }))
                      }
                      placeholder="GM approval comment (required on rejection)..."
                      className="flex-1 min-w-[220px] h-9 px-2.5 border border-slate-300 rounded bg-white"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleReviewMpr(mpr, 'Approve')}
                      className="h-9 px-3 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold rounded cursor-pointer whitespace-nowrap"
                    >
                      Approve &amp; Forward to Accountant
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleReviewMpr(mpr, 'Reject')}
                      className="h-9 px-3 border border-rose-300 text-rose-700 hover:bg-rose-50 font-semibold rounded cursor-pointer whitespace-nowrap"
                    >
                      Reject
                    </button>
                  </div>
                ) : (
                  <p className="text-[11px] text-amber-800">
                    Awaiting General Manager review decision.
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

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

      {/* Expandable Departmental Performance & Operational Activity Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#0B192C]">
              All-Department Operational &amp; Financial Summary ({departmentalBreakdown.length} Departments)
            </h3>
            <p className="text-xs text-slate-500">
              Comprehensive snapshot of what is happening in every hotel department. Click any row to inspect supporting activity &amp; ledger entries.
            </p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                <th className="py-2.5 px-4 font-semibold w-8"></th>
                <th className="py-2.5 px-4 font-semibold">Department</th>
                <th className="py-2.5 px-4 font-semibold">Operational Activity Summary</th>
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
                      <td className="py-3 px-4 font-semibold text-[#0B192C] whitespace-nowrap">
                        {d.department}
                      </td>
                      <td className="py-3 px-4 text-slate-600">{d.opSummary}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{d.staffCount}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{d.shiftCount}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-[#0B192C]">
                        {formatNgn(d.revenueNgn)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-rose-700">
                        {formatNgn(d.expenseNgn)}
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono tabular-nums font-semibold ${
                          d.netNgn >= 0 ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {formatNgn(d.netNgn)}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="bg-[#F8F9FA]">
                        <td colSpan={8} className="px-6 py-3 space-y-3">
                          {d.opHighlights.length > 0 && (
                            <div className="space-y-1">
                              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                                Departmental Activity Snapshot
                              </p>
                              {d.opHighlights.map((hl, idx) => (
                                <p key={idx} className="text-xs text-[#0B192C]">
                                  • {hl}
                                </p>
                              ))}
                            </div>
                          )}

                          {d.recentTxs.length === 0 && d.recentExpenses.length === 0 ? (
                            <p className="text-xs text-slate-500">
                              No settled revenue or expenditure ledger postings recorded yet.
                            </p>
                          ) : (
                            <div className="space-y-1.5">
                              {d.recentTxs.length > 0 && (
                                <>
                                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                                    Supporting Revenue Ledger Entries ({d.txCount} total)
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
                                </>
                              )}
                              {d.recentExpenses.length > 0 && (
                                <>
                                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 pt-1">
                                    Recent Departmental Expenditure
                                  </p>
                                  {d.recentExpenses.map((ex) => (
                                    <div
                                      key={ex.id}
                                      className="flex flex-wrap justify-between gap-2 text-xs py-1 border-b border-slate-200 last:border-b-0"
                                    >
                                      <span className="font-mono text-[#0B192C]">
                                        {ex.expenseRef} · {ex.category} · {ex.description}
                                      </span>
                                      <span className="font-mono font-semibold text-rose-700 tabular-nums">
                                        -{formatNgn(ex.amountNgn)} · {ex.recordedByName}
                                      </span>
                                    </div>
                                  ))}
                                </>
                              )}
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

          {isMdReadOnly ? (
            <div className="space-y-2.5 text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded p-4">
              <div className="flex items-center gap-2 text-[#0B192C] font-semibold">
                <Lock className="w-4 h-4 text-[#A8802B]" />
                <span>View-Only Executive Governance</span>
              </div>
              <p>
                The Managing Director dashboard is configured as a strict view-only summary of all departments, financials, and audit logs. Operational reviews, approvals, and interventions are logged by the General Manager, Auditor, and Finance officers and displayed alongside in the read-only review log.
              </p>
            </div>
          ) : !canReview ? (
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
        </>
      )}
    </div>
  );
};
