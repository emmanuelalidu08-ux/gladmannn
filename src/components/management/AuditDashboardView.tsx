import React, { useMemo, useState } from 'react';
import {
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileSpreadsheet,
  Image as ImageIcon,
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
import { isAllowedRasterDataUrl } from '../../lib/imageUpload';
import type {
  AuditFinding,
  DepartmentName,
  GoodsReceivedNote,
  MaintenancePurchaseRequest,
  MaintenanceRepairRecord,
  ManagementStateSnapshot,
  ShiftReport,
  StaffUser,
  UtilityLogEntry,
} from '../../types/hotel';
import { DamagedStockView } from './DamagedStockView';
import { ShiftRecordsPanel } from './ShiftRecordsPanel';
import { ShiftSummaryReport } from './ShiftSummaryReport';
import { ImageLightbox, type LightboxImageItem } from './ImageLightbox';
import { DepartmentAttachmentsView } from './DepartmentAttachmentsView';
import { MarketListGrnPanel } from './MarketListGrnPanel';
import { HousekeepingInventoryView } from './HousekeepingInventoryView';
import { MaintenanceGeneratorsAndStore } from './MaintenanceGeneratorsAndStore';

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
  'Events/Hall',
  'Housekeeping',
  'Inventory',
  'Maintenance',
];

