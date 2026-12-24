import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  Ban,
  ChevronDown,
  ChevronRight,
  FileSpreadsheet,
  Minus,
  Package,
  Plus,
  Printer,
  Trash2,
} from 'lucide-react';
import { api } from '../../lib/api';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import { formatLagosDateTime, formatNgn, formatStaffRoleLabel, getLagosToday } from '../../lib/format';
import type { ManagementStateSnapshot, MenuItem, PosOrder, StaffUser } from '../../types/hotel';
import { ShiftRecordsPanel } from './ShiftRecordsPanel';
import { ShiftSummaryReport } from './ShiftSummaryReport';
import { ShiftHandoverQuickModal } from './ShiftHandoverView';
import {
  createDefaultTerminalSelection,
  PosTerminalSelector,
  toTerminalPaymentPayload,
  type TerminalInputState,
} from './PosTerminalSelector';

interface PosViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
  unitFilter?: 'all' | 'Restaurant' | 'Bar';
}

const QUICK_TABLES = [
  'Table 01',
  'Table 02',
  'Table 03',
  'Table 04',
  'Table 05',
  'Table 06',
  'Lounge Booth 1',
  'Cabana 1',
];

export const PosView: React.FC<PosViewProps> = ({
  state,
  user,
  onRefresh,
  unitFilter = 'all',
}) => {
  const allowedSalesPoints = useMemo<Array<'Main Restaurant' | 'Sky Lounge Bar' | 'Pool Bar'>>(() => {
    if (unitFilter === 'Restaurant') return ['Main Restaurant'];
    if (unitFilter === 'Bar') return ['Sky Lounge Bar', 'Pool Bar'];
    return ['Main Restaurant', 'Sky Lounge Bar', 'Pool Bar'];
  }, [unitFilter]);

  const resolveInitialPoint = (): 'Main Restaurant' | 'Sky Lounge Bar' | 'Pool Bar' => {
    if (unitFilter === 'Restaurant') return 'Main Restaurant';
    if (unitFilter === 'Bar') {
      return user.salesPoint === 'Pool Bar' ? 'Pool Bar' : 'Sky Lounge Bar';
    }
    return user.salesPoint === 'Sky Lounge Bar' || user.salesPoint === 'Pool Bar'
      ? user.salesPoint
      : 'Main Restaurant';
  };

  const defaultPoint = resolveInitialPoint();
  const [subTab, setSubTab] = useState<'terminal' | 'stock' | 'shift_summary' | 'shifts'>('terminal');
  const [salesPoint, setSalesPoint] = useState<'Main Restaurant' | 'Sky Lounge Bar' | 'Pool Bar'>(
    defaultPoint
  );
  const [categoryFilter, setCategoryFilter] = useState<string>('All');
  const [cart, setCart] = useState<Array<{ item: MenuItem; qty: number }>>([]);
  const [paymentMethod, setPaymentMethod] = useState<
    'POS' | 'Cash' | 'Bank Transfer' | 'Room Charge' | 'Corporate Account' | 'Complimentary'
  >('POS');
  const [roomNumber, setRoomNumber] = useState<string>('');
  const [tableOrRoom, setTableOrRoom] = useState<string>('Table 01');
  const [discountNgn, setDiscountNgn] = useState<number>(0);
  const [terminalSel, setTerminalSel] = useState<TerminalInputState>(() =>
    createDefaultTerminalSelection(state, defaultPoint)
  );
  const [flagVoidOrderId, setFlagVoidOrderId] = useState<string | null>(null);
  const [flagVoidReason, setFlagVoidReason] = useState<string>('');
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
  const [handoverModalOpen, setHandoverModalOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (!allowedSalesPoints.includes(salesPoint)) {
      const next = allowedSalesPoints[0];
      setSalesPoint(next);
      setCategoryFilter('All');
      setCart([]);
      setTerminalSel(createDefaultTerminalSelection(state, next));
    }
  }, [allowedSalesPoints, salesPoint, state]);

  const scopedOrders = useMemo(() => {
    if (unitFilter === 'all') return state.posOrders;
    return state.posOrders.filter((o) => o.department === unitFilter);
  }, [state.posOrders, unitFilter]);

  const today = getLagosToday();
  const myTodayOrders = useMemo(
    () =>
      scopedOrders.filter(
        (o) =>
          (o.staffId === user.id || o.staffName === user.name) &&
          o.createdAt.startsWith(today) &&
          o.voidStatus !== 'Voided'
      ),
    [scopedOrders, today, user.id, user.name]
  );
  const myTodayTotalNgn = myTodayOrders.reduce((sum, o) => sum + o.totalNgn, 0);

  const occupiedRooms = useMemo(
    () => state.rooms.filter((r) => r.status === 'Occupied' && r.activeFolioId),
    [state.rooms]
  );

  const scopedMenu = useMemo(
    () => state.menuItems.filter((m) => m.active && m.salesPoint === salesPoint),
    [state.menuItems, salesPoint]
  );

  const categories = useMemo(() => {
    const set = new Set<string>(['All']);
    for (const m of scopedMenu) set.add(m.category);
    return Array.from(set);
  }, [scopedMenu]);

  const visibleMenu = useMemo(
    () => scopedMenu.filter((m) => categoryFilter === 'All' || m.category === categoryFilter),
    [scopedMenu, categoryFilter]
  );

  const inventoryMap = useMemo(
    () => new Map(state.inventoryItems.map((i) => [i.id, i])),
    [state.inventoryItems]
  );

  const deptStockRows = useMemo(() => {
    const allowedDepts = unitFilter === 'all' ? ['Restaurant', 'Bar'] : [unitFilter];
    return state.inventoryItems
      .filter((item) => allowedDepts.includes(item.department))
      .map((item) => {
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
        const reorder = item.departmentReorderLevel ?? 5;
        return { item, opening, received, sold, balance, reorder, low: balance <= reorder };
      });
  }, [state.inventoryItems, state.inventoryMovements, unitFilter]);

  const addToCart = (item: MenuItem) => {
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

  const handleSubmitOrder = async () => {
    if (cart.length === 0) return;
    if (paymentMethod === 'Room Charge' && !roomNumber) {
      setFeedback({ type: 'err', text: 'Select an occupied room to submit a Room Charge.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = (await api.createPosOrder({
        salesPoint,
        items: cart.map((c) => ({ itemId: c.item.id, qty: c.qty })),
        paymentMethod,
        ...(paymentMethod === 'POS'
          ? { terminalPayment: toTerminalPaymentPayload(terminalSel, state) }
          : {}),
        roomNumber: paymentMethod === 'Room Charge' ? roomNumber : undefined,
        tableOrRoom: paymentMethod === 'Room Charge' ? `Room ${roomNumber}` : tableOrRoom,
        discountNgn,
      })) as any;
      setCart([]);
      setDiscountNgn(0);
      setTerminalSel(createDefaultTerminalSelection(state, salesPoint));
      await onRefresh();
      setFeedback({
        type: 'ok',
        text:
          res.order.paymentMethod === 'Room Charge'
            ? `Order ${res.order.orderRef} (${formatNgn(res.order.totalNgn)}) queued for Front Desk receipt before posting to Room ${res.order.roomNumber} folio.`
            : `Order ${res.order.orderRef} submitted (${formatNgn(res.order.totalNgn)} via ${res.order.paymentMethod}${
                res.order.terminalPayment ? ` · ${res.order.terminalPayment.terminalId}` : ''
              }).`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Order failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleFlagVoid = async (order: PosOrder) => {
    const cleanReason = flagVoidReason.trim();
    if (cleanReason.length < 4) {
      setFeedback({ type: 'err', text: 'Provide a clear reason before flagging a POS order for void.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await api.createVoidRequest({
        sourceType: 'POS',
        sourceId: order.id,
        flagReason: cleanReason,
      });
      setFlagVoidOrderId(null);
      setFlagVoidReason('');
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Flagged ${order.orderRef} for Admin/Super Admin void approval.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to flag transaction for void.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAdvanceStatus = async (orderId: string, nextStatus: string) => {
    setBusy(true);
    try {
      await api.updatePosOrderStatus(orderId, nextStatus);
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Status update failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handlePrintOrder = (ord: PosOrder, format: 'docket' | 'invoice') => {
    printDocument({
      format,
      title: format === 'docket' ? 'POS Kitchen & Bar Docket' : 'Restaurant & Bar Invoice',
      docRef: ord.orderRef,
      subtitle: `${ord.department} · ${ord.salesPoint}`,
      issuedAt: formatLagosDateTime(ord.createdAt),
      issuedBy: ord.staffName,
      meta: [
        { label: 'Sales Point', value: ord.salesPoint },
        { label: 'Table / Room', value: ord.tableOrRoom },
        { label: 'Guest', value: ord.guestName || 'Walk-in Guest' },
        { label: 'Settlement', value: ord.paymentMethod },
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
        { label: 'Order Status', value: ord.status },
      ],
      columns: [
        { header: 'Item' },
        { header: 'Qty', align: 'right' },
        { header: 'Unit (₦)', align: 'right' },
        { header: 'Amount (₦)', align: 'right' },
      ],
      rows: ord.items.map((item) => [
        item.name,
        item.qty,
        formatNgn(item.unitPriceNgn),
        formatNgn(item.lineTotalNgn),
      ]),
      totals: [
        { label: 'Subtotal', value: formatNgn(ord.subtotalNgn) },
        ...(ord.discountNgn > 0
          ? [{ label: 'Discount', value: `-${formatNgn(ord.discountNgn)}` }]
          : []),
        { label: 'Total Due', value: formatNgn(ord.totalNgn), emphasis: true },
      ],
      footerNote:
        ord.paymentMethod === 'Room Charge'
          ? `Folio Posting Status: ${ord.folioChargeStatus || 'Pending Front Desk Receipt'}`
          : 'Thank you for dining with Gladmann Hotel.',
    });
  };

  const handleExportOrdersExcel = () => {
    exportToExcel(
      `gladmann_pos_orders_${today}`,
      'POS Orders',
      [
        { header: 'Order Ref', value: (o) => o.orderRef },
        { header: 'Created At', value: (o) => formatLagosDateTime(o.createdAt) },
        { header: 'Department', value: (o) => o.department },
        { header: 'Sales Point', value: (o) => o.salesPoint },
        { header: 'Table / Room', value: (o) => o.tableOrRoom },
        { header: 'Guest', value: (o) => o.guestName || 'Walk-in' },
        { header: 'Items', value: (o) => o.items.map((i) => `${i.qty}x ${i.name}`).join('; ') },
        { header: 'Subtotal (NGN)', value: (o) => o.subtotalNgn },
        { header: 'Discount (NGN)', value: (o) => o.discountNgn },
        { header: 'Total (NGN)', value: (o) => o.totalNgn },
        { header: 'Payment Method', value: (o) => o.paymentMethod },
        { header: 'Folio Approval Status', value: (o) => o.folioChargeStatus || 'Direct Settlement' },
        { header: 'Kitchen Status', value: (o) => o.status },
        { header: 'Waiter / Staff', value: (o) => o.staffName },
      ],
      scopedOrders
    );
  };

  return (
    <div className="space-y-6">
      {/* Active Waiter / Cashier Workstation Header & Sub-tabs */}
      <div className="bg-white border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="font-semibold text-[#0B192C]">
            {unitFilter === 'Restaurant'
              ? 'Restaurant Terminal'
              : unitFilter === 'Bar'
                ? 'Bar & Lounge Terminal'
                : 'Operator'}
            : {user.name}
          </span>
          <span className="font-mono text-slate-500">{user.staffCode}</span>
          <span className="text-slate-600">{formatStaffRoleLabel(user)}</span>
          <span className="text-slate-500">{user.shiftAssignment}</span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-4 font-mono tabular-nums mr-2">
            <div>
              <span className="text-slate-500 mr-1.5">My Shift Tickets:</span>
              <span className="font-semibold text-[#0B192C]">{myTodayOrders.length}</span>
            </div>
            <div>
              <span className="text-slate-500 mr-1.5">My Shift Total:</span>
              <span className="font-semibold text-[#0B192C]">{formatNgn(myTodayTotalNgn)}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-md">
            <button
              type="button"
              onClick={() => setSubTab('terminal')}
              className={`px-3 py-1.5 rounded text-xs font-semibold cursor-pointer ${
                subTab === 'terminal' ? 'bg-[#0B192C] text-white' : 'text-slate-600 hover:text-[#0B192C]'
              }`}
            >
              POS Terminal &amp; Queue
            </button>
            <button
              type="button"
              onClick={() => setSubTab('stock')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold cursor-pointer ${
                subTab === 'stock' ? 'bg-[#0B192C] text-white' : 'text-slate-600 hover:text-[#0B192C]'
              }`}
            >
              <Package className="w-3.5 h-3.5" />
              Department Stock ({deptStockRows.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('shift_summary')}
              className={`px-3 py-1.5 rounded text-xs font-semibold cursor-pointer ${
                subTab === 'shift_summary' ? 'bg-[#0B192C] text-white' : 'text-slate-600 hover:text-[#0B192C]'
              }`}
            >
              Shift Summary Report
            </button>
            <button
              type="button"
              onClick={() => setSubTab('shifts')}
              className={`px-3 py-1.5 rounded text-xs font-semibold cursor-pointer ${
                subTab === 'shifts' ? 'bg-[#0B192C] text-white' : 'text-slate-600 hover:text-[#0B192C]'
              }`}
            >
              Waiter Shift Records
            </button>
          </div>

          <button
            type="button"
            onClick={() => setHandoverModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#C59B43] hover:bg-[#b58c37] text-[#0B192C] font-semibold rounded text-xs whitespace-nowrap cursor-pointer"
          >
            <ArrowRightLeft className="w-3.5 h-3.5" />
            Submit Shift Handover
          </button>
        </div>
      </div>

      <ShiftHandoverQuickModal
        open={handoverModalOpen}
        onClose={() => setHandoverModalOpen(false)}
        state={state}
        user={user}
        defaultScope="POS"
        defaultUnit={
          salesPoint === 'Sky Lounge Bar'
            ? 'Bar'
            : salesPoint === 'Pool Bar'
              ? 'Pool Bar'
              : 'Main Restaurant'
        }
        onSuccess={(ref) =>
          setFeedback({
            type: 'ok',
            text: `Digital Shift Handover ${ref} submitted. Incoming POS staff must acknowledge receipt before accessing POS.`,
          })
        }
        onRefresh={onRefresh}
      />

      {subTab === 'shifts' ? (
        <ShiftRecordsPanel state={state} user={user} scope="pos" onRefresh={onRefresh} />
      ) : subTab === 'shift_summary' ? (
        <ShiftSummaryReport
          state={state}
          user={user}
          unitFilter={unitFilter === 'all' ? undefined : unitFilter}
          initialPoint={salesPoint}
        />
      ) : subTab === 'stock' ? (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Departmental POS Stock Presentation (Live Balance After Sales)
              </h3>
              <p className="text-xs text-slate-500">
                Every POS sale deducts linked stock in real time. Unapproved store requisitions remain Pending and do not affect store or floor balances until released.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                exportToExcel(
                  `gladmann_pos_dept_stock_${today}`,
                  'POS Dept Stock',
                  [
                    { header: 'SKU', value: (r) => r.item.sku },
                    { header: 'Item', value: (r) => r.item.name },
                    { header: 'Department', value: (r) => r.item.department },
                    { header: 'Unit', value: (r) => r.item.unit },
                    { header: 'Opening Stock', value: (r) => r.opening },
                    { header: 'Received', value: (r) => r.received },
                    { header: 'Sold', value: (r) => r.sold },
                    { header: 'Current Balance', value: (r) => r.balance },
                  ],
                  deptStockRows
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
              Export Excel
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-[#F8F9FA] border-b border-slate-200 text-left text-slate-600">
                  <th className="py-2.5 px-3">SKU</th>
                  <th className="py-2.5 px-3">Item</th>
                  <th className="py-2.5 px-3">Department</th>
                  <th className="py-2.5 px-3 text-right">Opening Stock</th>
                  <th className="py-2.5 px-3 text-right">Received (+)</th>
                  <th className="py-2.5 px-3 text-right">Sold (-)</th>
                  <th className="py-2.5 px-3 text-right">Current Balance</th>
                  <th className="py-2.5 px-3 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {deptStockRows.map((row) => (
                  <tr key={row.item.id} className="h-10 hover:bg-slate-50">
                    <td className="py-2 px-3 font-mono text-slate-500">{row.item.sku}</td>
                    <td className="py-2 px-3 font-semibold text-[#0B192C]">{row.item.name}</td>
                    <td className="py-2 px-3 text-slate-600">{row.item.department}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600">
                      {row.opening} {row.item.unit}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-emerald-700 font-semibold">
                      +{row.received}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-rose-700 font-semibold">
                      -{row.sold}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-[#0B192C]">
                      {row.balance} {row.item.unit}
                    </td>
                    <td className="py-2 px-3 text-right">
                      {row.low ? (
                        <span className="text-rose-700 font-semibold">Low Stock (min {row.reorder})</span>
                      ) : (
                        <span className="text-emerald-700 font-medium">In Stock</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <>
          {/* Sales Point Bar */}
          <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {allowedSalesPoints.map((sp) => (
                <button
                  key={sp}
                  type="button"
                  onClick={() => {
                    setSalesPoint(sp);
                    setCategoryFilter('All');
                    setTerminalSel(createDefaultTerminalSelection(state, sp));
                  }}
                  className={`min-h-[44px] px-4 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                    salesPoint === sp ? 'bg-[#0B192C] text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {sp}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={`min-h-[40px] px-3 text-xs font-medium rounded border transition-colors cursor-pointer ${
                    categoryFilter === cat
                      ? 'border-[#C59B43] bg-[#F6EEDB] text-[#0B192C]'
                      : 'border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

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

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Touchscreen Menu Pad */}
            <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-3">
              {visibleMenu.map((item) => {
                const linkedInv = item.linkedInventoryId
                  ? inventoryMap.get(item.linkedInventoryId)
                  : undefined;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => addToCart(item)}
                    className="min-h-[88px] p-4 bg-white border border-slate-200 hover:border-[#0B192C] active:scale-[0.99] rounded-lg text-left flex flex-col justify-between transition-all cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-[11px] text-slate-500">{item.category}</p>
                        <p className="text-sm font-semibold text-[#0B192C] mt-0.5">{item.name}</p>
                      </div>
                      {linkedInv && (
                        <span
                          className={`text-[10px] font-mono px-1.5 py-0.5 border shrink-0 ${
                            (linkedInv.departmentStock ?? 0) <= (linkedInv.departmentReorderLevel ?? 5)
                              ? 'bg-rose-50 border-rose-200 text-rose-700'
                              : 'bg-slate-50 border-slate-200 text-slate-600'
                          }`}
                        >
                          Bal: {linkedInv.departmentStock ?? 0} {linkedInv.unit}
                        </span>
                      )}
                    </div>
                    <div className="pt-2 flex items-center justify-between">
                      <span className="font-mono tabular-nums text-sm font-bold text-[#0B192C]">
                        {formatNgn(item.priceNgn)}
                      </span>
                      <span className="text-xs font-medium text-[#A8802B]">+ Add</span>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Order Cart & Settlement */}
            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-slate-200">
                <h3 className="text-sm font-bold text-[#0B192C]">Current Ticket · {salesPoint}</h3>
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
                  Tap menu items on the left to build an order.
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
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-slate-600 mb-1">Settlement Method</label>
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value as any)}
                      className="w-full h-11 px-2.5 border border-slate-300 rounded bg-white text-xs font-medium"
                    >
                      <option value="POS">POS Card</option>
                      <option value="Cash">Cash</option>
                      <option value="Bank Transfer">Bank Transfer</option>
                      <option value="Room Charge">Charge to Room Folio</option>
                      <option value="Corporate Account">Corporate / Company Account</option>
                      <option value="Complimentary">Complimentary</option>
                    </select>
                  </div>

                  {paymentMethod === 'Room Charge' ? (
                    <div>
                      <label className="block text-slate-600 mb-1">Occupied Room</label>
                      <select
                        value={roomNumber}
                        onChange={(e) => setRoomNumber(e.target.value)}
                        className="w-full h-11 px-2.5 border border-slate-300 rounded bg-white text-xs font-medium"
                      >
                        <option value="">Select Room...</option>
                        {occupiedRooms.map((rm) => {
                          const fol = state.folios.find((f) => f.id === rm.activeFolioId);
                          return (
                            <option key={rm.id} value={rm.roomNumber}>
                              Rm {rm.roomNumber} · {fol?.guestName || 'Guest'}
                            </option>
                          );
                        })}
                      </select>
                    </div>
                  ) : (
                    <div>
                      <label className="block text-slate-600 mb-1">Table / Cabana</label>
                      <input
                        type="text"
                        value={tableOrRoom}
                        onChange={(e) => setTableOrRoom(e.target.value)}
                        className="w-full h-11 px-3 border border-slate-300 rounded text-xs"
                      />
                    </div>
                  )}
                </div>

                {paymentMethod === 'Room Charge' ? (
                  <p className="p-2.5 bg-amber-50 border border-amber-200 rounded text-[11px] text-amber-900">
                    Room charges are queued for Front Desk verification &amp; receipt before being
                    added to the Guest Folio.
                  </p>
                ) : (
                  <div>
                    <p className="text-[11px] text-slate-500 mb-1.5">Quick Table / Station Select</p>
                    <div className="grid grid-cols-4 gap-1.5">
                      {QUICK_TABLES.map((tbl) => (
                        <button
                          key={tbl}
                          type="button"
                          onClick={() => setTableOrRoom(tbl)}
                          className={`min-h-[36px] px-2 rounded border text-[11px] font-medium transition-colors cursor-pointer ${
                            tableOrRoom === tbl
                              ? 'bg-[#0B192C] border-[#0B192C] text-white'
                              : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {tbl}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {paymentMethod === 'POS' && (
                  <PosTerminalSelector
                    state={state}
                    salesPoint={salesPoint}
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
                  <span>Order Total</span>
                  <span className="font-mono tabular-nums">{formatNgn(total)}</span>
                </div>

                <button
                  type="button"
                  disabled={busy || cart.length === 0}
                  onClick={handleSubmitOrder}
                  className="w-full min-h-[48px] bg-[#0B192C] hover:bg-[#132844] disabled:bg-slate-200 disabled:text-slate-500 text-white text-sm font-semibold rounded-md transition-colors cursor-pointer"
                >
                  {busy
                    ? 'Processing...'
                    : paymentMethod === 'Room Charge'
                      ? 'Submit to Front Desk Folio Queue'
                      : 'Complete Sale & Send to Kitchen'}
                </button>
              </div>
            </div>
          </div>

          {/* Live Kitchen / Bar Queue */}
          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
              <h3 className="text-sm font-semibold text-[#0B192C]">
                {unitFilter === 'Bar'
                  ? 'Live Bar & Lounge Orders'
                  : unitFilter === 'Restaurant'
                    ? 'Live Restaurant Orders & Kitchen Queue'
                    : 'Live POS Orders & Kitchen Queue'}{' '}
                ({scopedOrders.length})
              </h3>
              <button
                type="button"
                onClick={handleExportOrdersExcel}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                Export Excel
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-slate-500">
                    <th className="py-2.5 pr-2 w-7 font-medium" aria-label="Expand row" />
                    <th className="py-2.5 pr-4 font-medium">Order Ref</th>
                    <th className="py-2.5 pr-4 font-medium">Sales Point</th>
                    <th className="py-2.5 pr-4 font-medium">Table / Room</th>
                    <th className="py-2.5 pr-4 font-medium">Items</th>
                    <th className="py-2.5 pr-4 font-medium text-right">Total</th>
                    <th className="py-2.5 pr-4 font-medium">Payment &amp; Folio</th>
                    <th className="py-2.5 pr-4 font-medium">Staff</th>
                    <th className="py-2.5 pr-4 font-medium">Status</th>
                    <th className="py-2.5 font-medium text-right">Actions &amp; Print</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {scopedOrders.map((ord) => {
                    const isVoided = ord.voidStatus === 'Voided';
                    const isFlagged = ord.voidStatus === 'Flagged for Void';
                    const isExpanded = expandedOrderId === ord.id;
                    return (
                      <React.Fragment key={ord.id}>
                        <tr className={`h-11 ${isVoided ? 'bg-rose-50/40 text-slate-400' : ''}`}>
                          <td className="py-2 pr-2">
                            <button
                              type="button"
                              onClick={() => setExpandedOrderId(isExpanded ? null : ord.id)}
                              className="p-1 text-slate-500 hover:text-[#0B192C] cursor-pointer"
                              aria-label={isExpanded ? 'Collapse order details' : 'Expand order details'}
                            >
                              {isExpanded ? (
                                <ChevronDown className="w-4 h-4" />
                              ) : (
                                <ChevronRight className="w-4 h-4" />
                              )}
                            </button>
                          </td>
                          <td className="py-2 pr-4 font-mono font-semibold text-[#0B192C]">
                            <span className={isVoided ? 'line-through text-rose-700' : ''}>
                              {ord.orderRef}
                            </span>
                            <span className="block text-[10px] text-slate-400 font-normal">
                              {formatLagosDateTime(ord.createdAt)}
                            </span>
                          </td>
                          <td className="py-2 pr-4 text-slate-700">{ord.salesPoint}</td>
                          <td className="py-2 pr-4 font-medium text-[#0B192C]">{ord.tableOrRoom}</td>
                          <td className="py-2 pr-4 text-slate-600 max-w-xs truncate">
                            {ord.items.map((i) => `${i.qty}x ${i.name}`).join(', ')}
                          </td>
                          <td
                            className={`py-2 pr-4 text-right font-mono tabular-nums font-semibold ${
                              isVoided ? 'line-through text-rose-700' : 'text-[#0B192C]'
                            }`}
                          >
                            {formatNgn(ord.totalNgn)}
                          </td>
                          <td className="py-2 pr-4">
                            <span className="text-slate-700">{ord.paymentMethod}</span>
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
                          <td className="py-2 pr-4 text-slate-600">{ord.staffName}</td>
                          <td className="py-2 pr-4 font-semibold text-[#0B192C]">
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
                            {!isVoided && ord.status === 'Pending' && (
                              <button
                                type="button"
                                onClick={() => handleAdvanceStatus(ord.id, 'Preparing')}
                                className="px-2 py-1 bg-amber-100 text-amber-900 rounded font-medium cursor-pointer"
                              >
                                Start Prep
                              </button>
                            )}
                            {!isVoided && ord.status === 'Preparing' && (
                              <button
                                type="button"
                                onClick={() => handleAdvanceStatus(ord.id, 'Served')}
                                className="px-2 py-1 bg-sky-100 text-sky-900 rounded font-medium cursor-pointer"
                              >
                                Mark Served
                              </button>
                            )}
                            {!isVoided && ord.status === 'Served' && (
                              <button
                                type="button"
                                onClick={() => handleAdvanceStatus(ord.id, 'Settled')}
                                className="px-2 py-1 bg-emerald-100 text-emerald-900 rounded font-medium cursor-pointer"
                              >
                                Close Ticket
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
                                title="Flag order for Admin void approval"
                              >
                                <Ban className="w-3 h-3" />
                                Flag Void
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handlePrintOrder(ord, 'docket')}
                              className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded text-[11px] text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                              title="Print 80mm Docket"
                            >
                              <Printer className="w-3 h-3" />
                              Docket
                            </button>
                            <button
                              type="button"
                              onClick={() => handlePrintOrder(ord, 'invoice')}
                              className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded text-[11px] text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                              title="Print A4 Invoice"
                            >
                              Invoice
                            </button>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="bg-slate-50/80">
                            <td colSpan={10} className="px-4 py-3">
                              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                                <div className="md:col-span-2">
                                  <p className="font-semibold text-[#0B192C] mb-1.5">
                                    Itemized Ticket Breakdown ({ord.items.length} line{ord.items.length === 1 ? '' : 's'})
                                  </p>
                                  <div className="border border-slate-200 rounded bg-white divide-y divide-slate-100">
                                    {ord.items.map((line, idx) => (
                                      <div key={`${ord.id}_ln_${idx}`} className="px-3 py-1.5 flex items-center justify-between gap-2">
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
                                <div className="space-y-1.5">
                                  <p className="font-semibold text-[#0B192C]">Financial &amp; Audit Metadata</p>
                                  <div className="p-2.5 border border-slate-200 rounded bg-white space-y-1 text-[11px]">
                                    <p className="flex justify-between">
                                      <span className="text-slate-500">Subtotal:</span>
                                      <span className="font-mono tabular-nums">{formatNgn(ord.subtotalNgn)}</span>
                                    </p>
                                    <p className="flex justify-between">
                                      <span className="text-slate-500">Discount:</span>
                                      <span className="font-mono tabular-nums">{formatNgn(ord.discountNgn)}</span>
                                    </p>
                                    <p className="flex justify-between font-semibold text-[#0B192C]">
                                      <span>Net Total:</span>
                                      <span className="font-mono tabular-nums">{formatNgn(ord.totalNgn)}</span>
                                    </p>
                                    {ord.guestName && (
                                      <p className="text-slate-600 pt-1 border-t border-slate-100">
                                        Guest: <strong>{ord.guestName}</strong>
                                      </p>
                                    )}
                                    {ord.terminalPayment && (
                                      <p className="text-slate-600 font-mono">
                                        Card: {ord.terminalPayment.cardScheme} {ord.terminalPayment.maskedPan} · Auth {ord.terminalPayment.authCode}
                                      </p>
                                    )}
                                    {ord.voidStatus && ord.voidStatus !== 'None' && (
                                      <div className="pt-1 border-t border-rose-200 text-rose-800">
                                        <p>
                                          Void: <strong>{ord.voidStatus}</strong>
                                          {ord.voidReason ? ` — ${ord.voidReason}` : ''}
                                        </p>
                                        {ord.voidAdminNote && <p>Admin Note: {ord.voidAdminNote}</p>}
                                        {ord.voidedByName && <p>Resolved By: {ord.voidedByName}</p>}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                        {flagVoidOrderId === ord.id && (
                          <tr className="bg-rose-50/70">
                            <td colSpan={10} className="px-3 py-2.5">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="font-semibold text-rose-900">
                                  Flag {ord.orderRef} for Void:
                                </span>
                                <input
                                  type="text"
                                  value={flagVoidReason}
                                  onChange={(e) => setFlagVoidReason(e.target.value)}
                                  placeholder="Mandatory department reason (e.g. Wrong table / Guest cancelled order)"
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
        </>
      )}
    </div>
  );
};
