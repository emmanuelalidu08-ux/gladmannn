import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileSpreadsheet,
  Flame,
  Fuel,
  Image as ImageIcon,
  Plus,
  Printer,
  ShieldCheck,
  ShoppingCart,
  Trash2,
  Upload,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import { api } from '../../lib/api';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import { formatLagosDateTime, formatNgn, getLagosToday } from '../../lib/format';
import {
  isAllowedRasterDataUrl,
  prepareMultipleImages,
  type PreparedImageAttachment,
} from '../../lib/imageUpload';
import type {
  MaintenancePurchaseRequest,
  MaintenanceRepairRecord,
  ManagementStateSnapshot,
  StaffUser,
  UtilityCategory,
  UtilityLogEntry,
} from '../../types/hotel';
import { ImageLightbox, type LightboxImageItem } from './ImageLightbox';
import { MaintenanceGeneratorsAndStore } from './MaintenanceGeneratorsAndStore';

interface MaintenanceViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

const REPAIR_CATEGORIES: MaintenanceRepairRecord['category'][] = [
  'Electrical',
  'Plumbing',
  'HVAC & Cooling',
  'Generator & Power',
  'Kitchen & Gas',
  'Carpentry & Civil',
  'Other',
];

const MPR_CATEGORIES: MaintenancePurchaseRequest['category'][] = [
  'Generator Fuel',
  'Cooking Gas',
  'Electricity & Electrical',
  'Spare Parts & Tools',
  'Facility Repair Contractor',
];

