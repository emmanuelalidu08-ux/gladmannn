import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  FileSpreadsheet,
  KeyRound,
  Lock,
  Minus,
  Plus,
  Printer,
  Search,
  ShoppingCart,
  Trash2,
  UserPlus,
  Wrench,
  XCircle,
} from 'lucide-react';
import { api } from '../../lib/api';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import {
  formatLagosDateTime,
  formatNgn,
  formatRoleLabel,
  formatStaffRoleLabel,
  getLagosShiftDateFromIso,
  getLagosToday,
  getRoomStatusTone,
  getUserGroupDescription,
  SUPERVISOR_UNITS,
} from '../../lib/format';
import { getSupervisorScope } from '../../lib/supervisorScope';
import type {
  DepartmentName,
  GoodsReceivedNote,
  InventoryItem,
  InventoryMovement,
  LaundryOrder,
  LaundryServiceItem,
  MaintenancePurchaseRequest,
  ManagementStateSnapshot,
  PurchaseRequest,
  PurchaseRequestStage,
  RoomStatus,
  StaffRole,
  StaffUser,
  StockRequisition,
  SupervisorUnit,
} from '../../types/hotel';
import { ShiftRecordsPanel } from './ShiftRecordsPanel';
import { DepartmentShiftSummaryMatrix } from './DepartmentShiftSummaryMatrix';
import { ShiftHandoverQuickModal } from './ShiftHandoverView';
import { DamagedStockView } from './DamagedStockView';
import { RfidAuditLogPanel } from './RfidAuditLogPanel';
import { HousekeepingInventoryView } from './HousekeepingInventoryView';
import { MarketListGrnPanel } from './MarketListGrnPanel';
import {
  createDefaultTerminalSelection,
  PosTerminalSelector,
  toTerminalPaymentPayload,
  type TerminalInputState,
} from './PosTerminalSelector';

interface SharedModuleProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