const ALL_SHIFT_DEPARTMENTS: DepartmentName[] = [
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
  const [auditSection, setAuditSection] = useState<
    | 'overview'
    | 'shift_summaries'
    | 'damaged_stock'
    | 'grn_voids'
    | 'maintenance_audit'
    | 'generators_store'
    | 'void_register'
    | 'market_grn_audit'
    | 'hk_writeoffs'
    | 'attachments'
  >('overview');
  const [auditLightbox, setAuditLightbox] = useState<{
    images: LightboxImageItem[];
    index: number;
  } | null>(null);
  const [expandedFindingId, setExpandedFindingId] = useState<string | null>(null);
  const [expandedLedgerId, setExpandedLedgerId] = useState<string | null>(null);
  const [expandedShiftId, setExpandedShiftId] = useState<string | null>(null);
  const [expandedGrnId, setExpandedGrnId] = useState<string | null>(null);
  const [grnVoidComments, setGrnVoidComments] = useState<Record<string, string>>({});
  const [voidAuditNotes, setVoidAuditNotes] = useState<Record<string, string>>({});
  const [mprComments, setMprComments] = useState<Record<string, string>>({});
  const [utilityComments, setUtilityComments] = useState<Record<string, string>>({});
  const [repairComments, setRepairComments] = useState<Record<string, string>>({});
  const [shiftDateFilter, setShiftDateFilter] = useState<string>('');
  const [departmentFilter, setDepartmentFilter] = useState<string>('All');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [trailTab, setTrailTab] = useState<'ledger' | 'inventory' | 'rfid_activity'>('ledger');

  // Trackable Stock Movement filters in Audit Trail
  const [mvItemFilter, setMvItemFilter] = useState<string>('ALL');
  const [mvDateFrom, setMvDateFrom] = useState<string>('');
  const [mvDateTo, setMvDateTo] = useState<string>('');
  const [mvStaffShiftFilter, setMvStaffShiftFilter] = useState<string>('ALL');
  const [mvTypeFilter, setMvTypeFilter] = useState<string>('ALL');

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

  const allGrns = useMemo(
    () =>
      [...(state.goodsReceivedNotes || [])].sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt)
      ),
    [state.goodsReceivedNotes]
  );

  const pendingGrnVoids = useMemo(
    () => allGrns.filter((g) => g.status === 'Void Requested'),
    [allGrns]
  );
  const pendingGrnVoidCount = pendingGrnVoids.length;

  const pendingMarketGrnCount = useMemo(
    () => allGrns.filter((g) => g.status === 'Pending Auditor Approval').length,
    [allGrns]
  );

  const pendingHkWriteOffCount = useMemo(
    () => (state.housekeepingWriteOffs || []).filter((w) => w.status === 'Pending').length,
    [state.housekeepingWriteOffs]
  );

  const isNonSaleVoid = (sourceType: string) =>
    sourceType === 'Inventory' ||
    sourceType === 'Maintenance Store' ||
    sourceType === 'Housekeeping Inventory' ||
    sourceType === 'Fuel Ledger';

  const allVoidRequests = useMemo(
    () =>
      [...(state.voidRequests || [])].sort((a, b) =>
        (b.resolvedAt || b.createdAt).localeCompare(a.resolvedAt || a.createdAt)
      ),
    [state.voidRequests]
  );
  const pendingNonSaleVoids = useMemo(
    () =>
      allVoidRequests.filter(
        (v) => v.status === 'Pending Void' && isNonSaleVoid(v.sourceType)
      ),
    [allVoidRequests]
  );
  const pendingNonSaleVoidCount = pendingNonSaleVoids.length;
  const voidedGrns = useMemo(
    () => allGrns.filter((g) => g.status === 'Voided'),
    [allGrns]
  );
  const allVoidedEntries = useMemo(
    () => allVoidRequests.filter((v) => v.status === 'Voided'),
    [allVoidRequests]
  );

  const unverifiedUtilities = useMemo(
    () => (state.utilityLogs || []).filter((u) => !u.auditorVerified),
    [state.utilityLogs]
  );
  const repairsAwaitingAudit = useMemo(
    () => (state.maintenanceRepairs || []).filter((r) => r.status === 'Completed'),
    [state.maintenanceRepairs]
  );
  const auditStageMprs = useMemo(
    () =>
      (state.maintenancePurchaseRequests || []).filter(
        (m) =>
          m.status !== 'Rejected' &&
          m.status !== 'Approved' &&
          m.currentStage === 'Auditor'
      ),
    [state.maintenancePurchaseRequests]
  );
  const pendingMaintenanceCount =
    unverifiedUtilities.length + repairsAwaitingAudit.length + auditStageMprs.length;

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

  const mvStaffShiftOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const mv of state.inventoryMovements) {
      const sDate = mv.shiftDate || getLagosShiftDateFromIso(mv.createdAt, shiftToday);
      const sRef = mv.shiftRef || `24H-${sDate}`;
      const key = `${mv.staffName}__${sRef}`;
      if (!map.has(key)) map.set(key, `${mv.staffName} (${sRef})`);
    }
    return Array.from(map.entries()).map(([value, label]) => ({ value, label }));
  }, [state.inventoryMovements, shiftToday]);

  const filteredMovements = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return state.inventoryMovements.filter((mv) => {
      const mvDate = mv.shiftDate || getLagosShiftDateFromIso(mv.createdAt, shiftToday);
      if (shiftDateFilter && mvDate !== shiftDateFilter) return false;
      if (departmentFilter !== 'All' && mv.department !== departmentFilter) return false;
      if (mvItemFilter !== 'ALL' && mv.itemId !== mvItemFilter) return false;
      if (mvTypeFilter !== 'ALL' && mv.movementType !== mvTypeFilter) return false;
      if (mvDateFrom && mvDate < mvDateFrom) return false;
      if (mvDateTo && mvDate > mvDateTo) return false;
      if (mvStaffShiftFilter !== 'ALL') {
        const mvKey = `${mv.staffName}__${mv.shiftRef || `24H-${mvDate}`}`;
        if (mvKey !== mvStaffShiftFilter && mv.staffName !== mvStaffShiftFilter) return false;
      }
      if (q) {
        const hay = `${mv.itemName} ${mv.reference} ${mv.staffName} ${mv.movementType} ${mv.shiftRef || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    state.inventoryMovements,
    shiftDateFilter,
    departmentFilter,
    mvItemFilter,
    mvTypeFilter,
    mvDateFrom,
    mvDateTo,
    mvStaffShiftFilter,
    searchQuery,
    shiftToday,
  ]);

  // All-Department 24-Hour Shift Summary Rollup
  const departmentShiftMatrix = useMemo(() => {
    return ALL_SHIFT_DEPARTMENTS.map((dept) => {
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
  }, [state.shiftReports, state.ledgerTransactions, state.expenses, state.inventoryMovements, shiftDateFilter, shiftToday]);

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

    for (const grn of state.goodsReceivedNotes || []) {
      if (grn.status === 'Void Requested') {
        items.push({
          id: `exc_grn_${grn.id}`,
          category: 'Inventory Control',
          severity: 'High',
          department: 'Inventory',
          targetRef: grn.grnNumber,
          title: `GRN Void Authorization Required: ${grn.grnNumber} (${formatNgn(grn.totalValueNgn)})`,
          detail: `Requested by ${grn.voidRequest?.requestedByName || grn.createdByName}: ${grn.voidRequest?.reason || 'Store void request'}`,
          shiftDate: getLagosShiftDateFromIso(grn.voidRequest?.requestedAt || grn.createdAt),
        });
      }
    }

    for (const mpr of state.maintenancePurchaseRequests || []) {
      if (
        mpr.status !== 'Rejected' &&
        mpr.status !== 'Approved' &&
        mpr.currentStage === 'Auditor'
      ) {
        items.push({
          id: `exc_mpr_${mpr.id}`,
          category: 'General Audit',
          severity: mpr.urgency === 'Emergency' ? 'High' : 'Medium',
          department: 'Maintenance',
          targetRef: mpr.mprRef,
          title: `Maintenance PR Stage 1 Audit Review: ${mpr.itemName} (${formatNgn(mpr.estimatedTotalNgn)})`,
          detail: `${mpr.quantity} ${mpr.unit} requested by ${mpr.requestedByName} (${mpr.urgency})`,
          shiftDate: getLagosShiftDateFromIso(mpr.createdAt),
        });
      }
    }

    for (const ut of state.utilityLogs || []) {
      if (!ut.auditorVerified) {
        items.push({
          id: `exc_ut_${ut.id}`,
          category: 'General Audit',
          severity: 'Low',
          department: 'Maintenance',
          targetRef: ut.logRef,
          title: `Unverified ${ut.category} ${ut.entryType}: ${ut.quantityDelta} ${ut.unit}`,
          detail: `${ut.meterOrTankLabel} logged by ${ut.recordedByName} on ${ut.logDate}`,
          shiftDate: getLagosShiftDateFromIso(ut.createdAt, ut.logDate),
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
    state.goodsReceivedNotes,
    state.maintenancePurchaseRequests,
    state.utilityLogs,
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

  const handleResolveGrnVoid = async (
    grn: GoodsReceivedNote,
    decision: 'Approve' | 'Reject'
  ) => {
    const comment = (grnVoidComments[grn.id] || '').trim();
    if (decision === 'Reject' && comment.length < 4) {
      setFeedback({
        type: 'err',
        text: 'A mandatory comment (at least 4 characters) is required when rejecting a GRN void request.',
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await api.resolveGrnVoid(grn.id, { decision, comment: comment || undefined });
      setGrnVoidComments((prev) => ({ ...prev, [grn.id]: '' }));
      await onRefresh();
      setFeedback({
        type: 'ok',
        text:
          decision === 'Approve'
            ? `${grn.grnNumber} permanently marked Voided and Central Store stock reversed (VOID-${grn.grnNumber}).`
            : `GRN void request for ${grn.grnNumber} rejected. Document remains active in Central Store.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to process GRN void decision.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleResolveAuditVoid = async (
    id: string,
    decision: 'Voided' | 'Rejected'
  ) => {
    const note = (voidAuditNotes[id] || '').trim();
    if (decision === 'Rejected' && note.length < 3) {
      setFeedback({
        type: 'err',
        text: 'Enter a rejection comment (minimum 3 characters) before rejecting an Audit Void flag.',
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.resolveVoidRequest(id, {
        decision,
        adminNote: note || undefined,
      });
      setVoidAuditNotes((prev) => ({ ...prev, [id]: '' }));
      await onRefresh();
      setFeedback({
        type: 'ok',
        text:
          decision === 'Voided'
            ? `Audit Void ${res.voidRequest.voidRef} approved (${res.voidRequest.sourceType} · ${res.voidRequest.sourceRef}).`
            : `Audit Void flag ${res.voidRequest.voidRef} rejected and item retained.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to resolve Audit Void request.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyUtility = async (entry: UtilityLogEntry) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.verifyUtilityEntry(
        entry.id,
        (utilityComments[entry.id] || '').trim() || 'Verified by Internal Audit'
      );
      setUtilityComments((prev) => ({ ...prev, [entry.id]: '' }));
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Utility log ${entry.logRef} (${entry.category}) verified by Internal Audit.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to verify utility log.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyRepair = async (rep: MaintenanceRepairRecord) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.updateMaintenanceRepair(rep.id, {
        status: 'Verified by Audit',
        auditorComment: (repairComments[rep.id] || '').trim() || 'Work inspected and verified by Audit',
      });
      setRepairComments((prev) => ({ ...prev, [rep.id]: '' }));
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Repair job ${rep.repairRef} verified and closed by Internal Audit.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to verify repair record.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleReviewMaintenanceMpr = async (
    mpr: MaintenancePurchaseRequest,
    decision: 'Approve' | 'Reject'
  ) => {
    const comment = (mprComments[mpr.id] || '').trim();
    if (decision === 'Reject' && !comment) {
      setFeedback({
        type: 'err',
        text: 'Please provide an audit comment when rejecting a Maintenance Purchase Request.',
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await api.reviewMaintenancePurchaseRequest(mpr.id, {
        decision,
        comment: comment || (decision === 'Approve' ? 'Reviewed & cleared by Internal Audit' : ''),
      });
      setMprComments((prev) => ({ ...prev, [mpr.id]: '' }));
      await onRefresh();
      setFeedback({
        type: 'ok',
        text:
          decision === 'Approve'
            ? `${mpr.mprRef} approved by Audit and forwarded to General Manager.`
            : `${mpr.mprRef} rejected with audit comment.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to review Maintenance Purchase Request.',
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

      {/* Header & Section Tabs */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#A8802B]">
              Internal Control &amp; 24-Hour Shift Audit
            </p>
            <h2
              style={{ fontFamily: 'var(--font-display)' }}
              className="text-xl font-semibold text-[#0B192C]"
            >
              Internal Audit &amp; All-Department Shift Summary Dashboard
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              07:30 AM – 07:30 AM WAT shift settlements across all hotel departments, exceptions, stock write-offs, and audit trails.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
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

        <div className="flex flex-wrap items-center gap-6 border-t border-slate-100 pt-3 text-xs">
          <button
            type="button"
            onClick={() => setAuditSection('overview')}
            className={`pb-1.5 border-b-2 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              auditSection === 'overview'
                ? 'border-[#0B192C] text-[#0B192C]'
                : 'border-transparent text-slate-500 hover:text-[#0B192C]'
            }`}
          >
            Audit Overview &amp; Exceptions
          </button>
          <button
            type="button"
            onClick={() => setAuditSection('shift_summaries')}
            className={`pb-1.5 border-b-2 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              auditSection === 'shift_summaries'
                ? 'border-[#0B192C] text-[#0B192C]'
                : 'border-transparent text-slate-500 hover:text-[#0B192C]'
            }`}
          >
            All-Dept Shift Summaries ({state.shiftReports.length})
          </button>
          <button
            type="button"
            onClick={() => setAuditSection('damaged_stock')}
            className={`pb-1.5 border-b-2 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              auditSection === 'damaged_stock'
                ? 'border-[#0B192C] text-[#0B192C]'
                : pendingDamagedCount > 0
                  ? 'border-transparent text-amber-800 hover:text-amber-900'
                  : 'border-transparent text-slate-500 hover:text-[#0B192C]'
            }`}
          >
            Damaged &amp; Expired Write-Offs ({pendingDamagedCount})
          </button>
          <button
            type="button"
            onClick={() => setAuditSection('grn_voids')}
            className={`pb-1.5 border-b-2 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              auditSection === 'grn_voids'
                ? 'border-[#0B192C] text-[#0B192C]'
                : pendingGrnVoidCount > 0
                  ? 'border-transparent text-rose-700 hover:text-rose-800'
                  : 'border-transparent text-slate-500 hover:text-[#0B192C]'
            }`}
          >
            GRN Void Authorizations ({pendingGrnVoidCount})
          </button>
          <button
            type="button"
            onClick={() => setAuditSection('maintenance_audit')}
            className={`pb-1.5 border-b-2 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              auditSection === 'maintenance_audit'
                ? 'border-[#0B192C] text-[#0B192C]'
                : pendingMaintenanceCount > 0
                  ? 'border-transparent text-amber-800 hover:text-amber-900'
                  : 'border-transparent text-slate-500 hover:text-[#0B192C]'
            }`}
          >
            Maintenance &amp; Utilities Audit ({pendingMaintenanceCount})
          </button>
          <button
            type="button"
            onClick={() => setAuditSection('generators_store')}
            className={`pb-1.5 border-b-2 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              auditSection === 'generators_store'
                ? 'border-[#0B192C] text-[#0B192C]'
                : 'border-transparent text-slate-500 hover:text-[#0B192C]'
            }`}
          >
            Generators &amp; Store (Audit)
          </button>
          <button
            type="button"
            onClick={() => setAuditSection('void_register')}
            className={`pb-1.5 border-b-2 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              auditSection === 'void_register'
                ? 'border-[#0B192C] text-[#0B192C]'
                : pendingNonSaleVoidCount > 0
                  ? 'border-transparent text-rose-700 hover:text-rose-800'
                  : 'border-transparent text-slate-500 hover:text-[#0B192C]'
            }`}
          >
            Void Register ({pendingNonSaleVoidCount})
          </button>
          <button
            type="button"
            onClick={() => setAuditSection('market_grn_audit')}
            className={`pb-1.5 border-b-2 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              auditSection === 'market_grn_audit'
                ? 'border-[#0B192C] text-[#0B192C]'
                : pendingMarketGrnCount > 0
                  ? 'border-transparent text-amber-800 hover:text-amber-900'
                  : 'border-transparent text-slate-500 hover:text-[#0B192C]'
            }`}
          >
            Market List GRNs ({pendingMarketGrnCount})
          </button>
          <button
            type="button"
            onClick={() => setAuditSection('hk_writeoffs')}
            className={`pb-1.5 border-b-2 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              auditSection === 'hk_writeoffs'
                ? 'border-[#0B192C] text-[#0B192C]'
                : pendingHkWriteOffCount > 0
                  ? 'border-transparent text-amber-800 hover:text-amber-900'
                  : 'border-transparent text-slate-500 hover:text-[#0B192C]'
            }`}
          >
            HK Write-Offs ({pendingHkWriteOffCount})
          </button>
          <button
            type="button"
            onClick={() => setAuditSection('attachments')}
            className={`pb-1.5 border-b-2 font-semibold transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 ${
              auditSection === 'attachments'
                ? 'border-[#0B192C] text-[#0B192C]'
                : 'border-transparent text-slate-500 hover:text-[#0B192C]'
            }`}
          >
            <ImageIcon className="w-3.5 h-3.5 text-[#A8802B]" />
            Image Attachments Vault
          </button>
        </div>
      </div>

      {auditSection === 'overview' && pendingGrnVoidCount > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-amber-900">
            <ShieldAlert className="w-4 h-4 shrink-0 text-amber-700" />
            <span>
              <strong>{pendingGrnVoidCount} GRN Void Request{pendingGrnVoidCount === 1 ? '' : 's'}</strong>{' '}
              awaiting Internal Audit decision before Central Store stock reversal.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setAuditSection('grn_voids')}
            className="px-3 py-1.5 bg-[#0B192C] text-white font-semibold rounded cursor-pointer whitespace-nowrap"
          >
            Review GRN Void Queue →
          </button>
        </div>
      )}

      {auditSection === 'overview' && pendingMaintenanceCount > 0 && (
        <div className="bg-slate-50 border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-[#0B192C]">
            <ShieldAlert className="w-4 h-4 shrink-0 text-[#A8802B]" />
            <span>
              <strong>{pendingMaintenanceCount} Maintenance &amp; Utilities item{pendingMaintenanceCount === 1 ? '' : 's'}</strong>{' '}
              ({auditStageMprs.length} Purchase Requests, {unverifiedUtilities.length} Utility Logs, {repairsAwaitingAudit.length} Completed Repairs) awaiting Auditor review.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setAuditSection('maintenance_audit')}
            className="px-3 py-1.5 bg-[#0B192C] text-white font-semibold rounded cursor-pointer whitespace-nowrap"
          >
            Open Maintenance Audit →
          </button>
        </div>
      )}

      {auditSection === 'market_grn_audit' ? (
        <MarketListGrnPanel mode="audit" state={state} user={user} onRefresh={onRefresh} />
      ) : auditSection === 'hk_writeoffs' ? (
        <HousekeepingInventoryView approvalsOnly state={state} user={user} onRefresh={onRefresh} />
      ) : auditSection === 'generators_store' ? (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-lg px-5 py-4 text-xs">
            <h3 className="text-sm font-semibold text-[#0B192C]">
              Generator Registry &amp; Maintenance Store Item Control (Audit Exclusive)
            </h3>
            <p className="text-slate-500 mt-0.5">
              Adding/editing generators and editing Maintenance Store item metadata are locked out of the Maintenance Dashboard and managed exclusively here by Internal Audit. Stock quantities remain immutable and can only move via logged receipts/discharges or Audit Void.
            </p>
          </div>
          <MaintenanceGeneratorsAndStore
            mode="generators"
            auditMode
            state={state}
            user={user}
            onRefresh={onRefresh}
          />
          <MaintenanceGeneratorsAndStore
            mode="store"
            auditMode
            state={state}
            user={user}
            onRefresh={onRefresh}
          />
        </div>
      ) : auditSection === 'void_register' ? (
        <div className="space-y-6">
          {/* Pending Non-Sale Audit Void Flags */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Pending Non-Sale Audit Void Flags ({pendingNonSaleVoidCount})
                </h3>
                <p className="text-xs text-slate-500">
                  Inventory, Maintenance Store, Housekeeping Inventory, and Fuel Ledger void requests are approved exclusively by the Auditor.
                </p>
              </div>
              {user.role !== 'Auditor' && (
                <span className="text-[11px] font-medium text-amber-800">
                  Read-only: Only the Auditor role can approve or reject Non-Sale Audit Voids.
                </span>
              )}
            </div>

            {pendingNonSaleVoids.length === 0 ? (
              <div className="border border-slate-200 rounded p-5 text-center text-xs text-slate-500">
                No pending non-sale Audit Void requests at this time.
              </div>
            ) : (
              <div className="space-y-3">
                {pendingNonSaleVoids.map((vr) => (
                  <div
                    key={vr.id}
                    className="border border-amber-200 bg-amber-50/30 rounded-lg p-4 space-y-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="font-mono font-bold text-sm text-[#0B192C]">
                          {vr.voidRef} · {vr.sourceType} ({vr.sourceRef})
                        </p>
                        <p className="text-slate-600 mt-0.5">
                          Dept: <strong>{vr.department}</strong> · Flagged by{' '}
                          <strong>{vr.flaggedByName}</strong> ({vr.flaggedByRole}) ·{' '}
                          {formatLagosDateTime(vr.createdAt)}
                        </p>
                        <p className="text-slate-700 mt-1">
                          <strong>Reason:</strong> {vr.flagReason}
                        </p>
                      </div>
                      <div className="text-right font-mono tabular-nums">
                        <p className="text-sm font-bold text-[#0B192C]">
                          {formatNgn(vr.amountNgn)}
                        </p>
                        <span className="text-[10px] font-sans font-semibold text-amber-800">
                          Audit Void · Auditor
                        </span>
                      </div>
                    </div>

                    {user.role === 'Auditor' && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <input
                          type="text"
                          value={voidAuditNotes[vr.id] || ''}
                          onChange={(e) =>
                            setVoidAuditNotes((prev) => ({ ...prev, [vr.id]: e.target.value }))
                          }
                          placeholder="Audit verification comment (mandatory on reject)..."
                          className="flex-1 min-w-[240px] h-9 px-2.5 border border-slate-300 rounded bg-white"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleResolveAuditVoid(vr.id, 'Voided')}
                          className="inline-flex items-center gap-1.5 h-9 px-3.5 bg-rose-700 hover:bg-rose-800 text-white font-semibold rounded cursor-pointer whitespace-nowrap"
                        >
                          <Ban className="w-3.5 h-3.5" />
                          Approve Audit Void
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleResolveAuditVoid(vr.id, 'Rejected')}
                          className="h-9 px-3.5 border border-slate-300 bg-white hover:bg-slate-50 text-[#0B192C] font-semibold rounded cursor-pointer whitespace-nowrap"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* All Voided Transactions (Sales Finance Voids + Non-Sale Audit Voids) */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-[#0B192C]">
                All Voided Transactions Register ({allVoidedEntries.length + voidedGrns.length})
              </h3>
              <p className="text-xs text-slate-500">
                Unified immutable visibility across Sales Finance Voids (Accountant), Non-Sale Audit Voids (Auditor), and Voided GRNs.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-slate-500">
                    <th className="py-2 pr-3">Ref</th>
                    <th className="py-2 pr-3">Scope &amp; Channel</th>
                    <th className="py-2 pr-3">Department</th>
                    <th className="py-2 pr-3 text-right">Amount</th>
                    <th className="py-2 pr-3">Flagged By &amp; Reason</th>
                    <th className="py-2">Approved By &amp; Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {allVoidedEntries.length === 0 && voidedGrns.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-slate-400">
                        No voided transactions recorded yet.
                      </td>
                    </tr>
                  ) : (
                    <>
                      {allVoidedEntries.map((vr) => {
                        const nonSale = isNonSaleVoid(vr.sourceType);
                        return (
                          <tr key={vr.id} className="align-top">
                            <td className="py-2.5 pr-3 font-mono font-semibold text-[#0B192C] whitespace-nowrap">
                              {vr.voidRef}
                              <span className="block text-[10px] font-normal text-slate-400">
                                {formatLagosDateTime(vr.resolvedAt || vr.createdAt)}
                              </span>
                            </td>
                            <td className="py-2.5 pr-3">
                              <span
                                className={`font-semibold ${
                                  nonSale ? 'text-amber-800' : 'text-rose-700'
                                }`}
                              >
                                {nonSale ? 'Audit Void' : 'Finance Void'}
                              </span>
                              <span className="block text-[11px] text-slate-600">
                                {vr.sourceType} · {vr.sourceRef}
                              </span>
                            </td>
                            <td className="py-2.5 pr-3 text-slate-700">{vr.department}</td>
                            <td className="py-2.5 pr-3 text-right font-mono tabular-nums font-semibold text-rose-700 whitespace-nowrap">
                              {formatNgn(vr.amountNgn)}
                            </td>
                            <td className="py-2.5 pr-3 text-slate-600">
                              <span className="font-medium text-[#0B192C]">{vr.flaggedByName}:</span>{' '}
                              {vr.flagReason}
                            </td>
                            <td className="py-2.5 text-slate-600">
                              <span className="font-medium text-[#0B192C]">
                                {vr.reviewedByName} ({vr.reviewedByRole})
                              </span>
                              {vr.adminNote ? ` — ${vr.adminNote}` : ''}
                            </td>
                          </tr>
                        );
                      })}
                      {voidedGrns.map((grn) => (
                        <tr key={`grn_${grn.id}`} className="align-top bg-rose-50/20">
                          <td className="py-2.5 pr-3 font-mono font-semibold text-[#0B192C] whitespace-nowrap">
                            {grn.grnNumber}
                            <span className="block text-[10px] font-normal text-slate-400">
                              {formatLagosDateTime(grn.voidResolution?.resolvedAt || grn.createdAt)}
                            </span>
                          </td>
                          <td className="py-2.5 pr-3">
                            <span className="font-semibold text-amber-800">Audit Void (GRN)</span>
                            <span className="block text-[11px] text-slate-600">
                              Goods Received Note · {grn.supplierName}
                            </span>
                          </td>
                          <td className="py-2.5 pr-3 text-slate-700">Inventory</td>
                          <td className="py-2.5 pr-3 text-right font-mono tabular-nums font-semibold text-rose-700 whitespace-nowrap">
                            {formatNgn(grn.totalValueNgn)}
                          </td>
                          <td className="py-2.5 pr-3 text-slate-600">
                            <span className="font-medium text-[#0B192C]">
                              {grn.voidRequest?.requestedByName || grn.createdByName}:
                            </span>{' '}
                            {grn.voidRequest?.reason || 'GRN void request'}
                          </td>
                          <td className="py-2.5 text-slate-600">
                            <span className="font-medium text-[#0B192C]">
                              {grn.voidResolution?.actorName || 'Auditor'}
                            </span>
                            {grn.voidResolution?.comment ? ` — ${grn.voidResolution.comment}` : ''}
                          </td>
                        </tr>
                      ))}
                    </>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : auditSection === 'attachments' ? (
        <DepartmentAttachmentsView state={state} user={user} onRefresh={onRefresh} />
      ) : auditSection === 'maintenance_audit' ? (
        <div className="space-y-6">
          {/* 1. Stage 1 Maintenance Purchase Requests */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Stage 1 Maintenance Purchase Requests Awaiting Audit ({auditStageMprs.length})
                </h3>
                <p className="text-xs text-slate-500">
                  Maintenance Supervisor submits requests to Internal Audit first. Approved items forward to General Manager, then Accountant (Admin-Finance).
                </p>
              </div>
              {user.role !== 'Auditor' && (
                <span className="text-[11px] font-medium text-amber-800">
                  Read-only: Only the Auditor role can approve Stage 1 Maintenance PRs or verify utility/repair records.
                </span>
              )}
            </div>

            {auditStageMprs.length === 0 ? (
              <div className="border border-slate-200 rounded p-5 text-center text-xs text-slate-500">
                No Maintenance Purchase Requests awaiting Stage 1 Auditor approval.
              </div>
            ) : (
              <div className="space-y-3">
                {auditStageMprs.map((mpr) => (
                  <div
                    key={mpr.id}
                    className="border border-amber-200 bg-amber-50/30 rounded-lg p-4 space-y-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="font-mono font-bold text-sm text-[#0B192C]">
                          {mpr.mprRef} · {mpr.itemName} ({mpr.quantity} {mpr.unit})
                        </p>
                        <p className="text-slate-600 mt-0.5">
                          Category: {mpr.category} · Urgency: <strong>{mpr.urgency}</strong> · Needed:{' '}
                          <span className="font-mono">{mpr.dateNeeded}</span>
                          {mpr.vendorName ? ` · Vendor: ${mpr.vendorName}` : ''}
                        </p>
                        <p className="text-slate-600 mt-0.5">
                          Submitted by <strong>{mpr.requestedByName}</strong> · Reason: {mpr.reason}
                        </p>
                      </div>
                      <div className="text-right font-mono tabular-nums">
                        <p className="text-base font-bold text-[#0B192C]">
                          {formatNgn(mpr.estimatedTotalNgn)}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {formatNgn(mpr.estimatedUnitCostNgn)} / {mpr.unit}
                        </p>
                      </div>
                    </div>

                    {user.role === 'Auditor' && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <input
                          type="text"
                          value={mprComments[mpr.id] || ''}
                          onChange={(e) =>
                            setMprComments((prev) => ({ ...prev, [mpr.id]: e.target.value }))
                          }
                          placeholder="Audit verification comment (mandatory on rejection)..."
                          className="flex-1 min-w-[240px] h-9 px-2.5 border border-slate-300 rounded bg-white"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleReviewMaintenanceMpr(mpr, 'Approve')}
                          className="h-9 px-3.5 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold rounded cursor-pointer whitespace-nowrap"
                        >
                          Approve &amp; Forward to GM
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleReviewMaintenanceMpr(mpr, 'Reject')}
                          className="h-9 px-3.5 border border-rose-300 text-rose-700 hover:bg-rose-50 font-semibold rounded cursor-pointer whitespace-nowrap"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 2. Unverified Electricity, Cooking Gas & Generator Fuel Logs */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Utilities &amp; Fuel Logs Awaiting Audit Verification ({unverifiedUtilities.length})
              </h3>
              <p className="text-xs text-slate-500">
                Verify meter readings, cooking gas receipts/consumption, and generator fuel logs documented by the Maintenance Supervisor.
              </p>
            </div>

            {unverifiedUtilities.length === 0 ? (
              <div className="border border-slate-200 rounded p-5 text-center text-xs text-slate-500">
                All logged utility and fuel entries are verified by Audit.
              </div>
            ) : (
              <div className="divide-y divide-slate-200 border border-slate-200 rounded">
                {unverifiedUtilities.map((ut) => (
                  <div key={ut.id} className="p-3.5 text-xs space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="font-semibold text-[#0B192C]">
                          <span className="font-mono text-slate-500 mr-2">{ut.logRef}</span>
                          {ut.category} · {ut.entryType} ({ut.meterOrTankLabel})
                        </p>
                        <p className="text-slate-600 mt-0.5 font-mono tabular-nums">
                          Date: {ut.logDate} · Open: {ut.openingReading} → Close: {ut.closingReading} · Qty:{' '}
                          <strong>
                            {ut.quantityDelta} {ut.unit}
                          </strong>
                          {ut.runtimeHours ? ` · Runtime: ${ut.runtimeHours}h` : ''}
                        </p>
                        <p className="text-slate-500 mt-0.5">
                          Logged by {ut.recordedByName}
                          {ut.supplierOrSource ? ` · Source: ${ut.supplierOrSource}` : ''}
                          {ut.invoiceOrMeterRef ? ` · Ref: ${ut.invoiceOrMeterRef}` : ''}
                          {ut.notes ? ` · ${ut.notes}` : ''}
                        </p>
                      </div>
                      <div className="text-right font-mono tabular-nums">
                        <p className="font-bold text-[#0B192C]">{formatNgn(ut.totalCostNgn)}</p>
                        <p className="text-[11px] text-slate-500">
                          {formatNgn(ut.unitCostNgn)} / {ut.unit}
                        </p>
                      </div>
                    </div>

                    {ut.attachments && ut.attachments.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {ut.attachments.map((att, idx) => (
                          <button
                            key={att.id}
                            type="button"
                            onClick={() =>
                              setAuditLightbox({
                                images: (ut.attachments || [])
                                  .filter((a) => isAllowedRasterDataUrl(a.dataUrl))
                                  .map((a) => ({
                                    id: a.id,
                                    dataUrl: a.dataUrl,
                                    fileName: a.fileName,
                                    title: `${ut.category} ${ut.entryType} — ${ut.meterOrTankLabel}`,
                                    caption: a.caption || ut.notes,
                                    sourceRef: ut.logRef,
                                    department: 'Maintenance',
                                    uploadedByName: a.uploadedByName || ut.recordedByName,
                                    uploadedByRole: a.uploadedByRole,
                                    uploadedAt: a.uploadedAt || ut.createdAt,
                                  })),
                                index: idx,
                              })
                            }
                            className="w-14 h-14 rounded border border-slate-300 overflow-hidden hover:border-[#C59B43] cursor-pointer bg-slate-100"
                            title={att.caption || att.fileName}
                          >
                            <img
                              src={att.dataUrl}
                              alt={att.caption || att.fileName}
                              className="w-full h-full object-cover"
                            />
                          </button>
                        ))}
                      </div>
                    )}

                    {user.role === 'Auditor' && (
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={utilityComments[ut.id] || ''}
                          onChange={(e) =>
                            setUtilityComments((prev) => ({ ...prev, [ut.id]: e.target.value }))
                          }
                          placeholder="Optional audit verification note (meter check, invoice match)..."
                          className="flex-1 min-w-[220px] h-8 px-2.5 border border-slate-300 rounded bg-white"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleVerifyUtility(ut)}
                          className="h-8 px-3 bg-[#0B192C] hover:bg-[#132844] text-white font-semibold rounded cursor-pointer whitespace-nowrap"
                        >
                          Verify Utility Entry
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 3. Completed Facility Repairs Awaiting Audit Closeout */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Completed Facility Repairs Awaiting Audit Sign-Off ({repairsAwaitingAudit.length})
              </h3>
              <p className="text-xs text-slate-500">
                Inspect completed maintenance works and parts/labor charges before final audit closeout.
              </p>
            </div>

            {repairsAwaitingAudit.length === 0 ? (
              <div className="border border-slate-200 rounded p-5 text-center text-xs text-slate-500">
                No completed maintenance repair records awaiting Audit verification.
              </div>
            ) : (
              <div className="divide-y divide-slate-200 border border-slate-200 rounded">
                {repairsAwaitingAudit.map((rep) => (
                  <div key={rep.id} className="p-3.5 text-xs space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="font-semibold text-[#0B192C]">
                          <span className="font-mono text-slate-500 mr-2">{rep.repairRef}</span>
                          {rep.assetOrLocation} · {rep.category} ({rep.priority})
                        </p>
                        <p className="text-slate-600 mt-0.5">Issue: {rep.issueDescription}</p>
                        <p className="text-slate-600 mt-0.5">
                          Action Taken: {rep.actionTaken || '—'} · Technician: {rep.technicianName || 'In-house'}
                        </p>
                      </div>
                      <div className="text-right font-mono tabular-nums">
                        <p className="font-bold text-[#0B192C]">{formatNgn(rep.totalCostNgn)}</p>
                        <p className="text-[11px] text-slate-500">
                          Parts {formatNgn(rep.partsCostNgn)} · Labor {formatNgn(rep.laborCostNgn)}
                        </p>
                      </div>
                    </div>

                    {rep.attachments && rep.attachments.length > 0 && (
                      <div className="space-y-1">
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 inline-flex items-center gap-1">
                          <ImageIcon className="w-3 h-3 text-[#A8802B]" />
                          Attached Repair Evidence ({rep.attachments.length})
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {rep.attachments.map((att, idx) => (
                            <button
                              key={att.id}
                              type="button"
                              onClick={() =>
                                setAuditLightbox({
                                  images: (rep.attachments || [])
                                    .filter((a) => isAllowedRasterDataUrl(a.dataUrl))
                                    .map((a) => ({
                                      id: a.id,
                                      dataUrl: a.dataUrl,
                                      fileName: a.fileName,
                                      title: `${rep.assetOrLocation} (${rep.category})`,
                                      caption: a.caption || rep.issueDescription,
                                      sourceRef: rep.repairRef,
                                      department: 'Maintenance',
                                      uploadedByName: a.uploadedByName || rep.reportedByName,
                                      uploadedByRole: a.uploadedByRole,
                                      uploadedAt: a.uploadedAt || rep.createdAt,
                                      status: rep.status,
                                    })),
                                  index: idx,
                                })
                              }
                              className="w-16 h-16 rounded border border-slate-300 overflow-hidden hover:border-[#C59B43] cursor-pointer bg-slate-100"
                              title={att.caption || att.fileName}
                            >
                              <img
                                src={att.dataUrl}
                                alt={att.caption || att.fileName}
                                className="w-full h-full object-cover"
                              />
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {user.role === 'Auditor' && (
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={repairComments[rep.id] || ''}
                          onChange={(e) =>
                            setRepairComments((prev) => ({ ...prev, [rep.id]: e.target.value }))
                          }
                          placeholder="Audit inspection comment..."
                          className="flex-1 min-w-[220px] h-8 px-2.5 border border-slate-300 rounded bg-white"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleVerifyRepair(rep)}
                          className="h-8 px-3 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold rounded cursor-pointer whitespace-nowrap"
                        >
                          Verify &amp; Close Repair
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : auditSection === 'grn_voids' ? (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Pending GRN Void Requests ({pendingGrnVoidCount})
                </h3>
                <p className="text-xs text-slate-500">
                  Only the Internal Auditor can authorize voiding an issued Goods Received Note. Approval permanently voids the GRN (sequential number is never reused) and executes a Central Store stock reversal.
                </p>
              </div>
              {user.role !== 'Auditor' && (
                <span className="text-[11px] font-medium text-amber-800">
                  Read-only: Only the Auditor role can approve or reject GRN void requests.
                </span>
              )}
            </div>

            {pendingGrnVoids.length === 0 ? (
              <div className="border border-slate-200 rounded p-6 text-center text-xs text-slate-500">
                No pending Goods Received Note (GRN) void requests at this time.
              </div>
            ) : (
              <div className="space-y-4">
                {pendingGrnVoids.map((grn) => (
                  <div key={grn.id} className="border border-amber-200 bg-amber-50/30 rounded-lg p-4 space-y-3 text-xs">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="font-mono font-bold text-sm text-[#0B192C]">
                          {grn.grnNumber} · {grn.supplierName}
                        </p>
                        <p className="text-slate-600 mt-0.5">
                          Issued {formatLagosDateTime(grn.createdAt)} by{' '}
                          <strong>{grn.createdByName}</strong> ({grn.source}
                          {grn.purchaseRequestRef ? ` · ${grn.purchaseRequestRef}` : ''})
                        </p>
                        <p className="text-amber-900 mt-1">
                          <strong>Void Requested By {grn.voidRequest?.requestedByName || 'Storekeeper'}</strong>
                          {grn.voidRequest?.requestedAt ? ` (${formatLagosDateTime(grn.voidRequest.requestedAt)})` : ''}:{' '}
                          {grn.voidRequest?.reason}
                        </p>
                      </div>
                      <div className="text-right font-mono tabular-nums">
                        <p className="text-[11px] text-slate-500">Receipt Total</p>
                        <p className="text-base font-bold text-[#0B192C]">{formatNgn(grn.totalValueNgn)}</p>
                        <p className="text-[11px] text-slate-500">+{grn.totalUnits} units</p>
                      </div>
                    </div>

                    <div className="overflow-x-auto border border-slate-200 rounded bg-white">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 text-left text-slate-500 bg-slate-50">
                            <th className="py-2 px-3">SKU</th>
                            <th className="py-2 px-3">Item &amp; Dept</th>
                            <th className="py-2 px-3 text-right">Qty Received</th>
                            <th className="py-2 px-3 text-right">Current Store Bal</th>
                            <th className="py-2 px-3 text-right">Unit Cost</th>
                            <th className="py-2 px-3 text-right">Line Value</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {grn.items.map((ln, idx) => {
                            const invItem = state.inventoryItems.find((i) => i.id === ln.itemId);
                            const currStore = invItem?.storeStock ?? invItem?.currentStock ?? 0;
                            const insufficientForReversal = currStore < ln.quantity;
                            return (
                              <tr key={`${grn.id}_v_${idx}`}>
                                <td className="py-2 px-3 font-mono text-slate-500">{ln.sku}</td>
                                <td className="py-2 px-3 font-medium text-[#0B192C]">
                                  {ln.itemName} <span className="text-slate-400">({ln.department})</span>
                                </td>
                                <td className="py-2 px-3 text-right font-mono tabular-nums">
                                  +{ln.quantity} {ln.unit}
                                </td>
                                <td
                                  className={`py-2 px-3 text-right font-mono tabular-nums font-semibold ${
                                    insufficientForReversal ? 'text-rose-700' : 'text-emerald-700'
                                  }`}
                                >
                                  {currStore} {ln.unit}
                                  {insufficientForReversal ? ' (Insufficient to reverse)' : ''}
                                </td>
                                <td className="py-2 px-3 text-right font-mono tabular-nums">
                                  {formatNgn(ln.unitCostNgn)}
                                </td>
                                <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-[#0B192C]">
                                  {formatNgn(ln.lineTotalNgn)}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {user.role === 'Auditor' && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <input
                          type="text"
                          value={grnVoidComments[grn.id] || ''}
                          onChange={(e) =>
                            setGrnVoidComments((prev) => ({ ...prev, [grn.id]: e.target.value }))
                          }
                          placeholder="Audit decision comment (mandatory for rejection, optional on approval)"
                          className="flex-1 min-w-[260px] h-9 px-2.5 border border-slate-300 rounded bg-white"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleResolveGrnVoid(grn, 'Approve')}
                          className="h-9 px-3.5 bg-rose-700 hover:bg-rose-800 disabled:bg-slate-200 disabled:text-slate-500 text-white font-semibold rounded cursor-pointer whitespace-nowrap"
                        >
                          Approve Void &amp; Reverse Store Stock
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleResolveGrnVoid(grn, 'Reject')}
                          className="h-9 px-3.5 border border-slate-300 bg-white hover:bg-slate-50 text-[#0B192C] font-semibold rounded cursor-pointer whitespace-nowrap"
                        >
                          Reject Void Request
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Complete Sequential GRN Audit Ledger ({allGrns.length})
              </h3>
              <p className="text-xs text-slate-500">
                Full chronological record of Issued, Void Requested, and Voided Goods Received Notes.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-slate-500">
                    <th className="py-2 pr-2 w-7" aria-label="Expand GRN audit trail" />
                    <th className="py-2 pr-3">GRN #</th>
                    <th className="py-2 pr-3">Supplier &amp; Source</th>
                    <th className="py-2 pr-3">Received By</th>
                    <th className="py-2 pr-3 text-right">Units</th>
                    <th className="py-2 pr-3 text-right">Value</th>
                    <th className="py-2">Status &amp; Audit Decision</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {allGrns.map((grn) => {
                    const open = expandedGrnId === grn.id;
                    const isVoided = grn.status === 'Voided';
                    return (
                      <React.Fragment key={grn.id}>
                        <tr className={`h-10 ${isVoided ? 'bg-rose-50/30' : ''}`}>
                          <td className="py-2 pr-2">
                            <button
                              type="button"
                              onClick={() => setExpandedGrnId(open ? null : grn.id)}
                              className="p-1 text-slate-500 hover:text-[#0B192C] cursor-pointer"
                            >
                              {open ? (
                                <ChevronDown className="w-4 h-4" />
                              ) : (
                                <ChevronRight className="w-4 h-4" />
                              )}
                            </button>
                          </td>
                          <td className="py-2 pr-3 font-mono font-semibold text-[#0B192C] whitespace-nowrap">
                            <span className={isVoided ? 'line-through text-slate-400' : ''}>
                              {grn.grnNumber}
                            </span>
                            <span className="block text-[10px] font-normal text-slate-400">
                              {formatLagosDateTime(grn.createdAt)}
                            </span>
                          </td>
                          <td className="py-2 pr-3 text-slate-700">
                            {grn.supplierName}
                            <span className="block text-[10px] text-slate-400">
                              {grn.source}{grn.purchaseRequestRef ? ` · ${grn.purchaseRequestRef}` : ''}
                            </span>
                          </td>
                          <td className="py-2 pr-3 text-slate-600">{grn.createdByName}</td>
                          <td
                            className={`py-2 pr-3 text-right font-mono tabular-nums ${
                              isVoided ? 'line-through text-slate-400' : ''
                            }`}
                          >
                            +{grn.totalUnits}
                          </td>
                          <td
                            className={`py-2 pr-3 text-right font-mono tabular-nums font-semibold ${
                              isVoided ? 'line-through text-slate-400' : 'text-[#0B192C]'
                            }`}
                          >
                            {formatNgn(grn.totalValueNgn)}
                          </td>
                          <td className="py-2">
                            <span
                              className={`font-semibold ${
                                grn.status === 'Issued'
                                  ? 'text-emerald-700'
                                  : grn.status === 'Void Requested'
                                    ? 'text-amber-700'
                                    : 'text-rose-700'
                              }`}
                            >
                              {grn.status}
                            </span>
                            {grn.voidResolution && (
                              <span className="block text-[10px] text-slate-500">
                                Audit: {grn.voidResolution.actorName} ({grn.voidResolution.decision})
                                {grn.voidResolution.comment ? ` — ${grn.voidResolution.comment}` : ''}
                              </span>
                            )}
                          </td>
                        </tr>
                        {open && (
                          <tr className="bg-slate-50/70">
                            <td colSpan={7} className="px-6 py-3 space-y-2 text-[11px]">
                              <div className="divide-y divide-slate-100 border border-slate-200 rounded bg-white">
                                {grn.items.map((ln, idx) => (
                                  <div key={`${grn.id}_al_${idx}`} className="px-3 py-1.5 flex justify-between">
                                    <span>
                                      <strong>{ln.itemName}</strong> ({ln.sku}) · {ln.department}
                                    </span>
                                    <span className="font-mono tabular-nums">
                                      +{ln.quantity} {ln.unit} ({ln.previousStoreStock} → {ln.newStoreStock}) ·{' '}
                                      {formatNgn(ln.lineTotalNgn)}
                                    </span>
                                  </div>
                                ))}
                              </div>
                              {grn.voidResolution?.reversalMovementRefs &&
                                grn.voidResolution.reversalMovementRefs.length > 0 && (
                                  <p className="font-mono text-rose-700">
                                    Reversal Movement IDs: {grn.voidResolution.reversalMovementRefs.join(', ')}
                                  </p>
                                )}
                              {grn.auditTrail && grn.auditTrail.length > 0 && (
                                <div className="divide-y divide-slate-100 border border-slate-200 rounded bg-white">
                                  {grn.auditTrail.map((entry, idx) => (
                                    <div key={`${grn.id}_hist_${idx}`} className="px-3 py-1.5 flex justify-between gap-2">
                                      <span>
                                        <strong>{entry.action}</strong> by {entry.actorName} ({entry.actorRole})
                                        {entry.note ? ` — ${entry.note}` : ''}
                                      </span>
                                      <span className="font-mono text-slate-400">
                                        {formatLagosDateTime(entry.createdAt)}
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
        </div>
      ) : auditSection === 'damaged_stock' ? (
        <DamagedStockView state={state} user={user} onRefresh={onRefresh} />
      ) : auditSection === 'shift_summaries' ? (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Departmental 24-Hour Shift Summary Matrix ({shiftDateFilter || 'All Dates'})
                </h3>
                <p className="text-xs text-slate-500">
                  Side-by-side cash drawer, ledger revenue, corporate/complimentary volume, expenses, and shift reconciliation status across every hotel department.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <input
                  type="date"
                  value={shiftDateFilter}
                  onChange={(e) => setShiftDateFilter(e.target.value)}
                  className="h-8 px-2.5 border border-slate-300 rounded font-mono bg-white"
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
                  onClick={() =>
                    exportToExcel(
                      `gladmann_dept_shift_summary_${shiftDateFilter || 'all'}`,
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
                      ],
                      departmentShiftMatrix
                    )
                  }
                  className="inline-flex items-center gap-1.5 h-8 px-3 border border-slate-300 rounded font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                  Export Matrix
                </button>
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
                    <th className="py-2.5 px-4 font-semibold text-right">Audit Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                  {departmentShiftMatrix.map((row) => (
                    <tr key={row.department} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4 font-sans font-semibold text-[#0B192C]">
                        {row.department}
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
                      <td className="py-2.5 px-4 text-right font-sans">
                        {row.shiftsCount === 0 ? (
                          <span className="text-slate-400">
                            {row.mvCount > 0 ? `${row.mvCount} stock moves` : 'Ledger-only'}
                          </span>
                        ) : (
                          <span className={row.pendingCount > 0 ? 'font-semibold text-amber-700' : 'font-semibold text-emerald-700'}>
                            {row.reconciledCount} verified · {row.pendingCount} pending
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <ShiftRecordsPanel state={state} user={user} scope="all" onRefresh={onRefresh} />
          <ShiftSummaryReport state={state} user={user} />
        </div>
      ) : (
        <>
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            {/* KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4 text-xs">
          <div className="p-3.5 border border-slate-200 rounded bg-white">
            <p className="text-[11px] uppercase tracking-wider text-slate-500">Audited Revenue</p>
            <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
              {formatNgn(auditMetrics.ledgerRevenue)}
            </p>
            <p className="text-[11px] text-slate-500 font-mono mt-0.5">
              Exp {formatNgn(auditMetrics.expensesTotal)}
            </p>
          </div>
          <div className="p-3.5 border border-slate-200 rounded bg-white">
            <p className="text-[11px] uppercase tracking-wider text-slate-500">Shift Net Variance</p>
            <p
              className={`text-lg font-bold font-mono tabular-nums mt-1 ${
                auditMetrics.shiftVarianceTotal === 0 ? 'text-emerald-700' : 'text-rose-700'
              }`}
            >
              {formatNgn(auditMetrics.shiftVarianceTotal)}
            </p>
            <p className="text-[11px] text-slate-500 font-mono mt-0.5">
              {auditMetrics.awaitingAuditSignoff} awaiting sign-off
            </p>
          </div>
          <div className="p-3.5 border border-slate-200 rounded bg-white">
            <p className="text-[11px] uppercase tracking-wider text-slate-500">Pending Folio Queue</p>
            <p className="text-lg font-bold font-mono tabular-nums text-amber-700 mt-1">
              {formatNgn(auditMetrics.pendingFolioTotal)}
            </p>
            <p className="text-[11px] text-slate-500 font-mono mt-0.5">
              {state.pendingFolioCharges.filter((c) => c.status === 'Pending Front Desk Receipt').length} unposted charges
            </p>
          </div>
          <div className="p-3.5 border border-slate-200 rounded bg-white">
            <p className="text-[11px] uppercase tracking-wider text-slate-500">Discounts &amp; Refunds</p>
            <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
              {formatNgn(auditMetrics.discountsAndRefunds)}
            </p>
            <p className="text-[11px] text-slate-500 font-mono mt-0.5">
              {state.approvals.filter((a) => a.status === 'Pending').length} pending approvals
            </p>
          </div>
          <div className="p-3.5 border border-slate-200 rounded bg-white col-span-2 lg:col-span-1">
            <p className="text-[11px] uppercase tracking-wider text-slate-500">Control Findings</p>
            <p className="text-lg font-bold font-mono tabular-nums text-rose-700 mt-1">
              {auditMetrics.openFindingsCount} open · {liveExceptions.length} live
            </p>
            <p className="text-[11px] text-slate-500 font-mono mt-0.5">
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

      {/* All-Department Shift Summary Matrix (Quick Overview) */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#0B192C]">
              All-Department Shift Summary Rollup ({shiftDateFilter || 'All 24h Shifts'})
            </h3>
            <p className="text-xs text-slate-500">
              Click any department row to scope the audit view, or open Full Shift Summaries for itemized sales and reconciliation.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setAuditSection('shift_summaries')}
            className="text-xs font-semibold text-[#0B192C] hover:text-[#A8802B] underline cursor-pointer whitespace-nowrap"
          >
            Open Full Shift Summaries →
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                <th className="py-2 px-4 font-medium">Department</th>
                <th className="py-2 px-3 font-medium text-right">Shifts</th>
                <th className="py-2 px-3 font-medium text-right">Expected</th>
                <th className="py-2 px-3 font-medium text-right">Declared</th>
                <th className="py-2 px-3 font-medium text-right">Variance</th>
                <th className="py-2 px-3 font-medium text-right">Revenue</th>
                <th className="py-2 px-3 font-medium text-right">Expenses</th>
                <th className="py-2 px-4 font-medium text-right">Sign-Off</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {departmentShiftMatrix.map((row) => {
                const isSelected = departmentFilter === row.department;
                return (
                  <tr
                    key={row.department}
                    onClick={() => setDepartmentFilter(isSelected ? 'All' : row.department)}
                    className={`cursor-pointer transition-colors ${
                      isSelected ? 'bg-slate-100/80' : 'hover:bg-slate-50'
                    }`}
                  >
                    <td className="py-2 px-4 font-sans font-semibold text-[#0B192C]">
                      {row.department}
                    </td>
                    <td className="py-2 px-3 text-right">{row.shiftsCount}</td>
                    <td className="py-2 px-3 text-right">{formatNgn(row.expectedDrawer)}</td>
                    <td className="py-2 px-3 text-right">{formatNgn(row.declaredDrawer)}</td>
                    <td
                      className={`py-2 px-3 text-right font-semibold ${
                        row.varianceNgn === 0 ? 'text-emerald-700' : 'text-rose-700'
                      }`}
                    >
                      {formatNgn(row.varianceNgn)}
                    </td>
                    <td className="py-2 px-3 text-right font-semibold text-[#0B192C]">
                      {formatNgn(row.ledgerRevNgn)}
                    </td>
                    <td className="py-2 px-3 text-right text-rose-700">
                      {formatNgn(row.expensesNgn)}
                    </td>
                    <td className="py-2 px-4 text-right font-sans">
                      {row.shiftsCount === 0 ? (
                        <span className="text-slate-400">
                          {row.mvCount > 0 ? `${row.mvCount} moves` : 'Ledger-only'}
                        </span>
                      ) : (
                        <span className={row.pendingCount > 0 ? 'font-semibold text-amber-700' : 'font-semibold text-emerald-700'}>
                          {row.reconciledCount}/{row.shiftsCount} reconciled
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
                  const sevTextClass =
                    ex.severity === 'High'
                      ? 'text-rose-700'
                      : ex.severity === 'Medium'
                        ? 'text-amber-700'
                        : 'text-slate-600';

                  return (
                    <div
                      key={ex.id}
                      className="py-2.5 border-b border-slate-100 last:border-b-0 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-[#0B192C]">
                          {ex.targetRef} · {ex.department}
                        </span>
                        <span className={`text-[11px] font-semibold uppercase tracking-wide ${sevTextClass}`}>
                          {ex.severity}
                        </span>
                      </div>
                      <p className="font-semibold text-[#0B192C]">{ex.title}</p>
                      <p className="text-slate-600">{ex.detail}</p>
                      {canMutateAudit && (
                        <div className="pt-0.5">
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
                    <th className="py-2 pr-1.5 w-6" aria-label="Expand shift" />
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
                    const isShiftExpanded = expandedShiftId === sh.id;
                    const statusTextClass =
                      sh.status === 'Reconciled' || sh.status === 'Reviewed'
                        ? 'text-emerald-700'
                        : sh.status === 'Submitted'
                          ? 'text-sky-700'
                          : 'text-amber-700';

                    return (
                      <React.Fragment key={sh.id}>
                        <tr
                          onClick={() => setExpandedShiftId(isShiftExpanded ? null : sh.id)}
                          className="align-middle hover:bg-slate-50/70 cursor-pointer"
                        >
                          <td className="py-2.5 pr-1.5 text-slate-400">
                            {isShiftExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                          </td>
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
                            <div className="inline-flex items-center gap-2 justify-end">
                              <span className={`text-[11px] font-semibold ${statusTextClass}`}>
                                {sh.status}
                              </span>
                              {canMutateAudit && sh.status === 'Submitted' && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleReconcileShift(sh);
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#0B192C] text-white rounded text-[11px] font-medium hover:bg-[#132844] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                                >
                                  <CheckCircle2 className="w-3 h-3" />
                                  Reconcile
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {isShiftExpanded && (
                          <tr className="bg-[#F8F9FA]">
                            <td colSpan={7} className="px-6 py-3 text-[11px] text-slate-600 space-y-1">
                              <div className="flex flex-wrap gap-x-6 gap-y-1 font-mono tabular-nums">
                                <span>Cash: Exp {formatNgn(sh.expectedCashNgn)} / Dec {formatNgn(sh.declaredCashNgn)}</span>
                                <span>POS: Exp {formatNgn(sh.expectedPosNgn)} / Dec {formatNgn(sh.declaredPosNgn)}</span>
                                <span>Transfer: Exp {formatNgn(sh.expectedTransferNgn)} / Dec {formatNgn(sh.declaredTransferNgn)}</span>
                                {(sh.expectedCorporateNgn || 0) > 0 && (
                                  <span>Corporate Account: {formatNgn(sh.expectedCorporateNgn || 0)}</span>
                                )}
                              </div>
                              {sh.notes && <p className="text-slate-600">Shift Notes: {sh.notes}</p>}
                              {sh.reviewComment && <p className="text-[#0B192C]">Review Note: {sh.reviewComment}</p>}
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
              <div className="divide-y divide-slate-100">
                {filteredFindings.map((f) => {
                  const statusTone =
                    f.status === 'Cleared'
                      ? 'text-emerald-700'
                      : f.status === 'Escalated'
                        ? 'text-rose-700'
                        : 'text-amber-700';
                  const open = expandedFindingId === f.id;

                  return (
                    <div
                      key={f.id}
                      className="py-3 text-xs space-y-2"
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
                        <div className="flex items-center gap-2 text-[11px] font-semibold">
                          <span className="text-slate-600">{f.severity}</span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className={statusTone}>{f.status}</span>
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
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2 text-xs">
              <select
                value={mvItemFilter}
                onChange={(e) => setMvItemFilter(e.target.value)}
                aria-label="Audit filter stock movements by item"
                className="h-9 px-2.5 border border-slate-300 rounded bg-white"
              >
                <option value="ALL">All Items ({state.inventoryItems.length})</option>
                {state.inventoryItems.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.sku} · {it.name}
                  </option>
                ))}
              </select>
              <input
                type="date"
                value={mvDateFrom}
                onChange={(e) => setMvDateFrom(e.target.value)}
                aria-label="Audit filter movement date from"
                className="h-9 px-2.5 border border-slate-300 rounded bg-white font-mono"
              />
              <input
                type="date"
                value={mvDateTo}
                onChange={(e) => setMvDateTo(e.target.value)}
                aria-label="Audit filter movement date to"
                className="h-9 px-2.5 border border-slate-300 rounded bg-white font-mono"
              />
              <select
                value={mvStaffShiftFilter}
                onChange={(e) => setMvStaffShiftFilter(e.target.value)}
                aria-label="Audit filter movements by issued shift or staff"
                className="h-9 px-2.5 border border-slate-300 rounded bg-white"
              >
                <option value="ALL">All Shifts &amp; Staff</option>
                {mvStaffShiftOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <select
                value={mvTypeFilter}
                onChange={(e) => setMvTypeFilter(e.target.value)}
                aria-label="Audit filter movements by type"
                className="h-9 px-2.5 border border-slate-300 rounded bg-white"
              >
                <option value="ALL">All Types</option>
                <option value="Restock">Restock</option>
                <option value="Store Release">Store Release</option>
                <option value="Requisition">Requisition</option>
                <option value="Deduction">Deduction</option>
                <option value="Adjustment">Adjustment</option>
                <option value="Write-Off">Write-Off</option>
              </select>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    exportToExcel(
                      `gladmann_audit_movements_${shiftToday}`,
                      'Audit Stock Movements',
                      [
                        { header: 'Reference', value: (m) => m.reference },
                        { header: 'Shift Date', value: (m) => m.shiftDate || getLagosShiftDateFromIso(m.createdAt, shiftToday) },
                        { header: 'Issued Shift', value: (m) => m.shiftRef || `24H-${m.shiftDate || getLagosShiftDateFromIso(m.createdAt, shiftToday)}` },
                        { header: 'Staff', value: (m) => m.staffName },
                        { header: 'Issued To', value: (m) => m.issuedTo || m.department },
                        { header: 'Item', value: (m) => m.itemName },
                        { header: 'Department', value: (m) => m.department },
                        { header: 'Type', value: (m) => m.movementType },
                        { header: 'Delta', value: (m) => m.quantityDelta },
                        { header: 'New Balance', value: (m) => m.newStock },
                      ],
                      filteredMovements
                    )
                  }
                  className="flex-1 inline-flex items-center justify-center gap-1 h-9 px-2.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                  Excel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMvItemFilter('ALL');
                    setMvDateFrom('');
                    setMvDateTo('');
                    setMvStaffShiftFilter('ALL');
                    setMvTypeFilter('ALL');
                  }}
                  className="h-9 px-2.5 border border-slate-300 rounded text-xs text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Reset
                </button>
              </div>
            </div>

            <div className="overflow-x-auto max-h-80 overflow-y-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-slate-500">
                    <th className="py-2 pr-2 font-medium">Reference</th>
                    <th className="py-2 px-2 font-medium">24h Shift Date</th>
                    <th className="py-2 px-2 font-medium">Item &amp; Department</th>
                    <th className="py-2 px-2 font-medium">Issued Shift / Staff</th>
                    <th className="py-2 px-2 font-medium">Location / Type</th>
                    <th className="py-2 px-2 font-medium text-right">Delta</th>
                    <th className="py-2 pl-2 font-medium text-right">Stock After</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredMovements.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-slate-400">
                        No stock movements match the selected filters.
                      </td>
                    </tr>
                  ) : (
                    filteredMovements.map((mv) => {
                      const mvDate = mv.shiftDate || getLagosShiftDateFromIso(mv.createdAt, shiftToday);
                      const mvShift = mv.shiftRef || `24H-${mvDate}`;
                      return (
                        <tr key={mv.id} className="h-10">
                          <td className="py-2 pr-2 font-mono font-semibold text-[#0B192C]">
                            {mv.reference}
                          </td>
                          <td className="py-2 px-2 font-mono text-slate-600 whitespace-nowrap">
                            {mvDate}
                          </td>
                          <td className="py-2 px-2">
                            <span className="font-medium text-[#0B192C]">{mv.itemName}</span>
                            <span className="block text-[11px] text-slate-500">
                              {mv.department}{mv.issuedTo ? ` · To: ${mv.issuedTo}` : ''}
                            </span>
                          </td>
                          <td className="py-2 px-2">
                            <span className="font-medium text-[#0B192C]">{mv.staffName}</span>
                            <span className="block font-mono text-[11px] text-slate-500">{mvShift}</span>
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
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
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
                        className={`text-[11px] font-semibold ${
                          r.result === 'Granted' ? 'text-emerald-700' : 'text-rose-700'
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

      {auditLightbox && (
        <ImageLightbox
          images={auditLightbox.images}
          initialIndex={auditLightbox.index}
          onClose={() => setAuditLightbox(null)}
        />
      )}
    </div>
  );
};