export const MaintenanceView: React.FC<MaintenanceViewProps> = ({ state, user, onRefresh }) => {
  const today = getLagosToday();
  const [subTab, setSubTab] = useState<
    'generators' | 'store' | 'electricity' | 'gas' | 'fuel' | 'repairs' | 'purchase_requests'
  >('generators');

  const canLogMaintenance =
    user.role === 'Super Administrator' ||
    user.role === 'Administrator' ||
    user.role === 'Operations Manager' ||
    (user.role === 'Supervisor' && user.supervisorUnit === 'Maintenance & Utilities');

  const isAuditor = user.role === 'Auditor';
  const isGm = user.role === 'General Manager';
  const isAccountantActor =
    user.role === 'Administrator' ||
    (user.role === 'Supervisor' && user.supervisorUnit === 'Finance & Accounts');

  const utilityLogs = state.utilityLogs || [];
  const repairs = state.maintenanceRepairs || [];
  const mprs = state.maintenancePurchaseRequests || [];

  const electricityLogs = useMemo(
    () => utilityLogs.filter((u) => u.category === 'Electricity'),
    [utilityLogs]
  );
  const gasLogs = useMemo(
    () => utilityLogs.filter((u) => u.category === 'Cooking Gas'),
    [utilityLogs]
  );
  const fuelLogs = useMemo(
    () => utilityLogs.filter((u) => u.category === 'Generator Fuel'),
    [utilityLogs]
  );

  // Stock & Consumption Summaries
  const summary = useMemo(() => {
    const elecKwh = electricityLogs.reduce((s, u) => s + u.quantityDelta, 0);
    const elecCost = electricityLogs.reduce((s, u) => s + u.totalCostNgn, 0);

    const gasReceived = gasLogs
      .filter((u) => u.entryType === 'Receipt')
      .reduce((s, u) => s + u.quantityDelta, 0);
    const gasConsumed = gasLogs
      .filter((u) => u.entryType === 'Consumption')
      .reduce((s, u) => s + u.quantityDelta, 0);
    const gasBalance = gasLogs[0]?.closingReading ?? Math.max(0, gasReceived - gasConsumed);

    const fuelReceived = fuelLogs
      .filter((u) => u.entryType === 'Receipt')
      .reduce((s, u) => s + u.quantityDelta, 0);
    const fuelConsumed = fuelLogs
      .filter((u) => u.entryType === 'Consumption')
      .reduce((s, u) => s + u.quantityDelta, 0);
    const fuelRuntime = fuelLogs.reduce((s, u) => s + (u.runtimeHours || 0), 0);
    const fuelBalance = fuelLogs[0]?.closingReading ?? Math.max(0, fuelReceived - fuelConsumed);

    const activeRepairs = repairs.filter(
      (r) => r.status !== 'Completed' && r.status !== 'Verified by Audit'
    ).length;
    const unverifiedUtilities = utilityLogs.filter((u) => !u.auditorVerified).length;
    const pendingMprs = mprs.filter((m) => m.status === 'Pending' || m.status === 'Partially Approved').length;

    return {
      elecKwh,
      elecCost,
      gasReceived,
      gasConsumed,
      gasBalance,
      fuelReceived,
      fuelConsumed,
      fuelRuntime,
      fuelBalance,
      activeRepairs,
      unverifiedUtilities,
      pendingMprs,
    };
  }, [electricityLogs, gasLogs, fuelLogs, repairs, utilityLogs, mprs]);

  // Forms
  const [utilForm, setUtilForm] = useState({
    category: 'Electricity' as UtilityCategory,
    entryType: 'Reading' as 'Reading' | 'Receipt' | 'Consumption',
    logDate: today,
    meterOrTankLabel: 'Main EKEDC Feeder Meter',
    openingReading: electricityLogs[0]?.closingReading ?? 0,
    closingReading: '',
    quantityDelta: '',
    runtimeHours: '',
    unitCostNgn: 225,
    supplierOrSource: 'EKEDC Band A Feeder',
    invoiceOrMeterRef: '',
    notes: '',
  });

  const [repairForm, setRepairForm] = useState({
    assetOrLocation: '',
    category: 'Electrical' as MaintenanceRepairRecord['category'],
    priority: 'Medium' as MaintenanceRepairRecord['priority'],
    issueDescription: '',
    actionTaken: '',
    technicianName: user.name,
    partsCostNgn: 0,
    laborCostNgn: 0,
    status: 'In Progress' as 'Reported' | 'In Progress' | 'Awaiting Parts' | 'Completed',
  });

  const [mprForm, setMprForm] = useState({
    category: 'Generator Fuel' as MaintenancePurchaseRequest['category'],
    itemName: '',
    unit: 'Liters',
    quantity: 500,
    estimatedUnitCostNgn: 1380,
    vendorName: '',
    urgency: 'Normal' as MaintenancePurchaseRequest['urgency'],
    reason: '',
    dateNeeded: today,
  });

  const [mprComments, setMprComments] = useState<Record<string, string>>({});
  const [expandedMprId, setExpandedMprId] = useState<string | null>(null);
  const [editingRepairId, setEditingRepairId] = useState<string | null>(null);
  const [repairUpdateForm, setRepairUpdateForm] = useState({
    status: 'Completed' as MaintenanceRepairRecord['status'],
    actionTaken: '',
    partsCostNgn: 0,
    laborCostNgn: 0,
    auditorComment: '',
  });
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [utilAttachments, setUtilAttachments] = useState<PreparedImageAttachment[]>([]);
  const [repairAttachments, setRepairAttachments] = useState<PreparedImageAttachment[]>([]);
  const [repairUpdateNewAttachments, setRepairUpdateNewAttachments] = useState<PreparedImageAttachment[]>([]);
  const [lightboxState, setLightboxState] = useState<{
    images: LightboxImageItem[];
    index: number;
  } | null>(null);

  const switchUtilityPreset = (tab: 'electricity' | 'gas' | 'fuel') => {
    setSubTab(tab);
    if (tab === 'electricity') {
      setUtilForm({
        category: 'Electricity',
        entryType: 'Reading',
        logDate: today,
        meterOrTankLabel: 'Main EKEDC Feeder Meter',
        openingReading: electricityLogs[0]?.closingReading ?? 0,
        closingReading: '',
        quantityDelta: '',
        runtimeHours: '',
        unitCostNgn: 225,
        supplierOrSource: 'EKEDC Band A Feeder',
        invoiceOrMeterRef: '',
        notes: '',
      });
    } else if (tab === 'gas') {
      setUtilForm({
        category: 'Cooking Gas',
        entryType: 'Consumption',
        logDate: today,
        meterOrTankLabel: 'Main Kitchen LPG Skid Tank',
        openingReading: summary.gasBalance,
        closingReading: '',
        quantityDelta: '',
        runtimeHours: '',
        unitCostNgn: 1250,
        supplierOrSource: 'Main Hotel Kitchen',
        invoiceOrMeterRef: '',
        notes: '',
      });
    } else {
      setUtilForm({
        category: 'Generator Fuel',
        entryType: 'Consumption',
        logDate: today,
        meterOrTankLabel: '500kVA Perkins Gen #1 Day Tank',
        openingReading: summary.fuelBalance,
        closingReading: '',
        quantityDelta: '',
        runtimeHours: '',
        unitCostNgn: 1380,
        supplierOrSource: '500kVA Gen #1',
        invoiceOrMeterRef: '',
        notes: '',
      });
    }
  };

  const handleLogUtility = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.logUtilityEntry({
        category: utilForm.category,
        entryType: utilForm.entryType,
        logDate: utilForm.logDate,
        meterOrTankLabel: utilForm.meterOrTankLabel,
        openingReading: Number(utilForm.openingReading || 0),
        ...(utilForm.closingReading !== '' ? { closingReading: Number(utilForm.closingReading) } : {}),
        ...(utilForm.quantityDelta !== '' ? { quantityDelta: Number(utilForm.quantityDelta) } : {}),
        ...(utilForm.runtimeHours !== '' ? { runtimeHours: Number(utilForm.runtimeHours) } : {}),
        unitCostNgn: Number(utilForm.unitCostNgn || 0),
        supplierOrSource: utilForm.supplierOrSource,
        invoiceOrMeterRef: utilForm.invoiceOrMeterRef,
        notes: utilForm.notes,
        attachments: utilAttachments.map((a) => ({
          fileName: a.fileName,
          dataUrl: a.dataUrl,
          caption: a.caption,
        })),
      });
      await onRefresh();
      setUtilAttachments([]);
      setUtilForm((prev) => ({
        ...prev,
        openingReading: res.entry.closingReading,
        closingReading: '',
        quantityDelta: '',
        runtimeHours: '',
        invoiceOrMeterRef: '',
        notes: '',
      }));
      setFeedback({
        type: 'ok',
        text: `Recorded ${res.entry.logRef} (${res.entry.category} ${res.entry.entryType}: ${res.entry.quantityDelta} ${res.entry.unit}). Sent to Auditor for verification.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to save utility entry.' });
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyUtility = async (entry: UtilityLogEntry) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.verifyUtilityEntry(entry.id, `Verified ${entry.quantityDelta} ${entry.unit} on ${entry.meterOrTankLabel}.`);
      await onRefresh();
      setFeedback({ type: 'ok', text: `Auditor verified utility entry ${entry.logRef}.` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Verification failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateRepair = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.createMaintenanceRepair({
        ...repairForm,
        attachments: repairAttachments.map((a) => ({
          fileName: a.fileName,
          dataUrl: a.dataUrl,
          caption: a.caption,
        })),
      });
      await onRefresh();
      setRepairAttachments([]);
      setRepairForm({
        assetOrLocation: '',
        category: 'Electrical',
        priority: 'Medium',
        issueDescription: '',
        actionTaken: '',
        technicianName: user.name,
        partsCostNgn: 0,
        laborCostNgn: 0,
        status: 'In Progress',
      });
      setFeedback({
        type: 'ok',
        text: `Work order ${res.repair.repairRef} logged (${res.repair.assetOrLocation})${
          res.repair.attachments?.length ? ` with ${res.repair.attachments.length} photo(s)` : ''
        }.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to create repair record.' });
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateRepair = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRepairId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.updateMaintenanceRepair(editingRepairId, {
        ...repairUpdateForm,
        ...(repairUpdateNewAttachments.length > 0
          ? {
              addAttachments: repairUpdateNewAttachments.map((a) => ({
                fileName: a.fileName,
                dataUrl: a.dataUrl,
                caption: a.caption,
              })),
            }
          : {}),
      });
      setEditingRepairId(null);
      setRepairUpdateNewAttachments([]);
      await onRefresh();
      setFeedback({ type: 'ok', text: `Updated ${res.repair.repairRef} to ${res.repair.status}.` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to update repair.' });
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveRepairPhoto = async (rep: MaintenanceRepairRecord, attachmentId: string) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.updateMaintenanceRepair(rep.id, { removeAttachmentId: attachmentId });
      await onRefresh();
      setFeedback({ type: 'ok', text: `Removed photo from ${rep.repairRef}.` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to remove photo.' });
    } finally {
      setBusy(false);
    }
  };

  const openRepairLightbox = (rep: MaintenanceRepairRecord, startIndex = 0) => {
    const imgs: LightboxImageItem[] = (rep.attachments || [])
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
      }));
    if (imgs.length > 0) setLightboxState({ images: imgs, index: startIndex });
  };

  const openUtilityLightbox = (utl: UtilityLogEntry, startIndex = 0) => {
    const imgs: LightboxImageItem[] = (utl.attachments || [])
      .filter((a) => isAllowedRasterDataUrl(a.dataUrl))
      .map((a) => ({
        id: a.id,
        dataUrl: a.dataUrl,
        fileName: a.fileName,
        title: `${utl.category} ${utl.entryType} — ${utl.meterOrTankLabel}`,
        caption: a.caption || utl.notes,
        sourceRef: utl.logRef,
        department: 'Maintenance',
        uploadedByName: a.uploadedByName || utl.recordedByName,
        uploadedByRole: a.uploadedByRole,
        uploadedAt: a.uploadedAt || utl.createdAt,
        status: utl.auditorVerified ? 'Verified by Audit' : 'Pending Audit',
      }));
    if (imgs.length > 0) setLightboxState({ images: imgs, index: startIndex });
  };

  const handleSubmitMpr = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.createMaintenancePurchaseRequest(mprForm);
      await onRefresh();
      setMprForm({
        category: 'Generator Fuel',
        itemName: '',
        unit: 'Liters',
        quantity: 500,
        estimatedUnitCostNgn: 1380,
        vendorName: '',
        urgency: 'Normal',
        reason: '',
        dateNeeded: today,
      });
      setFeedback({
        type: 'ok',
        text: `${res.request.mprRef} submitted. Forwarded to Auditor (Stage 1 of 3: Auditor → General Manager → Accountant).`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to submit purchase request.' });
    } finally {
      setBusy(false);
    }
  };

  const handleReviewMpr = async (mpr: MaintenancePurchaseRequest, decision: 'Approve' | 'Reject') => {
    const comment = (mprComments[mpr.id] || '').trim();
    if (decision === 'Reject' && comment.length < 4) {
      setFeedback({ type: 'err', text: 'Enter a clear rejection reason (minimum 4 characters).' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.reviewMaintenancePurchaseRequest(mpr.id, { decision, comment });
      setMprComments((prev) => ({ ...prev, [mpr.id]: '' }));
      await onRefresh();
      setFeedback({
        type: 'ok',
        text:
          decision === 'Reject'
            ? `${res.request.mprRef} rejected at ${mpr.currentStage} stage.`
            : res.request.status === 'Approved'
              ? `${res.request.mprRef} approved by Accountant and posted to Expense Ledger (${res.request.expensePostedRef}).`
              : `${res.request.mprRef} approved at ${mpr.currentStage} and forwarded to ${res.request.currentStage}.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to record approval decision.' });
    } finally {
      setBusy(false);
    }
  };

  const canActOnMprStage = (mpr: MaintenancePurchaseRequest): boolean => {
    if (mpr.status === 'Approved' || mpr.status === 'Rejected' || mpr.currentStage === 'Completed') return false;
    if (mpr.currentStage === 'Auditor' && isAuditor) return true;
    if (mpr.currentStage === 'General Manager' && isGm) return true;
    if (mpr.currentStage === 'Accountant' && isAccountantActor) return true;
    return false;
  };

  const activeUtilityList =
    subTab === 'electricity' ? electricityLogs : subTab === 'gas' ? gasLogs : fuelLogs;

  const handlePrintMaintenanceReport = () => {
    printDocument({
      format: 'invoice',
      title: 'Maintenance, Utilities & Repairs Operations Log',
      docRef: `MNT-${today}`,
      subtitle: 'Electricity (kWh), Cooking Gas (kg), Generator Diesel (Liters) & Facility Repairs',
      issuedBy: `${user.name} (${user.role})`,
      meta: [
        { label: 'Metered Electricity', value: `${summary.elecKwh.toLocaleString()} kWh` },
        { label: 'Cooking Gas Balance', value: `${summary.gasBalance.toLocaleString()} kg` },
        { label: 'Gen Diesel Balance', value: `${summary.fuelBalance.toLocaleString()} L` },
        { label: 'Active Repairs', value: String(summary.activeRepairs) },
      ],
      columns: [
        { header: 'Ref' },
        { header: 'Date' },
        { header: 'Utility / Tank' },
        { header: 'Type' },
        { header: 'Qty Delta', align: 'right' },
        { header: 'Closing Bal', align: 'right' },
        { header: 'Cost (₦)', align: 'right' },
      ],
      rows: utilityLogs.map((u) => [
        u.logRef,
        u.logDate,
        `${u.category} · ${u.meterOrTankLabel}`,
        u.entryType,
        `${u.quantityDelta} ${u.unit}`,
        `${u.closingReading} ${u.unit}`,
        formatNgn(u.totalCostNgn),
      ]),
    });
  };

  const handleExportExcel = () => {
    exportToExcel(
      `gladmann_maintenance_utilities_${today}`,
      'Utilities Log',
      [
        { header: 'Log Ref', value: (u) => u.logRef },
        { header: 'Date', value: (u) => u.logDate },
        { header: 'Category', value: (u) => u.category },
        { header: 'Entry Type', value: (u) => u.entryType },
        { header: 'Meter / Tank', value: (u) => u.meterOrTankLabel },
        { header: 'Opening', value: (u) => u.openingReading },
        { header: 'Delta', value: (u) => u.quantityDelta },
        { header: 'Closing', value: (u) => u.closingReading },
        { header: 'Unit', value: (u) => u.unit },
        { header: 'Runtime Hrs', value: (u) => u.runtimeHours ?? '' },
        { header: 'Total Cost (NGN)', value: (u) => u.totalCostNgn },
        { header: 'Auditor Verified', value: (u) => (u.auditorVerified ? 'Yes' : 'Pending') },
        { header: 'Logged By', value: (u) => u.recordedByName },
      ],
      utilityLogs
    );
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#A8802B]">
              Engineering, Utilities &amp; Facility Maintenance
            </p>
            <h2
              style={{ fontFamily: 'var(--font-display)' }}
              className="text-xl font-semibold text-[#0B192C]"
            >
              Maintenance &amp; Utilities Control Desk
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Reports to Internal Audit · Purchase chain: Maintenance Supervisor → Auditor → General Manager → Accountant
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={handlePrintMaintenanceReport}
              className="inline-flex items-center gap-1.5 px-3 h-9 border border-slate-300 rounded font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Utilities Log
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              className="inline-flex items-center gap-1.5 px-3 h-9 bg-[#0B192C] text-white rounded font-semibold hover:bg-[#132844] cursor-pointer whitespace-nowrap"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-[#D6B265]" />
              Export Excel
            </button>
          </div>
        </div>

        {/* KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs pt-2">
          <div className="p-3.5 border border-slate-200 rounded">
            <div className="flex items-center justify-between text-slate-500">
              <span>Electricity Metered</span>
              <Zap className="w-3.5 h-3.5 text-[#A8802B]" />
            </div>
            <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
              {summary.elecKwh.toLocaleString('en-NG')} kWh
            </p>
            <p className="text-[11px] font-mono text-slate-500">{formatNgn(summary.elecCost)}</p>
          </div>
          <div className="p-3.5 border border-slate-200 rounded">
            <div className="flex items-center justify-between text-slate-500">
              <span>Cooking Gas Balance</span>
              <Flame className="w-3.5 h-3.5 text-amber-600" />
            </div>
            <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
              {summary.gasBalance.toLocaleString('en-NG')} kg
            </p>
            <p className="text-[11px] font-mono text-slate-500">
              In: {summary.gasReceived} kg · Used: {summary.gasConsumed} kg
            </p>
          </div>
          <div className="p-3.5 border border-slate-200 rounded">
            <div className="flex items-center justify-between text-slate-500">
              <span>Generator Fuel Balance</span>
              <Fuel className="w-3.5 h-3.5 text-sky-700" />
            </div>
            <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
              {summary.fuelBalance.toLocaleString('en-NG')} L
            </p>
            <p className="text-[11px] font-mono text-slate-500">
              Used: {summary.fuelConsumed} L · {summary.fuelRuntime.toFixed(1)} hrs
            </p>
          </div>
          <div className="p-3.5 border border-slate-200 rounded">
            <div className="flex items-center justify-between text-slate-500">
              <span>Facility Repairs</span>
              <Wrench className="w-3.5 h-3.5 text-slate-600" />
            </div>
            <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
              {summary.activeRepairs} Active
            </p>
            <p className="text-[11px] text-slate-500">{repairs.length} total work orders</p>
          </div>
          <div className="p-3.5 border border-slate-200 rounded">
            <div className="flex items-center justify-between text-slate-500">
              <span>Purchase Approvals</span>
              <ShoppingCart className="w-3.5 h-3.5 text-emerald-700" />
            </div>
            <p className="text-lg font-bold font-mono tabular-nums text-amber-700 mt-1">
              {summary.pendingMprs} In Chain
            </p>
            <p className="text-[11px] text-slate-500">{summary.unverifiedUtilities} utility logs unverified</p>
          </div>
        </div>

        {/* Sub-Tabs */}
        <div className="flex flex-wrap items-center gap-5 border-t border-slate-100 pt-3 text-xs">
          {[
            { id: 'generators', label: `Generators & Fuel (${(state.generators || []).length})` },
            { id: 'store', label: `Maintenance Store (${(state.maintenanceStoreItems || []).length})` },
            { id: 'electricity', label: `Electricity (${electricityLogs.length})` },
            { id: 'gas', label: `Cooking Gas (${gasLogs.length})` },
            { id: 'fuel', label: `Legacy Fuel Log (${fuelLogs.length})` },
            { id: 'repairs', label: `Repairs (${repairs.length})` },
            { id: 'purchase_requests', label: `Purchase Requests (${mprs.length})` },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                if (t.id === 'electricity' || t.id === 'gas' || t.id === 'fuel') {
                  switchUtilityPreset(t.id);
                } else {
                  setSubTab(t.id as typeof subTab);
                }
              }}
              className={`pb-1.5 border-b-2 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                subTab === t.id
                  ? 'border-[#0B192C] text-[#0B192C]'
                  : 'border-transparent text-slate-500 hover:text-[#0B192C]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {subTab === 'generators' && (
        <MaintenanceGeneratorsAndStore mode="generators" state={state} user={user} onRefresh={onRefresh} />
      )}

      {subTab === 'store' && (
        <MaintenanceGeneratorsAndStore mode="store" state={state} user={user} onRefresh={onRefresh} />
      )}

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

      {/* ELECTRICITY, COOKING GAS & GENERATOR FUEL LOGS */}
      {(subTab === 'electricity' || subTab === 'gas' || subTab === 'fuel') && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {canLogMaintenance && (
            <form
              onSubmit={handleLogUtility}
              className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs"
            >
              <div className="pb-2 border-b border-slate-100">
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Record{' '}
                  {subTab === 'electricity'
                    ? 'Electricity Meter Reading'
                    : subTab === 'gas'
                      ? 'Cooking Gas Receipt / Usage'
                      : 'Generator Fuel Receipt / Burn'}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Logged directly to Audit oversight queue for verification.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-600 mb-1">Entry Type</label>
                  <select
                    value={utilForm.entryType}
                    onChange={(e) =>
                      setUtilForm({ ...utilForm, entryType: e.target.value as 'Reading' | 'Receipt' | 'Consumption' })
                    }
                    className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                  >
                    {subTab === 'electricity' ? (
                      <>
                        <option value="Reading">Meter Reading (kWh)</option>
                        <option value="Consumption">Direct Usage (kWh)</option>
                      </>
                    ) : (
                      <>
                        <option value="Consumption">Daily Consumption</option>
                        <option value="Receipt">Stock Receipt / Delivery</option>
                        <option value="Reading">Dipstick / Gauge Check</option>
                      </>
                    )}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Log Date</label>
                  <input
                    type="date"
                    required
                    value={utilForm.logDate}
                    onChange={(e) => setUtilForm({ ...utilForm, logDate: e.target.value })}
                    className="w-full h-9 px-2 border border-slate-300 rounded font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-600 mb-1">Meter / Generator / Tank Label</label>
                <input
                  type="text"
                  required
                  value={utilForm.meterOrTankLabel}
                  onChange={(e) => setUtilForm({ ...utilForm, meterOrTankLabel: e.target.value })}
                  className="w-full h-9 px-2.5 border border-slate-300 rounded"
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-slate-600 mb-1">
                    Opening ({subTab === 'electricity' ? 'kWh' : subTab === 'gas' ? 'kg' : 'L'})
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    min={0}
                    value={utilForm.openingReading}
                    onChange={(e) => setUtilForm({ ...utilForm, openingReading: Number(e.target.value) })}
                    className="w-full h-9 px-2 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Closing (Opt)</label>
                  <input
                    type="number"
                    step="0.1"
                    min={0}
                    placeholder="Auto"
                    value={utilForm.closingReading}
                    onChange={(e) => setUtilForm({ ...utilForm, closingReading: e.target.value })}
                    className="w-full h-9 px-2 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">
                    {utilForm.entryType === 'Receipt' ? 'Received' : 'Used / Delta'}
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    min={0}
                    placeholder="e.g. 420"
                    value={utilForm.quantityDelta}
                    onChange={(e) => setUtilForm({ ...utilForm, quantityDelta: e.target.value })}
                    className="w-full h-9 px-2 border border-slate-300 rounded font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-600 mb-1">Unit Cost / Tariff (₦)</label>
                  <input
                    type="number"
                    min={0}
                    value={utilForm.unitCostNgn}
                    onChange={(e) => setUtilForm({ ...utilForm, unitCostNgn: Number(e.target.value) })}
                    className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono"
                  />
                </div>
                {subTab === 'fuel' ? (
                  <div>
                    <label className="block text-slate-600 mb-1">Gen Runtime (hrs)</label>
                    <input
                      type="number"
                      step="0.5"
                      min={0}
                      placeholder="e.g. 9.5"
                      value={utilForm.runtimeHours}
                      onChange={(e) => setUtilForm({ ...utilForm, runtimeHours: e.target.value })}
                      className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block text-slate-600 mb-1">Meter / Waybill Ref</label>
                    <input
                      type="text"
                      placeholder="Optional ref"
                      value={utilForm.invoiceOrMeterRef}
                      onChange={(e) => setUtilForm({ ...utilForm, invoiceOrMeterRef: e.target.value })}
                      className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono"
                    />
                  </div>
                )}
              </div>

              <div>
                <label className="block text-slate-600 mb-1">Supplier / Source Point</label>
                <input
                  type="text"
                  value={utilForm.supplierOrSource}
                  onChange={(e) => setUtilForm({ ...utilForm, supplierOrSource: e.target.value })}
                  className="w-full h-9 px-2.5 border border-slate-300 rounded"
                />
              </div>

              <div>
                <label className="block text-slate-600 mb-1">Operational Notes</label>
                <textarea
                  rows={2}
                  value={utilForm.notes}
                  onChange={(e) => setUtilForm({ ...utilForm, notes: e.target.value })}
                  placeholder="Load notes, tank pressure, or delivery check..."
                  className="w-full p-2 border border-slate-300 rounded"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-slate-600">Meter / Receipt Photos (optional, max 4)</label>
                  <label className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded text-[11px] font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer whitespace-nowrap">
                    <Upload className="w-3 h-3" />
                    Attach
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/gif"
                      multiple
                      className="hidden"
                      onChange={async (e) => {
                        if (!e.target.files?.length) return;
                        try {
                          const added = await prepareMultipleImages(
                            e.target.files,
                            4,
                            utilAttachments.length
                          );
                          setUtilAttachments((prev) => [...prev, ...added]);
                        } catch (err) {
                          setFeedback({
                            type: 'err',
                            text: err instanceof Error ? err.message : 'Invalid image file.',
                          });
                        }
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>
                {utilAttachments.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {utilAttachments.map((att, idx) => (
                      <div key={`${att.fileName}_${idx}`} className="relative group">
                        <img
                          src={att.dataUrl}
                          alt={att.fileName}
                          className="w-12 h-12 object-cover rounded border border-slate-300"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setUtilAttachments((prev) => prev.filter((_, i) => i !== idx))
                          }
                          aria-label="Remove photo"
                          className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded bg-rose-600 text-white flex items-center justify-center cursor-pointer"
                        >
                          <X className="w-2.5 h-2.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full h-10 bg-[#0B192C] hover:bg-[#132844] text-white font-semibold rounded cursor-pointer whitespace-nowrap"
              >
                {busy ? 'Saving...' : `Record ${utilForm.category} Entry`}
              </button>
            </form>
          )}

          <div className={`${canLogMaintenance ? 'lg:col-span-8' : 'lg:col-span-12'} bg-white border border-slate-200 rounded-lg overflow-hidden`}>
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#0B192C]">
                {subTab === 'electricity'
                  ? 'Electricity Meter & Tariff Log'
                  : subTab === 'gas'
                    ? 'Cooking Gas Receipt & Consumption Ledger'
                    : 'Generator Fuel Receipt, Consumption & Runtime Ledger'}
              </h3>
              <span className="text-xs font-mono text-slate-500">{activeUtilityList.length} entries</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                    <th className="py-2.5 px-4 font-semibold">Ref &amp; Date</th>
                    <th className="py-2.5 px-3 font-semibold">Meter / Tank</th>
                    <th className="py-2.5 px-3 font-semibold">Type</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Opening → Closing</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Delta</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Value</th>
                    <th className="py-2.5 px-4 font-semibold text-right">Audit Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeUtilityList.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-slate-400">
                        No records logged for this utility category yet.
                      </td>
                    </tr>
                  ) : (
                    activeUtilityList.map((u) => (
                      <tr key={u.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-mono">
                          <span className="font-bold text-[#0B192C] block">{u.logRef}</span>
                          <span className="text-[11px] text-slate-500">{u.logDate}</span>
                        </td>
                        <td className="py-2.5 px-3">
                          <span className="font-semibold text-[#0B192C] block">{u.meterOrTankLabel}</span>
                          <span className="text-[11px] text-slate-500">
                            {u.supplierOrSource || u.recordedByName}
                            {u.runtimeHours ? ` · ${u.runtimeHours}h runtime` : ''}
                          </span>
                          {u.attachments && u.attachments.length > 0 && (
                            <button
                              type="button"
                              onClick={() => openUtilityLightbox(u, 0)}
                              className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-[#A8802B] hover:underline cursor-pointer"
                            >
                              <ImageIcon className="w-3 h-3" />
                              {u.attachments.length} photo{u.attachments.length === 1 ? '' : 's'}
                            </button>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-medium text-[#0B192C]">{u.entryType}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">
                          {u.openingReading.toLocaleString()} → {u.closingReading.toLocaleString()} {u.unit}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-mono tabular-nums font-bold ${
                            u.entryType === 'Receipt' ? 'text-emerald-700' : 'text-[#0B192C]'
                          }`}
                        >
                          {u.entryType === 'Receipt' ? '+' : ''}
                          {u.quantityDelta.toLocaleString()} {u.unit}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-[#0B192C]">
                          {formatNgn(u.totalCostNgn)}
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          {u.auditorVerified ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold text-[11px]">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Verified ({u.auditorVerifiedByName})
                            </span>
                          ) : isAuditor ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleVerifyUtility(u)}
                              className="px-2.5 py-1 bg-[#0B192C] text-white rounded text-[11px] font-semibold hover:bg-[#132844] cursor-pointer whitespace-nowrap"
                            >
                              Verify Reading
                            </button>
                          ) : (
                            <span className="text-amber-700 font-semibold text-[11px]">Pending Audit</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* REPAIRS & WORK ORDERS */}
      {subTab === 'repairs' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {canLogMaintenance && (
            <form
              onSubmit={handleCreateRepair}
              className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs"
            >
              <div className="pb-2 border-b border-slate-100">
                <h3 className="text-sm font-semibold text-[#0B192C]">Log Maintenance Repair / Work Order</h3>
                <p className="text-[11px] text-slate-500">
                  Completed repairs await Internal Auditor physical/cost sign-off.
                </p>
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Asset or Hotel Location</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Room 204 Split AC / Cold Room Compressor"
                  value={repairForm.assetOrLocation}
                  onChange={(e) => setRepairForm({ ...repairForm, assetOrLocation: e.target.value })}
                  className="w-full h-9 px-2.5 border border-slate-300 rounded"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-600 mb-1">Category</label>
                  <select
                    value={repairForm.category}
                    onChange={(e) =>
                      setRepairForm({ ...repairForm, category: e.target.value as MaintenanceRepairRecord['category'] })
                    }
                    className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                  >
                    {REPAIR_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Priority</label>
                  <select
                    value={repairForm.priority}
                    onChange={(e) =>
                      setRepairForm({ ...repairForm, priority: e.target.value as MaintenanceRepairRecord['priority'] })
                    }
                    className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                  >
                    <option value="Low">Low</option>
                    <option value="Medium">Medium</option>
                    <option value="High">High</option>
                    <option value="Critical">Critical</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Fault / Issue Description</label>
                <textarea
                  required
                  rows={2}
                  value={repairForm.issueDescription}
                  onChange={(e) => setRepairForm({ ...repairForm, issueDescription: e.target.value })}
                  placeholder="Describe fault, leak, or diagnostic finding..."
                  className="w-full p-2 border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Action Taken / Technician</label>
                <input
                  type="text"
                  value={repairForm.actionTaken}
                  onChange={(e) => setRepairForm({ ...repairForm, actionTaken: e.target.value })}
                  placeholder="Repair steps performed..."
                  className="w-full h-9 px-2.5 border border-slate-300 rounded"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-slate-600 mb-1">Parts (₦)</label>
                  <input
                    type="number"
                    min={0}
                    value={repairForm.partsCostNgn}
                    onChange={(e) => setRepairForm({ ...repairForm, partsCostNgn: Number(e.target.value) })}
                    className="w-full h-9 px-2 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Labor (₦)</label>
                  <input
                    type="number"
                    min={0}
                    value={repairForm.laborCostNgn}
                    onChange={(e) => setRepairForm({ ...repairForm, laborCostNgn: Number(e.target.value) })}
                    className="w-full h-9 px-2 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Stage</label>
                  <select
                    value={repairForm.status}
                    onChange={(e) =>
                      setRepairForm({
                        ...repairForm,
                        status: e.target.value as 'Reported' | 'In Progress' | 'Awaiting Parts' | 'Completed',
                      })
                    }
                    className="w-full h-9 px-1.5 border border-slate-300 rounded bg-white"
                  >
                    <option value="Reported">Reported</option>
                    <option value="In Progress">In Progress</option>
                    <option value="Awaiting Parts">Awaiting Parts</option>
                    <option value="Completed">Completed</option>
                  </select>
                </div>
              </div>
              <div className="space-y-2 border-t border-slate-100 pt-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <label className="block text-slate-700 font-semibold">Repair Photo Attachments</label>
                    <p className="text-[10px] text-slate-500">
                      Fault, before/after or parts photos (max 6). Visible to Audit, Finance, GM, MD &amp; Super Admin.
                    </p>
                  </div>
                  <label className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded text-[11px] font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0">
                    <Upload className="w-3 h-3" />
                    Add Photos
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/gif"
                      multiple
                      className="hidden"
                      onChange={async (e) => {
                        if (!e.target.files?.length) return;
                        try {
                          const added = await prepareMultipleImages(
                            e.target.files,
                            6,
                            repairAttachments.length
                          );
                          setRepairAttachments((prev) => [...prev, ...added]);
                        } catch (err) {
                          setFeedback({
                            type: 'err',
                            text: err instanceof Error ? err.message : 'Invalid image file.',
                          });
                        }
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>
                {repairAttachments.length > 0 && (
                  <div className="space-y-1.5">
                    {repairAttachments.map((att, idx) => (
                      <div
                        key={`${att.fileName}_${idx}`}
                        className="flex items-center gap-2 p-1.5 bg-[#F8F9FA] border border-slate-200 rounded"
                      >
                        <img
                          src={att.dataUrl}
                          alt={att.fileName}
                          className="w-10 h-10 object-cover rounded border border-slate-300 shrink-0"
                        />
                        <input
                          type="text"
                          value={att.caption || ''}
                          onChange={(e) =>
                            setRepairAttachments((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, caption: e.target.value } : item
                              )
                            )
                          }
                          placeholder={`Caption for ${att.fileName}`}
                          className="flex-1 min-w-0 h-8 px-2 border border-slate-300 rounded bg-white text-[11px]"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setRepairAttachments((prev) => prev.filter((_, i) => i !== idx))
                          }
                          title="Remove photo"
                          className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full h-10 bg-[#0B192C] hover:bg-[#132844] text-white font-semibold rounded cursor-pointer whitespace-nowrap"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Plus className="w-3.5 h-3.5" />
                  Log Repair Work Order
                </span>
              </button>
            </form>
          )}

          <div className={`${canLogMaintenance ? 'lg:col-span-8' : 'lg:col-span-12'} bg-white border border-slate-200 rounded-lg overflow-hidden`}>
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#0B192C]">Facility Repair &amp; Maintenance Register</h3>
              <span className="text-xs font-mono text-slate-500">{repairs.length} work orders</span>
            </div>
            <div className="divide-y divide-slate-100">
              {repairs.length === 0 ? (
                <p className="p-8 text-center text-xs text-slate-400">No facility repairs recorded.</p>
              ) : (
                repairs.map((rep) => (
                  <div key={rep.id} className="p-4 text-xs space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="font-semibold text-[#0B192C]">
                          <span className="font-mono text-slate-500 mr-2">{rep.repairRef}</span>
                          {rep.assetOrLocation}{' '}
                          <span className="text-slate-500 font-normal">({rep.category} · {rep.priority})</span>
                        </p>
                        <p className="text-slate-700 mt-0.5">{rep.issueDescription}</p>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          Action: {rep.actionTaken} · Tech: {rep.technicianName} ·{' '}
                          <span className="font-mono">{formatLagosDateTime(rep.createdAt)}</span>
                        </p>
                      </div>
                      <div className="text-right space-y-1">
                        <p className="font-mono font-bold text-[#0B192C] tabular-nums">
                          {formatNgn(rep.totalCostNgn)}
                        </p>
                        <p
                          className={`text-[11px] font-semibold ${
                            rep.status === 'Verified by Audit'
                              ? 'text-emerald-700'
                              : rep.status === 'Completed'
                                ? 'text-sky-700'
                                : 'text-amber-700'
                          }`}
                        >
                          {rep.status}
                        </p>
                      </div>
                    </div>

                    {rep.attachments && rep.attachments.length > 0 && (
                      <div className="pt-1 space-y-1">
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 inline-flex items-center gap-1">
                          <ImageIcon className="w-3 h-3 text-[#A8802B]" />
                          Attached Photos ({rep.attachments.length})
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {rep.attachments.map((att, idx) => (
                            <div key={att.id} className="relative group">
                              <button
                                type="button"
                                onClick={() => openRepairLightbox(rep, idx)}
                                className="block w-16 h-16 rounded border border-slate-300 overflow-hidden hover:border-[#C59B43] cursor-pointer bg-slate-100"
                                title={att.caption || att.fileName}
                              >
                                <img
                                  src={att.dataUrl}
                                  alt={att.caption || att.fileName}
                                  className="w-full h-full object-cover"
                                />
                              </button>
                              {canLogMaintenance && rep.status !== 'Verified by Audit' && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleRemoveRepairPhoto(rep, att.id)}
                                  title="Remove photo"
                                  className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded bg-rose-600 text-white hidden group-hover:flex items-center justify-center cursor-pointer"
                                >
                                  <X className="w-2.5 h-2.5" />
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {rep.auditorVerifiedByName && (
                      <p className="text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 rounded px-2.5 py-1">
                        Audit Verified by {rep.auditorVerifiedByName} ({formatLagosDateTime(rep.auditorVerifiedAt || null)}):{' '}
                        {rep.auditorComment}
                      </p>
                    )}

                    {(canLogMaintenance || (isAuditor && rep.status !== 'Verified by Audit')) && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {canLogMaintenance && rep.status !== 'Verified by Audit' && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingRepairId(editingRepairId === rep.id ? null : rep.id);
                              setRepairUpdateNewAttachments([]);
                              setRepairUpdateForm({
                                status: rep.status === 'Completed' ? 'Completed' : 'In Progress',
                                actionTaken: rep.actionTaken,
                                partsCostNgn: rep.partsCostNgn,
                                laborCostNgn: rep.laborCostNgn,
                                auditorComment: '',
                              });
                            }}
                            className="px-2.5 py-1 border border-slate-300 rounded text-[11px] font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                          >
                            Update Work Order
                          </button>
                        )}
                        {isAuditor && rep.status !== 'Verified by Audit' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              setBusy(true);
                              try {
                                await api.updateMaintenanceRepair(rep.id, {
                                  status: 'Verified by Audit',
                                  auditorComment: 'Repair completion and parts invoice verified by Internal Audit.',
                                });
                                await onRefresh();
                                setFeedback({ type: 'ok', text: `${rep.repairRef} closed out as Verified by Audit.` });
                              } catch (err) {
                                setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Verification failed.' });
                              } finally {
                                setBusy(false);
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#0B192C] text-white rounded text-[11px] font-semibold hover:bg-[#132844] cursor-pointer whitespace-nowrap"
                          >
                            <ShieldCheck className="w-3 h-3 text-[#D6B265]" />
                            Audit Verify &amp; Close
                          </button>
                        )}
                      </div>
                    )}

                    {editingRepairId === rep.id && (
                      <form onSubmit={handleUpdateRepair} className="p-3 bg-[#F8F9FA] border border-slate-200 rounded space-y-2 mt-2">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <select
                            value={repairUpdateForm.status}
                            onChange={(e) =>
                              setRepairUpdateForm({
                                ...repairUpdateForm,
                                status: e.target.value as MaintenanceRepairRecord['status'],
                              })
                            }
                            className="h-8 px-2 border border-slate-300 rounded bg-white"
                          >
                            <option value="Reported">Reported</option>
                            <option value="In Progress">In Progress</option>
                            <option value="Awaiting Parts">Awaiting Parts</option>
                            <option value="Completed">Completed</option>
                          </select>
                          <input
                            type="number"
                            min={0}
                            value={repairUpdateForm.partsCostNgn}
                            onChange={(e) => setRepairUpdateForm({ ...repairUpdateForm, partsCostNgn: Number(e.target.value) })}
                            placeholder="Parts (₦)"
                            className="h-8 px-2 border border-slate-300 rounded font-mono"
                          />
                          <input
                            type="number"
                            min={0}
                            value={repairUpdateForm.laborCostNgn}
                            onChange={(e) => setRepairUpdateForm({ ...repairUpdateForm, laborCostNgn: Number(e.target.value) })}
                            placeholder="Labor (₦)"
                            className="h-8 px-2 border border-slate-300 rounded font-mono"
                          />
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <label className="inline-flex items-center gap-1.5 px-2.5 py-1 border border-slate-300 bg-white rounded text-[11px] font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer whitespace-nowrap">
                            <Upload className="w-3 h-3" />
                            Attach Additional Photos (max 8 total)
                            <input
                              type="file"
                              accept="image/jpeg,image/png,image/webp,image/gif"
                              multiple
                              className="hidden"
                              onChange={async (e) => {
                                if (!e.target.files?.length) return;
                                try {
                                  const added = await prepareMultipleImages(
                                    e.target.files,
                                    8,
                                    (rep.attachments?.length || 0) + repairUpdateNewAttachments.length
                                  );
                                  setRepairUpdateNewAttachments((prev) => [...prev, ...added]);
                                } catch (err) {
                                  setFeedback({
                                    type: 'err',
                                    text: err instanceof Error ? err.message : 'Invalid image file.',
                                  });
                                }
                                e.target.value = '';
                              }}
                            />
                          </label>
                          {repairUpdateNewAttachments.length > 0 && (
                            <span className="text-[11px] text-emerald-700 font-medium">
                              +{repairUpdateNewAttachments.length} new photo(s) queued to save
                            </span>
                          )}
                        </div>
                        {repairUpdateNewAttachments.length > 0 && (
                          <div className="flex flex-wrap gap-2">
                            {repairUpdateNewAttachments.map((att, idx) => (
                              <div key={`${att.fileName}_${idx}`} className="relative">
                                <img
                                  src={att.dataUrl}
                                  alt={att.fileName}
                                  className="w-12 h-12 object-cover rounded border border-slate-300"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    setRepairUpdateNewAttachments((prev) =>
                                      prev.filter((_, i) => i !== idx)
                                    )
                                  }
                                  className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded bg-rose-600 text-white flex items-center justify-center cursor-pointer"
                                >
                                  <X className="w-2.5 h-2.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={repairUpdateForm.actionTaken}
                            onChange={(e) => setRepairUpdateForm({ ...repairUpdateForm, actionTaken: e.target.value })}
                            placeholder="Updated repair action notes..."
                            className="flex-1 h-8 px-2 border border-slate-300 rounded"
                          />
                          <button
                            type="submit"
                            disabled={busy}
                            className="h-8 px-3 bg-[#0B192C] text-white font-semibold rounded cursor-pointer whitespace-nowrap"
                          >
                            Save
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* MAINTENANCE PURCHASE REQUESTS: Maintenance Sup -> Auditor -> GM -> Accountant */}
      {subTab === 'purchase_requests' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {canLogMaintenance && (
            <form
              onSubmit={handleSubmitMpr}
              className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs"
            >
              <div className="pb-2 border-b border-slate-100">
                <h3 className="text-sm font-semibold text-[#0B192C]">New Maintenance Purchase Request</h3>
                <p className="text-[11px] text-slate-500">
                  Sequential approval chain: 1. Auditor → 2. General Manager → 3. Accountant
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-600 mb-1">Category</label>
                  <select
                    value={mprForm.category}
                    onChange={(e) =>
                      setMprForm({ ...mprForm, category: e.target.value as MaintenancePurchaseRequest['category'] })
                    }
                    className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                  >
                    {MPR_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Urgency</label>
                  <select
                    value={mprForm.urgency}
                    onChange={(e) =>
                      setMprForm({ ...mprForm, urgency: e.target.value as MaintenancePurchaseRequest['urgency'] })
                    }
                    className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                  >
                    <option value="Normal">Normal</option>
                    <option value="Urgent">Urgent</option>
                    <option value="Emergency">Emergency</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Item / Fuel / Gas / Spare Part Description</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Automotive Gas Oil (Diesel) / LPG Cylinder Refill"
                  value={mprForm.itemName}
                  onChange={(e) => setMprForm({ ...mprForm, itemName: e.target.value })}
                  className="w-full h-9 px-2.5 border border-slate-300 rounded"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-slate-600 mb-1">Qty</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={mprForm.quantity}
                    onChange={(e) => setMprForm({ ...mprForm, quantity: Number(e.target.value) })}
                    className="w-full h-9 px-2 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Unit</label>
                  <input
                    type="text"
                    required
                    value={mprForm.unit}
                    onChange={(e) => setMprForm({ ...mprForm, unit: e.target.value })}
                    placeholder="Liters / kg / pcs"
                    className="w-full h-9 px-2 border border-slate-300 rounded"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Est. Unit Cost (₦)</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={mprForm.estimatedUnitCostNgn}
                    onChange={(e) => setMprForm({ ...mprForm, estimatedUnitCostNgn: Number(e.target.value) })}
                    className="w-full h-9 px-2 border border-slate-300 rounded font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-600 mb-1">Preferred Vendor</label>
                  <input
                    type="text"
                    value={mprForm.vendorName}
                    onChange={(e) => setMprForm({ ...mprForm, vendorName: e.target.value })}
                    placeholder="Vendor / Dealer"
                    className="w-full h-9 px-2.5 border border-slate-300 rounded"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Date Needed</label>
                  <input
                    type="date"
                    required
                    value={mprForm.dateNeeded}
                    onChange={(e) => setMprForm({ ...mprForm, dateNeeded: e.target.value })}
                    className="w-full h-9 px-2 border border-slate-300 rounded font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Justification &amp; Asset Need</label>
                <textarea
                  required
                  rows={2}
                  value={mprForm.reason}
                  onChange={(e) => setMprForm({ ...mprForm, reason: e.target.value })}
                  placeholder="Why purchase is required for utilities or hotel equipment..."
                  className="w-full p-2 border border-slate-300 rounded"
                />
              </div>
              <div className="p-2.5 bg-[#F8F9FA] border border-slate-200 rounded flex justify-between items-center font-mono">
                <span className="text-slate-500">Estimated Total</span>
                <span className="font-bold text-[#0B192C]">
                  {formatNgn(Math.round(mprForm.quantity * mprForm.estimatedUnitCostNgn))}
                </span>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full h-10 bg-[#C59B43] hover:bg-[#A8802B] text-[#0B192C] font-bold rounded cursor-pointer whitespace-nowrap"
              >
                {busy ? 'Submitting...' : 'Submit Purchase Request to Auditor'}
              </button>
            </form>
          )}

          <div className={`${canLogMaintenance ? 'lg:col-span-8' : 'lg:col-span-12'} space-y-3`}>
            {mprs.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-xs text-slate-400">
                No maintenance purchase requests submitted.
              </div>
            ) : (
              mprs.map((mpr) => {
                const isOpen = expandedMprId === mpr.id;
                const canAct = canActOnMprStage(mpr);
                const stageIndex =
                  mpr.currentStage === 'Auditor'
                    ? 1
                    : mpr.currentStage === 'General Manager'
                      ? 2
                      : mpr.currentStage === 'Accountant'
                        ? 3
                        : 4;
                return (
                  <div key={mpr.id} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-sm text-[#0B192C]">{mpr.mprRef}</span>
                          <span className="font-semibold text-[#0B192C]">{mpr.itemName}</span>
                          <span className="text-slate-500">
                            ({mpr.quantity} {mpr.unit} · {mpr.category} · {mpr.urgency})
                          </span>
                        </div>
                        <p className="text-slate-600 mt-0.5">{mpr.reason}</p>
                        <p className="text-[11px] text-slate-400 font-mono mt-0.5">
                          By {mpr.requestedByName} · Needed {mpr.dateNeeded}
                          {mpr.vendorName ? ` · Vendor: ${mpr.vendorName}` : ''}
                          {mpr.expensePostedRef ? ` · Expense Posted: ${mpr.expensePostedRef}` : ''}
                        </p>
                      </div>
                      <div className="text-right font-mono tabular-nums">
                        <p className="text-base font-bold text-[#0B192C]">{formatNgn(mpr.estimatedTotalNgn)}</p>
                        <p
                          className={`text-[11px] font-sans font-semibold ${
                            mpr.status === 'Approved'
                              ? 'text-emerald-700'
                              : mpr.status === 'Rejected'
                                ? 'text-rose-700'
                                : 'text-amber-700'
                          }`}
                        >
                          {mpr.status} · {mpr.currentStage === 'Completed' ? 'Finalized' : `At: ${mpr.currentStage}`}
                        </p>
                      </div>
                    </div>

                    {/* 3-Step Sequential Progress Bar */}
                    <div className="grid grid-cols-3 gap-2 text-[11px] font-medium">
                      {(['Auditor', 'General Manager', 'Accountant'] as const).map((step, idx) => {
                        const stepNum = idx + 1;
                        const completed = mpr.status === 'Approved' || stageIndex > stepNum;
                        const active = mpr.status !== 'Rejected' && stageIndex === stepNum;
                        return (
                          <div
                            key={step}
                            className={`px-3 py-1.5 border rounded flex items-center justify-between ${
                              completed
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                                : active
                                  ? 'bg-amber-50 border-amber-300 text-amber-950 font-semibold'
                                  : 'bg-slate-50 border-slate-200 text-slate-400'
                            }`}
                          >
                            <span>
                              {stepNum}. {step}
                            </span>
                            <span className="font-mono text-[10px]">
                              {completed ? 'OK' : active ? 'WAIT' : 'QUEUE'}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    {canAct && (
                      <div className="p-3 bg-[#F8F9FA] border border-amber-200 rounded flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={mprComments[mpr.id] || ''}
                          onChange={(e) => setMprComments((prev) => ({ ...prev, [mpr.id]: e.target.value }))}
                          placeholder={`${mpr.currentStage} review note (mandatory on reject)...`}
                          className="flex-1 min-w-[220px] h-9 px-2.5 border border-slate-300 rounded bg-white"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleReviewMpr(mpr, 'Approve')}
                          className="h-9 px-3.5 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold rounded cursor-pointer whitespace-nowrap"
                        >
                          {mpr.currentStage === 'Auditor'
                            ? 'Approve & Forward to GM'
                            : mpr.currentStage === 'General Manager'
                              ? 'Approve & Forward to Accountant'
                              : 'Final Approve & Post Expense'}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleReviewMpr(mpr, 'Reject')}
                          className="h-9 px-3 border border-rose-300 text-rose-700 font-semibold rounded hover:bg-rose-50 cursor-pointer whitespace-nowrap"
                        >
                          Reject
                        </button>
                      </div>
                    )}

                    <div className="flex items-center justify-between pt-1">
                      <button
                        type="button"
                        onClick={() => setExpandedMprId(isOpen ? null : mpr.id)}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 hover:text-[#0B192C] cursor-pointer"
                      >
                        {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                        Approval Audit Trail ({mpr.auditTrail.length})
                      </button>
                    </div>

                    {isOpen && (
                      <div className="border border-slate-200 rounded divide-y divide-slate-100 bg-[#F8F9FA]">
                        {mpr.auditTrail.map((ev) => (
                          <div key={ev.id} className="px-3 py-2 flex flex-wrap justify-between gap-2 text-[11px]">
                            <span>
                              <strong className="text-[#0B192C]">{ev.stage}</strong> — {ev.action} by{' '}
                              <strong>{ev.actorName}</strong> ({ev.actorRole}): {ev.comment}
                            </span>
                            <span className="font-mono text-slate-500">{formatLagosDateTime(ev.createdAt)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {lightboxState && (
        <ImageLightbox
          images={lightboxState.images}
          initialIndex={lightboxState.index}
          onClose={() => setLightboxState(null)}
        />
      )}
    </div>
  );
};