// -----------------------------------------------------------------------------
// LAUNDRY OPERATIONS (POS DOCKET BUILDER + CUSTOM CUSTOMER NAME + FRONT DESK QUEUE)
// -----------------------------------------------------------------------------
export const LaundryView: React.FC<SharedModuleProps> = ({ state, user, onRefresh }) => {
  const today = getLagosToday();
  const [categoryFilter, setCategoryFilter] = useState<string>('All');
  const [cart, setCart] = useState<Array<{ item: LaundryServiceItem; qty: number }>>([]);
  const [customerType, setCustomerType] = useState<'In-House Guest' | 'Outside Customer'>('In-House Guest');
  const [paymentMethod, setPaymentMethod] = useState<
    'Room Charge' | 'Cash' | 'POS' | 'Bank Transfer' | 'Corporate Account' | 'Complimentary'
  >('Room Charge');
  const [roomNumber, setRoomNumber] = useState('');
  const [guestName, setGuestName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [garmentTagCode, setGarmentTagCode] = useState('');
  const [discountNgn, setDiscountNgn] = useState<number>(0);
  const [terminalSel, setTerminalSel] = useState<TerminalInputState>(() =>
    createDefaultTerminalSelection(state, 'Laundry Desk')
  );
  const [flagVoidOrderId, setFlagVoidOrderId] = useState<string | null>(null);
  const [flagVoidReason, setFlagVoidReason] = useState<string>('');
  const [expandedLaundryId, setExpandedLaundryId] = useState<string | null>(null);
  const [laundryHandoverOpen, setLaundryHandoverOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const occupiedRooms = useMemo(
    () => state.rooms.filter((r) => r.status === 'Occupied' && r.activeFolioId),
    [state.rooms]
  );

  const activeLaundryServices = useMemo(
    () => state.laundryServices.filter((s) => s.active !== false),
    [state.laundryServices]
  );

  const categories = useMemo(() => {
    const set = new Set<string>(['All']);
    for (const svc of activeLaundryServices) set.add(svc.category);
    return Array.from(set);
  }, [activeLaundryServices]);

  const visibleServices = useMemo(
    () =>
      activeLaundryServices.filter(
        (s) => categoryFilter === 'All' || s.category === categoryFilter
      ),
    [activeLaundryServices, categoryFilter]
  );

  const selectedRoomFolioGuest = useMemo(() => {
    if (!roomNumber) return '';
    const rm = occupiedRooms.find((r) => r.roomNumber === roomNumber);
    const fol = rm ? state.folios.find((f) => f.id === rm.activeFolioId) : undefined;
    return fol?.guestName || '';
  }, [occupiedRooms, roomNumber, state.folios]);

  const addToCart = (item: LaundryServiceItem) => {
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.item.id === item.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], qty: next[idx].qty + 1 };
        return next;
      }
      return [...prev, { item, qty: 1 }];
    });
  };

  const adjustQty = (itemId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((c) => (c.item.id === itemId ? { ...c, qty: c.qty + delta } : c))
        .filter((c) => c.qty > 0)
    );
  };

  const subtotal = cart.reduce((sum, c) => sum + c.item.priceNgn * c.qty, 0);
  const total = Math.max(0, subtotal - discountNgn);

  const handleSubmitDocket = async () => {
    if (cart.length === 0) return;
    if (paymentMethod === 'Room Charge' && !roomNumber) {
      setFeedback({ type: 'err', text: 'Select an occupied room for a Room Charge laundry docket.' });
      return;
    }
    if (paymentMethod !== 'Room Charge' && !guestName.trim()) {
      setFeedback({ type: 'err', text: 'Enter the customer name for this walk-in/direct docket.' });
      return;
    }

    setBusy(true);
    setFeedback(null);
    try {
      const res = (await api.createLaundryOrder({
        items: cart.map((c) => ({ itemId: c.item.id, qty: c.qty })),
        paymentMethod,
        ...(paymentMethod === 'POS'
          ? { terminalPayment: toTerminalPaymentPayload(terminalSel, state) }
          : {}),
        roomNumber: paymentMethod === 'Room Charge' ? roomNumber : undefined,
        guestName: guestName.trim() || selectedRoomFolioGuest || 'Walk-in Guest',
        customerType,
        customerPhone: customerPhone.trim() || undefined,
        garmentTagCode: garmentTagCode.trim() || undefined,
        discountNgn,
      })) as any;
      setCart([]);
      setDiscountNgn(0);
      setGuestName('');
      setCustomerPhone('');
      setGarmentTagCode('');
      setTerminalSel(createDefaultTerminalSelection(state, 'Laundry Desk'));
      await onRefresh();
      setFeedback({
        type: 'ok',
        text:
          res.order.paymentMethod === 'Room Charge'
            ? `Laundry docket ${res.order.orderRef} for ${res.order.guestName} (${formatNgn(
                res.order.totalNgn
              )}) queued for Front Desk receipt before posting to Room ${res.order.roomNumber}.`
            : `Laundry docket ${res.order.orderRef} for ${res.order.guestName} settled (${formatNgn(
                res.order.totalNgn
              )} via ${res.order.paymentMethod}${
                res.order.terminalPayment ? ` · ${res.order.terminalPayment.terminalId}` : ''
              }).`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to submit laundry docket.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleFlagVoid = async (ord: LaundryOrder) => {
    const cleanReason = flagVoidReason.trim();
    if (cleanReason.length < 4) {
      setFeedback({ type: 'err', text: 'Provide a clear reason before flagging a laundry docket for void.' });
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
        text: `Flagged laundry docket ${ord.orderRef} for Admin/Super Admin void approval.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to flag laundry docket for void.',
      });
    } finally {
      setBusy(false);
    }
  };

  const advance = async (id: string, status: string) => {
    setBusy(true);
    try {
      await api.updateLaundryStatus(id, status);
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to advance laundry stage.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePrintLaundry = (ord: LaundryOrder, format: 'docket' | 'invoice') => {
    printDocument({
      format,
      title: format === 'docket' ? 'Laundry Service Docket' : 'Laundry Invoice',
      docRef: ord.orderRef,
      subtitle: 'Laundry Desk · Valet & Dry Cleaning',
      issuedAt: formatLagosDateTime(ord.createdAt),
      issuedBy: ord.staffName,
      meta: [
        { label: 'Customer Name', value: ord.guestName },
        { label: 'Room', value: ord.roomNumber ? `Room ${ord.roomNumber}` : 'Walk-In / Direct' },
        { label: 'Billing', value: ord.paymentMethod },
        ...(ord.terminalPayment
          ? [
              {
                label: 'POS Terminal',
                value: `${ord.terminalPayment.terminalId} · ${ord.terminalPayment.provider}`,
              },
              {
                label: 'RRN / Auth',
                value: `${ord.terminalPayment.rrn} / ${ord.terminalPayment.authCode}`,
              },
            ]
          : []),
        ...(ord.folioChargeStatus
          ? [{ label: 'Front Desk Status', value: ord.folioChargeStatus }]
          : []),
        ...(ord.voidStatus && ord.voidStatus !== 'None'
          ? [{ label: 'Void Status', value: `${ord.voidStatus}${ord.voidReason ? ` (${ord.voidReason})` : ''}` }]
          : []),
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
      {/* Header Strip & Category Filter */}
      <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`min-h-[40px] px-3.5 text-xs font-semibold rounded border transition-colors cursor-pointer ${
                categoryFilter === cat
                  ? 'border-[#0B192C] bg-[#0B192C] text-white'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setLaundryHandoverOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#C59B43] hover:bg-[#b58c37] text-[#0B192C] font-semibold rounded text-xs cursor-pointer"
          >
            <ArrowRightLeft className="w-3.5 h-3.5" />
            Submit Shift Handover
          </button>
          <button
            type="button"
            onClick={() =>
              exportToExcel(
                `gladmann_laundry_orders_${today}`,
                'Laundry Orders',
                [
                  { header: 'Order Ref', value: (o) => o.orderRef },
                  { header: 'Created At', value: (o) => formatLagosDateTime(o.createdAt) },
                  { header: 'Customer Name', value: (o) => o.guestName },
                  { header: 'Room', value: (o) => o.roomNumber || 'Walk-in' },
                  { header: 'Garments', value: (o) => o.items.map((i) => `${i.qty}x ${i.name}`).join('; ') },
                  { header: 'Total (NGN)', value: (o) => o.totalNgn },
                  { header: 'Payment Method', value: (o) => o.paymentMethod },
                  { header: 'Folio Status', value: (o) => o.folioChargeStatus || 'Direct Settlement' },
                  { header: 'Stage', value: (o) => o.status },
                  { header: 'Staff', value: (o) => o.staffName },
                ],
                state.laundryOrders
              )
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
            Export Excel
          </button>
        </div>
      </div>

      <ShiftHandoverQuickModal
        open={laundryHandoverOpen}
        onClose={() => setLaundryHandoverOpen(false)}
        state={state}
        user={user}
        defaultScope="POS"
        defaultUnit="Laundry Desk"
        onSuccess={(ref) =>
          setFeedback({
            type: 'ok',
            text: `Laundry Shift Handover ${ref} submitted. Incoming Laundry Desk staff must acknowledge receipt before accessing Laundry POS.`,
          })
        }
        onRefresh={onRefresh}
      />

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

      {/* POS-Style Laundry Garment Pad + Docket Builder */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-3">
          {visibleServices.map((svc) => (
            <button
              key={svc.id}
              type="button"
              onClick={() => addToCart(svc)}
              className="min-h-[84px] p-4 bg-white border border-slate-200 hover:border-[#0B192C] active:scale-[0.99] rounded-lg text-left flex flex-col justify-between transition-all cursor-pointer"
            >
              <div>
                <p className="text-[11px] text-slate-500">{svc.category}</p>
                <p className="text-sm font-semibold text-[#0B192C] mt-0.5">{svc.name}</p>
              </div>
              <div className="pt-2 flex items-center justify-between">
                <span className="font-mono tabular-nums text-sm font-bold text-[#0B192C]">
                  {formatNgn(svc.priceNgn)}
                </span>
                <span className="text-xs font-medium text-[#A8802B]">+ Add to Docket</span>
              </div>
            </button>
          ))}
        </div>

        {/* Laundry Docket / Invoice Cart */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-200">
            <h3 className="text-sm font-bold text-[#0B192C]">Current Laundry Docket</h3>
            {cart.length > 0 && (
              <button
                type="button"
                onClick={() => setCart([])}
                className="text-xs text-rose-600 hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear
              </button>
            )}
          </div>

          {cart.length === 0 ? (
            <p className="text-xs text-slate-400 py-8 text-center">
              Tap garment &amp; valet services on the left to build a multi-item laundry docket.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto">
              {cart.map(({ item, qty }) => (
                <div key={item.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium text-[#0B192C] truncate">{item.name}</p>
                    <p className="text-[11px] font-mono tabular-nums text-slate-500">
                      {formatNgn(item.priceNgn)} × {qty}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => adjustQty(item.id, -1)}
                      className="w-9 h-9 rounded border border-slate-300 flex items-center justify-center hover:bg-slate-100 cursor-pointer"
                      aria-label="Decrease quantity"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <span className="w-6 text-center text-xs font-mono font-semibold">{qty}</span>
                    <button
                      type="button"
                      onClick={() => adjustQty(item.id, 1)}
                      className="w-9 h-9 rounded border border-slate-300 flex items-center justify-center hover:bg-slate-100 cursor-pointer"
                      aria-label="Increase quantity"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="pt-3 border-t border-slate-200 space-y-3 text-xs">
            {/* Customer Type & Details */}
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-slate-600 mb-1">Customer Category</label>
                <select
                  value={customerType}
                  onChange={(e) => {
                    const nextType = e.target.value as 'In-House Guest' | 'Outside Customer';
                    setCustomerType(nextType);
                    if (nextType === 'Outside Customer' && paymentMethod === 'Room Charge') {
                      setPaymentMethod('POS');
                      setRoomNumber('');
                    }
                  }}
                  className="w-full h-10 px-2.5 border border-slate-300 rounded bg-white text-xs font-medium"
                >
                  <option value="In-House Guest">In-House Hotel Guest</option>
                  <option value="Outside Customer">Outside / Walk-in Customer</option>
                </select>
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Garment Tag Code</label>
                <input
                  type="text"
                  value={garmentTagCode}
                  onChange={(e) => setGarmentTagCode(e.target.value)}
                  placeholder="e.g. TAG-408"
                  className="w-full h-10 px-3 border border-slate-300 rounded text-xs font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-slate-700 font-medium mb-1">
                  Customer Name {paymentMethod === 'Room Charge' ? '(Docket Label)' : '(Required)'}
                </label>
                <input
                  type="text"
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                  placeholder={
                    paymentMethod === 'Room Charge' && selectedRoomFolioGuest
                      ? `Default: ${selectedRoomFolioGuest}`
                      : 'Customer full name...'
                  }
                  className="w-full h-10 px-3 border border-slate-300 rounded text-xs"
                />
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Customer Phone</label>
                <input
                  type="tel"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="+234 80..."
                  className="w-full h-10 px-3 border border-slate-300 rounded text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-slate-600 mb-1">Billing Method</label>
                <select
                  value={paymentMethod}
                  onChange={(e) => {
                    const nextMethod = e.target.value as
                      | 'Room Charge'
                      | 'Cash'
                      | 'POS'
                      | 'Bank Transfer'
                      | 'Corporate Account'
                      | 'Complimentary';
                    setPaymentMethod(nextMethod);
                    if (nextMethod === 'Room Charge') setCustomerType('In-House Guest');
                  }}
                  className="w-full h-10 px-2.5 border border-slate-300 rounded bg-white text-xs font-medium"
                >
                  {customerType === 'In-House Guest' && (
                    <option value="Room Charge">Charge to Room Folio</option>
                  )}
                  <option value="Cash">Cash</option>
                  <option value="POS">POS Card</option>
                  <option value="Bank Transfer">Bank Transfer</option>
                  <option value="Corporate Account">Corporate / Company Account</option>
                  <option value="Complimentary">Complimentary</option>
                </select>
              </div>

              {paymentMethod === 'Room Charge' && (
                <div>
                  <label className="block text-slate-600 mb-1">Occupied Room</label>
                  <select
                    value={roomNumber}
                    onChange={(e) => setRoomNumber(e.target.value)}
                    className="w-full h-10 px-2.5 border border-slate-300 rounded bg-white text-xs font-medium"
                  >
                    <option value="">Select Room...</option>
                    {occupiedRooms.map((r) => {
                      const fol = state.folios.find((f) => f.id === r.activeFolioId);
                      return (
                        <option key={r.id} value={r.roomNumber}>
                          Rm {r.roomNumber} · {fol?.guestName || 'Guest'}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}
            </div>

            {paymentMethod === 'Room Charge' && (
              <p className="p-2.5 bg-amber-50 border border-amber-200 rounded text-[11px] text-amber-900">
                Room-charged laundry dockets queue at the Front Desk for receipt before posting to
                the Guest Folio.
              </p>
            )}

            {paymentMethod === 'POS' && (
              <PosTerminalSelector
                state={state}
                salesPoint="Laundry Desk"
                value={terminalSel}
                onChange={setTerminalSel}
                compact
              />
            )}

            <div className="flex items-center justify-between gap-3">
              <span className="text-slate-600">Discount (₦)</span>
              <input
                type="number"
                min={0}
                max={subtotal}
                value={discountNgn || ''}
                onChange={(e) => setDiscountNgn(Math.max(0, Number(e.target.value)))}
                placeholder="0"
                className="w-28 h-9 px-2.5 border border-slate-300 rounded text-right font-mono"
              />
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-slate-200 text-sm font-bold text-[#0B192C]">
              <span>Docket Total</span>
              <span className="font-mono tabular-nums">{formatNgn(total)}</span>
            </div>

            <button
              type="button"
              disabled={busy || cart.length === 0}
              onClick={handleSubmitDocket}
              className="w-full min-h-[46px] bg-[#0B192C] hover:bg-[#132844] disabled:bg-slate-200 disabled:text-slate-500 text-white text-sm font-semibold rounded-md transition-colors cursor-pointer"
            >
              {busy
                ? 'Processing...'
                : paymentMethod === 'Room Charge'
                  ? 'Submit Docket to Front Desk Queue'
                  : 'Complete & Print Laundry Docket'}
            </button>
          </div>
        </div>
      </div>

      {/* Active & Completed Laundry Orders Table */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <h3 className="text-sm font-semibold text-[#0B192C] mb-3">
          Active &amp; Completed Laundry Dockets ({state.laundryOrders.length})
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-left text-slate-500">
                <th className="py-2.5 pr-2 w-7" aria-label="Expand docket" />
                <th className="py-2.5 pr-3">Ref</th>
                <th className="py-2.5 pr-3">Customer / Room</th>
                <th className="py-2.5 pr-3">Garments</th>
                <th className="py-2.5 pr-3 text-right">Amount</th>
                <th className="py-2.5 pr-3">Billing &amp; Folio</th>
                <th className="py-2.5 pr-3">Stage</th>
                <th className="py-2.5 text-right">Stage &amp; Print</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {state.laundryOrders.map((ord) => {
                const nextMap: Record<string, string> = {
                  Received: 'Washing',
                  Washing: 'Ironing',
                  Ironing: 'Ready',
                  Ready: 'Delivered',
                };
                const next = nextMap[ord.status];
                const isVoided = ord.voidStatus === 'Voided';
                const isFlagged = ord.voidStatus === 'Flagged for Void';
                const isExpanded = expandedLaundryId === ord.id;
                return (
                  <React.Fragment key={ord.id}>
                    <tr className={`h-11 ${isVoided ? 'bg-rose-50/40 text-slate-400' : ''}`}>
                      <td className="py-2 pr-2">
                        <button
                          type="button"
                          onClick={() => setExpandedLaundryId(isExpanded ? null : ord.id)}
                          className="p-1 text-slate-500 hover:text-[#0B192C] cursor-pointer"
                          aria-label={isExpanded ? 'Collapse docket details' : 'Expand docket details'}
                        >
                          {isExpanded ? (
                            <ChevronDown className="w-4 h-4" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                        </button>
                      </td>
                      <td className="py-2 pr-3 font-mono font-semibold text-[#0B192C]">
                        <span className={isVoided ? 'line-through text-rose-700' : ''}>
                          {ord.orderRef}
                        </span>
                        <span className="block text-[10px] text-slate-400 font-normal">
                          {formatLagosDateTime(ord.createdAt)}
                        </span>
                      </td>
                      <td className="py-2 pr-3">
                        <span className="font-medium text-[#0B192C]">{ord.guestName}</span>
                        <span className="block text-[11px] font-mono text-slate-500">
                          {ord.roomNumber ? `Room ${ord.roomNumber}` : ord.customerType || 'Outside Customer'}
                          {ord.garmentTagCode ? ` · Tag ${ord.garmentTagCode}` : ''}
                        </span>
                      </td>
                      <td className="py-2 pr-3 text-slate-600 max-w-xs truncate">
                        {ord.items.map((i) => `${i.qty}x ${i.name}`).join(', ')}
                      </td>
                      <td
                        className={`py-2 pr-3 text-right font-mono tabular-nums font-semibold ${
                          isVoided ? 'line-through text-rose-700' : 'text-[#0B192C]'
                        }`}
                      >
                        {formatNgn(ord.totalNgn)}
                      </td>
                      <td className="py-2 pr-3">
                        <span>{ord.paymentMethod}</span>
                        {ord.terminalPayment && (
                          <span className="block text-[10px] font-mono text-slate-500">
                            {ord.terminalPayment.terminalId} · {ord.terminalPayment.provider} · RRN {ord.terminalPayment.rrn}
                          </span>
                        )}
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
                      <td className="py-2 pr-3 font-medium text-[#0B192C]">
                        <span>{ord.status}</span>
                        {ord.voidStatus && ord.voidStatus !== 'None' && (
                          <span
                            className={`block text-[10px] font-semibold ${
                              isVoided ? 'text-rose-700' : 'text-amber-700'
                            }`}
                          >
                            {ord.voidStatus}
                          </span>
                        )}
                      </td>
                      <td className="py-2 text-right whitespace-nowrap space-x-1.5">
                        {!isVoided && next && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => advance(ord.id, next)}
                            className="px-2.5 py-1 bg-[#0B192C] text-white rounded cursor-pointer"
                          >
                            Mark {next}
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
                          onClick={() => handlePrintLaundry(ord, 'docket')}
                          className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded text-[11px] text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                        >
                          <Printer className="w-3 h-3" />
                          Docket
                        </button>
                        <button
                          type="button"
                          onClick={() => handlePrintLaundry(ord, 'invoice')}
                          className="px-2 py-1 border border-slate-300 rounded text-[11px] text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                        >
                          Invoice
                        </button>
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr className="bg-slate-50/80">
                        <td colSpan={8} className="px-4 py-3">
                          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                            <div className="md:col-span-2">
                              <p className="font-semibold text-[#0B192C] mb-1.5">
                                Garment &amp; Service Breakdown
                              </p>
                              <div className="border border-slate-200 rounded bg-white divide-y divide-slate-100">
                                {ord.items.map((line, idx) => (
                                  <div key={`${ord.id}_l_${idx}`} className="px-3 py-1.5 flex justify-between">
                                    <span>
                                      <strong className="font-mono">{line.qty}×</strong> {line.name}
                                    </span>
                                    <span className="font-mono tabular-nums text-slate-600">
                                      {formatNgn(line.unitPriceNgn)} →{' '}
                                      <strong className="text-[#0B192C]">{formatNgn(line.lineTotalNgn)}</strong>
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                            <div className="p-2.5 border border-slate-200 rounded bg-white space-y-1 text-[11px]">
                              <p>
                                Customer Type:{' '}
                                <strong>{ord.customerType || (ord.roomNumber ? 'In-House Guest' : 'Outside Customer')}</strong>
                              </p>
                              {ord.customerPhone && (
                                <p>
                                  Phone: <strong className="font-mono">{ord.customerPhone}</strong>
                                </p>
                              )}
                              {ord.garmentTagCode && (
                                <p>
                                  Tag Code: <strong className="font-mono">{ord.garmentTagCode}</strong>
                                </p>
                              )}
                              <p>
                                Logged By: <strong>{ord.staffName}</strong>
                              </p>
                              {ord.terminalPayment && (
                                <p className="font-mono text-slate-600">
                                  POS: {ord.terminalPayment.provider} · RRN {ord.terminalPayment.rrn}
                                </p>
                              )}
                              {ord.voidStatus && ord.voidStatus !== 'None' && (
                                <p className="text-rose-700 pt-1 border-t border-rose-200">
                                  {ord.voidStatus}: {ord.voidReason || 'Flagged'}
                                  {ord.voidAdminNote ? ` (${ord.voidAdminNote})` : ''}
                                </p>
                              )}
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                    {flagVoidOrderId === ord.id && (
                      <tr className="bg-rose-50/70">
                        <td colSpan={8} className="px-3 py-2.5">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-semibold text-rose-900">
                              Flag {ord.orderRef} for Void:
                            </span>
                            <input
                              type="text"
                              value={flagVoidReason}
                              onChange={(e) => setFlagVoidReason(e.target.value)}
                              placeholder="Mandatory reason (e.g. Duplicate docket / Damaged garment)"
                              className="flex-1 min-w-[240px] h-8 px-2.5 border border-rose-300 rounded bg-white text-xs"
                            />
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleFlagVoid(ord)}
                              className="h-8 px-3 bg-rose-700 text-white font-semibold rounded hover:bg-rose-800 cursor-pointer whitespace-nowrap shrink-0"
                            >
                              Submit Void Flag
                            </button>
                            <button
                              type="button"
                              onClick={() => setFlagVoidOrderId(null)}
                              className="h-8 px-2.5 border border-slate-300 bg-white text-slate-600 rounded cursor-pointer"
                            >
                              Cancel
                            </button>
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
    </div>
  );
};

// -----------------------------------------------------------------------------
// HOUSEKEEPING & MAINTENANCE
// -----------------------------------------------------------------------------
export const HousekeepingView: React.FC<SharedModuleProps> = ({ state, user, onRefresh }) => {
  const today = getLagosToday();
  const [hkTab, setHkTab] = useState<'turnover' | 'inventory'>('inventory');
  const [busy, setBusy] = useState(false);

  const transition = async (roomId: string, status: RoomStatus) => {
    setBusy(true);
    try {
      await api.updateRoomStatus(roomId, status);
      await onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const pendingWriteOffs = (state.housekeepingWriteOffs || []).filter((w) => w.status === 'Pending').length;

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => setHkTab('inventory')}
            className={`px-3.5 py-2 rounded font-semibold cursor-pointer transition-colors ${
              hkTab === 'inventory'
                ? 'bg-[#0B192C] text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            Housekeeping Inventory &amp; Write-Offs ({(state.housekeepingInventoryItems || []).length})
            {pendingWriteOffs > 0 && (
              <span className="ml-1.5 font-mono text-[#D6B265]">· {pendingWriteOffs} pending</span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setHkTab('turnover')}
            className={`px-3.5 py-2 rounded font-semibold cursor-pointer transition-colors ${
              hkTab === 'turnover'
                ? 'bg-[#0B192C] text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            Room Turnover Board ({state.rooms.length})
          </button>
        </div>
      </div>

      {hkTab === 'inventory' ? (
        <HousekeepingInventoryView state={state} user={user} onRefresh={onRefresh} />
      ) : (
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-[#0B192C]">Housekeeping &amp; Room Turnover Board</h3>
          <p className="text-xs text-slate-500">
            Transition checked-out rooms from Awaiting Cleaning → Cleaning in Progress → Inspected → Available.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() =>
              printDocument({
                format: 'invoice',
                title: 'Housekeeping Room Turnover Sheet',
                docRef: `HK-${today}`,
                issuedBy: user.name,
                meta: [{ label: 'Total Rooms', value: String(state.rooms.length) }],
                columns: [
                  { header: 'Room' },
                  { header: 'Floor' },
                  { header: 'Category' },
                  { header: 'Status' },
                  { header: 'Notes' },
                ],
                rows: state.rooms.map((r) => [
                  `Room ${r.roomNumber}`,
                  r.floor,
                  r.roomType,
                  r.status,
                  r.notes || '—',
                ]),
              })
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            Print Turnover Sheet
          </button>
          <button
            type="button"
            onClick={() =>
              exportToExcel(
                `gladmann_housekeeping_${today}`,
                'Housekeeping Status',
                [
                  { header: 'Room #', value: (r) => r.roomNumber },
                  { header: 'Floor', value: (r) => r.floor },
                  { header: 'Category', value: (r) => r.roomType },
                  { header: 'Status', value: (r) => r.status },
                  { header: 'Notes', value: (r) => r.notes },
                ],
                state.rooms
              )
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
            Export Excel
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {state.rooms.map((rm) => {
          const tone = getRoomStatusTone(rm.status);
          return (
            <div key={rm.id} className="border border-slate-200 rounded-md p-4 flex flex-col justify-between gap-3">
              <div className="flex items-start justify-between">
                <div>
                  <p className="text-xs text-slate-500">
                    Floor {rm.floor} · {rm.roomType}
                  </p>
                  <p className="text-base font-bold font-mono text-[#0B192C]">Room {rm.roomNumber}</p>
                </div>
                <span className={`px-2 py-0.5 text-[11px] font-semibold border ${tone.bg} ${tone.text} ${tone.border}`}>
                  {rm.status}
                </span>
              </div>

              {rm.notes && <p className="text-xs text-slate-600">{rm.notes}</p>}

              {rm.status !== 'Occupied' ? (
                <div className="flex flex-wrap gap-1.5 pt-2 border-t border-slate-100">
                  {rm.status === 'Awaiting Cleaning' && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => transition(rm.id, 'Cleaning in Progress')}
                      className="px-2.5 py-1.5 bg-[#0B192C] text-white text-xs rounded cursor-pointer"
                    >
                      Start Cleaning
                    </button>
                  )}
                  {rm.status === 'Cleaning in Progress' && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => transition(rm.id, 'Inspected')}
                      className="px-2.5 py-1.5 bg-[#C59B43] text-[#0B192C] font-semibold text-xs rounded cursor-pointer"
                    >
                      Mark Inspected
                    </button>
                  )}
                  {rm.status === 'Inspected' && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => transition(rm.id, 'Available')}
                      className="px-2.5 py-1.5 bg-emerald-700 text-white text-xs rounded cursor-pointer"
                    >
                      Release to Available
                    </button>
                  )}
                  {rm.status !== 'Under Maintenance' && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => transition(rm.id, 'Under Maintenance')}
                      className="px-2.5 py-1.5 border border-rose-200 text-rose-700 text-xs rounded cursor-pointer"
                    >
                      Flag Maintenance
                    </button>
                  )}
                  {(rm.status === 'Under Maintenance' || rm.status === 'Out of Service') && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => transition(rm.id, 'Available')}
                      className="px-2.5 py-1.5 border border-emerald-200 text-emerald-800 text-xs rounded cursor-pointer"
                    >
                      Restore Available
                    </button>
                  )}
                </div>
              ) : (
                <p className="text-xs text-slate-400 pt-2 border-t border-slate-100">
                  Occupied — managed by Front Desk
                </p>
              )}
            </div>
          );
        })}
      </div>
    </div>
      )}
    </div>
  );
};

// -----------------------------------------------------------------------------
// INVENTORY: CENTRAL STORE VS DEPARTMENTAL STOCK & REQUISITION RELEASE
// -----------------------------------------------------------------------------
export const InventoryView: React.FC<SharedModuleProps> = ({ state, user, onRefresh }) => {
  const today = getLagosToday();
  const isSupervisor = user.role === 'Supervisor';
  const supScope = useMemo(
    () => (isSupervisor ? getSupervisorScope(user.supervisorUnit) : null),
    [isSupervisor, user.supervisorUnit]
  );

  const canReleaseStore =
    user.role === 'Super Administrator' ||
    user.role === 'Administrator' ||
    user.role === 'Inventory' ||
    (user.role === 'Supervisor' && user.supervisorUnit === 'Inventory & Store');

  const allowedInvDepts = useMemo<DepartmentName[]>(() => {
    if (!supScope || supScope.canAccessCentralStoreAll) {
      return ['Restaurant', 'Bar', 'Housekeeping', 'Laundry'];
    }
    return supScope.inventoryDepartments.filter((d) =>
      ['Restaurant', 'Bar', 'Housekeeping', 'Laundry'].includes(d)
    );
  }, [supScope]);

  const singleLockedDept =
    supScope && !supScope.canAccessCentralStoreAll && allowedInvDepts.length === 1
      ? allowedInvDepts[0]
      : null;

  // Strictly scope items, requisitions, and movements for unit supervisors
  const scopedItems = useMemo(() => {
    if (!supScope || supScope.canAccessCentralStoreAll) return state.inventoryItems;
    return state.inventoryItems.filter((i) => supScope.inventoryDepartments.includes(i.department));
  }, [state.inventoryItems, supScope]);

  const scopedRequisitions = useMemo(() => {
    if (!supScope || supScope.canAccessCentralStoreAll) return state.stockRequisitions;
    return state.stockRequisitions.filter((r) => supScope.inventoryDepartments.includes(r.department));
  }, [state.stockRequisitions, supScope]);

  const scopedMovements = useMemo(() => {
    if (!supScope || supScope.canAccessCentralStoreAll) return state.inventoryMovements;
    return state.inventoryMovements.filter((m) => supScope.inventoryDepartments.includes(m.department));
  }, [state.inventoryMovements, supScope]);

  const [invSectionTab, setInvSectionTab] = useState<
    'registry' | 'market_grn' | 'purchase_requests' | 'bincards' | 'ledger' | 'damaged'
  >('registry');
  const [stockScopeTab, setStockScopeTab] = useState<'both' | 'store' | 'department'>('both');
  const [deptFilter, setDeptFilter] = useState<string>(() => singleLockedDept || 'All');

  // Requisition List Builder state
  const [reqDept, setReqDept] = useState<DepartmentName>(() => {
    if (allowedInvDepts.includes(user.department)) return user.department;
    return allowedInvDepts[0] || 'Restaurant';
  });
  const [pickItemId, setPickItemId] = useState(scopedItems[0]?.id || '');
  const [pickQty, setPickQty] = useState(5);
  const [reqList, setReqList] = useState<Array<{ item: InventoryItem; qty: number }>>([]);
  const [reqNotes, setReqNotes] = useState('');

  // Purchase Request Workflow state
  const canCreatePurchaseReq =
    user.role === 'Inventory' ||
    user.role === 'Cost Control' ||
    user.role === 'Supervisor' ||
    user.role === 'Administrator' ||
    user.role === 'Super Administrator';

  const canUserReviewPrStage = (stage: PurchaseRequestStage): boolean => {
    if (stage === 'Auditor') return user.role === 'Auditor';
    if (stage === 'Cost Control') return user.role === 'Cost Control';
    if (stage === 'Admin-Finance') {
      return (
        user.role === 'Administrator' ||
        (user.role === 'Supervisor' && user.supervisorUnit === 'Finance & Accounts')
      );
    }
    if (stage === 'General Manager') return user.role === 'General Manager';
    return false;
  };

  const [prForm, setPrForm] = useState({
    itemId: scopedItems[0]?.id || '',
    itemName: scopedItems[0]?.name || '',
    unit: scopedItems[0]?.unit || 'units',
    department: (scopedItems[0]?.department || 'Restaurant') as DepartmentName,
    quantity: 10,
    estimatedUnitCostNgn: scopedItems[0]?.unitCostNgn || 10000,
    supplierName: '',
    reason: '',
    dateNeeded: today,
  });
  const [prCommentDrafts, setPrCommentDrafts] = useState<Record<string, string>>({});
  const [expandedPrId, setExpandedPrId] = useState<string | null>(null);
  const [prStatusFilter, setPrStatusFilter] = useState<
    'All' | 'Pending' | 'Partially Approved' | 'Approved' | 'Rejected'
  >('All');

  // Multi-Item Central Store Goods Receipt (GRN) state
  const [grnPickItemId, setGrnPickItemId] = useState(scopedItems[0]?.id || '');
  const [grnPickQty, setGrnPickQty] = useState(10);
  const [grnPickCost, setGrnPickCost] = useState<number>(scopedItems[0]?.unitCostNgn || 0);
  const [grnList, setGrnList] = useState<
    Array<{ item: InventoryItem; qty: number; unitCostNgn: number }>
  >([]);
  const [grnSupplier, setGrnSupplier] = useState('');
  const [grnNotes, setGrnNotes] = useState('');
  const [voidTargetGrnId, setVoidTargetGrnId] = useState<string | null>(null);
  const [voidRequestReason, setVoidRequestReason] = useState('');

  // Store Bin Cards state
  const [binFilterMode, setBinFilterMode] = useState<'moved' | 'all'>('moved');
  const [binSearch, setBinSearch] = useState('');
  const [binTrailScope, setBinTrailScope] = useState<'store' | 'all'>('store');
  const [selectedBinItemId, setSelectedBinItemId] = useState<string>('');

  // Store Requisition Item-by-Item / Multi-Select state
  const [selectedReqItems, setSelectedReqItems] = useState<Record<string, string[]>>({});
  const [releaseQtyDrafts, setReleaseQtyDrafts] = useState<Record<string, number>>({});
  const [rejectTarget, setRejectTarget] = useState<{
    reqId: string;
    reqRef: string;
    itemIds: string[];
    label: string;
  } | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [expandedReqs, setExpandedReqs] = useState<Record<string, boolean>>({});
  const [expandedGrnRef, setExpandedGrnRef] = useState<string | null>(null);
  const [expandedMoveId, setExpandedMoveId] = useState<string | null>(null);

  // Trackable Stock Movement Ledger filters (by Item, Date, Issued Shift/Staff, Type, Dept)
  const [ledgerItemFilter, setLedgerItemFilter] = useState<string>('ALL');
  const [ledgerDateFrom, setLedgerDateFrom] = useState<string>('');
  const [ledgerDateTo, setLedgerDateTo] = useState<string>('');
  const [ledgerStaffShiftFilter, setLedgerStaffShiftFilter] = useState<string>('ALL');
  const [ledgerTypeFilter, setLedgerTypeFilter] = useState<string>('ALL');
  const [ledgerDeptFilter, setLedgerDeptFilter] = useState<string>(() => singleLockedDept || 'ALL');

  const ledgerStaffShiftOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const mv of scopedMovements) {
      const sDate = mv.shiftDate || getLagosShiftDateFromIso(mv.createdAt, today);
      const sRef = mv.shiftRef || `24H-${sDate}`;
      const key = `${mv.staffName}__${sRef}`;
      if (!map.has(key)) {
        map.set(key, `${mv.staffName} (${sRef})`);
      }
    }
    return Array.from(map.entries()).map(([value, label]) => ({ value, label }));
  }, [scopedMovements, today]);

  const filteredLedgerMovements = useMemo(() => {
    return scopedMovements.filter((mv) => {
      if (ledgerItemFilter !== 'ALL' && mv.itemId !== ledgerItemFilter) return false;
      if (ledgerDeptFilter !== 'ALL' && mv.department !== ledgerDeptFilter) return false;
      if (ledgerTypeFilter !== 'ALL' && mv.movementType !== ledgerTypeFilter) return false;
      const mvShiftDate = mv.shiftDate || getLagosShiftDateFromIso(mv.createdAt, today);
      if (ledgerDateFrom && mvShiftDate < ledgerDateFrom) return false;
      if (ledgerDateTo && mvShiftDate > ledgerDateTo) return false;
      if (ledgerStaffShiftFilter !== 'ALL') {
        const mvKey = `${mv.staffName}__${mv.shiftRef || `24H-${mvShiftDate}`}`;
        if (mvKey !== ledgerStaffShiftFilter && mv.staffName !== ledgerStaffShiftFilter) return false;
      }
      return true;
    });
  }, [
    scopedMovements,
    ledgerItemFilter,
    ledgerDeptFilter,
    ledgerTypeFilter,
    ledgerDateFrom,
    ledgerDateTo,
    ledgerStaffShiftFilter,
    today,
  ]);

  // Digital Shift Handover modal state
  const [handoverModalOpen, setHandoverModalOpen] = useState(false);

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [flagInvId, setFlagInvId] = useState<string | null>(null);
  const [flagInvReason, setFlagInvReason] = useState('');

  const handleFlagInventoryVoid = async (item: InventoryItem) => {
    if (flagInvReason.trim().length < 4) {
      setFeedback({
        type: 'err',
        text: 'Enter a clear reason (minimum 4 characters) to flag this inventory item for Audit Void.',
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.createVoidRequest({
        sourceType: 'Inventory',
        sourceId: item.id,
        flagReason: flagInvReason.trim(),
      });
      setFlagInvId(null);
      setFlagInvReason('');
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `${item.name} flagged for Audit Void (${res.voidRequest.voidRef}). Routed to the Auditor for review.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to flag inventory item for void.',
      });
    } finally {
      setBusy(false);
    }
  };

  const filteredItems = useMemo(
    () =>
      scopedItems.filter(
        (item) => deptFilter === 'All' || item.department === deptFilter
      ),
    [scopedItems, deptFilter]
  );

  // Pending Central Store Releases per item (unapproved releases stay Pending & never reduce Store balance)
  const pendingReleasesByItem = useMemo(() => {
    const map = new Map<
      string,
      {
        totalPendingQty: number;
        entries: Array<{
          reqRef: string;
          department: DepartmentName;
          quantityRequested: number;
          requestedByName: string;
          createdAt: string;
        }>;
      }
    >();

    for (const req of state.stockRequisitions) {
      if (req.status === 'Rejected' || req.status === 'Released' || req.status === 'Fulfilled') continue;
      const lines =
        req.items && req.items.length > 0
          ? req.items
          : [
              {
                itemId: req.itemId,
                quantityRequested: req.quantityRequested,
                status: 'Pending' as const,
              },
            ];
      for (const ln of lines) {
        if ((ln.status || 'Pending') !== 'Pending') continue;
        const curr = map.get(ln.itemId) || { totalPendingQty: 0, entries: [] };
        curr.totalPendingQty += ln.quantityRequested;
        curr.entries.push({
          reqRef: req.reqRef,
          department: req.department,
          quantityRequested: ln.quantityRequested,
          requestedByName: req.requestedByName,
          createdAt: req.createdAt,
        });
        map.set(ln.itemId, curr);
      }
    }
    return map;
  }, [state.stockRequisitions]);

  // Departmental Stock Opening / Received / Sold / Current Balance per item
  const deptStockMetricsByItem = useMemo(() => {
    const map = new Map<
      string,
      { opening: number; received: number; sold: number; balance: number }
    >();
    for (const item of scopedItems) {
      const deptMvs = state.inventoryMovements.filter(
        (m) => m.itemId === item.id && m.location === 'Department'
      );
      const received = deptMvs
        .filter((m) => m.quantityDelta > 0)
        .reduce((s, m) => s + m.quantityDelta, 0);
      const sold = deptMvs
        .filter((m) => m.quantityDelta < 0)
        .reduce((s, m) => s + Math.abs(m.quantityDelta), 0);
      const balance = item.departmentStock ?? 0;
      const opening = Math.max(0, balance - received + sold);
      map.set(item.id, { opening, received, sold, balance });
    }
    return map;
  }, [scopedItems, state.inventoryMovements]);

  const scopedPurchaseRequests = useMemo(() => {
    const list = state.purchaseRequests || [];
    if (!supScope || supScope.canAccessCentralStoreAll) return list;
    return list.filter((pr) => supScope.inventoryDepartments.includes(pr.department));
  }, [state.purchaseRequests, supScope]);

  const actionablePrCount = useMemo(
    () =>
      scopedPurchaseRequests.filter(
        (pr) =>
          (pr.status === 'Pending' || pr.status === 'Partially Approved') &&
          canUserReviewPrStage(pr.currentStage)
      ).length,
    [scopedPurchaseRequests, user.role, user.supervisorUnit]
  );

  // Build per-item Bin Card summaries
  const binCardSummaries = useMemo(() => {
    return scopedItems.map((item) => {
      const itemAllMovements = scopedMovements.filter((m) => m.itemId === item.id);
      const storeMovements = itemAllMovements.filter(
        (m) =>
          m.location === 'Central Store' ||
          (!m.location &&
            (m.movementType === 'Restock' ||
              (m.movementType === 'Store Release' && m.quantityDelta < 0) ||
              m.movementType === 'Adjustment'))
      );

      const storeReleases = storeMovements.filter(
        (m) => m.movementType === 'Store Release' || m.quantityDelta < 0
      );
      const storeReceipts = storeMovements.filter(
        (m) => m.movementType === 'Restock' && m.quantityDelta > 0
      );

      const totalMovedOut = storeReleases.reduce((s, m) => s + Math.abs(m.quantityDelta), 0);
      const totalMovedOutValue = storeReleases.reduce(
        (s, m) => s + Math.abs(m.quantityDelta) * (m.unitCostNgn ?? item.unitCostNgn),
        0
      );
      const totalReceived = storeReceipts.reduce((s, m) => s + Math.abs(m.quantityDelta), 0);
      const lastRelease = storeReleases[0] || null;
      const lastActivity = storeMovements[0] || itemAllMovements[0] || null;
      const pendingInfo = pendingReleasesByItem.get(item.id) || { totalPendingQty: 0, entries: [] };

      return {
        item,
        storeMovements,
        itemAllMovements,
        releaseCount: storeReleases.length,
        receiptCount: storeReceipts.length,
        totalMovedOut,
        totalMovedOutValue,
        totalReceived,
        lastRelease,
        lastActivity,
        pendingInfo,
      };
    });
  }, [scopedItems, scopedMovements, pendingReleasesByItem]);

  const movedFromStoreSummaries = useMemo(
    () => binCardSummaries.filter((b) => b.totalMovedOut > 0),
    [binCardSummaries]
  );

  const visibleBinDirectory = useMemo(() => {
    const q = binSearch.trim().toLowerCase();
    const base = binFilterMode === 'moved' ? movedFromStoreSummaries : binCardSummaries;
    if (!q) return base;
    return base.filter((b) =>
      `${b.item.sku} ${b.item.name} ${b.item.department}`.toLowerCase().includes(q)
    );
  }, [binFilterMode, movedFromStoreSummaries, binCardSummaries, binSearch]);

  const activeBinCard = useMemo(() => {
    if (selectedBinItemId) {
      const explicit = binCardSummaries.find((b) => b.item.id === selectedBinItemId);
      if (explicit) return explicit;
    }
    return movedFromStoreSummaries[0] || binCardSummaries[0] || null;
  }, [selectedBinItemId, binCardSummaries, movedFromStoreSummaries]);

  // Authoritative server-issued Goods Received Notes (GRNs)
  const scopedGoodsReceivedNotes = useMemo(() => {
    const list = state.goodsReceivedNotes || [];
    const filtered =
      !supScope || supScope.canAccessCentralStoreAll
        ? list
        : list.filter((g) =>
            g.items.some((ln) => supScope.inventoryDepartments.includes(ln.department))
          );
    return [...filtered].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [state.goodsReceivedNotes, supScope]);

  const addItemToReqList = () => {
    const item = scopedItems.find((i) => i.id === pickItemId);
    if (!item || pickQty < 1) return;
    setReqList((prev) => {
      const idx = prev.findIndex((x) => x.item.id === item.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], qty: next[idx].qty + pickQty };
        return next;
      }
      return [...prev, { item, qty: pickQty }];
    });
  };

  const handleGrnItemSelect = (nextId: string) => {
    setGrnPickItemId(nextId);
    const found = scopedItems.find((i) => i.id === nextId);
    if (found) setGrnPickCost(found.unitCostNgn);
  };

  const addItemToGrnList = () => {
    const item = scopedItems.find((i) => i.id === grnPickItemId);
    if (!item || grnPickQty < 1) return;
    const resolvedCost = grnPickCost > 0 ? Math.round(grnPickCost) : item.unitCostNgn;
    setGrnList((prev) => {
      const idx = prev.findIndex((x) => x.item.id === item.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = {
          ...next[idx],
          qty: next[idx].qty + grnPickQty,
          unitCostNgn: resolvedCost,
        };
        return next;
      }
      return [...prev, { item, qty: grnPickQty, unitCostNgn: resolvedCost }];
    });
  };

  const adjustGrnLineQty = (itemId: string, delta: number) => {
    setGrnList((prev) =>
      prev
        .map((line) => (line.item.id === itemId ? { ...line, qty: line.qty + delta } : line))
        .filter((line) => line.qty > 0)
    );
  };

  const totalGrnUnits = grnList.reduce((s, l) => s + l.qty, 0);
  const totalGrnValue = grnList.reduce((s, l) => s + l.qty * l.unitCostNgn, 0);

  const handleSubmitGrnList = async (e: React.FormEvent) => {
    e.preventDefault();
    if (grnList.length === 0) {
      setFeedback({ type: 'err', text: 'Add at least one item to the Goods Receipt list first.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.restockInventory({
        supplierName: grnSupplier.trim() || undefined,
        notes: grnNotes.trim() || undefined,
        items: grnList.map((g) => ({
          itemId: g.item.id,
          quantity: g.qty,
          unitCostNgn: g.unitCostNgn,
        })),
      });
      setGrnList([]);
      setGrnSupplier('');
      setGrnNotes('');
      await onRefresh();
      const issuedNumber = res.grn?.grnNumber || res.reference || 'GRN';
      setFeedback({
        type: 'ok',
        text: `Goods Receipt ${issuedNumber} auto-assigned and posted into Central Store (${res.items?.length || 1} SKU lines received). Bin cards updated.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Goods receipt failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleRequestGrnVoid = async (e: React.FormEvent, grn: GoodsReceivedNote) => {
    e.preventDefault();
    if (voidRequestReason.trim().length < 5) {
      setFeedback({
        type: 'err',
        text: 'Provide a clear reason (at least 5 characters) to request GRN voiding from Internal Audit.',
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await api.requestGrnVoid(grn.id, voidRequestReason.trim());
      setVoidTargetGrnId(null);
      setVoidRequestReason('');
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Void request submitted for ${grn.grnNumber}. Internal Audit has been notified for approval before any stock reversal.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to submit GRN void request.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePrintGrn = (grn: GoodsReceivedNote, format: 'docket' | 'invoice') => {
    printDocument({
      format,
      title:
        grn.status === 'Voided'
          ? `VOIDED — ${format === 'docket' ? 'Central Store GRN Docket' : 'Central Store Goods Receipt Note (GRN)'}`
          : format === 'docket'
            ? 'Central Store GRN Docket'
            : 'Central Store Goods Receipt Note (GRN)',
      docRef: grn.grnNumber,
      subtitle: `Supplier: ${grn.supplierName} · Status: ${grn.status}`,
      issuedAt: formatLagosDateTime(grn.createdAt),
      issuedBy: grn.createdByName,
      meta: [
        { label: 'GRN Number', value: grn.grnNumber },
        { label: 'Status', value: grn.status },
        { label: 'Source', value: grn.purchaseRequestRef ? `${grn.source} (${grn.purchaseRequestRef})` : grn.source },
        { label: 'Supplier / Vendor', value: grn.supplierName },
        { label: 'Received By', value: grn.createdByName },
        { label: 'Total Units', value: String(grn.totalUnits) },
      ],
      columns: [
        { header: 'Item' },
        { header: 'Dept' },
        { header: 'Qty Recvd', align: 'right' },
        { header: 'Prev → New Bal', align: 'right' },
        { header: 'Line Value (₦)', align: 'right' },
      ],
      rows: grn.items.map((l) => [
        l.itemName,
        l.department,
        `+${l.quantity} ${l.unit}`,
        `${l.previousStoreStock} → ${l.newStoreStock}`,
        formatNgn(l.lineTotalNgn),
      ]),
      totals: [
        {
          label: grn.status === 'Voided' ? 'Voided Receipt Value' : 'Total Receipt Value',
          value: formatNgn(grn.totalValueNgn),
          emphasis: true,
        },
      ],
      footerNote:
        grn.status === 'Voided'
          ? `VOIDED BY AUDIT (${grn.voidResolution?.actorName || 'Auditor'}): ${grn.voidResolution?.comment || grn.voidRequest?.reason || 'Reversed in Central Store'}`
          : grn.notes || 'Verified Goods Receipt into Gladmann Hotel Central Store.',
    });
  };

  const handleSubmitRequisitionList = async (e: React.FormEvent) => {
    e.preventDefault();
    if (reqList.length === 0) {
      setFeedback({ type: 'err', text: 'Add at least one item to your Requisition List first.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = (await api.createRequisition({
        department: reqDept,
        items: reqList.map((r) => ({ itemId: r.item.id, quantityRequested: r.qty })),
        notes: reqNotes,
      })) as any;
      setReqList([]);
      setReqNotes('');
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Requisition list ${res.requisition.reqRef} submitted to Central Store. Departmental stock updates once Store releases the items.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Requisition failed.' });
    } finally {
      setBusy(false);
    }
  };

  const normalizeReqLines = (sreq: StockRequisition) => {
    const raw =
      sreq.items && sreq.items.length > 0
        ? sreq.items
        : [
            {
              id: `rln_${sreq.id}_1`,
              itemId: sreq.itemId,
              itemName: sreq.itemName,
              unit: 'units',
              quantityRequested: sreq.quantityRequested,
              quantityReleased: sreq.status === 'Released' ? sreq.quantityRequested : 0,
              unitCostNgn: 0,
              status:
                sreq.status === 'Rejected'
                  ? ('Rejected' as const)
                  : sreq.status === 'Released' || sreq.status === 'Fulfilled'
                    ? ('Released' as const)
                    : ('Pending' as const),
            },
          ];
    return raw.map((line, idx) => ({
      ...line,
      id: line.id || `rln_${sreq.id}_${idx + 1}`,
      status:
        line.status ||
        (sreq.status === 'Rejected'
          ? ('Rejected' as const)
          : sreq.status === 'Released' || sreq.status === 'Fulfilled'
            ? ('Released' as const)
            : ('Pending' as const)),
    }));
  };

  const toggleReqItemCheck = (reqId: string, itemId: string) => {
    setSelectedReqItems((prev) => {
      const curr = prev[reqId] || [];
      const exists = curr.includes(itemId);
      const next = exists ? curr.filter((x) => x !== itemId) : [...curr, itemId];
      return { ...prev, [reqId]: next };
    });
  };

  const toggleSelectAllPending = (reqId: string, pendingItemIds: string[]) => {
    setSelectedReqItems((prev) => {
      const curr = prev[reqId] || [];
      const allSelected =
        pendingItemIds.length > 0 && pendingItemIds.every((id) => curr.includes(id));
      return { ...prev, [reqId]: allSelected ? [] : pendingItemIds };
    });
  };

  const getDraftReleaseQty = (reqId: string, itemId: string, requestedQty: number) => {
    const val = releaseQtyDrafts[`${reqId}:${itemId}`];
    if (val === undefined) return requestedQty;
    return Math.max(1, Math.min(requestedQty, val));
  };

  const handleReleaseReqLines = async (sreq: StockRequisition, targetItemIds: string[]) => {
    if (targetItemIds.length === 0) return;
    setBusy(true);
    setFeedback(null);
    try {
      const lines = normalizeReqLines(sreq);
      const payloadLines = targetItemIds.map((id) => {
        const line = lines.find((l) => l.itemId === id);
        return {
          itemId: id,
          quantityToRelease: line
            ? getDraftReleaseQty(sreq.id, id, line.quantityRequested)
            : undefined,
        };
      });
      const res = await api.releaseRequisition(sreq.id, { lines: payloadLines });
      setSelectedReqItems((prev) => ({
        ...prev,
        [sreq.id]: (prev[sreq.id] || []).filter((id) => !targetItemIds.includes(id)),
      }));
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Released ${targetItemIds.length} item(s) from Central Store on ${sreq.reqRef} (${res.requisition.status}). Department stock & Store Bin Cards updated.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Release failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmRejectLines = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTarget) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.rejectRequisition(rejectTarget.reqId, {
        itemIds: rejectTarget.itemIds,
        reason: rejectReason.trim() || 'Declined by Central Store',
      });
      setSelectedReqItems((prev) => ({
        ...prev,
        [rejectTarget.reqId]: (prev[rejectTarget.reqId] || []).filter(
          (id) => !rejectTarget.itemIds.includes(id)
        ),
      }));
      const label = rejectTarget.label;
      const ref = rejectTarget.reqRef;
      setRejectTarget(null);
      setRejectReason('');
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Rejected ${label} on ${ref} (${res.requisition.status}).`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Reject failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handlePrintRequisition = (sreq: StockRequisition, format: 'docket' | 'invoice') => {
    const lines = normalizeReqLines(sreq);
    printDocument({
      format,
      title: format === 'docket' ? 'Store Requisition Slip' : 'Department Stock Requisition Voucher',
      docRef: sreq.reqRef,
      subtitle: `Requesting Department: ${sreq.department}`,
      issuedAt: formatLagosDateTime(sreq.createdAt),
      issuedBy: sreq.requestedByName,
      meta: [
        { label: 'Department', value: sreq.department },
        { label: 'Requested By', value: sreq.requestedByName },
        { label: 'Status', value: sreq.status },
        { label: 'Store Action By', value: sreq.approvedByName || 'Pending Store Release' },
      ],
      columns: [
        { header: 'Item' },
        { header: 'Req Qty', align: 'right' },
        { header: 'Released', align: 'right' },
        { header: 'Line Status' },
        { header: 'Est. Value (₦)', align: 'right' },
      ],
      rows: lines.map((l) => [
        l.itemName,
        `${l.quantityRequested} ${l.unit}`,
        l.status === 'Released' ? `${l.quantityReleased ?? l.quantityRequested} ${l.unit}` : '0',
        l.status || 'Pending',
        formatNgn(l.quantityRequested * l.unitCostNgn),
      ]),
      totals: [
        { label: 'Estimated Requisition Value', value: formatNgn(sreq.estimatedCostNgn), emphasis: true },
      ],
      footerNote: sreq.notes || 'Department stock increases only upon verified Central Store release.',
    });
  };

  const handlePrintBinCard = (
    card: (typeof binCardSummaries)[number],
    format: 'docket' | 'invoice'
  ) => {
    const rows = (binTrailScope === 'store' ? card.storeMovements : card.itemAllMovements).map((mv) => {
      const qtyIn = mv.quantityDelta > 0 ? `+${mv.quantityDelta}` : '—';
      const qtyOut = mv.quantityDelta < 0 ? `${Math.abs(mv.quantityDelta)}` : '—';
      const cost = mv.unitCostNgn ?? card.item.unitCostNgn;
      return [
        formatLagosDateTime(mv.createdAt),
        mv.reference,
        `${mv.movementType} (${mv.location || 'Department'})${mv.supplierName ? ` · ${mv.supplierName}` : ''}`,
        `${mv.previousStock}`,
        qtyIn,
        qtyOut,
        `${mv.newStock}`,
        formatNgn(Math.abs(mv.quantityDelta) * cost),
        mv.staffName,
      ];
    });
    printDocument({
      format,
      title: format === 'docket' ? `Bin Strip — ${card.item.sku}` : 'Central Store Item Bin Card',
      docRef: `BIN-${card.item.sku}`,
      subtitle: `${card.item.name} · ${card.item.department} Department`,
      issuedBy: user.name,
      meta: [
        { label: 'SKU', value: card.item.sku },
        { label: 'Department', value: card.item.department },
        { label: 'Unit of Measure', value: card.item.unit },
        { label: 'Current Store Bal', value: `${card.item.storeStock ?? card.item.currentStock} ${card.item.unit}` },
        { label: 'Total Moved Out', value: `${card.totalMovedOut} ${card.item.unit} (${formatNgn(card.totalMovedOutValue)})` },
        { label: 'Dept Floor Bal', value: `${card.item.departmentStock ?? 0} ${card.item.unit}` },
      ],
      columns: [
        { header: 'Date (WAT)' },
        { header: 'Reference' },
        { header: 'Particulars' },
        { header: 'Open', align: 'right' },
        { header: 'Received (+)', align: 'right' },
        { header: 'Issued (-)', align: 'right' },
        { header: 'Running Balance', align: 'right' },
        { header: 'Value (₦)', align: 'right' },
        { header: 'Staff' },
      ],
      rows,
      totals: [
        {
          label: 'Current Store Valuation',
          value: formatNgn((card.item.storeStock ?? card.item.currentStock) * card.item.unitCostNgn),
          emphasis: true,
        },
      ],
      footerNote: 'Official Gladmann Hotel Central Store Bin Card Ledger. Pending (unapproved) releases do not reduce store balance.',
    });
  };

  const handlePrItemPick = (selectedId: string) => {
    if (!selectedId) {
      setPrForm((prev) => ({ ...prev, itemId: '' }));
      return;
    }
    const found = scopedItems.find((i) => i.id === selectedId);
    if (found) {
      setPrForm((prev) => ({
        ...prev,
        itemId: found.id,
        itemName: found.name,
        unit: found.unit,
        department: found.department,
        estimatedUnitCostNgn: found.unitCostNgn,
      }));
    }
  };

  const handleCreatePurchaseRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (prForm.reason.trim().length < 4) {
      setFeedback({ type: 'err', text: 'Provide a clear justification reason for this purchase request.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.createPurchaseRequest({
        itemId: prForm.itemId || null,
        itemName: prForm.itemName,
        unit: prForm.unit,
        department: prForm.department,
        quantity: Number(prForm.quantity),
        estimatedUnitCostNgn: Number(prForm.estimatedUnitCostNgn),
        supplierName: prForm.supplierName.trim() || undefined,
        reason: prForm.reason.trim(),
        dateNeeded: prForm.dateNeeded,
      });
      setPrForm((prev) => ({ ...prev, reason: '', supplierName: '' }));
      setExpandedPrId(res.purchaseRequest.id);
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Purchase Request ${res.purchaseRequest.prRef} submitted. Auditor notified for Stage 1 review.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to submit purchase request.' });
    } finally {
      setBusy(false);
    }
  };

  const handleReviewPurchaseRequest = async (
    pr: PurchaseRequest,
    decision: 'Approve' | 'Reject'
  ) => {
    const comment = (prCommentDrafts[pr.id] || '').trim();
    if (decision === 'Reject' && comment.length < 4) {
      setFeedback({
        type: 'err',
        text: 'A mandatory comment (at least 4 characters) is required when rejecting a Purchase Request.',
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.reviewPurchaseRequest(pr.id, { decision, comment });
      setPrCommentDrafts((prev) => ({ ...prev, [pr.id]: '' }));
      await onRefresh();
      setFeedback({
        type: 'ok',
        text:
          decision === 'Reject'
            ? `${pr.prRef} rejected at ${pr.currentStage} stage.`
            : res.purchaseRequest.status === 'Approved'
              ? `${pr.prRef} received final General Manager approval. Now ready for PO conversion or Central Store receipt.`
              : `${pr.prRef} approved at ${pr.currentStage} → advanced to ${res.purchaseRequest.currentStage} (notification sent).`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to review purchase request.' });
    } finally {
      setBusy(false);
    }
  };

  const handleConvertPrToPo = async (pr: PurchaseRequest) => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.convertPurchaseRequestToPo(pr.id);
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Converted ${pr.prRef} into Purchase Order ${res.purchaseCommitment.poRef}.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'PO conversion failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleReceivePrToStore = async (pr: PurchaseRequest) => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.receivePurchaseRequestToStore(pr.id, {
        supplierName: pr.supplierName || undefined,
      });
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Received ${pr.quantity} ${pr.unit} of ${pr.itemName} from ${pr.prRef} into Central Store via ${res.grnRef}.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Store receipt failed.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {supScope && !supScope.canAccessCentralStoreAll && (
        <div className="bg-[#0B192C]/5 border border-[#0B192C]/15 rounded-lg px-4 py-3 text-xs text-[#0B192C] flex flex-wrap items-center justify-between gap-2">
          <span>
            <strong>Department Scope Active:</strong> Viewing inventory, requisitions, and bin cards strictly for{' '}
            <strong>{supScope.unit}</strong> ({supScope.inventoryDepartments.join(', ')}).
          </span>
        </div>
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

      {/* Inventory Sub-Module Navigation */}
      <div className="bg-white border border-slate-200 rounded-lg p-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => setInvSectionTab('registry')}
            className={`px-3.5 py-2 rounded font-semibold cursor-pointer transition-colors ${
              invSectionTab === 'registry'
                ? 'bg-[#0B192C] text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            Stock Registry, Requisitions &amp; GRN
          </button>
          <button
            type="button"
            onClick={() => setInvSectionTab('purchase_requests')}
            className={`px-3.5 py-2 rounded font-semibold cursor-pointer transition-colors inline-flex items-center gap-1.5 ${
              invSectionTab === 'purchase_requests'
                ? 'bg-[#0B192C] text-white'
                : actionablePrCount > 0
                  ? 'bg-amber-50 text-amber-900 border border-amber-200 hover:bg-amber-100'
                  : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <ShoppingCart className="w-3.5 h-3.5" />
            Purchase Requests ({scopedPurchaseRequests.length})
            {actionablePrCount > 0 && (
              <span className="px-1.5 py-0.2 bg-[#C59B43] text-[#0B192C] rounded text-[10px] font-mono font-bold">
                {actionablePrCount} due
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setInvSectionTab('bincards')}
            className={`px-3.5 py-2 rounded font-semibold cursor-pointer transition-colors ${
              invSectionTab === 'bincards'
                ? 'bg-[#0B192C] text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            Store Bin Cards ({movedFromStoreSummaries.length} moved from store)
          </button>
          <button
            type="button"
            onClick={() => setInvSectionTab('ledger')}
            className={`px-3.5 py-2 rounded font-semibold cursor-pointer transition-colors ${
              invSectionTab === 'ledger'
                ? 'bg-[#0B192C] text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            All Movement Ledger ({scopedMovements.length})
          </button>
          <button
            type="button"
            onClick={() => setInvSectionTab('market_grn')}
            className={`px-3.5 py-2 rounded font-semibold cursor-pointer transition-colors ${
              invSectionTab === 'market_grn'
                ? 'bg-[#0B192C] text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            Market List GRNs ({(state.marketLists || []).length})
          </button>
          <button
            type="button"
            onClick={() => setInvSectionTab('damaged')}
            className={`px-3.5 py-2 rounded font-semibold cursor-pointer transition-colors ${
              invSectionTab === 'damaged'
                ? 'bg-[#0B192C] text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            Damaged &amp; Expired Stock ({(state.damagedStockReports || []).length})
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[11px] font-mono text-slate-500 px-1">
            {scopedItems.length} SKUs · {scopedGoodsReceivedNotes.length} GRNs
          </span>
          {(canReleaseStore || user.role === 'Inventory') && (
            <button
              type="button"
              onClick={() => setHandoverModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#C59B43] hover:bg-[#b58c37] text-[#0B192C] font-semibold rounded text-xs whitespace-nowrap cursor-pointer"
            >
              <ArrowRightLeft className="w-3.5 h-3.5" />
              Submit Shift Handover
            </button>
          )}
        </div>
      </div>

      <ShiftHandoverQuickModal
        open={handoverModalOpen}
        onClose={() => setHandoverModalOpen(false)}
        state={state}
        user={user}
        defaultScope="Inventory"
        defaultUnit="Inventory & Store"
        onSuccess={(ref) =>
          setFeedback({
            type: 'ok',
            text: `Inventory Shift Handover ${ref} submitted. Incoming Store staff must acknowledge receipt before accessing Inventory.`,
          })
        }
        onRefresh={onRefresh}
      />

      {/* TAB 1: STOCK REGISTRY, REQUISITIONS & MULTI-ITEM GRN */}
      {invSectionTab === 'registry' && (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-[#0B192C]">
                    Central Store vs. Departmental Stock Registry
                  </h3>
                  <p className="text-xs text-slate-500">
                    Store stock and Departmental stock are tracked independently until requisitions are
                    released from Central Store.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1 bg-slate-100 p-1 rounded text-xs">
                    {(
                      [
                        { id: 'both', label: 'Split View' },
                        { id: 'store', label: 'Central Store' },
                        { id: 'department', label: 'Dept Floor Stock' },
                      ] as const
                    ).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setStockScopeTab(t.id)}
                        className={`px-2.5 py-1 rounded font-semibold cursor-pointer ${
                          stockScopeTab === t.id ? 'bg-[#0B192C] text-white' : 'text-slate-600'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                  <select
                    value={deptFilter}
                    onChange={(e) => setDeptFilter(e.target.value)}
                    disabled={Boolean(singleLockedDept)}
                    className="h-8 px-2 border border-slate-300 rounded text-xs bg-white disabled:bg-slate-100"
                  >
                    {!singleLockedDept && (
                      <option value="All">
                        {supScope && !supScope.canAccessCentralStoreAll ? 'All Supervised Depts' : 'All Depts'}
                      </option>
                    )}
                    {allowedInvDepts.map((dept) => (
                      <option key={dept} value={dept}>
                        {dept}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    printDocument({
                      format: 'invoice',
                      title: 'Store & Departmental Inventory Valuation',
                      docRef: `INV-${today}`,
                      issuedBy: user.name,
                      meta: [{ label: 'Filter', value: deptFilter }],
                      columns: [
                        { header: 'SKU' },
                        { header: 'Item' },
                        { header: 'Department' },
                        { header: 'Central Store', align: 'right' },
                        { header: 'Dept Stock', align: 'right' },
                        { header: 'Unit Cost (₦)', align: 'right' },
                      ],
                      rows: filteredItems.map((i) => [
                        i.sku,
                        i.name,
                        i.department,
                        `${i.storeStock ?? i.currentStock} ${i.unit}`,
                        `${i.departmentStock ?? 0} ${i.unit}`,
                        formatNgn(i.unitCostNgn),
                      ]),
                    })
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print Stock Sheet
                </button>
                <button
                  type="button"
                  onClick={() =>
                    exportToExcel(
                      `gladmann_central_store_stock_${today}`,
                      'Central Store Stock',
                      [
                        { header: 'SKU', value: (i) => i.sku },
                        { header: 'Item', value: (i) => i.name },
                        { header: 'Department', value: (i) => i.department },
                        { header: 'Unit', value: (i) => i.unit },
                        { header: 'Central Store Stock', value: (i) => i.storeStock ?? i.currentStock },
                        { header: 'Store Reorder Level', value: (i) => i.reorderLevel },
                        { header: 'Department Stock', value: (i) => i.departmentStock ?? 0 },
                        { header: 'Dept Reorder Level', value: (i) => i.departmentReorderLevel ?? 5 },
                        { header: 'Unit Cost (NGN)', value: (i) => i.unitCostNgn },
                      ],
                      filteredItems
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                  Export Store &amp; Dept Excel
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-left text-slate-500">
                      <th className="py-2 pr-3">SKU</th>
                      <th className="py-2 pr-3">Item</th>
                      <th className="py-2 pr-3">Dept</th>
                      {stockScopeTab !== 'department' && (
                        <>
                          <th className="py-2 pr-3 text-right">Store Balance</th>
                          <th className="py-2 pr-3 text-right">Pending Release</th>
                        </>
                      )}
                      {stockScopeTab !== 'store' && (
                        <>
                          <th className="py-2 pr-3 text-right">Dept Opening</th>
                          <th className="py-2 pr-3 text-right">Dept Recvd</th>
                          <th className="py-2 pr-3 text-right">Dept Sold</th>
                          <th className="py-2 pr-3 text-right">Dept Balance</th>
                        </>
                      )}
                      <th className="py-2 pr-3 text-right">Status</th>
                      <th className="py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredItems.map((item) => {
                      const storeVal = item.storeStock ?? item.currentStock;
                      const deptVal = item.departmentStock ?? 0;
                      const deptReorder = item.departmentReorderLevel ?? 5;
                      const lowStore = storeVal <= item.reorderLevel;
                      const lowDept = deptVal <= deptReorder;
                      const pendInfo = pendingReleasesByItem.get(item.id);
                      const deptMetrics = deptStockMetricsByItem.get(item.id) || {
                        opening: deptVal,
                        received: 0,
                        sold: 0,
                        balance: deptVal,
                      };
                      const isFlagging = flagInvId === item.id;
                      const isVoided = item.voidStatus === 'Voided';
                      const isFlagged = item.voidStatus === 'Flagged for Void';
                      const colCount =
                        5 +
                        (stockScopeTab !== 'department' ? 2 : 0) +
                        (stockScopeTab !== 'store' ? 4 : 0);

                      return (
                        <React.Fragment key={item.id}>
                          <tr className={`h-10 ${isVoided ? 'bg-rose-50/30 opacity-75' : ''}`}>
                            <td className="py-2 pr-3 font-mono text-slate-500">{item.sku}</td>
                            <td className="py-2 pr-3 font-medium text-[#0B192C]">
                              <span className={isVoided ? 'line-through text-slate-400' : ''}>
                                {item.name}
                              </span>
                              {isVoided && (
                                <span className="block text-[10px] font-semibold text-rose-700">
                                  Audit Voided
                                </span>
                              )}
                              {isFlagged && (
                                <span className="block text-[10px] font-semibold text-amber-700">
                                  Flagged (Audit Void)
                                </span>
                              )}
                            </td>
                            <td className="py-2 pr-3 text-slate-600">{item.department}</td>
                            {stockScopeTab !== 'department' && (
                              <>
                                <td className="py-2 pr-3 text-right font-mono tabular-nums font-bold text-[#0B192C]">
                                  {storeVal} {item.unit}
                                  <span className="block text-[10px] font-normal text-slate-400">
                                    min {item.reorderLevel}
                                  </span>
                                </td>
                                <td className="py-2 pr-3 text-right font-mono tabular-nums">
                                  {pendInfo && pendInfo.totalPendingQty > 0 ? (
                                    <span
                                      className="text-amber-700 font-semibold"
                                      title="Pending (unapproved) releases do not reduce Central Store balance"
                                    >
                                      {pendInfo.totalPendingQty} {item.unit}
                                      <span className="block text-[10px] font-normal text-amber-600">
                                        Pending (Not Deducted)
                                      </span>
                                    </span>
                                  ) : (
                                    <span className="text-slate-400">0</span>
                                  )}
                                </td>
                              </>
                            )}
                            {stockScopeTab !== 'store' && (
                              <>
                                <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-600">
                                  {deptMetrics.opening}
                                </td>
                                <td className="py-2 pr-3 text-right font-mono tabular-nums text-emerald-700">
                                  +{deptMetrics.received}
                                </td>
                                <td className="py-2 pr-3 text-right font-mono tabular-nums text-rose-700">
                                  -{deptMetrics.sold}
                                </td>
                                <td className="py-2 pr-3 text-right font-mono tabular-nums font-bold text-[#0B192C]">
                                  {deptMetrics.balance} {item.unit}
                                  <span className="block text-[10px] font-normal text-slate-400">
                                    min {deptReorder}
                                  </span>
                                </td>
                              </>
                            )}
                            <td className="py-2 pr-3 text-right">
                              {lowStore || lowDept ? (
                                <span className="text-rose-700 font-semibold">
                                  {lowStore && lowDept
                                    ? 'Low Store & Dept'
                                    : lowStore
                                      ? 'Low Store'
                                      : 'Low Dept'}
                                </span>
                              ) : (
                                <span className="text-emerald-700 font-medium">Nominal</span>
                              )}
                            </td>
                            <td className="py-2 text-right whitespace-nowrap space-x-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedBinItemId(item.id);
                                  setBinFilterMode('all');
                                  setInvSectionTab('bincards');
                                }}
                                className="px-2 py-1 border border-slate-300 rounded text-[11px] font-semibold text-[#0B192C] hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                              >
                                Bin Card
                              </button>
                              {!isVoided && !isFlagged && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => {
                                    setFlagInvId(isFlagging ? null : item.id);
                                    setFlagInvReason('');
                                  }}
                                  className="px-2 py-1 border border-rose-300 rounded text-[11px] font-semibold text-rose-700 hover:bg-rose-50 whitespace-nowrap cursor-pointer"
                                >
                                  Flag Void
                                </button>
                              )}
                            </td>
                          </tr>
                          {isFlagging && (
                            <tr className="bg-rose-50/70">
                              <td colSpan={colCount} className="px-3 py-2.5">
                                <div className="flex flex-wrap items-center gap-2 text-xs">
                                  <span className="font-semibold text-rose-900">
                                    Audit Void Reason ({item.sku}):
                                  </span>
                                  <input
                                    type="text"
                                    value={flagInvReason}
                                    onChange={(e) => setFlagInvReason(e.target.value)}
                                    placeholder="Mandatory reason for flagging this stock SKU for Audit Void..."
                                    className="flex-1 min-w-[200px] h-8 px-2.5 border border-rose-300 rounded bg-white"
                                  />
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => handleFlagInventoryVoid(item)}
                                    className="h-8 px-3 bg-rose-700 hover:bg-rose-800 text-white font-semibold rounded cursor-pointer whitespace-nowrap"
                                  >
                                    Submit to Auditor
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setFlagInvId(null);
                                      setFlagInvReason('');
                                    }}
                                    className="h-8 px-2 text-slate-600 cursor-pointer"
                                  >
                                    Cancel
                                  </button>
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

            {/* Right Column: Requisition List Builder + Multi-Item Central Store GRN */}
            <div className="lg:col-span-5 space-y-5">
              <form
                onSubmit={handleSubmitRequisitionList}
                className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs"
              >
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Build Department Requisition List
                </h3>
                <p className="text-[11px] text-slate-500">
                  Compile multiple items needed by your department. Store release transfers stock from
                  Central Store to Department Stock.
                </p>

                <div>
                  <label className="block text-slate-600 mb-1">Requesting Department</label>
                  <select
                    value={reqDept}
                    onChange={(e) => setReqDept(e.target.value as DepartmentName)}
                    disabled={Boolean(singleLockedDept)}
                    className="w-full h-9 px-2 border border-slate-300 rounded bg-white disabled:bg-slate-100"
                  >
                    {allowedInvDepts.map((dept) => (
                      <option key={dept} value={dept}>
                        {dept}
                      </option>
                    ))}
                    {(!supScope || supScope.canAccessCentralStoreAll) && (
                      <option value="Front Desk">Front Desk</option>
                    )}
                  </select>
                </div>

                <div className="flex gap-2">
                  <select
                    value={pickItemId}
                    onChange={(e) => setPickItemId(e.target.value)}
                    className="flex-1 h-9 px-2 border border-slate-300 rounded bg-white min-w-0"
                  >
                    {scopedItems.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name} (Store: {i.storeStock ?? i.currentStock} {i.unit})
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={1}
                    value={pickQty}
                    onChange={(e) => setPickQty(Math.max(1, Number(e.target.value)))}
                    className="w-16 h-9 px-2 border border-slate-300 rounded font-mono text-center"
                  />
                  <button
                    type="button"
                    onClick={addItemToReqList}
                    className="h-9 px-3 bg-slate-100 hover:bg-slate-200 text-[#0B192C] font-semibold rounded cursor-pointer whitespace-nowrap"
                  >
                    + Add
                  </button>
                </div>

                {reqList.length > 0 && (
                  <div className="border border-slate-200 rounded divide-y divide-slate-100 max-h-40 overflow-y-auto">
                    {reqList.map((entry) => (
                      <div key={entry.item.id} className="px-2.5 py-2 flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-[#0B192C]">{entry.item.name}</span>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-mono font-semibold">
                            {entry.qty} {entry.item.unit}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setReqList((prev) => prev.filter((x) => x.item.id !== entry.item.id))
                            }
                            className="text-rose-600 hover:underline cursor-pointer"
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <input
                  type="text"
                  placeholder="Shift / usage notes (optional)"
                  value={reqNotes}
                  onChange={(e) => setReqNotes(e.target.value)}
                  className="w-full h-9 px-2.5 border border-slate-300 rounded"
                />

                <button
                  type="submit"
                  disabled={busy || reqList.length === 0}
                  className="w-full h-9 bg-[#0B192C] disabled:bg-slate-200 disabled:text-slate-500 text-white font-semibold rounded cursor-pointer"
                >
                  Submit Requisition List ({reqList.length} {reqList.length === 1 ? 'item' : 'items'})
                </button>
              </form>

              {/* Multi-Item Central Store Goods Receipt (GRN) Builder */}
              {canReleaseStore && (
                <form
                  onSubmit={handleSubmitGrnList}
                  className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-[#0B192C]">
                        Central Store Goods Receipt (Multi-Item GRN)
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        Add multiple delivered items into a single GRN batch to receive into Central Store.
                      </p>
                    </div>
                    {grnList.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setGrnList([])}
                        className="text-rose-600 hover:underline inline-flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3 h-3" />
                        Clear
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label className="block text-slate-600 mb-1">GRN Numbering</label>
                      <div className="h-9 px-2.5 border border-slate-200 bg-slate-50 rounded flex items-center justify-between text-[11px] font-mono text-slate-700">
                        <span>Auto-Sequential (GRN-2611-XX)</span>
                        <Lock className="w-3 h-3 text-slate-400 shrink-0" />
                      </div>
                      <p className="text-[10px] text-slate-400 mt-0.5">
                        Server-assigned sequential GRN reference.
                      </p>
                    </div>
                    <div>
                      <label className="block text-slate-600 mb-1">Supplier / Vendor</label>
                      <input
                        type="text"
                        value={grnSupplier}
                        onChange={(e) => setGrnSupplier(e.target.value)}
                        placeholder="e.g. Eko Prime Meats Ltd"
                        className="w-full h-9 px-2.5 border border-slate-300 rounded"
                      />
                    </div>
                  </div>

                  <div className="space-y-2 pt-1 border-t border-slate-100">
                    <label className="block text-slate-600 font-medium">Add Item to Goods Receipt</label>
                    <select
                      value={grnPickItemId}
                      onChange={(e) => handleGrnItemSelect(e.target.value)}
                      className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                    >
                      {scopedItems.map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.sku} · {i.name} (Store: {i.storeStock ?? i.currentStock} {i.unit})
                        </option>
                      ))}
                    </select>

                    <div className="grid grid-cols-12 gap-2 items-end">
                      <div className="col-span-4">
                        <label className="block text-[11px] text-slate-500 mb-1">Qty Received</label>
                        <input
                          type="number"
                          min={1}
                          value={grnPickQty}
                          onChange={(e) => setGrnPickQty(Math.max(1, Number(e.target.value)))}
                          className="w-full h-9 px-2 border border-slate-300 rounded font-mono text-center"
                        />
                      </div>
                      <div className="col-span-5">
                        <label className="block text-[11px] text-slate-500 mb-1">Unit Cost (₦)</label>
                        <input
                          type="number"
                          min={1}
                          value={grnPickCost || ''}
                          onChange={(e) => setGrnPickCost(Math.max(0, Number(e.target.value)))}
                          className="w-full h-9 px-2 border border-slate-300 rounded font-mono text-right"
                        />
                      </div>
                      <div className="col-span-3">
                        <button
                          type="button"
                          onClick={addItemToGrnList}
                          className="w-full h-9 px-2 bg-slate-100 hover:bg-slate-200 text-[#0B192C] font-semibold rounded cursor-pointer whitespace-nowrap"
                        >
                          + Add Line
                        </button>
                      </div>
                    </div>
                  </div>

                  {grnList.length > 0 && (
                    <div className="border border-slate-200 rounded divide-y divide-slate-100 max-h-52 overflow-y-auto">
                      {grnList.map((entry) => (
                        <div key={entry.item.id} className="px-2.5 py-2 flex items-center justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <p className="font-medium text-[#0B192C] truncate">{entry.item.name}</p>
                            <p className="text-[11px] font-mono text-slate-500">
                              {entry.item.sku} · {formatNgn(entry.unitCostNgn)}/{entry.item.unit} ={' '}
                              <span className="font-semibold text-[#0B192C]">
                                {formatNgn(entry.qty * entry.unitCostNgn)}
                              </span>
                            </p>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => adjustGrnLineQty(entry.item.id, -1)}
                              className="w-6 h-6 border border-slate-300 rounded flex items-center justify-center hover:bg-slate-100 cursor-pointer"
                              aria-label="Decrease GRN line quantity"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <span className="w-8 text-center font-mono font-semibold">
                              {entry.qty}
                            </span>
                            <button
                              type="button"
                              onClick={() => adjustGrnLineQty(entry.item.id, 1)}
                              className="w-6 h-6 border border-slate-300 rounded flex items-center justify-center hover:bg-slate-100 cursor-pointer"
                              aria-label="Increase GRN line quantity"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setGrnList((prev) => prev.filter((x) => x.item.id !== entry.item.id))
                              }
                              className="ml-1 text-rose-600 hover:underline text-[11px] cursor-pointer"
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <input
                    type="text"
                    placeholder="Delivery note / waybill remarks (optional)"
                    value={grnNotes}
                    onChange={(e) => setGrnNotes(e.target.value)}
                    className="w-full h-9 px-2.5 border border-slate-300 rounded"
                  />

                  {grnList.length > 0 && (
                    <div className="bg-[#F8F9FA] border border-slate-200 rounded px-3 py-2 flex items-center justify-between font-mono text-[11px]">
                      <span className="text-slate-600">
                        {grnList.length} {grnList.length === 1 ? 'SKU' : 'SKUs'} · {totalGrnUnits} units
                      </span>
                      <span className="font-bold text-[#0B192C]">
                        Total: {formatNgn(totalGrnValue)}
                      </span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={busy || grnList.length === 0}
                    className="w-full h-9 bg-[#C59B43] disabled:bg-slate-200 disabled:text-slate-500 text-[#0B192C] font-semibold rounded cursor-pointer"
                  >
                    Receive {grnList.length > 0 ? `${grnList.length} Item(s)` : 'Items'} Into Central Store
                  </button>
                </form>
              )}
            </div>
          </div>

          {/* Authoritative Central Store Goods Received Notes (GRNs) */}
          {canReleaseStore && scopedGoodsReceivedNotes.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-[#0B192C]">
                    Central Store Goods Received Notes (GRNs) ({scopedGoodsReceivedNotes.length})
                  </h3>
                  <p className="text-xs text-slate-500">
                    Sequential immutable GRN register. Issued GRNs cannot be edited or deleted; void requests require Internal Audit approval.
                  </p>
                </div>
                <span className="text-[11px] font-mono text-slate-500">
                  Void Pending:{' '}
                  {scopedGoodsReceivedNotes.filter((g) => g.status === 'Void Requested').length}
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-left text-slate-500">
                      <th className="py-2 pr-2 w-7" aria-label="Expand GRN" />
                      <th className="py-2 pr-3">GRN #</th>
                      <th className="py-2 pr-3">Supplier &amp; Source</th>
                      <th className="py-2 pr-3">Items Received</th>
                      <th className="py-2 pr-3 text-right">Units</th>
                      <th className="py-2 pr-3 text-right">Value</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {scopedGoodsReceivedNotes.map((grn) => {
                      const isExpanded = expandedGrnRef === grn.id;
                      const isVoidTarget = voidTargetGrnId === grn.id;
                      const isVoided = grn.status === 'Voided';
                      return (
                        <React.Fragment key={grn.id}>
                          <tr className={`h-10 ${isVoided ? 'bg-rose-50/30' : ''}`}>
                            <td className="py-2 pr-2">
                              <button
                                type="button"
                                onClick={() => setExpandedGrnRef(isExpanded ? null : grn.id)}
                                className="p-1 text-slate-500 hover:text-[#0B192C] cursor-pointer"
                                aria-label={isExpanded ? 'Collapse GRN lines' : 'Expand GRN lines'}
                              >
                                {isExpanded ? (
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
                              <span className="font-medium text-[#0B192C]">{grn.supplierName}</span>
                              <span className="block text-[10px] text-slate-500">
                                {grn.source}
                                {grn.purchaseRequestRef ? ` · ${grn.purchaseRequestRef}` : ''} · By{' '}
                                {grn.createdByName}
                              </span>
                            </td>
                            <td className="py-2 pr-3 text-slate-600">
                              {grn.items.map((l) => `+${l.quantity} ${l.itemName}`).join(', ')}
                              {grn.notes && (
                                <span className="block text-[11px] text-slate-400">{grn.notes}</span>
                              )}
                            </td>
                            <td
                              className={`py-2 pr-3 text-right font-mono tabular-nums font-semibold ${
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
                            <td className="py-2 pr-3 whitespace-nowrap">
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
                            </td>
                            <td className="py-2 text-right whitespace-nowrap space-x-1.5">
                              <button
                                type="button"
                                onClick={() => handlePrintGrn(grn, 'docket')}
                                className="px-2 py-1 border border-slate-300 rounded text-[11px] font-medium text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                              >
                                Docket
                              </button>
                              <button
                                type="button"
                                onClick={() => handlePrintGrn(grn, 'invoice')}
                                className="px-2 py-1 border border-slate-300 rounded text-[11px] font-medium text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                              >
                                GRN Sheet
                              </button>
                              {grn.status === 'Issued' && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => {
                                    setVoidTargetGrnId(isVoidTarget ? null : grn.id);
                                    setVoidRequestReason('');
                                  }}
                                  className="px-2 py-1 border border-amber-300 bg-amber-50/60 text-amber-800 rounded text-[11px] font-semibold hover:bg-amber-100 cursor-pointer"
                                >
                                  Request Void
                                </button>
                              )}
                            </td>
                          </tr>
                          {isVoidTarget && grn.status === 'Issued' && (
                            <tr className="bg-amber-50/60">
                              <td colSpan={8} className="px-4 py-3">
                                <form
                                  onSubmit={(e) => handleRequestGrnVoid(e, grn)}
                                  className="flex flex-wrap items-center gap-2 text-xs"
                                >
                                  <span className="inline-flex items-center gap-1 font-semibold text-amber-900">
                                    <AlertTriangle className="w-3.5 h-3.5" />
                                    Request Audit Void for {grn.grnNumber}:
                                  </span>
                                  <input
                                    type="text"
                                    value={voidRequestReason}
                                    onChange={(e) => setVoidRequestReason(e.target.value)}
                                    placeholder="Mandatory reason (e.g. Duplicate supplier receipt or wrong quantity entered)"
                                    className="flex-1 min-w-[240px] h-8 px-2.5 border border-amber-300 bg-white rounded"
                                    required
                                  />
                                  <button
                                    type="submit"
                                    disabled={busy || voidRequestReason.trim().length < 5}
                                    className="h-8 px-3 bg-[#0B192C] disabled:bg-slate-200 disabled:text-slate-500 text-white font-semibold rounded cursor-pointer"
                                  >
                                    Submit Void Request to Auditor
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setVoidTargetGrnId(null);
                                      setVoidRequestReason('');
                                    }}
                                    className="h-8 px-2.5 border border-slate-300 bg-white text-slate-600 rounded cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </form>
                              </td>
                            </tr>
                          )}
                          {isExpanded && (
                            <tr className="bg-slate-50/80">
                              <td colSpan={8} className="px-4 py-3 space-y-3">
                                <div>
                                  <p className="font-semibold text-[#0B192C] mb-1.5 text-xs">
                                    GRN Line Breakdown ({grn.items.length} item{grn.items.length === 1 ? '' : 's'})
                                  </p>
                                  <div className="border border-slate-200 rounded bg-white divide-y divide-slate-100 text-xs">
                                    {grn.items.map((l, idx) => (
                                      <div
                                        key={`${grn.id}_${l.itemId}_${idx}`}
                                        className="px-3 py-1.5 flex flex-wrap items-center justify-between gap-2"
                                      >
                                        <span>
                                          <strong>{l.itemName}</strong> · {l.department} ({l.sku})
                                        </span>
                                        <span className="font-mono tabular-nums text-slate-600">
                                          +{l.quantity} {l.unit} ({l.previousStoreStock} → {l.newStoreStock}) ·{' '}
                                          {formatNgn(l.unitCostNgn)}/{l.unit} ={' '}
                                          <strong className="text-[#0B192C]">
                                            {formatNgn(l.lineTotalNgn)}
                                          </strong>
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                </div>

                                {(grn.voidRequest || grn.voidResolution) && (
                                  <div className="border border-slate-200 rounded bg-white px-3 py-2 text-[11px] space-y-1">
                                    {grn.voidRequest && (
                                      <p className="text-slate-700">
                                        <strong>Void Request ({grn.voidRequest.requestedByName}):</strong>{' '}
                                        {grn.voidRequest.reason}
                                      </p>
                                    )}
                                    {grn.voidResolution && (
                                      <p className="text-slate-700">
                                        <strong>Audit Decision ({grn.voidResolution.actorName} — {grn.voidResolution.decision}):</strong>{' '}
                                        {grn.voidResolution.comment}
                                      </p>
                                    )}
                                    {grn.voidResolution?.reversalMovementRefs &&
                                      grn.voidResolution.reversalMovementRefs.length > 0 && (
                                        <p className="font-mono text-rose-700">
                                          Stock Reversal Movement IDs: {grn.voidResolution.reversalMovementRefs.join(', ')}
                                        </p>
                                      )}
                                  </div>
                                )}

                                {grn.auditTrail && grn.auditTrail.length > 0 && (
                                  <div>
                                    <p className="font-semibold text-[#0B192C] mb-1 text-[11px]">
                                      Immutable GRN Audit Trail
                                    </p>
                                    <div className="border border-slate-200 rounded bg-white divide-y divide-slate-100 text-[11px]">
                                      {grn.auditTrail.map((entry, idx) => (
                                        <div
                                          key={`${grn.id}_aud_${idx}`}
                                          className="px-3 py-1.5 flex flex-wrap items-center justify-between gap-2"
                                        >
                                          <span className="text-slate-700">
                                            <strong className="text-[#0B192C]">{entry.action}</strong> by{' '}
                                            {entry.actorName} ({entry.actorRole})
                                            {entry.note ? ` — ${entry.note}` : ''}
                                          </span>
                                          <span className="font-mono text-slate-400">
                                            {formatLagosDateTime(entry.createdAt)}
                                          </span>
                                        </div>
                                      ))}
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
                </table>
              </div>
            </div>
          )}

          {/* Department Requisitions & Item-by-Item Central Store Release Queue */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Department Requisition List &amp; Central Store Release ({scopedRequisitions.length})
                </h3>
                <p className="text-xs text-slate-500">
                  Requisitions appear as itemized lists to Central Store. Release or reject items
                  individually, or select multiple items at once.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  exportToExcel(
                    `gladmann_requisitions_${today}`,
                    'Stock Requisitions',
                    [
                      { header: 'Req Ref', value: (r) => r.reqRef },
                      { header: 'Department', value: (r) => r.department },
                      {
                        header: 'Items',
                        value: (r) =>
                          normalizeReqLines(r)
                            .map(
                              (i) =>
                                `${i.quantityRequested} ${i.unit} ${i.itemName} [${i.status || 'Pending'}]`
                            )
                            .join('; '),
                      },
                      { header: 'Est. Cost (NGN)', value: (r) => r.estimatedCostNgn },
                      { header: 'Requested By', value: (r) => r.requestedByName },
                      { header: 'Status', value: (r) => r.status },
                      { header: 'Store Action By', value: (r) => r.approvedByName || '—' },
                    ],
                    scopedRequisitions
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                Export Excel
              </button>
            </div>

            {rejectTarget && (
              <form
                onSubmit={handleConfirmRejectLines}
                className="bg-rose-50 border border-rose-200 rounded-md p-4 flex flex-wrap items-center gap-3 text-xs"
              >
                <span className="font-semibold text-rose-900">
                  Reject {rejectTarget.label} on {rejectTarget.reqRef}:
                </span>
                <input
                  type="text"
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder="Optional reason (e.g. Out of stock in Central Store / Substitute approved)"
                  className="flex-1 min-w-[240px] h-9 px-2.5 border border-rose-300 rounded bg-white"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="h-9 px-3.5 bg-rose-700 hover:bg-rose-800 text-white font-semibold rounded cursor-pointer whitespace-nowrap"
                >
                  Confirm Rejection
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRejectTarget(null);
                    setRejectReason('');
                  }}
                  className="h-9 px-3 border border-slate-300 bg-white text-slate-600 rounded cursor-pointer"
                >
                  Cancel
                </button>
              </form>
            )}

            <div className="space-y-4">
              {scopedRequisitions.length === 0 ? (
                <div className="border border-slate-200 rounded p-8 text-center text-xs text-slate-500">
                  No department requisitions found.
                </div>
              ) : (
                scopedRequisitions.map((sreq) => {
                  const lines = normalizeReqLines(sreq);
                  const pendingLines = lines.filter((l) => l.status === 'Pending');
                  const pendingItemIds = pendingLines.map((l) => l.itemId);
                  const checkedIds = (selectedReqItems[sreq.id] || []).filter((id) =>
                    pendingItemIds.includes(id)
                  );
                  const allPendingChecked =
                    pendingItemIds.length > 0 &&
                    pendingItemIds.every((id) => checkedIds.includes(id));
                  const hasOpenLines = pendingLines.length > 0;
                  const isExpanded =
                    expandedReqs[sreq.id] !== undefined ? expandedReqs[sreq.id] : hasOpenLines;

                  return (
                    <div
                      key={sreq.id}
                      className={`border rounded-md overflow-hidden ${
                        hasOpenLines ? 'border-slate-300' : 'border-slate-200'
                      }`}
                    >
                      {/* Requisition Header Bar */}
                      <div className="bg-[#F8F9FA] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs border-b border-slate-200">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="font-mono font-bold text-[#0B192C]">{sreq.reqRef}</span>
                          <span className="text-slate-400">·</span>
                          <span className="font-semibold text-[#0B192C]">{sreq.department}</span>
                          <span className="text-slate-400">·</span>
                          <span className="text-slate-600">
                            Requested by <strong>{sreq.requestedByName}</strong> ({formatLagosDateTime(sreq.createdAt)})
                          </span>
                          <span className="text-slate-400">·</span>
                          <span className="font-mono text-slate-600">
                            {lines.length} {lines.length === 1 ? 'item' : 'items'} ({pendingLines.length} pending)
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`font-semibold ${
                              sreq.status === 'Released' || sreq.status === 'Fulfilled'
                                ? 'text-emerald-700'
                                : sreq.status === 'Rejected'
                                  ? 'text-rose-700'
                                  : sreq.status === 'Partially Released'
                                    ? 'text-amber-700'
                                    : 'text-[#0B192C]'
                            }`}
                          >
                            {sreq.status}
                          </span>
                          <span className="font-mono tabular-nums font-bold text-[#0B192C]">
                            {formatNgn(sreq.estimatedCostNgn)}
                          </span>
                          <button
                            type="button"
                            onClick={() => handlePrintRequisition(sreq, 'docket')}
                            className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 bg-white rounded text-[11px] text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                          >
                            <Printer className="w-3 h-3" />
                            Docket
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedReqs((prev) => ({ ...prev, [sreq.id]: !isExpanded }))
                            }
                            className="px-2.5 py-1 border border-slate-300 bg-white rounded text-[11px] font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                          >
                            {isExpanded ? 'Hide Items' : `Show Items (${lines.length})`}
                          </button>
                        </div>
                      </div>

                      {sreq.notes && (
                        <div className="px-4 py-2 bg-white border-b border-slate-100 text-[11px] text-slate-600">
                          <strong className="text-slate-700">Department Note:</strong> {sreq.notes}
                        </div>
                      )}

                      {/* Itemized Checklist Table */}
                      {isExpanded && (
                        <div className="bg-white">
                          <div className="overflow-x-auto">
                            <table className="w-full text-xs">
                              <thead>
                                <tr className="border-b border-slate-200 text-left text-slate-500 bg-slate-50/50">
                                  {canReleaseStore && hasOpenLines && (
                                    <th className="py-2 pl-4 pr-2 w-8">
                                      <input
                                        type="checkbox"
                                        checked={allPendingChecked}
                                        onChange={() =>
                                          toggleSelectAllPending(sreq.id, pendingItemIds)
                                        }
                                        aria-label={`Select all pending items on ${sreq.reqRef}`}
                                        className="cursor-pointer"
                                      />
                                    </th>
                                  )}
                                  <th className="py-2 px-3">SKU &amp; Item</th>
                                  <th className="py-2 pr-3 text-right">Store Avail</th>
                                  <th className="py-2 pr-3 text-right">Dept Floor</th>
                                  <th className="py-2 pr-3 text-right">Requested</th>
                                  {canReleaseStore && hasOpenLines && (
                                    <th className="py-2 pr-3 text-right">Release Qty</th>
                                  )}
                                  <th className="py-2 pr-3">Line Status</th>
                                  {canReleaseStore && (
                                    <th className="py-2 pr-4 text-right">Store Item Action</th>
                                  )}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {lines.map((line) => {
                                  const invItem = state.inventoryItems.find(
                                    (i) => i.id === line.itemId
                                  );
                                  const storeAvail = invItem
                                    ? invItem.storeStock ?? invItem.currentStock
                                    : 0;
                                  const deptFloor = invItem?.departmentStock ?? 0;
                                  const isLinePending = line.status === 'Pending';
                                  const draftQty = getDraftReleaseQty(
                                    sreq.id,
                                    line.itemId,
                                    line.quantityRequested
                                  );
                                  const shortInStore = isLinePending && storeAvail < draftQty;
                                  const isChecked = checkedIds.includes(line.itemId);

                                  return (
                                    <tr
                                      key={line.id || line.itemId}
                                      className={`h-11 ${isChecked ? 'bg-[#C59B43]/8' : ''}`}
                                    >
                                      {canReleaseStore && hasOpenLines && (
                                        <td className="py-2 pl-4 pr-2">
                                          {isLinePending && (
                                            <input
                                              type="checkbox"
                                              checked={isChecked}
                                              onChange={() =>
                                                toggleReqItemCheck(sreq.id, line.itemId)
                                              }
                                              aria-label={`Select ${line.itemName}`}
                                              className="cursor-pointer"
                                            />
                                          )}
                                        </td>
                                      )}
                                      <td className="py-2 px-3">
                                        <span className="font-medium text-[#0B192C]">
                                          {line.itemName}
                                        </span>
                                        <span className="block text-[10px] font-mono text-slate-400">
                                          {line.sku || invItem?.sku || line.itemId} ·{' '}
                                          {formatNgn(line.unitCostNgn)}/{line.unit}
                                        </span>
                                      </td>
                                      <td
                                        className={`py-2 pr-3 text-right font-mono tabular-nums font-semibold ${
                                          shortInStore ? 'text-rose-700' : 'text-[#0B192C]'
                                        }`}
                                      >
                                        {storeAvail} {line.unit}
                                      </td>
                                      <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-600">
                                        {deptFloor} {line.unit}
                                      </td>
                                      <td className="py-2 pr-3 text-right font-mono tabular-nums font-bold text-[#0B192C]">
                                        {line.quantityRequested} {line.unit}
                                      </td>
                                      {canReleaseStore && hasOpenLines && (
                                        <td className="py-2 pr-3 text-right">
                                          {isLinePending ? (
                                            <input
                                              type="number"
                                              min={1}
                                              max={line.quantityRequested}
                                              value={draftQty}
                                              onChange={(e) =>
                                                setReleaseQtyDrafts((prev) => ({
                                                  ...prev,
                                                  [`${sreq.id}:${line.itemId}`]: Math.max(
                                                    1,
                                                    Math.min(
                                                      line.quantityRequested,
                                                      Number(e.target.value) || 1
                                                    )
                                                  ),
                                                }))
                                              }
                                              className="w-16 h-7 px-1.5 border border-slate-300 rounded font-mono text-right text-xs"
                                            />
                                          ) : (
                                            <span className="font-mono text-slate-400">
                                              {line.status === 'Released'
                                                ? `${line.quantityReleased ?? line.quantityRequested}`
                                                : '0'}
                                            </span>
                                          )}
                                        </td>
                                      )}
                                      <td className="py-2 pr-3">
                                        {line.status === 'Released' ? (
                                          <span className="text-emerald-700 font-semibold">
                                            Released ({line.quantityReleased ?? line.quantityRequested}{' '}
                                            {line.unit})
                                            {line.decisionByName && (
                                              <span className="block text-[10px] font-normal text-slate-400">
                                                By {line.decisionByName}
                                              </span>
                                            )}
                                          </span>
                                        ) : line.status === 'Rejected' ? (
                                          <span className="text-rose-700 font-semibold">
                                            Rejected
                                            {line.rejectionReason && (
                                              <span className="block text-[10px] font-normal text-rose-600">
                                                {line.rejectionReason}
                                              </span>
                                            )}
                                          </span>
                                        ) : (
                                          <span className="text-amber-700 font-semibold">
                                            Pending Store
                                            {shortInStore && (
                                              <span className="block text-[10px] font-normal text-rose-600">
                                                Insufficient Store Stock
                                              </span>
                                            )}
                                          </span>
                                        )}
                                      </td>
                                      {canReleaseStore && (
                                        <td className="py-2 pr-4 text-right whitespace-nowrap space-x-1.5">
                                          {isLinePending ? (
                                            <>
                                              <button
                                                type="button"
                                                disabled={busy || shortInStore}
                                                onClick={() =>
                                                  handleReleaseReqLines(sreq, [line.itemId])
                                                }
                                                className="px-2.5 py-1 bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-200 disabled:text-slate-500 text-white font-semibold rounded cursor-pointer"
                                              >
                                                Release Item
                                              </button>
                                              <button
                                                type="button"
                                                disabled={busy}
                                                onClick={() => {
                                                  setRejectTarget({
                                                    reqId: sreq.id,
                                                    reqRef: sreq.reqRef,
                                                    itemIds: [line.itemId],
                                                    label: line.itemName,
                                                  });
                                                  setRejectReason('');
                                                }}
                                                className="px-2 py-1 border border-rose-200 text-rose-700 hover:bg-rose-50 rounded cursor-pointer"
                                              >
                                                Reject Item
                                              </button>
                                            </>
                                          ) : (
                                            <span className="text-[11px] text-slate-400">
                                              Processed
                                            </span>
                                          )}
                                        </td>
                                      )}
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>

                          {/* Multi-Select & Batch Actions Footer for Store */}
                          {canReleaseStore && hasOpenLines && (
                            <div className="bg-[#F8F9FA] border-t border-slate-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="text-slate-600 font-mono">
                                {checkedIds.length > 0
                                  ? `${checkedIds.length} of ${pendingLines.length} pending item(s) selected`
                                  : `Select individual items above or batch release all ${pendingLines.length} pending item(s)`}
                              </span>
                              <div className="flex flex-wrap items-center gap-2">
                                {checkedIds.length > 0 && (
                                  <>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => handleReleaseReqLines(sreq, checkedIds)}
                                      className="px-3 py-1.5 bg-[#0B192C] hover:bg-[#132844] text-white font-semibold rounded cursor-pointer"
                                    >
                                      Release Selected ({checkedIds.length})
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => {
                                        setRejectTarget({
                                          reqId: sreq.id,
                                          reqRef: sreq.reqRef,
                                          itemIds: checkedIds,
                                          label: `${checkedIds.length} selected item(s)`,
                                        });
                                        setRejectReason('');
                                      }}
                                      className="px-3 py-1.5 border border-rose-300 bg-white text-rose-700 font-semibold rounded hover:bg-rose-50 cursor-pointer"
                                    >
                                      Reject Selected ({checkedIds.length})
                                    </button>
                                  </>
                                )}
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleReleaseReqLines(sreq, pendingItemIds)}
                                  className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold rounded cursor-pointer"
                                >
                                  Release All Pending ({pendingLines.length})
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </>
      )}

      {/* TAB 1B: INVENTORY PURCHASE REQUESTS (4-STAGE SEQUENTIAL APPROVAL) */}
      {invSectionTab === 'purchase_requests' && (
        <div className="space-y-6">
          {/* Sequential Chain Overview Strip */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4 text-xs">
            <div>
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Inventory Purchase Requisition &amp; Sequential Approval Chain
              </h3>
              <p className="text-slate-500 mt-0.5">
                Sequential authorization path:{' '}
                <strong className="text-[#0B192C]">
                  1. Auditor → 2. Cost Control → 3. Admin-Finance → 4. General Manager
                </strong>
                . PO conversion and stock receipt remain locked until final GM approval.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(['All', 'Pending', 'Partially Approved', 'Approved', 'Rejected'] as const).map(
                (st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setPrStatusFilter(st)}
                    className={`px-2.5 py-1.5 rounded font-semibold cursor-pointer ${
                      prStatusFilter === st
                        ? 'bg-[#0B192C] text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {st} (
                    {st === 'All'
                      ? scopedPurchaseRequests.length
                      : scopedPurchaseRequests.filter((p) => p.status === st).length}
                    )
                  </button>
                )
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Create Purchase Request Form */}
            {canCreatePurchaseReq && (
              <form
                onSubmit={handleCreatePurchaseRequest}
                className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs"
              >
                <h4 className="text-sm font-semibold text-[#0B192C]">
                  Raise New Purchase Request
                </h4>
                <p className="text-[11px] text-slate-500">
                  Submit replenishment or procurement requests into the 4-stage approval queue.
                </p>

                <div>
                  <label className="block text-slate-600 mb-1">Select Catalog Item (Optional)</label>
                  <select
                    value={prForm.itemId}
                    onChange={(e) => handlePrItemPick(e.target.value)}
                    className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                  >
                    <option value="">-- Custom / Unlisted Item --</option>
                    {scopedItems.map((it) => (
                      <option key={it.id} value={it.id}>
                        {it.sku} · {it.name} (Store: {it.storeStock ?? it.currentStock} {it.unit})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-slate-600 mb-1">Item Description</label>
                    <input
                      type="text"
                      required
                      value={prForm.itemName}
                      onChange={(e) => setPrForm({ ...prForm, itemName: e.target.value })}
                      className="w-full h-9 px-2.5 border border-slate-300 rounded"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Department</label>
                    <select
                      value={prForm.department}
                      onChange={(e) =>
                        setPrForm({ ...prForm, department: e.target.value as DepartmentName })
                      }
                      className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                    >
                      {(['Restaurant', 'Bar', 'Housekeeping', 'Laundry', 'Inventory'] as const).map(
                        (d) => (
                          <option key={d} value={d}>
                            {d}
                          </option>
                        )
                      )}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-slate-600 mb-1">Quantity</label>
                    <input
                      type="number"
                      min={1}
                      required
                      value={prForm.quantity}
                      onChange={(e) =>
                        setPrForm({ ...prForm, quantity: Math.max(1, Number(e.target.value)) })
                      }
                      className="w-full h-9 px-2 border border-slate-300 rounded font-mono text-center"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Unit</label>
                    <input
                      type="text"
                      required
                      value={prForm.unit}
                      onChange={(e) => setPrForm({ ...prForm, unit: e.target.value })}
                      className="w-full h-9 px-2 border border-slate-300 rounded"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Est. Unit Cost (₦)</label>
                    <input
                      type="number"
                      min={1}
                      required
                      value={prForm.estimatedUnitCostNgn}
                      onChange={(e) =>
                        setPrForm({
                          ...prForm,
                          estimatedUnitCostNgn: Math.max(1, Number(e.target.value)),
                        })
                      }
                      className="w-full h-9 px-2 border border-slate-300 rounded font-mono text-right"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-slate-600 mb-1">Supplier (Optional)</label>
                    <input
                      type="text"
                      placeholder="Preferred vendor"
                      value={prForm.supplierName}
                      onChange={(e) => setPrForm({ ...prForm, supplierName: e.target.value })}
                      className="w-full h-9 px-2.5 border border-slate-300 rounded"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Date Needed</label>
                    <input
                      type="date"
                      required
                      value={prForm.dateNeeded}
                      onChange={(e) => setPrForm({ ...prForm, dateNeeded: e.target.value })}
                      className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-slate-600 mb-1">Justification / Reason</label>
                  <textarea
                    rows={2}
                    required
                    placeholder="Explain stock threshold, banquet demand, or replenishment need..."
                    value={prForm.reason}
                    onChange={(e) => setPrForm({ ...prForm, reason: e.target.value })}
                    className="w-full p-2.5 border border-slate-300 rounded resize-none"
                  />
                </div>

                <div className="p-2.5 bg-[#F8F9FA] border border-slate-200 rounded flex items-center justify-between font-mono">
                  <span className="text-slate-500">Est. Request Total:</span>
                  <span className="font-bold text-[#0B192C]">
                    {formatNgn(prForm.quantity * prForm.estimatedUnitCostNgn)}
                  </span>
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full h-9 bg-[#0B192C] hover:bg-[#132844] text-white font-semibold rounded cursor-pointer"
                >
                  Submit Purchase Request to Auditor
                </button>
              </form>
            )}

            {/* Purchase Requests Approval Queue */}
            <div
              className={`${
                canCreatePurchaseReq ? 'lg:col-span-8' : 'lg:col-span-12'
              } space-y-4`}
            >
              {scopedPurchaseRequests
                .filter((p) => prStatusFilter === 'All' || p.status === prStatusFilter)
                .map((pr) => {
                  const isExpanded = expandedPrId === pr.id || canUserReviewPrStage(pr.currentStage);
                  const userCanReview =
                    (pr.status === 'Pending' || pr.status === 'Partially Approved') &&
                    canUserReviewPrStage(pr.currentStage);
                  const stages: PurchaseRequestStage[] = [
                    'Auditor',
                    'Cost Control',
                    'Admin-Finance',
                    'General Manager',
                  ];
                  const activeStageIdx =
                    pr.currentStage === 'Completed' ? 4 : stages.indexOf(pr.currentStage);

                  return (
                    <div
                      key={pr.id}
                      className={`bg-white border rounded-lg overflow-hidden ${
                        userCanReview ? 'border-[#C59B43]' : 'border-slate-200'
                      }`}
                    >
                      <div className="p-4 bg-[#F8F9FA] border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-[#0B192C]">{pr.prRef}</span>
                          <span className="font-semibold text-[#0B192C]">
                            {pr.quantity} {pr.unit} {pr.itemName}
                          </span>
                          <span className="text-slate-500">
                            · {pr.department} · Needed {pr.dateNeeded}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono tabular-nums font-bold text-[#0B192C]">
                            {formatNgn(pr.estimatedTotalNgn)}
                          </span>
                          <span
                            className={`px-2 py-0.5 border font-semibold text-[11px] ${
                              pr.status === 'Approved'
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                : pr.status === 'Rejected'
                                  ? 'bg-rose-50 border-rose-200 text-rose-800'
                                  : pr.status === 'Partially Approved'
                                    ? 'bg-amber-50 border-amber-200 text-amber-800'
                                    : 'bg-slate-100 border-slate-300 text-slate-800'
                            }`}
                          >
                            {pr.status}
                          </span>
                          <span className="font-mono text-[11px] text-slate-600">
                            Stage: {pr.currentStage}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedPrId(expandedPrId === pr.id ? null : pr.id)
                            }
                            className="px-2 py-1 border border-slate-300 bg-white rounded text-[11px] font-semibold text-[#0B192C] cursor-pointer"
                          >
                            {isExpanded ? 'Hide Trail' : `Audit Trail (${pr.auditTrail.length})`}
                          </button>
                        </div>
                      </div>

                      <div className="p-4 space-y-3 text-xs">
                        {/* 4-Stage Visual Pipeline */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          {stages.map((st, idx) => {
                            const rejectedAtStage =
                              pr.status === 'Rejected' && pr.currentStage === st;
                            const passed =
                              pr.status === 'Approved' ||
                              (activeStageIdx > idx && pr.status !== 'Rejected');
                            const current =
                              pr.status !== 'Approved' &&
                              pr.status !== 'Rejected' &&
                              pr.currentStage === st;
                            return (
                              <div
                                key={st}
                                className={`p-2 border rounded text-[11px] ${
                                  rejectedAtStage
                                    ? 'bg-rose-50 border-rose-300 text-rose-900'
                                    : passed
                                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                                      : current
                                        ? 'bg-[#F6EEDB] border-[#C59B43] text-[#0B192C] font-semibold'
                                        : 'bg-slate-50 border-slate-200 text-slate-400'
                                }`}
                              >
                                <p className="font-mono">
                                  Stage {idx + 1}: {st}
                                </p>
                                <p className="text-[10px] mt-0.5">
                                  {rejectedAtStage
                                    ? 'Rejected'
                                    : passed
                                      ? 'Approved'
                                      : current
                                        ? 'Awaiting Review'
                                        : 'Queued'}
                                </p>
                              </div>
                            );
                          })}
                        </div>

                        <div className="flex flex-wrap justify-between gap-2 text-slate-600">
                          <span>
                            <strong>Reason:</strong> {pr.reason}
                            {pr.supplierName ? ` · Preferred Supplier: ${pr.supplierName}` : ''}
                          </span>
                          <span className="font-mono text-[11px]">
                            Raised by {pr.requestedByName} ({formatLagosDateTime(pr.createdAt)})
                          </span>
                        </div>

                        {/* Authorized Stage Review Bar */}
                        {userCanReview && (
                          <div className="p-3 bg-[#F6EEDB]/60 border border-[#C59B43] rounded flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-[#0B192C]">
                              Your {pr.currentStage} Sign-Off:
                            </span>
                            <input
                              type="text"
                              value={prCommentDrafts[pr.id] || ''}
                              onChange={(e) =>
                                setPrCommentDrafts((prev) => ({
                                  ...prev,
                                  [pr.id]: e.target.value,
                                }))
                              }
                              placeholder="Approval note (optional) or mandatory rejection comment..."
                              className="flex-1 min-w-[220px] h-8 px-2.5 border border-slate-300 rounded bg-white"
                            />
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleReviewPurchaseRequest(pr, 'Approve')}
                              className="h-8 px-3 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold rounded cursor-pointer"
                            >
                              Approve Stage
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleReviewPurchaseRequest(pr, 'Reject')}
                              className="h-8 px-3 bg-rose-700 hover:bg-rose-800 text-white font-semibold rounded cursor-pointer"
                            >
                              Reject
                            </button>
                          </div>
                        )}

                        {/* Post-Approval Execution Gate (Convert to PO & Receive to Central Store) */}
                        {canReleaseStore && (
                          <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                            <div className="text-[11px] font-mono text-slate-500">
                              {pr.status !== 'Approved' ? (
                                <span className="inline-flex items-center gap-1 text-amber-800">
                                  <Lock className="w-3.5 h-3.5" />
                                  PO conversion &amp; Central Store receipt locked until final General Manager approval.
                                </span>
                              ) : (
                                <span className="text-emerald-800 font-semibold">
                                  GM Final Approval Complete
                                  {pr.convertedPoRef ? ` · PO: ${pr.convertedPoRef}` : ''}
                                  {pr.receivedGrnRef ? ` · GRN: ${pr.receivedGrnRef}` : ''}
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              {!pr.convertedPoRef && (
                                <button
                                  type="button"
                                  disabled={busy || pr.status !== 'Approved'}
                                  onClick={() => handleConvertPrToPo(pr)}
                                  className="px-3 py-1.5 bg-[#0B192C] disabled:bg-slate-200 disabled:text-slate-400 text-white font-semibold rounded text-[11px] cursor-pointer"
                                >
                                  Convert to Purchase Order
                                </button>
                              )}
                              {!pr.receivedGrnRef && (
                                <button
                                  type="button"
                                  disabled={busy || pr.status !== 'Approved'}
                                  onClick={() => handleReceivePrToStore(pr)}
                                  className="px-3 py-1.5 bg-[#C59B43] disabled:bg-slate-200 disabled:text-slate-400 text-[#0B192C] font-bold rounded text-[11px] cursor-pointer"
                                >
                                  Receive into Central Store
                                </button>
                              )}
                            </div>
                          </div>
                        )}

                        {/* Full Timestamped Audit Trail */}
                        {isExpanded && (
                          <div className="pt-2 border-t border-slate-100 space-y-1.5">
                            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                              Purchase Request Audit Trail
                            </p>
                            <div className="border border-slate-200 rounded divide-y divide-slate-100 bg-[#F8F9FA]">
                              {pr.auditTrail.map((at) => (
                                <div
                                  key={at.id}
                                  className="px-3 py-1.5 flex flex-wrap justify-between gap-2 text-[11px]"
                                >
                                  <div>
                                    <span className="font-mono font-semibold text-[#0B192C]">
                                      [{at.stage} · {at.action}]
                                    </span>{' '}
                                    <span className="font-medium text-slate-700">
                                      {at.actorName} ({at.actorRole})
                                    </span>
                                    {at.comment && (
                                      <span className="text-slate-600"> — {at.comment}</span>
                                    )}
                                  </div>
                                  <span className="font-mono text-slate-500">
                                    {formatLagosDateTime(at.createdAt)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: STORE ITEM BIN CARDS SECTION */}
      {invSectionTab === 'bincards' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Directory: Items Moved From Store */}
          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-4 space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-[#0B192C] flex items-center gap-2">
                <ClipboardList className="w-4 h-4 text-[#C59B43]" />
                Central Store Item Bin Cards
              </h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Select any item moved from Central Store to inspect its chronological bin card ledger.
              </p>
            </div>

            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded text-[11px]">
              <button
                type="button"
                onClick={() => setBinFilterMode('moved')}
                className={`flex-1 py-1.5 rounded font-semibold cursor-pointer ${
                  binFilterMode === 'moved' ? 'bg-[#0B192C] text-white' : 'text-slate-600'
                }`}
              >
                Moved From Store ({movedFromStoreSummaries.length})
              </button>
              <button
                type="button"
                onClick={() => setBinFilterMode('all')}
                className={`flex-1 py-1.5 rounded font-semibold cursor-pointer ${
                  binFilterMode === 'all' ? 'bg-[#0B192C] text-white' : 'text-slate-600'
                }`}
              >
                All Items ({binCardSummaries.length})
              </button>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={binSearch}
                onChange={(e) => setBinSearch(e.target.value)}
                placeholder="Search SKU or item name..."
                className="w-full h-8 pl-8 pr-2.5 border border-slate-300 rounded text-xs"
              />
            </div>

            <div className="divide-y divide-slate-100 border border-slate-200 rounded max-h-[540px] overflow-y-auto">
              {visibleBinDirectory.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  No items match your current filter.
                </div>
              ) : (
                visibleBinDirectory.map((summary) => {
                  const isSelected = activeBinCard?.item.id === summary.item.id;
                  const storeVal = summary.item.storeStock ?? summary.item.currentStock;
                  return (
                    <button
                      key={summary.item.id}
                      type="button"
                      onClick={() => setSelectedBinItemId(summary.item.id)}
                      className={`w-full text-left p-3 transition-colors cursor-pointer ${
                        isSelected ? 'bg-[#0B192C] text-white' : 'hover:bg-slate-50 text-[#0B192C]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p
                            className={`text-[10px] font-mono ${
                              isSelected ? 'text-[#D6B265]' : 'text-slate-500'
                            }`}
                          >
                            {summary.item.sku} · {summary.item.department}
                          </p>
                          <p className="text-xs h-[20px] font-bold truncate">{summary.item.name}</p>
                        </div>
                        <span
                          className={`font-mono text-xs font-bold shrink-0 ${
                            isSelected ? 'text-white' : 'text-[#0B192C]'
                          }`}
                        >
                          {storeVal} {summary.item.unit}
                        </span>
                      </div>

                      <div
                        className={`mt-2 pt-2 border-t flex items-center justify-between text-[11px] font-mono ${
                          isSelected ? 'border-white/15 text-slate-200' : 'border-slate-100 text-slate-600'
                        }`}
                      >
                        <span>Moved out: -{summary.totalMovedOut} {summary.item.unit}</span>
                        <span>
                          {summary.lastRelease
                            ? `${summary.lastRelease.reference}`
                            : 'No releases'}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Panel: Detailed Item Bin Card Ledger */}
          <div className="lg:col-span-8 space-y-4">
            {!activeBinCard ? (
              <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-xs text-slate-500">
                No inventory items are available in your department scope.
              </div>
            ) : (
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
                {/* Bin Card Header */}
                <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="px-2 py-0.5 bg-[#0B192C] text-[#D6B265] font-mono font-bold">
                        BIN CARD
                      </span>
                      <span className="font-mono font-semibold text-slate-600">
                        SKU: {activeBinCard.item.sku}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="font-medium text-slate-700">
                        {activeBinCard.item.department} Department
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="text-slate-600">Unit: {activeBinCard.item.unit}</span>
                    </div>
                    <h3 className="text-base font-bold text-[#0B192C] mt-1.5">
                      {activeBinCard.item.name}
                    </h3>
                    {activeBinCard.lastRelease && (
                      <p className="text-xs text-slate-500 mt-0.5">
                        Last moved from Central Store on{' '}
                        <span className="font-mono text-[#0B192C]">
                          {formatLagosDateTime(activeBinCard.lastRelease.createdAt)}
                        </span>{' '}
                        via <span className="font-mono font-semibold">{activeBinCard.lastRelease.reference}</span>{' '}
                        ({Math.abs(activeBinCard.lastRelease.quantityDelta)} {activeBinCard.item.unit} issued by{' '}
                        {activeBinCard.lastRelease.staffName})
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handlePrintBinCard(activeBinCard, 'docket')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      Bin Strip
                    </button>
                    <button
                      type="button"
                      onClick={() => handlePrintBinCard(activeBinCard, 'invoice')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      Print Bin Card
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        exportToExcel(
                          `gladmann_bincard_${activeBinCard.item.sku}_${today}`,
                          `Bin Card ${activeBinCard.item.sku}`,
                          [
                            { header: 'SKU', value: () => activeBinCard.item.sku },
                            { header: 'Item Name', value: () => activeBinCard.item.name },
                            { header: 'Date & Time (WAT)', value: (m) => formatLagosDateTime(m.createdAt) },
                            { header: 'Voucher / Ref', value: (m) => m.reference },
                            { header: 'Location', value: (m) => m.location || 'Department' },
                            { header: 'Movement Type', value: (m) => m.movementType },
                            { header: 'Opening Bal', value: (m) => m.previousStock },
                            { header: 'Qty In', value: (m) => (m.quantityDelta > 0 ? m.quantityDelta : 0) },
                            { header: 'Qty Out', value: (m) => (m.quantityDelta < 0 ? Math.abs(m.quantityDelta) : 0) },
                            { header: 'Closing Bal', value: (m) => m.newStock },
                            { header: 'Supplier / Notes', value: (m) => m.supplierName || m.notes || '' },
                            { header: 'Authorized By', value: (m) => m.staffName },
                          ],
                          binTrailScope === 'store'
                            ? activeBinCard.storeMovements
                            : activeBinCard.itemAllMovements
                        )
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                      Export Excel
                    </button>
                  </div>
                </div>

                {/* 5-Metric Bin Summary Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                  <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
                    <p className="text-[11px] text-slate-500">Current Store Balance</p>
                    <p className="text-base font-bold font-mono tabular-nums text-[#0B192C] mt-0.5">
                      {activeBinCard.item.storeStock ?? activeBinCard.item.currentStock} {activeBinCard.item.unit}
                    </p>
                    <p className="text-[10px] font-mono text-slate-500">
                      Reorder min: {activeBinCard.item.reorderLevel}
                    </p>
                  </div>
                  <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
                    <p className="text-[11px] text-slate-500">Total Received (GRN)</p>
                    <p className="text-base font-bold font-mono tabular-nums text-emerald-700 mt-0.5">
                      +{activeBinCard.totalReceived} {activeBinCard.item.unit}
                    </p>
                    <p className="text-[10px] font-mono text-slate-500">
                      {activeBinCard.receiptCount} receipt(s)
                    </p>
                  </div>
                  <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
                    <p className="text-[11px] text-slate-500">Moved From Store</p>
                    <p className="text-base font-bold font-mono tabular-nums text-rose-700 mt-0.5">
                      -{activeBinCard.totalMovedOut} {activeBinCard.item.unit}
                    </p>
                    <p className="text-[10px] font-mono text-slate-500">
                      {formatNgn(activeBinCard.totalMovedOutValue)} ({activeBinCard.releaseCount} rel)
                    </p>
                  </div>
                  <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
                    <p className="text-[11px] text-slate-500">Dept Floor Stock</p>
                    <p className="text-base font-bold font-mono tabular-nums text-[#0B192C] mt-0.5">
                      {activeBinCard.item.departmentStock ?? 0} {activeBinCard.item.unit}
                    </p>
                    <p className="text-[10px] font-mono text-slate-500">
                      Floor min: {activeBinCard.item.departmentReorderLevel ?? 5}
                    </p>
                  </div>
                  <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
                    <p className="text-[11px] text-slate-500">Store Bin Valuation</p>
                    <p className="text-base font-bold font-mono tabular-nums text-[#A8802B] mt-0.5">
                      {formatNgn(
                        (activeBinCard.item.storeStock ?? activeBinCard.item.currentStock) *
                          activeBinCard.item.unitCostNgn
                      )}
                    </p>
                    <p className="text-[10px] font-mono text-slate-500">
                      @{formatNgn(activeBinCard.item.unitCostNgn)}/{activeBinCard.item.unit}
                    </p>
                  </div>
                </div>

                {/* Pending Unapproved Store Releases Banner */}
                {activeBinCard.pendingInfo.totalPendingQty > 0 && (
                  <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-md space-y-1.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-amber-950">
                        Pending Store Releases ({activeBinCard.pendingInfo.totalPendingQty}{' '}
                        {activeBinCard.item.unit}) — Excluded from Store Balance
                      </span>
                      <span className="font-mono text-[11px] text-amber-800">
                        Store balance only deducts once approved &amp; released
                      </span>
                    </div>
                    <div className="divide-y divide-amber-200/70">
                      {activeBinCard.pendingInfo.entries.map((pe, idx) => (
                        <div
                          key={`${pe.reqRef}_${idx}`}
                          className="py-1 flex flex-wrap justify-between gap-2 text-[11px] font-mono text-amber-900"
                        >
                          <span>
                            <strong>{pe.reqRef}</strong> · {pe.department} · Requested by{' '}
                            {pe.requestedByName}
                          </span>
                          <span>
                            {pe.quantityRequested} {activeBinCard.item.unit} [Pending — Not Deducted]
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Bin Ledger Mode Toggle */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Bin Card Transaction Ledger
                  </h4>
                  <div className="flex items-center gap-1 bg-slate-100 p-1 rounded text-[11px]">
                    <button
                      type="button"
                      onClick={() => setBinTrailScope('store')}
                      className={`px-2.5 py-1 rounded font-semibold cursor-pointer ${
                        binTrailScope === 'store' ? 'bg-[#0B192C] text-white' : 'text-slate-600'
                      }`}
                    >
                      Central Store Bin Only ({activeBinCard.storeMovements.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setBinTrailScope('all')}
                      className={`px-2.5 py-1 rounded font-semibold cursor-pointer ${
                        binTrailScope === 'all' ? 'bg-[#0B192C] text-white' : 'text-slate-600'
                      }`}
                    >
                      Store + Dept Floor ({activeBinCard.itemAllMovements.length})
                    </button>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-left text-slate-500">
                        <th className="py-2 pr-3">Date (WAT)</th>
                        <th className="py-2 pr-3">Reference</th>
                        <th className="py-2 pr-3">Particulars &amp; Details</th>
                        <th className="py-2 pr-3 text-right">Received (+)</th>
                        <th className="py-2 pr-3 text-right">Issued (-)</th>
                        <th className="py-2 pr-3 text-right">Running Balance</th>
                        <th className="py-2 pr-3 text-right">Value</th>
                        <th className="py-2">Authorized By</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(binTrailScope === 'store'
                        ? activeBinCard.storeMovements
                        : activeBinCard.itemAllMovements
                      ).length === 0 ? (
                        <tr>
                          <td colSpan={8} className="py-8 text-center text-slate-400">
                            No bin card movements recorded for this item under the selected scope.
                          </td>
                        </tr>
                      ) : (
                        (binTrailScope === 'store'
                          ? activeBinCard.storeMovements
                          : activeBinCard.itemAllMovements
                        ).map((mv) => {
                          const unitCost = mv.unitCostNgn ?? activeBinCard.item.unitCostNgn;
                          const lineVal = Math.abs(mv.quantityDelta) * unitCost;
                          return (
                            <tr key={mv.id} className="h-11 hover:bg-slate-50">
                              <td className="py-2 pr-3 font-mono text-slate-500 whitespace-nowrap">
                                {formatLagosDateTime(mv.createdAt)}
                              </td>
                              <td className="py-2 pr-3 font-mono font-semibold text-[#0B192C] whitespace-nowrap">
                                {mv.reference}
                              </td>
                              <td className="py-2 pr-3">
                                <span className="font-medium text-[#0B192C]">
                                  {mv.movementType === 'Store Release'
                                    ? `Issued to ${mv.department} (Approved Release)`
                                    : mv.movementType === 'Restock'
                                      ? 'Central Store Goods Receipt (GRN)'
                                      : `${mv.movementType} · ${mv.location || 'Department'}`}
                                </span>
                                {(mv.supplierName || mv.notes) && (
                                  <span className="block text-[11px] text-slate-500">
                                    {mv.supplierName ? `Supplier: ${mv.supplierName}` : ''}
                                    {mv.supplierName && mv.notes ? ' · ' : ''}
                                    {mv.notes || ''}
                                  </span>
                                )}
                              </td>
                              <td className="py-2 pr-3 text-right font-mono tabular-nums font-semibold text-emerald-700">
                                {mv.quantityDelta > 0 ? `+${mv.quantityDelta}` : '—'}
                              </td>
                              <td className="py-2 pr-3 text-right font-mono tabular-nums font-semibold text-rose-700">
                                {mv.quantityDelta < 0 ? `-${Math.abs(mv.quantityDelta)}` : '—'}
                              </td>
                              <td className="py-2 pr-3 text-right font-mono tabular-nums font-bold text-[#0B192C]">
                                {mv.newStock} {activeBinCard.item.unit}
                                <span className="block text-[10px] font-normal text-slate-400">
                                  prev {mv.previousStock}
                                </span>
                              </td>
                              <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-700">
                                {formatNgn(lineVal)}
                              </td>
                              <td className="py-2 text-slate-600">{mv.staffName}</td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: IMMUTABLE INVENTORY MOVEMENT LEDGER */}
      {invSectionTab === 'ledger' && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Trackable Stock Movement Ledger ({filteredLedgerMovements.length} of {scopedMovements.length})
              </h3>
              <p className="text-xs text-slate-500">
                Track store receipts, departmental releases, POS stock deductions, and write-offs by item, 24h shift date, and issuing staff/shift.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setLedgerDateFrom(today);
                  setLedgerDateTo(today);
                }}
                className="px-3 py-1.5 border border-slate-300 rounded text-xs font-medium text-[#0B192C] hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                Today&apos;s 24h Shift
              </button>
              <button
                type="button"
                onClick={() =>
                  printDocument({
                    format: 'invoice',
                    title: 'Stock Movement Tracking Report',
                    docRef: `MOV-${today}`,
                    subtitle: 'Central Store & Departmental Floor Movements',
                    issuedAt: formatLagosDateTime(new Date().toISOString()),
                    issuedBy: user.name,
                    meta: [
                      { label: 'Date Scope', value: `${ledgerDateFrom || 'Start'} → ${ledgerDateTo || 'Latest'}` },
                      { label: 'Records Shown', value: `${filteredLedgerMovements.length}` },
                    ],
                    columns: [
                      { header: 'Shift Date' },
                      { header: 'Shift / Staff' },
                      { header: 'Item' },
                      { header: 'Dept / Location' },
                      { header: 'Type' },
                      { header: 'Delta', align: 'right' },
                      { header: 'Balance', align: 'right' },
                      { header: 'Ref' },
                    ],
                    rows: filteredLedgerMovements.map((m) => [
                      m.shiftDate || getLagosShiftDateFromIso(m.createdAt, today),
                      `${m.shiftRef || '24H'} · ${m.staffName}`,
                      m.itemName,
                      `${m.department} (${m.location || 'Department'})`,
                      m.movementType,
                      m.quantityDelta > 0 ? `+${m.quantityDelta}` : String(m.quantityDelta),
                      String(m.newStock),
                      m.reference,
                    ]),
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5" />
                Print
              </button>
              <button
                type="button"
                onClick={() =>
                  exportToExcel(
                    `gladmann_inventory_movements_${today}`,
                    'Inventory Movements',
                    [
                      { header: 'Timestamp', value: (m) => formatLagosDateTime(m.createdAt) },
                      { header: 'Shift Date', value: (m) => m.shiftDate || getLagosShiftDateFromIso(m.createdAt, today) },
                      { header: 'Issued Shift', value: (m) => m.shiftRef || `24H-${m.shiftDate || getLagosShiftDateFromIso(m.createdAt, today)}` },
                      { header: 'Staff', value: (m) => m.staffName },
                      { header: 'Issued To', value: (m) => m.issuedTo || m.department },
                      { header: 'Location', value: (m) => m.location || 'Department' },
                      { header: 'Department', value: (m) => m.department },
                      { header: 'Item', value: (m) => m.itemName },
                      { header: 'Movement Type', value: (m) => m.movementType },
                      { header: 'Delta', value: (m) => m.quantityDelta },
                      { header: 'New Balance', value: (m) => m.newStock },
                      { header: 'Reference', value: (m) => m.reference },
                    ],
                    filteredLedgerMovements
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                Export Excel
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2 pt-2 border-t border-slate-100 text-xs">
            <select
              value={ledgerItemFilter}
              onChange={(e) => setLedgerItemFilter(e.target.value)}
              aria-label="Filter movements by item"
              className="h-9 px-2.5 border border-slate-300 rounded bg-white"
            >
              <option value="ALL">All Items ({scopedItems.length})</option>
              {scopedItems.map((it) => (
                <option key={it.id} value={it.id}>
                  {it.sku} · {it.name}
                </option>
              ))}
            </select>

            <input
              type="date"
              value={ledgerDateFrom}
              onChange={(e) => setLedgerDateFrom(e.target.value)}
              aria-label="Filter shift date from"
              className="h-9 px-2.5 border border-slate-300 rounded bg-white font-mono"
            />

            <input
              type="date"
              value={ledgerDateTo}
              onChange={(e) => setLedgerDateTo(e.target.value)}
              aria-label="Filter shift date to"
              className="h-9 px-2.5 border border-slate-300 rounded bg-white font-mono"
            />

            <select
              value={ledgerStaffShiftFilter}
              onChange={(e) => setLedgerStaffShiftFilter(e.target.value)}
              aria-label="Filter by issued shift or staff"
              className="h-9 px-2.5 border border-slate-300 rounded bg-white"
            >
              <option value="ALL">All Shifts &amp; Staff</option>
              {ledgerStaffShiftOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <select
              value={ledgerTypeFilter}
              onChange={(e) => setLedgerTypeFilter(e.target.value)}
              aria-label="Filter by movement type"
              className="h-9 px-2.5 border border-slate-300 rounded bg-white"
            >
              <option value="ALL">All Movement Types</option>
              <option value="Restock">Restock (GRN)</option>
              <option value="Store Release">Store Release</option>
              <option value="Requisition">Dept Requisition</option>
              <option value="Deduction">POS / Sale Deduction</option>
              <option value="Adjustment">Adjustment</option>
              <option value="Write-Off">Damaged / Write-Off</option>
            </select>

            <div className="flex items-center gap-2">
              {!singleLockedDept && (
                <select
                  value={ledgerDeptFilter}
                  onChange={(e) => setLedgerDeptFilter(e.target.value)}
                  aria-label="Filter by department"
                  className="flex-1 h-9 px-2.5 border border-slate-300 rounded bg-white"
                >
                  <option value="ALL">All Depts</option>
                  {allowedInvDepts.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                onClick={() => {
                  setLedgerItemFilter('ALL');
                  setLedgerDateFrom('');
                  setLedgerDateTo('');
                  setLedgerStaffShiftFilter('ALL');
                  setLedgerTypeFilter('ALL');
                  setLedgerDeptFilter(singleLockedDept || 'ALL');
                }}
                className="h-9 px-2.5 border border-slate-300 rounded text-xs text-slate-600 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                Reset
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-6 text-xs text-slate-600 py-2 border-y border-slate-100">
            <span>
              Filtered Entries: <strong className="font-mono text-[#0B192C]">{filteredLedgerMovements.length}</strong>
            </span>
            <span>
              Units Added (+):{' '}
              <strong className="font-mono text-emerald-700">
                +{filteredLedgerMovements.filter((m) => m.quantityDelta > 0).reduce((s, m) => s + m.quantityDelta, 0)}
              </strong>
            </span>
            <span>
              Units Issued / Deducted (-):{' '}
              <strong className="font-mono text-rose-700">
                -{filteredLedgerMovements.filter((m) => m.quantityDelta < 0).reduce((s, m) => s + Math.abs(m.quantityDelta), 0)}
              </strong>
            </span>
          </div>

          <div className="overflow-x-auto max-h-[28rem] overflow-y-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-left text-slate-500">
                  <th className="py-2 pr-2 w-7" aria-label="Expand movement" />
                  <th className="py-2 pr-3">Timestamp</th>
                  <th className="py-2 pr-3">Shift Date</th>
                  <th className="py-2 pr-3">Location / Dept</th>
                  <th className="py-2 pr-3">Item</th>
                  <th className="py-2 pr-3">Type</th>
                  <th className="py-2 pr-3 text-right">Delta</th>
                  <th className="py-2 pr-3 text-right">Balance</th>
                  <th className="py-2 pr-3">Ref</th>
                  <th className="py-2">Issued Shift / Staff</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredLedgerMovements.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="py-8 text-center text-slate-400">
                      No stock movements match the selected item, date, or shift/staff filters.
                    </td>
                  </tr>
                ) : (
                  filteredLedgerMovements.map((mv) => {
                    const isExpanded = expandedMoveId === mv.id;
                    const mvShiftDate = mv.shiftDate || getLagosShiftDateFromIso(mv.createdAt, today);
                    const mvShiftRef = mv.shiftRef || `24H-${mvShiftDate}`;
                    return (
                      <React.Fragment key={mv.id}>
                        <tr className="h-9 hover:bg-slate-50/70">
                          <td className="py-1.5 pr-2">
                            <button
                              type="button"
                              onClick={() => setExpandedMoveId(isExpanded ? null : mv.id)}
                              className="p-0.5 text-slate-500 hover:text-[#0B192C] cursor-pointer"
                              aria-label={isExpanded ? 'Collapse movement details' : 'Expand movement details'}
                            >
                              {isExpanded ? (
                                <ChevronDown className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </td>
                          <td className="py-1.5 pr-3 font-mono text-slate-500 whitespace-nowrap">{formatLagosDateTime(mv.createdAt)}</td>
                          <td className="py-1.5 pr-3 font-mono text-[#0B192C] whitespace-nowrap">{mvShiftDate}</td>
                          <td className="py-1.5 pr-3 font-medium text-[#0B192C]">
                            {mv.location || 'Department'} · {mv.department}
                          </td>
                          <td className="py-1.5 pr-3 font-medium text-[#0B192C]">{mv.itemName}</td>
                          <td className="py-1.5 pr-3 whitespace-nowrap">{mv.movementType}</td>
                          <td className={`py-1.5 pr-3 text-right font-mono tabular-nums font-semibold ${mv.quantityDelta < 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
                            {mv.quantityDelta > 0 ? `+${mv.quantityDelta}` : mv.quantityDelta}
                          </td>
                          <td className="py-1.5 pr-3 text-right font-mono tabular-nums">{mv.newStock}</td>
                          <td className="py-1.5 pr-3 font-mono">{mv.reference}</td>
                          <td className="py-1.5 text-slate-600">
                            <span className="font-medium text-[#0B192C]">{mv.staffName}</span>{' '}
                            <span className="font-mono text-[11px] text-slate-500">· {mvShiftRef}</span>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="bg-slate-50/80">
                            <td colSpan={10} className="px-4 py-2.5 text-[11px] text-slate-600">
                              <div className="flex flex-wrap gap-x-6 gap-y-1">
                                <span>
                                  Issued Shift: <strong className="font-mono text-[#0B192C]">{mvShiftRef} ({mvShiftDate})</strong>
                                </span>
                                {mv.issuedTo && (
                                  <span>
                                    Destination / Point: <strong className="text-[#0B192C]">{mv.issuedTo}</strong>
                                  </span>
                                )}
                                <span>
                                  Stock Transition:{' '}
                                  <strong className="font-mono text-[#0B192C]">
                                    {mv.previousStock} → {mv.newStock}
                                  </strong>
                                </span>
                                {typeof mv.unitCostNgn === 'number' && mv.unitCostNgn > 0 && (
                                  <span>
                                    Unit Cost:{' '}
                                    <strong className="font-mono text-[#0B192C]">
                                      {formatNgn(mv.unitCostNgn)}
                                    </strong>
                                  </span>
                                )}
                                {mv.supplierName && (
                                  <span>
                                    Supplier: <strong className="text-[#0B192C]">{mv.supplierName}</strong>
                                  </span>
                                )}
                                {mv.notes && <span>Notes: {mv.notes}</span>}
                              </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                }))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: MARKET LIST GRN RECEIVING & AUDITOR APPROVAL */}
      {invSectionTab === 'market_grn' && (
        <MarketListGrnPanel
          mode="inventory"
          state={state}
          user={user}
          onRefresh={onRefresh}
        />
      )}

      {/* TAB 5: DAMAGED, EXPIRED & UNUSABLE STOCK */}
      {invSectionTab === 'damaged' && (
        <DamagedStockView state={state} user={user} onRefresh={onRefresh} />
      )}
    </div>
  );
};

// -----------------------------------------------------------------------------
// RFID ACCESS CONTROL
// -----------------------------------------------------------------------------
export const RfidView: React.FC<SharedModuleProps> = ({ state, user, onRefresh }) => {
  const isIctOnly = user.role === 'ICT';
  const today = getLagosToday();
  const [scanCardUid, setScanCardUid] = useState(state.rfidCards[0]?.cardUid || '');
  const [scanRoom, setScanRoom] = useState(state.rooms[0]?.roomNumber || '201');
  const [bindRoomId, setBindRoomId] = useState(state.rooms[0]?.id || '');
  const [bindCardId, setBindCardId] = useState('');
  const [bindCardUid, setBindCardUid] = useState('');
  const [bindLabel, setBindLabel] = useState('');
  const [issueRoomId, setIssueRoomId] = useState('');
  const [expandedCardId, setExpandedCardId] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<{ result: string; reason: string } | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const occupiedRooms = state.rooms.filter((r) => r.status === 'Occupied');
  const unassignedPool = state.rfidCards.filter((c) => c.status === 'Unassigned');
  const boundRoomIds = useMemo(
    () =>
      new Set(
        state.rfidCards
          .filter((c) => c.boundRoomId && (c.status === 'Standby' || c.status === 'Active'))
          .map((c) => c.boundRoomId as string)
      ),
    [state.rfidCards]
  );
  const unboundRooms = state.rooms.filter((r) => !boundRoomIds.has(r.id));

  if (!isIctOnly) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-center space-y-2">
        <KeyRound className="w-8 h-8 text-[#A8802B] mx-auto" />
        <h3 className="text-base font-semibold text-[#0B192C]">ICT-Only Access</h3>
        <p className="text-xs text-slate-600 max-w-md mx-auto">
          RFID keycard encoding, room binding, assignment, revocation, and door reader verification are restricted exclusively to the ICT department.
        </p>
      </div>
    );
  }

  const handleBind = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bindRoomId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.bindRfidCard({
        roomId: bindRoomId,
        ...(bindCardId ? { cardId: bindCardId } : { cardUid: bindCardUid.trim() }),
        ...(bindLabel.trim() ? { label: bindLabel.trim() } : {}),
      });
      setBindCardId('');
      setBindCardUid('');
      setBindLabel('');
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Bound ${res.card.cardUid} to Room ${res.card.boundRoomNumber} in Standby. It will auto-activate upon verified check-in.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to bind keycard to room.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleScan = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.scanRfidCard(scanCardUid, scanRoom);
      setScanResult(res.log);
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Door scan verification failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (cardId: string, markLost: boolean) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.revokeRfidCard(cardId, markLost);
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: markLost
          ? 'Keycard flagged Lost and permanently blocked from reuse.'
          : 'Keycard revoked and deactivated.',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to revoke keycard.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = async (cardId: string, unbind: boolean) => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.restoreRfidCard(cardId, {
        unbind,
        reason: unbind
          ? 'Recovered and returned to Unassigned stock by ICT'
          : 'Recovered, sanitized, and restored to Standby by ICT',
      });
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `${res.card.cardUid} cleared by ICT → ${res.card.status}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to clear keycard.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!issueRoomId) return;
    setBusy(true);
    setFeedback(null);
    try {
      await api.issueRfidCard({ roomId: issueRoomId });
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: 'Bound room keycard activated & synced for the occupied guest stay.',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to activate bound room keycard.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          className={`px-4 py-3 rounded border text-xs flex items-center justify-between gap-3 ${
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

      {unboundRooms.length > 0 && (
        <div className="px-4 py-3 rounded border border-amber-200 bg-amber-50/70 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
          <span>
            <strong>Option A Readiness:</strong>{' '}
            <span className="font-mono font-bold">{unboundRooms.length}</span> room(s) still need a pre-encoded{' '}
            <strong>Standby</strong> keycard bound before auto-activation can run at check-in:{' '}
            <span className="font-mono">
              {unboundRooms.slice(0, 8).map((r) => r.roomNumber).join(', ')}
              {unboundRooms.length > 8 ? ` +${unboundRooms.length - 8} more` : ''}
            </span>
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-5">
          {/* Option A: Pre-Encode & Permanently Bind Card to Room */}
          <form onSubmit={handleBind} className="space-y-3 text-xs pb-4 border-b border-slate-200">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-[#C59B43]" />
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Pre-Encode &amp; Bind Card to Room
              </h3>
            </div>
            <p className="text-slate-500">
              Permanently bind a physical keycard to a room in <strong>Standby</strong> mode. Reception cannot pull from pools or reuse revoked cards.
            </p>
            <div>
              <label className="block text-slate-600 mb-1">Target Room</label>
              <select
                required
                value={bindRoomId}
                onChange={(e) => setBindRoomId(e.target.value)}
                className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white"
              >
                {state.rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    Room {r.roomNumber} ({r.roomType}) {boundRoomIds.has(r.id) ? '— Bound' : '— Needs Card'}
                  </option>
                ))}
              </select>
            </div>
            {unassignedPool.length > 0 && (
              <div>
                <label className="block text-slate-600 mb-1">Use Unassigned Stock Card (Optional)</label>
                <select
                  value={bindCardId}
                  onChange={(e) => setBindCardId(e.target.value)}
                  className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white font-mono"
                >
                  <option value="">Register new physical Card UID below...</option>
                  {unassignedPool.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.cardUid} · {c.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {!bindCardId && (
              <div>
                <label className="block text-slate-600 mb-1">Physical Card UID</label>
                <input
                  type="text"
                  required
                  value={bindCardUid}
                  onChange={(e) => setBindCardUid(e.target.value)}
                  placeholder="Tap reader or type UID (e.g. GLM-RF-9102A)"
                  className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono bg-white"
                />
              </div>
            )}
            <div>
              <label className="block text-slate-600 mb-1">Label (Optional)</label>
              <input
                type="text"
                value={bindLabel}
                onChange={(e) => setBindLabel(e.target.value)}
                placeholder="e.g. Room 204 Primary Keycard"
                className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full h-9 bg-[#0B192C] text-white font-semibold rounded hover:bg-[#132844] cursor-pointer"
            >
              Bind Card in Standby Mode
            </button>
          </form>

          {/* Door Lock Verification */}
          <div>
            <div className="flex items-center gap-2 mb-2">
              <KeyRound className="w-4 h-4 text-[#C59B43]" />
              <h3 className="text-sm font-semibold text-[#0B192C]">RFID Door Lock Verification</h3>
            </div>
            <p className="text-xs text-slate-500 mb-3">
              Enforces card status, bound room match, active reservation match, and 2:00 PM expiry cutoff.
            </p>
            <form onSubmit={handleScan} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-600 mb-1">Keycard UID</label>
                <select
                  value={scanCardUid}
                  onChange={(e) => setScanCardUid(e.target.value)}
                  className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white font-mono"
                >
                  {state.rfidCards.map((c) => (
                    <option key={c.id} value={c.cardUid}>
                      {c.cardUid} ({c.status}
                      {c.boundRoomNumber ? ` · Bound Rm ${c.boundRoomNumber}` : c.roomNumber ? ` · Rm ${c.roomNumber}` : ''})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Target Door / Room</label>
                <select
                  value={scanRoom}
                  onChange={(e) => setScanRoom(e.target.value)}
                  className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white font-mono"
                >
                  {state.rooms.map((r) => (
                    <option key={r.id} value={r.roomNumber}>
                      Door {r.roomNumber} ({r.status})
                    </option>
                  ))}
                </select>
              </div>
              <button type="submit" disabled={busy} className="w-full h-9 border border-[#0B192C] text-[#0B192C] font-semibold rounded hover:bg-slate-50 cursor-pointer">
                Simulate Door Tap
              </button>
            </form>

            {scanResult && (
              <div
                className={`mt-4 p-3 rounded border text-xs flex items-center gap-2 ${
                  scanResult.result === 'Granted'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-rose-50 border-rose-200 text-rose-900'
                }`}
              >
                {scanResult.result === 'Granted' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <XCircle className="w-4 h-4 shrink-0" />
                )}
                <span>
                  <strong>{scanResult.result}:</strong> {scanResult.reason}
                </span>
              </div>
            )}
          </div>

          <form onSubmit={handleIssue} className="pt-4 border-t border-slate-200 space-y-3 text-xs">
            <h4 className="font-semibold text-[#0B192C]">Activate Bound Card for Occupied Room</h4>
            <select
              required
              value={issueRoomId}
              onChange={(e) => setIssueRoomId(e.target.value)}
              className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white"
            >
              <option value="">Select Occupied Room...</option>
              {occupiedRooms.map((r) => (
                <option key={r.id} value={r.id}>
                  Room {r.roomNumber}
                </option>
              ))}
            </select>
            <button type="submit" disabled={busy} className="w-full h-9 bg-[#C59B43] text-[#0B192C] font-semibold rounded cursor-pointer">
              Activate Room’s Pre-Bound Keycard
            </button>
          </form>
        </div>

        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h3 className="text-sm font-semibold text-[#0B192C]">RFID Keycard Registry (Option A — Bound Cards)</h3>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  printDocument({
                    format: 'invoice',
                    title: 'RFID Keycard Assignment Registry',
                    docRef: `RFID-${today}`,
                    issuedBy: user.name,
                    meta: [{ label: 'Total Keycards', value: String(state.rfidCards.length) }],
                    columns: [
                      { header: 'Card UID' },
                      { header: 'Bound Room' },
                      { header: 'Active Guest' },
                      { header: 'Status' },
                      { header: 'Lock Sync' },
                    ],
                    rows: state.rfidCards.map((c) => [
                      c.cardUid,
                      c.boundRoomNumber ? `Rm ${c.boundRoomNumber}` : 'Unbound',
                      c.guestName || '—',
                      c.status,
                      c.lockSyncStatus || '—',
                    ]),
                  })
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <Printer className="w-3 h-3" />
                Print
              </button>
              <button
                type="button"
                onClick={() =>
                  exportToExcel(
                    `gladmann_rfid_registry_${today}`,
                    'RFID Registry',
                    [
                      { header: 'Card UID', value: (c) => c.cardUid },
                      { header: 'Label', value: (c) => c.label },
                      { header: 'Bound Room', value: (c) => c.boundRoomNumber || 'Unbound' },
                      { header: 'Guest', value: (c) => c.guestName || '—' },
                      { header: 'Status', value: (c) => c.status },
                      { header: 'Lock Sync', value: (c) => c.lockSyncStatus || '—' },
                      { header: 'Bound By (ICT)', value: (c) => c.boundByName || '—' },
                      { header: 'Activated By', value: (c) => c.issuedByName || '—' },
                    ],
                    state.rfidCards
                  )
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <FileSpreadsheet className="w-3 h-3 text-emerald-700" />
                Excel
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-left text-slate-500">
                  <th className="py-2 pr-2 w-7" aria-label="Expand keycard" />
                  <th className="py-2 pr-3">Card UID</th>
                  <th className="py-2 pr-3">Bound Room</th>
                  <th className="py-2 pr-3">Active Guest</th>
                  <th className="py-2 pr-3">2PM Expiry</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {state.rfidCards.map((c) => {
                  const isExpanded = expandedCardId === c.id;
                  const statusColor =
                    c.status === 'Active'
                      ? 'text-emerald-700'
                      : c.status === 'Standby'
                        ? 'text-sky-700'
                        : c.status === 'Expired'
                          ? 'text-amber-700'
                          : c.status === 'Revoked' || c.status === 'Lost'
                            ? 'text-rose-700'
                            : 'text-slate-500';
                  return (
                    <React.Fragment key={c.id}>
                      <tr className="h-10">
                        <td className="py-2 pr-2">
                          <button
                            type="button"
                            onClick={() => setExpandedCardId(isExpanded ? null : c.id)}
                            className="p-0.5 text-slate-500 hover:text-[#0B192C] cursor-pointer"
                            aria-label={isExpanded ? 'Collapse card details' : 'Expand card details'}
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </td>
                        <td className="py-2 pr-3 font-mono font-semibold text-[#0B192C] whitespace-nowrap">{c.cardUid}</td>
                        <td className="py-2 pr-3 font-mono whitespace-nowrap">
                          {c.boundRoomNumber ? `Rm ${c.boundRoomNumber}` : 'Unbound'}
                        </td>
                        <td className="py-2 pr-3">{c.guestName || (c.status === 'Standby' ? 'Ready (Standby)' : '—')}</td>
                        <td className="py-2 pr-3 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                          {c.expiresAt ? formatLagosDateTime(c.expiresAt) : '—'}
                          {c.autoExpired && (
                            <span className="block text-[10px] text-amber-700 font-sans font-medium">
                              Auto-Expired at 2PM
                            </span>
                          )}
                        </td>
                        <td className={`py-2 pr-3 font-semibold whitespace-nowrap ${statusColor}`}>
                          {c.status}
                          {c.lockSyncStatus && (
                            <span className="block text-[10px] font-mono font-normal text-slate-500">
                              {c.lockSyncStatus}
                            </span>
                          )}
                        </td>
                        <td className="py-2 text-right space-x-1.5 whitespace-nowrap">
                          {c.status === 'Active' && (
                            <>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleRevoke(c.id, false)}
                                className="px-2 py-1 border border-slate-300 rounded text-[11px] cursor-pointer"
                              >
                                Revoke
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleRevoke(c.id, true)}
                                className="px-2 py-1 border border-rose-200 text-rose-700 rounded text-[11px] cursor-pointer"
                              >
                                Mark Lost
                              </button>
                            </>
                          )}
                          {(c.status === 'Revoked' || c.status === 'Expired' || c.status === 'Lost') && (
                            <>
                              {c.boundRoomId && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleRestore(c.id, false)}
                                  className="px-2 py-1 border border-sky-300 text-sky-800 rounded text-[11px] cursor-pointer"
                                >
                                  Clear → Standby
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleRestore(c.id, true)}
                                className="px-2 py-1 border border-slate-300 text-slate-700 rounded text-[11px] cursor-pointer"
                              >
                                Unbind
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="bg-slate-50/80">
                          <td colSpan={7} className="px-4 py-2.5 text-[11px] text-slate-600">
                            <div className="flex flex-wrap gap-x-6 gap-y-1">
                              <span>
                                Key Label: <strong className="text-[#0B192C]">{c.label}</strong>
                              </span>
                              <span>
                                Bound By (ICT): <strong>{c.boundByName || '—'}</strong>
                              </span>
                              <span>
                                Last Activated By: <strong>{c.issuedByName || '—'}</strong>
                              </span>
                              <span>
                                Lock Sync: <strong className="font-mono">{c.lockSyncStatus || '—'}</strong>
                              </span>
                              <span>
                                Issued At: <strong className="font-mono">{formatLagosDateTime(c.issuedAt)}</strong>
                              </span>
                              {c.revokedAt && (
                                <span className="text-rose-700">
                                  Deactivated At: <strong className="font-mono">{formatLagosDateTime(c.revokedAt)}</strong>
                                </span>
                              )}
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
      </div>

      <RfidAuditLogPanel state={state} user={user} onRefresh={onRefresh} />
    </div>
  );
};

// -----------------------------------------------------------------------------
// FINANCE, APPROVALS, SHIFT REPORTS & AUDIT LOG
// -----------------------------------------------------------------------------
export const FinanceView: React.FC<SharedModuleProps> = ({ state, user, onRefresh }) => {
  const today = getLagosToday();
  const isSupervisor = user.role === 'Supervisor';
  const supScope = useMemo(
    () => (isSupervisor ? getSupervisorScope(user.supervisorUnit) : null),
    [isSupervisor, user.supervisorUnit]
  );
  const isDeptScopedSup = Boolean(supScope && !supScope.canViewAllFinance);

  const scopedApprovals = useMemo(() => {
    if (!isDeptScopedSup || !supScope) return state.approvals;
    return state.approvals.filter((a) => supScope.departments.includes(a.department));
  }, [state.approvals, isDeptScopedSup, supScope]);

  const scopedExpenses = useMemo(() => {
    if (!isDeptScopedSup || !supScope) return state.expenses;
    return state.expenses.filter((e) => supScope.departments.includes(e.department));
  }, [state.expenses, isDeptScopedSup, supScope]);

  const scopedLedger = useMemo(() => {
    if (!isDeptScopedSup || !supScope) return state.ledgerTransactions;
    return state.ledgerTransactions.filter((t) => supScope.departments.includes(t.department));
  }, [state.ledgerTransactions, isDeptScopedSup, supScope]);

  const shiftPanelScope: 'pos' | 'front_desk' | 'all' =
    supScope?.unit === 'Front Desk & Rooms'
      ? 'front_desk'
      : supScope?.unit === 'Restaurant & Bar POS'
        ? 'pos'
        : 'all';

  const expenseDeptOptions = useMemo<string[]>(() => {
    if (isDeptScopedSup && supScope) {
      return supScope.departments;
    }
    return ['Housekeeping', 'Restaurant', 'Bar', 'Laundry', 'Front Desk', 'Maintenance', 'Finance'];
  }, [isDeptScopedSup, supScope]);

  const accountantPendingMprs = useMemo(
    () =>
      (state.maintenancePurchaseRequests || []).filter(
        (m) =>
          m.status !== 'Rejected' &&
          m.status !== 'Approved' &&
          m.currentStage === 'Accountant'
      ),
    [state.maintenancePurchaseRequests]
  );

  const canActAsAccountant =
    user.role === 'Super Administrator' ||
    user.role === 'Administrator' ||
    (user.role === 'Supervisor' && user.supervisorUnit === 'Finance & Accounts');

  const [expForm, setExpForm] = useState({
    department: expenseDeptOptions[0] || 'Housekeeping',
    category: 'Utilities & Diesel',
    description: '',
    amountNgn: 0,
    paymentMethod: 'Bank Transfer',
  });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [mprComments, setMprComments] = useState<Record<string, string>>({});
  const [expandedApprovalId, setExpandedApprovalId] = useState<string | null>(null);
  const [expandedLedgerId, setExpandedLedgerId] = useState<string | null>(null);

  const handleReviewAccountantMpr = async (
    mpr: MaintenancePurchaseRequest,
    decision: 'Approve' | 'Reject'
  ) => {
    const comment = (mprComments[mpr.id] || '').trim();
    if (decision === 'Reject' && !comment) {
      setMsg('Please provide a comment when rejecting a Maintenance Purchase Request.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.reviewMaintenancePurchaseRequest(mpr.id, {
        decision,
        comment:
          comment ||
          (decision === 'Approve'
            ? 'Final Accountant approval & expense ledger posting completed.'
            : ''),
      });
      setMprComments((prev) => ({ ...prev, [mpr.id]: '' }));
      await onRefresh();
      setMsg(
        decision === 'Approve'
          ? `${mpr.mprRef} approved and posted to Expense Ledger${res.request?.expensePostedRef ? ` (${res.request.expensePostedRef})` : ''}.`
          : `${mpr.mprRef} rejected.`
      );
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Unable to review Maintenance Purchase Request.');
    } finally {
      setBusy(false);
    }
  };

  const handleResolveApproval = async (id: string, decision: 'Approved' | 'Rejected') => {
    setBusy(true);
    try {
      await api.resolveApproval(id, decision);
      await onRefresh();
      setMsg(`Request ${decision}.`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Unable to resolve approval.');
    } finally {
      setBusy(false);
    }
  };

  const handleExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.recordExpense(expForm);
      await onRefresh();
      setExpForm({ ...expForm, description: '', amountNgn: 0 });
      setMsg('Expense logged to immutable ledger.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to log expense.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {isDeptScopedSup && supScope && (
        <div className="bg-[#0B192C]/5 border border-[#0B192C]/15 rounded-lg px-4 py-3 text-xs text-[#0B192C]">
          <strong>Department-Scoped View:</strong> Displaying shift reports, approvals, and ledger transactions exclusively for{' '}
          <strong>{supScope.unit}</strong> ({supScope.departments.join(', ')}).
        </div>
      )}

      {msg && <div className="p-3 bg-slate-100 border border-slate-200 rounded text-xs">{msg}</div>}

      {!isDeptScopedSup && accountantPendingMprs.length > 0 && (
        <div className="bg-white border border-amber-200 rounded-lg p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Wrench className="w-4 h-4 text-[#C59B43]" />
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Maintenance Purchase Disbursement Queue — Accountant Stage 3 ({accountantPendingMprs.length})
                </h3>
                <p className="text-xs text-slate-500">
                  Cleared by Internal Audit &amp; General Manager. Final Accountant approval posts the expenditure to the immutable Maintenance expense &amp; general ledger.
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            {accountantPendingMprs.map((mpr) => (
              <div
                key={mpr.id}
                className="border border-slate-200 rounded-md p-3.5 bg-[#F8F9FA] text-xs space-y-2"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="font-semibold text-[#0B192C]">
                      <span className="font-mono text-slate-500 mr-2">{mpr.mprRef}</span>
                      {mpr.itemName} ({mpr.quantity} {mpr.unit})
                    </p>
                    <p className="text-slate-600 mt-0.5">
                      Category: {mpr.category} · Urgency: <strong>{mpr.urgency}</strong> · Requested by{' '}
                      {mpr.requestedByName}
                      {mpr.vendorName ? ` · Vendor: ${mpr.vendorName}` : ''}
                    </p>
                    <p className="text-slate-500 mt-0.5">Reason: {mpr.reason}</p>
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

                {canActAsAccountant ? (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <input
                      type="text"
                      value={mprComments[mpr.id] || ''}
                      onChange={(e) =>
                        setMprComments((prev) => ({ ...prev, [mpr.id]: e.target.value }))
                      }
                      placeholder="Accountant voucher / payment comment (mandatory on rejection)..."
                      className="flex-1 min-w-[220px] h-9 px-2.5 border border-slate-300 rounded bg-white"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleReviewAccountantMpr(mpr, 'Approve')}
                      className="h-9 px-3.5 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold rounded cursor-pointer whitespace-nowrap"
                    >
                      Approve &amp; Post Expense
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleReviewAccountantMpr(mpr, 'Reject')}
                      className="h-9 px-3.5 border border-rose-300 text-rose-700 hover:bg-rose-50 font-semibold rounded cursor-pointer whitespace-nowrap"
                    >
                      Reject
                    </button>
                  </div>
                ) : (
                  <p className="text-[11px] text-amber-800">
                    Awaiting Accountant (Administrator or Finance &amp; Accounts Supervisor) authorization.
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Pending Approvals */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-[#0B192C] mb-3">
            {isDeptScopedSup && supScope ? `${supScope.unit} Approvals Queue` : 'Management Approvals Queue'} ({scopedApprovals.length})
          </h3>
          <div className="divide-y divide-slate-200">
            {scopedApprovals.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-400">
                No approval requests in your department scope.
              </p>
            ) : (
              scopedApprovals.map((apr) => {
                const isExpanded = expandedApprovalId === apr.id;
                return (
                  <div key={apr.id} className="py-3 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-start gap-2">
                        <button
                          type="button"
                          onClick={() => setExpandedApprovalId(isExpanded ? null : apr.id)}
                          className="p-0.5 text-slate-500 hover:text-[#0B192C] cursor-pointer mt-0.5"
                          aria-label={isExpanded ? 'Collapse approval details' : 'Expand approval details'}
                        >
                          {isExpanded ? (
                            <ChevronDown className="w-4 h-4" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                        </button>
                        <div>
                          <p className="font-semibold text-[#0B192C]">
                            <span className="font-mono text-slate-500 mr-2">{apr.reqRef}</span>
                            {apr.title}
                          </p>
                          <p className="text-slate-600 mt-0.5">{apr.description}</p>
                          <p className="text-[11px] text-slate-400 mt-0.5">
                            Requested by {apr.requestedByName} · Amount: {formatNgn(apr.amountNgn)} · Status: {apr.status}
                          </p>
                        </div>
                      </div>
                      {apr.status === 'Pending' &&
                        (user.role === 'Super Administrator' || user.role === 'Administrator') && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleResolveApproval(apr.id, 'Approved')}
                            className="px-3 py-1.5 bg-emerald-700 text-white font-semibold rounded cursor-pointer"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleResolveApproval(apr.id, 'Rejected')}
                            className="px-3 py-1.5 border border-rose-200 text-rose-700 font-semibold rounded cursor-pointer"
                          >
                            Reject
                          </button>
                        </div>
                      )}
                    </div>
                    {isExpanded && (
                      <div className="ml-6 p-2.5 bg-slate-50 border border-slate-200 rounded text-[11px] text-slate-600 flex flex-wrap gap-x-6 gap-y-1">
                        <span>
                          Type: <strong className="text-[#0B192C]">{apr.requestType}</strong>
                        </span>
                        <span>
                          Department: <strong className="text-[#0B192C]">{apr.department}</strong>
                        </span>
                        <span>
                          Logged: <strong className="font-mono">{formatLagosDateTime(apr.createdAt)}</strong>
                        </span>
                        {apr.reviewedByName && (
                          <span>
                            Reviewed By: <strong className="text-[#0B192C]">{apr.reviewedByName}</strong> (
                            {formatLagosDateTime(apr.resolvedAt)})
                          </span>
                        )}
                        {apr.reviewNotes && <span>Notes: {apr.reviewNotes}</span>}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Record Operational Expense */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h3 className="text-sm font-semibold text-[#0B192C]">
              {isDeptScopedSup ? 'Department Expenses' : 'Record Operational Expense'}
            </h3>
            <button
              type="button"
              onClick={() =>
                exportToExcel(
                  `gladmann_expenses_${today}`,
                  'Expenses',
                  [
                    { header: 'Expense Ref', value: (e) => e.expenseRef },
                    { header: 'Date (WAT)', value: (e) => e.dateLagos },
                    { header: 'Department', value: (e) => e.department },
                    { header: 'Category', value: (e) => e.category },
                    { header: 'Description', value: (e) => e.description },
                    { header: 'Amount (NGN)', value: (e) => e.amountNgn },
                    { header: 'Method', value: (e) => e.paymentMethod },
                    { header: 'Recorded By', value: (e) => e.recordedByName },
                  ],
                  scopedExpenses
                )
              }
              className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded text-[11px] font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
            >
              <FileSpreadsheet className="w-3 h-3 text-emerald-700" />
              Export Expenses ({scopedExpenses.length})
            </button>
          </div>
          <form onSubmit={handleExpense} className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <select
                value={expForm.department}
                onChange={(e) => setExpForm({ ...expForm, department: e.target.value })}
                className="h-9 px-2 border border-slate-300 rounded bg-white"
              >
                {expenseDeptOptions.map((dept) => (
                  <option key={dept} value={dept}>
                    {dept}
                  </option>
                ))}
              </select>
              <select
                value={expForm.paymentMethod}
                onChange={(e) => setExpForm({ ...expForm, paymentMethod: e.target.value })}
                className="h-9 px-2 border border-slate-300 rounded bg-white"
              >
                <option value="Bank Transfer">Bank Transfer</option>
                <option value="Cash">Cash</option>
                <option value="POS">POS Card</option>
                <option value="Corporate Account">Corporate / Company Account</option>
                <option value="Complimentary">Complimentary</option>
              </select>
            </div>
            <input
              type="text"
              required
              placeholder="Expense category (e.g. Utilities & Diesel)"
              value={expForm.category}
              onChange={(e) => setExpForm({ ...expForm, category: e.target.value })}
              className="w-full h-9 px-3 border border-slate-300 rounded"
            />
            <input
              type="text"
              required
              placeholder="Description"
              value={expForm.description}
              onChange={(e) => setExpForm({ ...expForm, description: e.target.value })}
              className="w-full h-9 px-3 border border-slate-300 rounded"
            />
            <input
              type="number"
              min={1}
              required
              placeholder="Amount (₦)"
              value={expForm.amountNgn || ''}
              onChange={(e) => setExpForm({ ...expForm, amountNgn: Number(e.target.value) })}
              className="w-full h-9 px-3 border border-slate-300 rounded font-mono"
            />
            <button
              type="submit"
              disabled={busy || (user.role !== 'Super Administrator' && user.role !== 'Administrator')}
              className="w-full h-9 bg-[#0B192C] disabled:bg-slate-200 disabled:text-slate-500 text-white font-semibold rounded cursor-pointer"
            >
              Post Expense to Ledger
            </button>
          </form>
        </div>
      </div>

      {/* Departmental Shift Summary Matrix (Scoped by role / supervisor unit) */}
      <DepartmentShiftSummaryMatrix state={state} user={user} compact />

      {/* Unified Shift Reconciliation Panel (Filterable by Date, Staff, Department) */}
      <ShiftRecordsPanel state={state} user={user} scope={shiftPanelScope} onRefresh={onRefresh} />

      {/* Immutable Ledger & Activity Audit */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h3 className="text-sm font-semibold text-[#0B192C]">
            {isDeptScopedSup && supScope
              ? `${supScope.unit} Financial Ledger (${scopedLedger.length})`
              : `Immutable Financial & Activity Ledger (${scopedLedger.length})`}
          </h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                printDocument({
                  format: 'invoice',
                  title: 'Financial Ledger Audit Statement',
                  docRef: `LDG-${today}`,
                  issuedBy: user.name,
                  meta: [{ label: 'Total Entries', value: String(scopedLedger.length) }],
                  columns: [
                    { header: 'Ref' },
                    { header: 'Date' },
                    { header: 'Department' },
                    { header: 'Type' },
                    { header: 'Channel' },
                    { header: 'Description' },
                    { header: 'Amount (₦)', align: 'right' },
                  ],
                  rows: scopedLedger.slice(0, 60).map((t) => [
                    t.txRef,
                    t.dateLagos,
                    `${t.department} · ${t.salesPoint}`,
                    t.txType,
                    t.paymentMethod,
                    t.description,
                    formatNgn(t.amountNgn),
                  ]),
                })
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Ledger
            </button>
            <button
              type="button"
              onClick={() =>
                exportToExcel(
                  `gladmann_financial_ledger_${today}`,
                  'Financial Ledger',
                  [
                    { header: 'Ref', value: (t) => t.txRef },
                    { header: 'Date (WAT)', value: (t) => t.dateLagos },
                    { header: 'Department', value: (t) => t.department },
                    { header: 'Sales Point', value: (t) => t.salesPoint },
                    { header: 'Type', value: (t) => t.txType },
                    { header: 'Channel', value: (t) => t.paymentMethod },
                    { header: 'Description', value: (t) => t.description },
                    { header: 'Amount (NGN)', value: (t) => t.amountNgn },
                    { header: 'Staff', value: (t) => t.staffName },
                  ],
                  scopedLedger
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
              Export Excel
            </button>
          </div>
        </div>
        <div className="overflow-x-auto max-h-72 overflow-y-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-left text-slate-500">
                <th className="py-2 pr-2 w-7" aria-label="Expand entry" />
                <th className="py-2 pr-3">Ref</th>
                <th className="py-2 pr-3">Date</th>
                <th className="py-2 pr-3">Dept / Point</th>
                <th className="py-2 pr-3">Type</th>
                <th className="py-2 pr-3">Channel</th>
                <th className="py-2 pr-3">Description</th>
                <th className="py-2 pr-3 text-right">Amount</th>
                <th className="py-2">Staff</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {scopedLedger.map((tx) => {
                const isExpanded = expandedLedgerId === tx.id;
                return (
                  <React.Fragment key={tx.id}>
                    <tr className={`h-9 ${tx.voided ? 'bg-rose-50/40 text-slate-400' : ''}`}>
                      <td className="py-1.5 pr-2">
                        <button
                          type="button"
                          onClick={() => setExpandedLedgerId(isExpanded ? null : tx.id)}
                          className="p-0.5 text-slate-500 hover:text-[#0B192C] cursor-pointer"
                          aria-label={isExpanded ? 'Collapse ledger entry' : 'Expand ledger entry'}
                        >
                          {isExpanded ? (
                            <ChevronDown className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </td>
                      <td className="py-1.5 pr-3 font-mono text-slate-600">
                        <span className={tx.voided ? 'line-through text-rose-700' : ''}>{tx.txRef}</span>
                        {tx.voided && <span className="block text-[10px] font-semibold text-rose-700">VOIDED</span>}
                      </td>
                      <td className="py-1.5 pr-3 font-mono text-slate-500">{tx.dateLagos}</td>
                      <td className="py-1.5 pr-3">
                        {tx.department} · {tx.salesPoint}
                      </td>
                      <td className="py-1.5 pr-3 font-medium">{tx.txType}</td>
                      <td className="py-1.5 pr-3">
                        <span>{tx.paymentMethod}</span>
                        {tx.terminalPayment && (
                          <span className="block text-[10px] font-mono text-slate-500">
                            {tx.terminalPayment.terminalId} · {tx.terminalPayment.rrn}
                          </span>
                        )}
                      </td>
                      <td className="py-1.5 pr-3 text-[#0B192C] max-w-xs truncate">{tx.description}</td>
                      <td
                        className={`py-1.5 pr-3 text-right font-mono tabular-nums font-semibold ${
                          tx.voided ? 'line-through text-rose-700' : tx.txType === 'Void' ? 'text-rose-700' : ''
                        }`}
                      >
                        {formatNgn(tx.amountNgn)}
                      </td>
                      <td className="py-1.5 text-slate-600">{tx.staffName}</td>
                    </tr>
                    {isExpanded && (
                      <tr className="bg-slate-50/80">
                        <td colSpan={9} className="px-4 py-2.5 text-[11px] text-slate-600">
                          <div className="flex flex-wrap gap-x-6 gap-y-1">
                            <span>
                              Full Description: <strong className="text-[#0B192C]">{tx.description}</strong>
                            </span>
                            <span>
                              Timestamp: <strong className="font-mono">{formatLagosDateTime(tx.createdAt)}</strong>
                            </span>
                            {tx.terminalPayment && (
                              <span className="font-mono">
                                Terminal: {tx.terminalPayment.provider} ({tx.terminalPayment.cardScheme}{' '}
                                {tx.terminalPayment.maskedPan} · Auth {tx.terminalPayment.authCode})
                              </span>
                            )}
                            {tx.voidRef && (
                              <span className="text-rose-700 font-mono">Void Ref: {tx.voidRef}</span>
                            )}
                            {tx.flagComment && (
                              <span className="text-amber-800">Audit Comment: {tx.flagComment}</span>
                            )}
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
    </div>
  );
};

// -----------------------------------------------------------------------------
// STAFF DIRECTORY & USER GROUPS GOVERNANCE
// -----------------------------------------------------------------------------
const ALL_USER_GROUPS: StaffRole[] = [
  'Super Administrator',
  'Managing Director',
  'General Manager',
  'Operations Manager',
  'Administrator',
  'ICT',
  'Supervisor',
  'Auditor',
  'Cost Control',
  'Receptionist',
  'Waiter',
  'Inventory',
];

const SUPER_ADMIN_ONLY_ROLES: StaffRole[] = [
  'Super Administrator',
  'Managing Director',
  'General Manager',
];

export const UsersView: React.FC<SharedModuleProps> = ({ state, user, onRefresh }) => {
  const today = getLagosToday();
  const isIct = user.role === 'ICT';
  const isSuperAdmin = user.role === 'Super Administrator';
  const creatableRoles = isSuperAdmin
    ? ALL_USER_GROUPS
    : ALL_USER_GROUPS.filter((g) => !SUPER_ADMIN_ONLY_ROLES.includes(g));
  const branches = state.branches || [];
  const defaultBranchId = user.branchId || branches[0]?.id || 'br_vi';
  const [groupFilter, setGroupFilter] = useState<string>('All');
  const [expandedUserId, setExpandedUserId] = useState<string | null>(null);
  const [editingUsername, setEditingUsername] = useState<Record<string, string>>({});
  const [editingEmail, setEditingEmail] = useState<Record<string, string>>({});
  const [form, setForm] = useState({
    name: '',
    username: '',
    email: '',
    password: '',
    role: 'Waiter' as StaffRole,
    department: 'Restaurant',
    supervisorUnit: 'Front Desk & Rooms' as SupervisorUnit,
    salesPoint: 'Main Restaurant',
    shiftAssignment: '24h Shift (07:30 - 07:30 WAT)',
    branchId: defaultBranchId,
    mfaEnabled: false,
  });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const visibleStaff = state.staffUsers.filter(
    (s) => groupFilter === 'All' || s.role === groupFilter
  );

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const normalizedSalesPoint =
        form.role === 'Receptionist'
          ? form.department === 'Laundry'
            ? 'Laundry Desk'
            : 'Front Desk'
          : form.role === 'Waiter'
            ? form.salesPoint === 'Sky Lounge Bar' || form.salesPoint === 'Pool Bar'
              ? form.salesPoint
              : form.department === 'Bar'
                ? 'Sky Lounge Bar'
                : 'Main Restaurant'
            : form.salesPoint;
      const normalizedDepartment =
        form.role === 'Receptionist'
          ? form.department === 'Laundry'
            ? 'Laundry'
            : 'Front Desk'
          : form.role === 'Waiter'
            ? normalizedSalesPoint === 'Main Restaurant'
              ? 'Restaurant'
              : 'Bar'
            : form.department;
      const payload = {
        ...form,
        department: normalizedDepartment,
        salesPoint: normalizedSalesPoint,
        username: form.username.trim().toLowerCase(),
        email: form.email.trim(),
        supervisorUnit: form.role === 'Supervisor' ? form.supervisorUnit : undefined,
      };
      const res = await api.createStaffUser(payload);
      await onRefresh();
      setForm({
        name: '',
        username: '',
        email: '',
        password: '',
        role: 'Waiter',
        department: 'Restaurant',
        supervisorUnit: 'Front Desk & Rooms',
        salesPoint: 'Main Restaurant',
        shiftAssignment: '24h Shift (07:30 - 07:30 WAT)',
        branchId: defaultBranchId,
        mfaEnabled: false,
      });
      setMsg({
        type: 'ok',
        text: `Provisioned ${res.user.name} (${res.user.staffCode}) — Sign-In Username: ${
          res.user.username || payload.username
        } under "${formatStaffRoleLabel(res.user)}".`,
      });
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof Error ? err.message : 'Unable to create user.' });
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateUser = async (target: StaffUser, patch: Record<string, unknown>) => {
    setBusy(true);
    setMsg(null);
    try {
      await api.updateStaffUser(target.id, patch);
      await onRefresh();
      setMsg({ type: 'ok', text: `Updated access profile for ${target.name}.` });
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof Error ? err.message : 'Unable to update user.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {msg && (
        <div
          className={`p-3 rounded border text-xs ${
            msg.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          {msg.text}
        </div>
      )}

      {/* User Group Permission Tiers */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <h3 className="text-sm font-semibold text-[#0B192C] mb-3">User Group Hierarchy &amp; Permissions</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {ALL_USER_GROUPS.map((grp) => {
            const count = state.staffUsers.filter((s) => s.role === grp).length;
            return (
              <button
                key={grp}
                type="button"
                onClick={() => setGroupFilter(groupFilter === grp ? 'All' : grp)}
                className={`text-left p-3.5 rounded-md border transition-colors cursor-pointer ${
                  groupFilter === grp
                    ? 'border-[#0B192C] bg-[#0B192C]/5'
                    : 'border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="text-xs font-bold text-[#0B192C]">{grp}</span>
                  <span className="text-[11px] font-mono tabular-nums text-slate-500">
                    {count} {count === 1 ? 'user' : 'users'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 leading-relaxed">{getUserGroupDescription(grp)}</p>
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Staff Roster Table */}
        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <h3 className="text-sm font-semibold text-[#0B192C]">
              Hotel Staff Accounts ({visibleStaff.length})
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={groupFilter}
                onChange={(e) => setGroupFilter(e.target.value)}
                className="h-9 px-2.5 border border-slate-300 rounded text-xs bg-white"
              >
                <option value="All">All User Groups</option>
                {ALL_USER_GROUPS.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() =>
                  printDocument({
                    format: 'invoice',
                    title: 'Hotel Staff & User Group Roster',
                    docRef: `STAFF-${today}`,
                    issuedBy: user.name,
                    meta: [{ label: 'Filter', value: groupFilter }],
                    columns: [
                      { header: 'Code' },
                      { header: 'Name' },
                      { header: 'Username' },
                      { header: 'User Group & Unit' },
                      { header: 'Department' },
                      { header: 'Shift' },
                      { header: 'Status' },
                    ],
                    rows: visibleStaff.map((s) => [
                      s.staffCode,
                      s.name,
                      s.username || '—',
                      formatStaffRoleLabel(s),
                      s.department,
                      s.shiftAssignment,
                      s.active ? 'Active' : 'Suspended',
                    ]),
                  })
                }
                className="inline-flex items-center gap-1 h-9 px-2.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                Print
              </button>
              <button
                type="button"
                onClick={() =>
                  exportToExcel(
                    `gladmann_staff_roster_${today}`,
                    'Staff Directory',
                    [
                      { header: 'Staff Code', value: (s) => s.staffCode },
                      { header: 'Name', value: (s) => s.name },
                      { header: 'Username', value: (s) => s.username || '' },
                      { header: 'Contact Email (Optional)', value: (s) => s.email || '' },
                      { header: 'User Group', value: (s) => formatStaffRoleLabel(s) },
                      { header: 'Supervisor Unit', value: (s) => s.supervisorUnit || 'N/A' },
                      { header: 'Department', value: (s) => s.department },
                      { header: 'Sales Point / Desk', value: (s) => s.salesPoint || s.assignedUnit || '' },
                      { header: 'Shift', value: (s) => s.shiftAssignment },
                      { header: 'Active', value: (s) => (s.active ? 'Active' : 'Suspended') },
                    ],
                    visibleStaff
                  )
                }
                className="inline-flex items-center gap-1 h-9 px-2.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                Excel
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-left text-slate-500">
                  <th className="py-2 pr-2 w-7" aria-label="Expand staff details" />
                  <th className="py-2 pr-3">Code</th>
                  <th className="py-2 pr-3">Staff Member / Username</th>
                  <th className="py-2 pr-3">User Group &amp; Unit</th>
                  <th className="py-2 pr-3">Branch &amp; Dept</th>
                  <th className="py-2 pr-3">Status / MFA</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleStaff.map((member) => {
                  const lockedElevated =
                    SUPER_ADMIN_ONLY_ROLES.includes(member.role) &&
                    user.role !== 'Super Administrator';
                  const memberBranch = branches.find((b) => b.id === member.branchId);
                  const isExpanded = expandedUserId === member.id;
                  return (
                    <React.Fragment key={member.id}>
                      <tr className="h-12">
                        <td className="py-2 pr-2">
                          <button
                            type="button"
                            onClick={() => setExpandedUserId(isExpanded ? null : member.id)}
                            className="p-0.5 text-slate-500 hover:text-[#0B192C] cursor-pointer"
                            aria-label={isExpanded ? 'Collapse staff details' : 'Expand staff details'}
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-4 h-4" />
                            ) : (
                              <ChevronRight className="w-4 h-4" />
                            )}
                          </button>
                        </td>
                        <td className="py-2 pr-3 font-mono text-slate-500">{member.staffCode}</td>
                        <td className="py-2 pr-3">
                          <p className="font-semibold text-[#0B192C]">{member.name}</p>
                          <p className="text-[11px] font-mono font-semibold text-[#A8802B]">
                            {member.username || '—'}
                          </p>
                          {member.email && (
                            <p className="text-[10px] font-mono text-slate-400">{member.email}</p>
                          )}
                        </td>
                        <td className="py-2 pr-3 space-y-1">
                          <select
                            disabled={busy || lockedElevated}
                            value={member.role}
                            onChange={(e) => {
                              const nextRole = e.target.value as StaffRole;
                              handleUpdateUser(member, {
                                role: nextRole,
                                ...(nextRole === 'Supervisor'
                                  ? { supervisorUnit: member.supervisorUnit || 'Front Desk & Rooms' }
                                  : { supervisorUnit: '' }),
                              });
                            }}
                            className="h-8 px-2 border border-slate-300 rounded text-xs bg-white disabled:bg-slate-100 w-full"
                          >
                            {ALL_USER_GROUPS.map((g) => (
                              <option
                                key={g}
                                value={g}
                                disabled={
                                  SUPER_ADMIN_ONLY_ROLES.includes(g) &&
                                  user.role !== 'Super Administrator'
                                }
                              >
                                {g}
                              </option>
                            ))}
                          </select>
                          {member.role === 'Supervisor' && (
                            <select
                              disabled={busy}
                              value={member.supervisorUnit || 'Front Desk & Rooms'}
                              onChange={(e) =>
                                handleUpdateUser(member, { supervisorUnit: e.target.value })
                              }
                              className="h-7 px-2 border border-amber-300 rounded text-[11px] bg-amber-50 text-[#0B192C] font-medium w-full"
                            >
                              {SUPERVISOR_UNITS.map((unit) => (
                                <option key={unit} value={unit}>
                                  Unit: {unit}
                                </option>
                              ))}
                            </select>
                          )}
                          {member.role === 'Receptionist' && (
                            <select
                              disabled={busy}
                              value={
                                member.department === 'Laundry' ||
                                member.assignedUnit === 'Laundry Desk' ||
                                member.salesPoint === 'Laundry Desk'
                                  ? 'Laundry Desk'
                                  : 'Front Desk'
                              }
                              onChange={(e) => {
                                const desk = e.target.value;
                                handleUpdateUser(member, {
                                  department: desk === 'Laundry Desk' ? 'Laundry' : 'Front Desk',
                                  salesPoint: desk,
                                  assignedUnit: desk === 'Laundry Desk' ? 'Laundry Desk' : 'Front Desk',
                                });
                              }}
                              className="h-7 px-2 border border-slate-300 rounded text-[11px] bg-slate-50 text-[#0B192C] font-medium w-full"
                            >
                              <option value="Front Desk">Desk: Front Desk</option>
                              <option value="Laundry Desk">Desk: Laundry Desk</option>
                            </select>
                          )}
                          {member.role === 'Waiter' && (
                            <select
                              disabled={busy}
                              value={
                                member.salesPoint === 'Pool Bar' || member.assignedUnit === 'Pool Bar'
                                  ? 'Pool Bar'
                                  : member.department === 'Bar' ||
                                      member.salesPoint === 'Sky Lounge Bar' ||
                                      member.assignedUnit === 'Bar'
                                    ? 'Sky Lounge Bar'
                                    : 'Main Restaurant'
                              }
                              onChange={(e) => {
                                const outlet = e.target.value;
                                handleUpdateUser(member, {
                                  department: outlet === 'Main Restaurant' ? 'Restaurant' : 'Bar',
                                  salesPoint: outlet,
                                  assignedUnit:
                                    outlet === 'Pool Bar'
                                      ? 'Pool Bar'
                                      : outlet === 'Sky Lounge Bar'
                                        ? 'Bar'
                                        : 'Main Restaurant',
                                });
                              }}
                              className="h-7 px-2 border border-slate-300 rounded text-[11px] bg-slate-50 text-[#0B192C] font-medium w-full"
                            >
                              <option value="Main Restaurant">Outlet: Main Restaurant</option>
                              <option value="Sky Lounge Bar">Outlet: Sky Lounge Bar</option>
                              <option value="Pool Bar">Outlet: Pool Bar</option>
                            </select>
                          )}
                          <p className="text-[10px] font-semibold text-slate-500">
                            {formatStaffRoleLabel(member)}
                          </p>
                        </td>
                        <td className="py-2 pr-3 text-slate-600">
                          <p className="font-medium text-[#0B192C]">
                            {memberBranch ? `${memberBranch.code}` : member.branchId || 'br_vi'} ·{' '}
                            {member.department}
                          </p>
                          <p className="text-[11px] text-slate-400">{member.shiftAssignment}</p>
                        </td>
                        <td className="py-2 pr-3">
                          <span
                            className={
                              member.active
                                ? 'text-emerald-700 font-semibold block'
                                : 'text-rose-700 font-semibold block'
                            }
                          >
                            {member.active ? 'Active' : 'Suspended'}
                          </span>
                          <span className="text-[10px] font-mono text-slate-500">
                            {member.mfaEnabled ? 'MFA On' : 'MFA Off'}
                          </span>
                        </td>
                        <td className="py-2 text-right">
                          {member.id !== user.id && !lockedElevated && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleUpdateUser(member, { active: !member.active })}
                              className="px-2.5 py-1 border border-slate-300 rounded text-[11px] hover:bg-slate-50 cursor-pointer"
                            >
                              {member.active ? 'Suspend' : 'Activate'}
                            </button>
                          )}
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="bg-slate-50/80">
                          <td colSpan={7} className="px-4 py-3 text-[11px] text-slate-600">
                            <div className="flex flex-wrap items-center justify-between gap-4">
                              <div className="flex flex-wrap gap-x-6 gap-y-1">
                                <span>
                                  Primary Branch:{' '}
                                  <strong className="text-[#0B192C]">
                                    {memberBranch ? `${memberBranch.code} · ${memberBranch.name}` : member.branchId}
                                  </strong>
                                </span>
                                <span>
                                  Failed Logins:{' '}
                                  <strong className="font-mono text-[#0B192C]">
                                    {member.failedLoginCount || 0}
                                  </strong>
                                </span>
                                <span>
                                  Last Login:{' '}
                                  <strong className="font-mono">
                                    {member.lastLoginAt ? formatLagosDateTime(member.lastLoginAt) : '—'}
                                  </strong>
                                </span>
                                <span>
                                  Password Changed:{' '}
                                  <strong className="font-mono">
                                    {member.passwordUpdatedAt ? formatLagosDateTime(member.passwordUpdatedAt) : '—'}
                                  </strong>
                                </span>
                                {member.lockedUntil && (
                                  <span className="text-rose-700 font-semibold">
                                    Locked Until {formatLagosDateTime(member.lockedUntil)}
                                  </span>
                                )}
                              </div>
                              {!lockedElevated && (
                                <div className="flex flex-wrap items-center gap-2">
                                  <input
                                    type="text"
                                    value={editingUsername[member.id] ?? member.username ?? ''}
                                    onChange={(e) =>
                                      setEditingUsername((prev) => ({
                                        ...prev,
                                        [member.id]: e.target.value,
                                      }))
                                    }
                                    placeholder="Username"
                                    className="h-7 px-2 border border-slate-300 rounded bg-white text-[11px] font-mono w-32"
                                  />
                                  <input
                                    type="email"
                                    value={editingEmail[member.id] ?? member.email ?? ''}
                                    onChange={(e) =>
                                      setEditingEmail((prev) => ({
                                        ...prev,
                                        [member.id]: e.target.value,
                                      }))
                                    }
                                    placeholder="Contact email (optional)"
                                    className="h-7 px-2 border border-slate-300 rounded bg-white text-[11px] font-mono w-44"
                                  />
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      handleUpdateUser(member, {
                                        username: (editingUsername[member.id] ?? member.username ?? '').trim().toLowerCase(),
                                        email: (editingEmail[member.id] ?? member.email ?? '').trim(),
                                      })
                                    }
                                    className="h-7 px-2.5 border border-[#0B192C] rounded bg-[#0B192C] text-white font-semibold hover:bg-[#132844] cursor-pointer"
                                  >
                                    Save Credentials
                                  </button>
                                  {branches.length > 0 && !isIct && (
                                    <select
                                      disabled={busy}
                                      value={member.branchId || defaultBranchId}
                                      onChange={(e) =>
                                        handleUpdateUser(member, { branchId: e.target.value })
                                      }
                                      className="h-7 px-2 border border-slate-300 rounded bg-white text-[11px]"
                                    >
                                      {branches.map((b) => (
                                        <option key={b.id} value={b.id}>
                                          Branch: {b.code} ({b.name})
                                        </option>
                                      ))}
                                    </select>
                                  )}
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      handleUpdateUser(member, { mfaEnabled: !member.mfaEnabled })
                                    }
                                    className="h-7 px-2.5 border border-slate-300 rounded bg-white font-semibold text-[#0B192C] hover:bg-slate-100 cursor-pointer"
                                  >
                                    {member.mfaEnabled ? 'Disable MFA' : 'Enable MFA'}
                                  </button>
                                </div>
                              )}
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

        {/* Provision New Staff User */}
        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center gap-2 mb-4">
            <UserPlus className="w-4 h-4 text-[#C59B43]" />
            <h3 className="text-sm font-semibold text-[#0B192C]">Add Staff Account</h3>
          </div>
          <form onSubmit={handleCreateUser} className="space-y-3 text-xs">
            <div>
              <label className="block text-slate-600 mb-1">Full Name</label>
              <input
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="e.g. Zainab Musa"
                className="w-full h-9 px-3 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Sign-In Username (Required)</label>
              <input
                type="text"
                required
                autoCapitalize="none"
                spellCheck={false}
                value={form.username}
                onChange={(e) => setForm({ ...form, username: e.target.value.replace(/\s+/g, '') })}
                placeholder="e.g. zainab.musa"
                className="w-full h-9 px-3 border border-slate-300 rounded font-mono"
              />
              <p className="text-[10px] text-slate-500 mt-1">
                2–40 chars: letters, numbers, dots, underscores, or hyphens (no email / @).
              </p>
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Contact Email (Optional — notifications only)</label>
              <input
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="zainab@gladmannhotel.ng (optional)"
                className="w-full h-9 px-3 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Initial Password (Fintech Policy)</label>
              <input
                type="password"
                required
                minLength={10}
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                placeholder="Min 10 chars, upper, lower, number, symbol"
                className="w-full h-9 px-3 border border-slate-300 rounded"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-slate-600 mb-1">User Group</label>
                <select
                  value={form.role}
                  onChange={(e) => {
                    const nextRole = e.target.value as StaffRole;
                    const autoMfa = [
                      'Super Administrator',
                      'Administrator',
                      'Managing Director',
                      'General Manager',
                      'Auditor',
                      'Supervisor',
                      'Cost Control',
                    ].includes(nextRole);
                    const nextDept =
                      nextRole === 'Receptionist'
                        ? form.department === 'Laundry'
                          ? 'Laundry'
                          : 'Front Desk'
                        : nextRole === 'Waiter'
                          ? form.department === 'Bar'
                            ? 'Bar'
                            : 'Restaurant'
                          : nextRole === 'Inventory'
                            ? 'Inventory'
                            : form.department;
                    const nextSalesPoint =
                      nextRole === 'Receptionist'
                        ? nextDept === 'Laundry'
                          ? 'Laundry Desk'
                          : 'Front Desk'
                        : nextRole === 'Waiter'
                          ? nextDept === 'Bar'
                            ? 'Sky Lounge Bar'
                            : 'Main Restaurant'
                          : form.salesPoint;
                    setForm({
                      ...form,
                      role: nextRole,
                      department: nextDept,
                      salesPoint: nextSalesPoint,
                      mfaEnabled: autoMfa,
                    });
                  }}
                  className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                >
                  {creatableRoles.map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Department</label>
                <select
                  value={form.department}
                  onChange={(e) => {
                    const dept = e.target.value;
                    const syncedSalesPoint =
                      form.role === 'Receptionist'
                        ? dept === 'Laundry'
                          ? 'Laundry Desk'
                          : 'Front Desk'
                        : form.role === 'Waiter'
                          ? dept === 'Bar'
                            ? 'Sky Lounge Bar'
                            : 'Main Restaurant'
                          : form.salesPoint;
                    setForm({ ...form, department: dept, salesPoint: syncedSalesPoint });
                  }}
                  className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                >
                  <option value="Front Desk">Front Desk</option>
                  <option value="Restaurant">Restaurant</option>
                  <option value="Bar">Bar</option>
                  <option value="Housekeeping">Housekeeping</option>
                  <option value="Laundry">Laundry</option>
                  <option value="Inventory">Inventory</option>
                  <option value="Maintenance">Maintenance</option>
                  <option value="Finance">Finance</option>
                  <option value="Accommodation">Accommodation</option>
                  <option value="Events/Hall">Events/Hall</option>
                </select>
              </div>
            </div>

            {branches.length > 0 && (
              <div>
                <label className="block text-slate-600 mb-1">
                  Assigned Branch {isIct ? '(Locked to ICT Branch)' : ''}
                </label>
                <select
                  disabled={isIct}
                  value={isIct ? defaultBranchId : form.branchId}
                  onChange={(e) => setForm({ ...form, branchId: e.target.value })}
                  className="w-full h-9 px-2 border border-slate-300 rounded bg-white disabled:bg-slate-100"
                >
                  {branches
                    .filter((b) => !isIct || b.id === defaultBranchId)
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.code} · {b.name}
                      </option>
                    ))}
                </select>
              </div>
            )}

            {form.role === 'Supervisor' && (
              <div>
                <label className="block text-slate-700 font-medium mb-1">
                  Assigned Supervisor Unit (Required)
                </label>
                <select
                  required
                  value={form.supervisorUnit}
                  onChange={(e) => setForm({ ...form, supervisorUnit: e.target.value as SupervisorUnit })}
                  className="w-full h-9 px-2 border border-amber-300 rounded bg-amber-50 font-medium"
                >
                  {SUPERVISOR_UNITS.map((unit) => (
                    <option key={unit} value={unit}>
                      {unit}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {form.role === 'Receptionist' && (
              <div>
                <label className="block text-slate-700 font-medium mb-1">
                  Reception Desk (Required)
                </label>
                <select
                  required
                  value={form.department === 'Laundry' ? 'Laundry Desk' : 'Front Desk'}
                  onChange={(e) => {
                    const desk = e.target.value;
                    setForm({
                      ...form,
                      department: desk === 'Laundry Desk' ? 'Laundry' : 'Front Desk',
                      salesPoint: desk,
                    });
                  }}
                  className="w-full h-9 px-2 border border-amber-300 rounded bg-amber-50 font-medium"
                >
                  <option value="Front Desk">Front Desk Receptionist</option>
                  <option value="Laundry Desk">Laundry Receptionist (Laundry Desk)</option>
                </select>
              </div>
            )}

            {form.role === 'Waiter' && (
              <div>
                <label className="block text-slate-700 font-medium mb-1">
                  Waiter Outlet (Required)
                </label>
                <select
                  required
                  value={
                    form.salesPoint === 'Pool Bar' || form.salesPoint === 'Sky Lounge Bar'
                      ? form.salesPoint
                      : 'Main Restaurant'
                  }
                  onChange={(e) => {
                    const outlet = e.target.value;
                    setForm({
                      ...form,
                      department: outlet === 'Main Restaurant' ? 'Restaurant' : 'Bar',
                      salesPoint: outlet,
                    });
                  }}
                  className="w-full h-9 px-2 border border-amber-300 rounded bg-amber-50 font-medium"
                >
                  <option value="Main Restaurant">Restaurant Waiter — Main Restaurant</option>
                  <option value="Sky Lounge Bar">Bar Waiter — Sky Lounge Bar</option>
                  <option value="Pool Bar">Bar Waiter — Pool Bar</option>
                </select>
                <p className="text-[10px] text-slate-500 mt-1">
                  Reports to Supervisor (Restaurant &amp; Bar POS).
                </p>
              </div>
            )}

            <div>
              <label className="block text-slate-600 mb-1">Shift Assignment</label>
              <input
                type="text"
                value={form.shiftAssignment}
                onChange={(e) => setForm({ ...form, shiftAssignment: e.target.value })}
                className="w-full h-9 px-3 border border-slate-300 rounded"
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={form.mfaEnabled}
                onChange={(e) => setForm({ ...form, mfaEnabled: e.target.checked })}
              />
              Require 2-Step MFA Verification on Login
            </label>

            <button
              type="submit"
              disabled={busy}
              className="w-full h-10 bg-[#0B192C] text-white font-semibold rounded cursor-pointer"
            >
              Provision Staff User
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
