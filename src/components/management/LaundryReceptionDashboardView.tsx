import React, { useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  Ban,
  ChevronDown,
  ChevronRight,
  Clock,
  FileSpreadsheet,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Shirt,
  Sparkles,
  CheckCircle2,
  Wallet,
} from 'lucide-react';
import { api } from '../../lib/api';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import {
  formatLagosDateTime,
  formatNgn,
  formatStaffRoleLabel,
  getLagosShiftDateFromIso,
  getLagosToday,
} from '../../lib/format';
import type { LaundryOrder, ManagementStateSnapshot, StaffUser } from '../../types/hotel';
import { LaundryView } from './OperationsViews';
import { ShiftHandoverQuickModal } from './ShiftHandoverView';
import { ShiftSummaryReport } from './ShiftSummaryReport';

interface LaundryReceptionDashboardViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

const STAGE_FILTERS = ['All', 'Received', 'Washing', 'Ironing', 'Ready', 'Delivered', 'Cancelled'] as const;

const NEXT_STAGE_MAP: Record<string, LaundryOrder['status'] | undefined> = {
  Received: 'Washing',
  Washing: 'Ironing',
  Ironing: 'Ready',
  Ready: 'Delivered',
};

function getStageTextTone(status: LaundryOrder['status']): string {
  switch (status) {
    case 'Delivered':
      return 'text-emerald-700';
    case 'Ready':
      return 'text-sky-700';
    case 'Washing':
    case 'Ironing':
      return 'text-amber-700';
    case 'Cancelled':
      return 'text-rose-700';
    default:
      return 'text-[#0B192C]';
  }
}

export const LaundryReceptionDashboardView: React.FC<LaundryReceptionDashboardViewProps> = ({
  state,
  user,
  onRefresh,
}) => {
  const today = getLagosToday();
  const [subTab, setSubTab] = useState<'overview' | 'intake' | 'summary' | 'handover'>('overview');
  const [search, setSearch] = useState('');
  const [stageFilter, setStageFilter] = useState<(typeof STAGE_FILTERS)[number]>('All');
  const [customerFilter, setCustomerFilter] = useState<'All' | 'In-House Guest' | 'Outside Customer'>('All');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [flagVoidOrderId, setFlagVoidOrderId] = useState<string | null>(null);
  const [flagVoidReason, setFlagVoidReason] = useState('');
  const [handoverModalOpen, setHandoverModalOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const orders = state.laundryOrders || [];

  const kpis = useMemo(() => {
    const activeNonVoid = orders.filter((o) => o.voidStatus !== 'Voided' && o.status !== 'Cancelled');
    const todayOrders = activeNonVoid.filter(
      (o) => getLagosShiftDateFromIso(o.createdAt, today) === today
    );
    const todayTotalNgn = todayOrders.reduce((s, o) => s + o.totalNgn, 0);
    const received = activeNonVoid.filter((o) => o.status === 'Received').length;
    const processing = activeNonVoid.filter(
      (o) => o.status === 'Washing' || o.status === 'Ironing'
    ).length;
    const ready = activeNonVoid.filter((o) => o.status === 'Ready');
    const deliveredToday = todayOrders.filter((o) => o.status === 'Delivered').length;
    const pendingFolioPosting = activeNonVoid.filter(
      (o) => o.paymentMethod === 'Room Charge' && o.folioChargeStatus === 'Pending Front Desk Receipt'
    );
    return {
      todayCount: todayOrders.length,
      todayTotalNgn,
      received,
      processing,
      readyCount: ready.length,
      readyOrders: ready.slice(0, 6),
      deliveredToday,
      pendingFolioCount: pendingFolioPosting.length,
      pendingFolioAmountNgn: pendingFolioPosting.reduce((s, o) => s + o.totalNgn, 0),
    };
  }, [orders, today]);

  const filteredOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((ord) => {
      if (stageFilter !== 'All' && ord.status !== stageFilter) return false;
      const cType = ord.customerType || (ord.roomNumber ? 'In-House Guest' : 'Outside Customer');
      if (customerFilter !== 'All' && cType !== customerFilter) return false;
      if (!q) return true;
      return (
        ord.orderRef.toLowerCase().includes(q) ||
        ord.guestName.toLowerCase().includes(q) ||
        (ord.roomNumber || '').toLowerCase().includes(q) ||
        (ord.customerPhone || '').toLowerCase().includes(q) ||
        (ord.garmentTagCode || '').toLowerCase().includes(q) ||
        ord.items.some((i) => i.name.toLowerCase().includes(q))
      );
    });
  }, [orders, search, stageFilter, customerFilter]);

  const laundryHandovers = useMemo(
    () =>
      (state.shiftHandovers || []).filter(
        (hv) => hv.moduleScope === 'POS' && hv.unit === 'Laundry Desk'
      ),
    [state.shiftHandovers]
  );

  const handleAdvance = async (orderId: string, nextStatus: LaundryOrder['status']) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.updateLaundryStatus(orderId, nextStatus);
      await onRefresh();
      setFeedback({ type: 'ok', text: `Garment docket updated to "${nextStatus}".` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to update garment stage.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleFlagVoid = async (ord: LaundryOrder) => {
    const cleanReason = flagVoidReason.trim();
    if (cleanReason.length < 4) {
      setFeedback({ type: 'err', text: 'Enter a clear reason before flagging a docket for void.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await api.createVoidRequest({
        sourceType: 'Laundry',
        sourceId: ord.id,
        flagReason: cleanReason,
      });
      setFlagVoidOrderId(null);
      setFlagVoidReason('');
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Flagged ${ord.orderRef} for Supervisor / Administrator void review.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to flag docket for void.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePrint = (ord: LaundryOrder, format: 'docket' | 'invoice') => {
    printDocument({
      format,
      title: format === 'docket' ? 'Laundry Service Docket' : 'Laundry Invoice',
      docRef: ord.orderRef,
      subtitle: 'Laundry Desk · Garment Care & Valet Reception',
      issuedAt: formatLagosDateTime(ord.createdAt),
      issuedBy: ord.staffName,
      meta: [
        { label: 'Customer', value: ord.guestName },
        { label: 'Type', value: ord.customerType || (ord.roomNumber ? 'In-House Guest' : 'Outside Customer') },
        { label: 'Room', value: ord.roomNumber ? `Room ${ord.roomNumber}` : 'Walk-In / Direct' },
        ...(ord.customerPhone ? [{ label: 'Phone', value: ord.customerPhone }] : []),
        ...(ord.garmentTagCode ? [{ label: 'Garment Tag', value: ord.garmentTagCode }] : []),
        { label: 'Billing', value: ord.paymentMethod },
        { label: 'Garment Stage', value: ord.status },
      ],
      columns: [
        { header: 'Garment / Service' },
        { header: 'Qty', align: 'right' },
        { header: 'Unit (₦)', align: 'right' },
        { header: 'Total (₦)', align: 'right' },
      ],
      rows: ord.items.map((i) => [
        i.name,
        i.qty,
        formatNgn(i.unitPriceNgn),
        formatNgn(i.lineTotalNgn),
      ]),
      totals: [
        { label: 'Subtotal', value: formatNgn(ord.subtotalNgn ?? ord.totalNgn) },
        ...(ord.discountNgn && ord.discountNgn > 0
          ? [{ label: 'Discount', value: `-${formatNgn(ord.discountNgn)}` }]
          : []),
        { label: 'Total Due', value: formatNgn(ord.totalNgn), emphasis: true },
      ],
    });
  };

  return (
    <div className="space-y-6">
      {/* Workstation Header */}
      <div className="bg-white border border-slate-200 rounded-lg px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-[#A8802B]">
            <Shirt className="w-3.5 h-3.5" />
            Laundry Department Reception
          </div>
          <h1
            style={{ fontFamily: 'var(--font-display)' }}
            className="text-2xl font-semibold text-[#0B192C] mt-0.5"
          >
            Laundry Reception Dashboard
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {user.name} · <span className="font-mono">{user.staffCode}</span> ·{' '}
            {formatStaffRoleLabel(user)} · {user.shiftAssignment}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSubTab('intake')}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 bg-[#0B192C] hover:bg-[#132844] text-white rounded text-xs font-semibold whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            New Laundry Docket
          </button>
          <button
            type="button"
            onClick={() => setHandoverModalOpen(true)}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 bg-[#C59B43] hover:bg-[#b58c37] text-[#0B192C] rounded text-xs font-semibold whitespace-nowrap cursor-pointer"
          >
            <ArrowRightLeft className="w-3.5 h-3.5" />
            Shift Handover
          </button>
          <button
            type="button"
            onClick={() => onRefresh()}
            className="inline-flex items-center gap-1.5 h-9 px-3 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-md w-fit">
        {[
          { id: 'overview', label: 'Reception Queue & KPIs' },
          { id: 'intake', label: 'New Docket Intake (POS)' },
          { id: 'summary', label: 'Shift Summary Report' },
          { id: 'handover', label: `Shift Handovers (${laundryHandovers.length})` },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSubTab(tab.id as typeof subTab)}
            className={`px-3.5 py-2 rounded text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors ${
              subTab === tab.id
                ? 'bg-[#0B192C] text-white'
                : 'text-slate-600 hover:text-[#0B192C]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {feedback && (
        <div
          className={`px-4 py-3 rounded-md border text-xs flex items-center justify-between gap-3 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-[11px] font-semibold underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      <ShiftHandoverQuickModal
        open={handoverModalOpen}
        onClose={() => setHandoverModalOpen(false)}
        state={state}
        user={user}
        defaultScope="POS"
        defaultUnit="Laundry Desk"
        onSuccess={(ref) =>
          setFeedback({
            type: 'ok',
            text: `Laundry Desk Shift Handover ${ref} submitted. Incoming Laundry Desk staff must acknowledge receipt.`,
          })
        }
        onRefresh={onRefresh}
      />

      {subTab === 'intake' ? (
        <LaundryView state={state} user={user} onRefresh={onRefresh} />
      ) : subTab === 'summary' ? (
        <ShiftSummaryReport
          state={state}
          user={user}
          unitFilter="Laundry"
          initialPoint="Laundry Desk"
        />
      ) : subTab === 'handover' ? (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[#0B192C]">
                Laundry Desk Shift Handover Log
              </h2>
              <p className="text-xs text-slate-500">
                Track outgoing garment counts, cash floats, and incoming acknowledgments for Laundry Desk.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setHandoverModalOpen(true)}
              className="inline-flex items-center gap-1.5 h-9 px-3 bg-[#0B192C] text-white rounded text-xs font-semibold cursor-pointer"
            >
              <ArrowRightLeft className="w-3.5 h-3.5" />
              Submit New Handover
            </button>
          </div>
          {laundryHandovers.length === 0 ? (
            <p className="text-xs text-slate-500 py-8 text-center">
              No Laundry Desk shift handovers have been recorded yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-slate-500">
                    <th className="py-2 pr-3">Ref</th>
                    <th className="py-2 pr-3">Shift Date</th>
                    <th className="py-2 pr-3">Outgoing Staff</th>
                    <th className="py-2 pr-3 text-right">Cash Float</th>
                    <th className="py-2 pr-3">Summary</th>
                    <th className="py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {laundryHandovers.map((hv) => (
                    <tr key={hv.id} className="align-top">
                      <td className="py-2.5 pr-3 font-mono font-semibold text-[#0B192C] whitespace-nowrap">
                        {hv.handoverRef}
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-slate-600 whitespace-nowrap">
                        {hv.shiftDate}
                      </td>
                      <td className="py-2.5 pr-3 text-[#0B192C] whitespace-nowrap">
                        {hv.outgoingStaffName}
                      </td>
                      <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-[#0B192C] whitespace-nowrap">
                        {formatNgn(hv.cashFloatNgn)}
                      </td>
                      <td className="py-2.5 pr-3 text-slate-600 max-w-md">{hv.summaryReport}</td>
                      <td className="py-2.5 font-semibold whitespace-nowrap">
                        <span
                          className={
                            hv.status === 'Acknowledged' ? 'text-emerald-700' : 'text-amber-700'
                          }
                        >
                          {hv.status}
                        </span>
                        {hv.acknowledgedByName && (
                          <span className="block text-[10px] font-normal text-slate-500">
                            by {hv.acknowledgedByName}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <>
          {/* KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="flex items-center justify-between text-slate-500 text-xs mb-1">
                <span>Today&apos;s Dockets</span>
                <Shirt className="w-4 h-4 text-[#C59B43]" />
              </div>
              <p className="text-2xl font-bold font-mono tabular-nums text-[#0B192C]">
                {kpis.todayCount}
              </p>
              <p className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
                {formatNgn(kpis.todayTotalNgn)} booked
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="flex items-center justify-between text-slate-500 text-xs mb-1">
                <span>Awaiting Wash</span>
                <Clock className="w-4 h-4 text-slate-500" />
              </div>
              <p className="text-2xl font-bold font-mono tabular-nums text-[#0B192C]">
                {kpis.received}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">Received at desk</p>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="flex items-center justify-between text-slate-500 text-xs mb-1">
                <span>Washing &amp; Ironing</span>
                <Sparkles className="w-4 h-4 text-amber-600" />
              </div>
              <p className="text-2xl font-bold font-mono tabular-nums text-amber-700">
                {kpis.processing}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">In garment care</p>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="flex items-center justify-between text-slate-500 text-xs mb-1">
                <span>Ready for Pickup</span>
                <CheckCircle2 className="w-4 h-4 text-sky-600" />
              </div>
              <p className="text-2xl font-bold font-mono tabular-nums text-sky-700">
                {kpis.readyCount}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {kpis.deliveredToday} delivered today
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="flex items-center justify-between text-slate-500 text-xs mb-1">
                <span>Pending Folio Queue</span>
                <Wallet className="w-4 h-4 text-[#0B192C]" />
              </div>
              <p className="text-2xl font-bold font-mono tabular-nums text-[#0B192C]">
                {kpis.pendingFolioCount}
              </p>
              <p className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
                {formatNgn(kpis.pendingFolioAmountNgn)} awaiting Front Desk
              </p>
            </div>
          </div>

          {/* Ready for Pickup / Delivery Callout */}
          {kpis.readyOrders.length > 0 && (
            <div className="bg-white border border-sky-200 rounded-lg p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-sky-900">
                  Ready for Guest Delivery / Walk-In Collection ({kpis.readyCount})
                </h2>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                {kpis.readyOrders.map((ord) => (
                  <div
                    key={ord.id}
                    className="border border-slate-200 rounded-md p-3 flex items-center justify-between gap-3 bg-sky-50/30"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[#0B192C] truncate">
                        {ord.guestName}
                      </p>
                      <p className="text-[11px] font-mono text-slate-500">
                        {ord.orderRef} · {ord.roomNumber ? `Room ${ord.roomNumber}` : 'Walk-In'}
                        {ord.garmentTagCode ? ` · Tag ${ord.garmentTagCode}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleAdvance(ord.id, 'Delivered')}
                      className="px-2.5 py-1.5 bg-[#0B192C] text-white rounded text-[11px] font-semibold whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      Mark Delivered
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Filterable Docket Queue */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-[#0B192C]">
                Laundry Reception Docket Queue ({filteredOrders.length})
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Ref, guest, room, phone, tag..."
                    className="h-9 pl-8 pr-3 border border-slate-300 rounded text-xs w-60"
                  />
                </div>
                <select
                  value={customerFilter}
                  onChange={(e) => setCustomerFilter(e.target.value as typeof customerFilter)}
                  className="h-9 px-2.5 border border-slate-300 rounded text-xs bg-white"
                >
                  <option value="All">All Customers</option>
                  <option value="In-House Guest">In-House Guests</option>
                  <option value="Outside Customer">Outside Customers</option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    exportToExcel(
                      `gladmann_laundry_reception_${today}`,
                      'Laundry Queue',
                      [
                        { header: 'Order Ref', value: (o) => o.orderRef },
                        { header: 'Date/Time', value: (o) => formatLagosDateTime(o.createdAt) },
                        { header: 'Customer', value: (o) => o.guestName },
                        { header: 'Phone', value: (o) => o.customerPhone || '' },
                        { header: 'Type', value: (o) => o.customerType || 'In-House Guest' },
                        { header: 'Room', value: (o) => o.roomNumber || 'Walk-in' },
                        { header: 'Tag Code', value: (o) => o.garmentTagCode || '' },
                        {
                          header: 'Garments',
                          value: (o) => o.items.map((i) => `${i.qty}x ${i.name}`).join('; '),
                        },
                        { header: 'Total (NGN)', value: (o) => o.totalNgn },
                        { header: 'Payment', value: (o) => o.paymentMethod },
                        { header: 'Folio Status', value: (o) => o.folioChargeStatus || 'Direct' },
                        { header: 'Stage', value: (o) => o.status },
                      ],
                      filteredOrders
                    )
                  }
                  className="inline-flex items-center gap-1.5 h-9 px-3 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                  Excel
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {STAGE_FILTERS.map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStageFilter(st)}
                  className={`px-3 py-1.5 rounded border text-xs font-semibold cursor-pointer ${
                    stageFilter === st
                      ? 'border-[#0B192C] bg-[#0B192C] text-white'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-slate-500">
                    <th className="py-2.5 pr-2 w-7" aria-label="Expand docket" />
                    <th className="py-2.5 pr-3">Ref</th>
                    <th className="py-2.5 pr-3">Customer / Room</th>
                    <th className="py-2.5 pr-3">Garments</th>
                    <th className="py-2.5 pr-3 text-right">Amount</th>
                    <th className="py-2.5 pr-3">Billing</th>
                    <th className="py-2.5 pr-3">Stage</th>
                    <th className="py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredOrders.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-500">
                        No laundry dockets match the selected filters.
                      </td>
                    </tr>
                  ) : (
                    filteredOrders.map((ord) => {
                      const nextStage = NEXT_STAGE_MAP[ord.status];
                      const isVoided = ord.voidStatus === 'Voided';
                      const isFlagged = ord.voidStatus === 'Flagged for Void';
                      const isExpanded = expandedId === ord.id;
                      return (
                        <React.Fragment key={ord.id}>
                          <tr className={`h-11 ${isVoided ? 'bg-rose-50/40 text-slate-400' : ''}`}>
                            <td className="py-2 pr-2">
                              <button
                                type="button"
                                onClick={() => setExpandedId(isExpanded ? null : ord.id)}
                                className="p-1 text-slate-500 hover:text-[#0B192C] cursor-pointer"
                                aria-label="Toggle docket details"
                              >
                                {isExpanded ? (
                                  <ChevronDown className="w-4 h-4" />
                                ) : (
                                  <ChevronRight className="w-4 h-4" />
                                )}
                              </button>
                            </td>
                            <td className="py-2 pr-3 font-mono font-semibold text-[#0B192C] whitespace-nowrap">
                              <span className={isVoided ? 'line-through text-rose-700' : ''}>
                                {ord.orderRef}
                              </span>
                              <span className="block text-[10px] font-normal text-slate-400">
                                {formatLagosDateTime(ord.createdAt)}
                              </span>
                            </td>
                            <td className="py-2 pr-3">
                              <span className="font-semibold text-[#0B192C]">{ord.guestName}</span>
                              <span className="block text-[11px] font-mono text-slate-500">
                                {ord.roomNumber
                                  ? `Room ${ord.roomNumber}`
                                  : ord.customerType || 'Outside Customer'}
                                {ord.garmentTagCode ? ` · Tag ${ord.garmentTagCode}` : ''}
                                {ord.customerPhone ? ` · ${ord.customerPhone}` : ''}
                              </span>
                            </td>
                            <td className="py-2 pr-3 text-slate-600 max-w-xs truncate">
                              {ord.items.map((i) => `${i.qty}x ${i.name}`).join(', ')}
                            </td>
                            <td
                              className={`py-2 pr-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                                isVoided ? 'line-through text-rose-700' : 'text-[#0B192C]'
                              }`}
                            >
                              {formatNgn(ord.totalNgn)}
                            </td>
                            <td className="py-2 pr-3 whitespace-nowrap">
                              <span>{ord.paymentMethod}</span>
                              {ord.folioChargeStatus && (
                                <span
                                  className={`block text-[10px] font-semibold ${
                                    ord.folioChargeStatus === 'Posted to Folio'
                                      ? 'text-emerald-700'
                                      : ord.folioChargeStatus === 'Rejected'
                                        ? 'text-rose-700'
                                        : 'text-amber-700'
                                  }`}
                                >
                                  {ord.folioChargeStatus}
                                </span>
                              )}
                            </td>
                            <td className="py-2 pr-3 font-semibold whitespace-nowrap">
                              <span className={getStageTextTone(ord.status)}>{ord.status}</span>
                              {ord.voidStatus && ord.voidStatus !== 'None' && (
                                <span
                                  className={`block text-[10px] ${
                                    isVoided ? 'text-rose-700' : 'text-amber-700'
                                  }`}
                                >
                                  {ord.voidStatus}
                                </span>
                              )}
                            </td>
                            <td className="py-2 text-right whitespace-nowrap space-x-1.5">
                              {!isVoided && nextStage && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleAdvance(ord.id, nextStage)}
                                  className="px-2.5 py-1 bg-[#0B192C] text-white rounded text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                                >
                                  Mark {nextStage}
                                </button>
                              )}
                              {!isVoided && !isFlagged && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setFlagVoidOrderId(flagVoidOrderId === ord.id ? null : ord.id);
                                    setFlagVoidReason('');
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-1 border border-rose-200 text-rose-700 rounded text-[11px] hover:bg-rose-50 cursor-pointer"
                                >
                                  <Ban className="w-3 h-3" />
                                  Flag Void
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handlePrint(ord, 'docket')}
                                className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded text-[11px] text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                              >
                                <Printer className="w-3 h-3" />
                                Docket
                              </button>
                              <button
                                type="button"
                                onClick={() => handlePrint(ord, 'invoice')}
                                className="px-2 py-1 border border-slate-300 rounded text-[11px] text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                              >
                                Invoice
                              </button>
                            </td>
                          </tr>
                          {flagVoidOrderId === ord.id && (
                            <tr className="bg-rose-50/50">
                              <td colSpan={8} className="px-4 py-3">
                                <div className="flex flex-wrap items-center gap-2 text-xs">
                                  <input
                                    type="text"
                                    value={flagVoidReason}
                                    onChange={(e) => setFlagVoidReason(e.target.value)}
                                    placeholder="Reason for void request (sent to Laundry Supervisor / Admin)..."
                                    className="flex-1 min-w-[240px] h-8 px-2.5 border border-rose-300 rounded bg-white"
                                  />
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => handleFlagVoid(ord)}
                                    className="h-8 px-3 bg-rose-700 text-white font-semibold rounded cursor-pointer disabled:opacity-50"
                                  >
                                    Submit Void Request
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setFlagVoidOrderId(null);
                                      setFlagVoidReason('');
                                    }}
                                    className="h-8 px-2.5 border border-slate-300 bg-white rounded cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </td>
                            </tr>
                          )}
                          {isExpanded && (
                            <tr className="bg-slate-50/80">
                              <td colSpan={8} className="px-4 py-3 text-xs space-y-2">
                                <div className="flex flex-wrap gap-x-6 gap-y-1 text-slate-600">
                                  <span>
                                    Logged By:{' '}
                                    <strong className="text-[#0B192C]">{ord.staffName}</strong>
                                  </span>
                                  <span>
                                    Subtotal:{' '}
                                    <strong className="font-mono">
                                      {formatNgn(ord.subtotalNgn ?? ord.totalNgn)}
                                    </strong>
                                  </span>
                                  {(ord.discountNgn || 0) > 0 && (
                                    <span>
                                      Discount:{' '}
                                      <strong className="font-mono text-rose-700">
                                        -{formatNgn(ord.discountNgn || 0)}
                                      </strong>
                                    </span>
                                  )}
                                </div>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                                  <div>
                                    <p className="font-semibold text-[#0B192C] mb-1">Garment Lines</p>
                                    <ul className="space-y-0.5 text-slate-600">
                                      {ord.items.map((item, idx) => (
                                        <li key={idx} className="flex justify-between font-mono text-[11px]">
                                          <span>
                                            {item.qty}x {item.name}
                                          </span>
                                          <span>{formatNgn(item.lineTotalNgn)}</span>
                                        </li>
                                      ))}
                                    </ul>
                                  </div>
                                  {Array.isArray(ord.statusHistory) && ord.statusHistory.length > 0 && (
                                    <div>
                                      <p className="font-semibold text-[#0B192C] mb-1">
                                        Garment Tracking History
                                      </p>
                                      <ul className="space-y-0.5 text-[11px] text-slate-600">
                                        {ord.statusHistory.map((h, idx) => (
                                          <li key={idx}>
                                            <strong className="text-[#0B192C]">{h.status}</strong> ·{' '}
                                            {h.actorName} ·{' '}
                                            <span className="font-mono">
                                              {formatLagosDateTime(h.changedAt)}
                                            </span>
                                            {h.note ? ` — ${h.note}` : ''}
                                          </li>
                                        ))}
                                      </ul>
                                    </div>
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
        </>
      )}
    </div>
  );
};
