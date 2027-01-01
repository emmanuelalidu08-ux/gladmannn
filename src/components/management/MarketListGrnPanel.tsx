import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  PackageCheck,
  Plus,
  ShoppingBasket,
  Trash2,
  XCircle,
} from 'lucide-react';
import { api } from '../../lib/api';
import { formatLagosDateTime, formatNgn, getLagosToday } from '../../lib/format';
import type {
  GoodsReceivedNote,
  ManagementStateSnapshot,
  MarketListRecord,
  StaffUser,
} from '../../types/hotel';

interface MarketListGrnPanelProps {
  mode: 'cost_control' | 'inventory' | 'audit';
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

interface MarketDraftRow {
  key: string;
  itemName: string;
  inventoryItemId: string;
  unit: string;
  qty: number;
  marketPriceNgn: number;
  actualPaidPriceNgn: number;
  supplierName: string;
}

const makeEmptyRow = (idx: number): MarketDraftRow => ({
  key: `mkt_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
  itemName: '',
  inventoryItemId: '',
  unit: 'kg',
  qty: 1,
  marketPriceNgn: 0,
  actualPaidPriceNgn: 0,
  supplierName: '',
});

export const MarketListGrnPanel: React.FC<MarketListGrnPanelProps> = ({
  mode,
  state,
  user,
  onRefresh,
}) => {
  const today = getLagosToday();
  const canAuthorMarketList =
    user.role === 'Cost Control' ||
    user.role === 'Super Administrator' ||
    user.role === 'Administrator' ||
    user.role === 'General Manager';

  const canApproveMarketList =
    user.role === 'Super Administrator' ||
    user.role === 'Administrator' ||
    user.role === 'General Manager' ||
    user.role === 'Auditor' ||
    user.role === 'Cost Control';

  const canReceiveGrn =
    user.role === 'Super Administrator' ||
    user.role === 'Administrator' ||
    user.role === 'Inventory' ||
    user.role === 'Cost Control' ||
    (user.role === 'Supervisor' && user.supervisorUnit === 'Inventory & Store');

  const canAuditGrn = user.role === 'Auditor' || user.role === 'Super Administrator';

  const marketLists = state.marketLists || [];
  const pendingAuditGrns = useMemo(
    () =>
      (state.goodsReceivedNotes || []).filter(
        (g) => g.status === 'Pending Auditor Approval'
      ),
    [state.goodsReceivedNotes]
  );

  // Market list creation state (unlimited rows)
  const [marketTitle, setMarketTitle] = useState('');
  const [marketDept, setMarketDept] = useState('Restaurant');
  const [marketDate, setMarketDate] = useState(today);
  const [marketItems, setMarketItems] = useState<MarketDraftRow[]>([makeEmptyRow(0)]);

  // Expand & selection state for GRN receiving
  const [expandedListId, setExpandedListId] = useState<string | null>(marketLists[0]?.id || null);
  const [selectedLines, setSelectedLines] = useState<Record<string, boolean>>({});
  const [receiveQtys, setReceiveQtys] = useState<Record<string, number>>({});
  const [grnSupplierNotes, setGrnSupplierNotes] = useState<Record<string, string>>({});
  const [auditComments, setAuditComments] = useState<Record<string, string>>({});

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const liveEstTotal = useMemo(
    () => marketItems.reduce((s, r) => s + Number(r.qty || 0) * Number(r.marketPriceNgn || 0), 0),
    [marketItems]
  );
  const liveActualTotal = useMemo(
    () =>
      marketItems.reduce((s, r) => s + Number(r.qty || 0) * Number(r.actualPaidPriceNgn || 0), 0),
    [marketItems]
  );

  const lineKey = (listId: string, idx: number) => `${listId}::${idx}`;

  const handleSaveMarketList = async (e: React.FormEvent) => {
    e.preventDefault();
    const valid = marketItems.filter((i) => i.itemName.trim() && Number(i.qty) > 0);
    if (!marketTitle.trim() || valid.length === 0) {
      setFeedback({
        type: 'err',
        text: 'Enter a market list title and at least one item row with quantity > 0.',
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.createMarketList({
        title: marketTitle.trim(),
        department: marketDept,
        listDate: marketDate,
        items: valid.map((i) => ({
          itemName: i.itemName.trim(),
          inventoryItemId: i.inventoryItemId || null,
          unit: i.unit.trim() || 'kg',
          qty: Number(i.qty),
          marketPriceNgn: Number(i.marketPriceNgn || 0),
          actualPaidPriceNgn: Number(i.actualPaidPriceNgn || i.marketPriceNgn || 0),
          supplierName: i.supplierName.trim() || 'Open Market Vendor',
        })),
      });
      setMarketTitle('');
      setMarketItems([makeEmptyRow(0)]);
      setExpandedListId(res.marketList.id);
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Market list ${res.marketList.listRef} saved with ${valid.length} item(s). Approve it to unlock GRN receiving.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to save market list.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleStatusUpdate = async (
    ml: MarketListRecord,
    nextStatus: 'Verified by Cost Control' | 'Approved'
  ) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.updateMarketListStatus(ml.id, nextStatus);
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `${ml.listRef} marked "${nextStatus}". ${
          nextStatus === 'Approved'
            ? 'Items are now ready to be received via GRN individually or in batches.'
            : ''
        }`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update market list status.',
      });
    } finally {
      setBusy(false);
    }
  };

  const receiveLines = async (
    ml: MarketListRecord,
    linesToReceive: Array<{ lineIndex: number; quantity: number; actualUnitCostNgn?: number; supplierName?: string }>
  ) => {
    if (linesToReceive.length === 0) {
      setFeedback({ type: 'err', text: 'Select at least one remaining item to receive.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.receiveMarketListGrn(ml.id, {
        lines: linesToReceive,
        notes: (grnSupplierNotes[ml.id] || '').trim() || undefined,
      });
      // clear selections for this market list
      setSelectedLines((prev) => {
        const next = { ...prev };
        for (const l of linesToReceive) delete next[lineKey(ml.id, l.lineIndex)];
        return next;
      });
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `GRN ${res.grn.grnNumber} submitted for ${linesToReceive.length} item(s). Awaiting Auditor approval before stock is added to Central Store.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to generate GRN.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAuditGrn = async (grn: GoodsReceivedNote, decision: 'Approved' | 'Rejected') => {
    const comment = (auditComments[grn.id] || '').trim();
    if (decision === 'Rejected' && comment.length < 3) {
      setFeedback({ type: 'err', text: 'Provide a rejection reason (minimum 3 characters).' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await api.auditReviewGrn(grn.id, decision, comment || undefined);
      setAuditComments((prev) => ({ ...prev, [grn.id]: '' }));
      await onRefresh();
      setFeedback({
        type: 'ok',
        text:
          decision === 'Approved'
            ? `GRN ${grn.grnNumber} approved by Auditor — stock added to Central Store.`
            : `GRN ${grn.grnNumber} rejected by Auditor. Market list items returned to remaining quantity.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to process Auditor GRN decision.',
      });
    } finally {
      setBusy(false);
    }
  };

  const pendingGrnsSection = (
    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-[#0B192C]">
            GRNs Pending Auditor Approval ({pendingAuditGrns.length})
          </h3>
          <p className="text-xs text-slate-500">
            Market list items received via GRN enter Central Store stock only after Auditor approval.
          </p>
        </div>
        {!canAuditGrn && pendingAuditGrns.length > 0 && (
          <span className="text-[11px] font-medium text-amber-800">
            Read-only: Auditor signs off GRNs
          </span>
        )}
      </div>

      {pendingAuditGrns.length === 0 ? (
        <p className="p-5 text-xs text-slate-500 text-center">
          No Market List GRNs currently waiting for Auditor approval.
        </p>
      ) : (
        <div className="divide-y divide-slate-100">
          {pendingAuditGrns.map((grn) => (
            <div key={grn.id} className="p-4 text-xs space-y-2.5 bg-amber-50/20">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-mono font-bold text-[#0B192C]">
                    {grn.grnNumber}
                    {grn.marketListRef ? ` · From ${grn.marketListRef}` : ''}
                  </p>
                  <p className="text-slate-600">
                    Supplier: {grn.supplierName} · Received by {grn.createdByName} ·{' '}
                    {formatLagosDateTime(grn.createdAt)}
                  </p>
                </div>
                <div className="text-right font-mono tabular-nums">
                  <p className="font-bold text-[#0B192C] text-sm">
                    {formatNgn(grn.totalValueNgn)}
                  </p>
                  <p className="text-[11px] text-amber-800 font-sans font-semibold">
                    {grn.totalUnits} unit(s) · Pending Auditor
                  </p>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded overflow-x-auto">
                <table className="w-full text-[11px]">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                      <th className="py-1.5 px-2.5">Item</th>
                      <th className="py-1.5 px-2.5 text-right">Qty</th>
                      <th className="py-1.5 px-2.5 text-right">Unit Cost</th>
                      <th className="py-1.5 px-2.5 text-right">Line Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {grn.items.map((ln, idx) => (
                      <tr key={idx}>
                        <td className="py-1.5 px-2.5 font-medium text-[#0B192C]">
                          {ln.itemName} ({ln.department})
                        </td>
                        <td className="py-1.5 px-2.5 text-right font-mono">
                          {ln.quantity} {ln.unit}
                        </td>
                        <td className="py-1.5 px-2.5 text-right font-mono">
                          {formatNgn(ln.unitCostNgn)}
                        </td>
                        <td className="py-1.5 px-2.5 text-right font-mono font-semibold">
                          {formatNgn(ln.lineTotalNgn)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {canAuditGrn && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <input
                    type="text"
                    value={auditComments[grn.id] || ''}
                    onChange={(e) =>
                      setAuditComments((prev) => ({ ...prev, [grn.id]: e.target.value }))
                    }
                    placeholder="Auditor comment (mandatory on reject)..."
                    className="flex-1 min-w-[200px] h-8 px-2.5 border border-slate-300 rounded bg-white"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleAuditGrn(grn, 'Approved')}
                    className="inline-flex items-center gap-1 h-8 px-3 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold rounded cursor-pointer whitespace-nowrap"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Approve GRN &amp; Add Stock
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleAuditGrn(grn, 'Rejected')}
                    className="inline-flex items-center gap-1 h-8 px-3 border border-rose-300 text-rose-700 hover:bg-rose-50 font-semibold rounded cursor-pointer whitespace-nowrap"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    Reject GRN
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );

  if (mode === 'audit') {
    return (
      <div className="space-y-4">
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
        {pendingGrnsSection}
      </div>
    );
  }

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

      {/* Unlimited-Item Market List Builder (shown on Cost Control tab) */}
      {mode === 'cost_control' && canAuthorMarketList && (
        <form
          onSubmit={handleSaveMarketList}
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-4 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <ShoppingBasket className="w-4 h-4 text-[#C59B43]" />
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Create Market List (Add Unlimited Items)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Once approved, items become ready for individual or batch GRN receiving with Auditor sign-off.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setMarketItems((prev) => [
                    ...prev,
                    makeEmptyRow(prev.length),
                  ])
                }
                className="inline-flex items-center gap-1 px-3 py-1.5 border border-[#0B192C] rounded font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Item Row
              </button>
              <button
                type="button"
                onClick={() =>
                  setMarketItems((prev) => [
                    ...prev,
                    ...Array.from({ length: 5 }, (_, i) => makeEmptyRow(prev.length + i)),
                  ])
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                +5 Rows
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-slate-600 mb-1">Market List Title</label>
              <input
                type="text"
                required
                value={marketTitle}
                onChange={(e) => setMarketTitle(e.target.value)}
                placeholder="e.g. Mile 12 Produce, Protein & Dry Goods Run"
                className="w-full h-9 px-3 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Department</label>
              <select
                value={marketDept}
                onChange={(e) => setMarketDept(e.target.value)}
                className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
              >
                <option value="Restaurant">Restaurant</option>
                <option value="Bar">Bar</option>
                <option value="Inventory">Inventory</option>
                <option value="Housekeeping">Housekeeping</option>
                <option value="Laundry">Laundry</option>
              </select>
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Purchase Date</label>
              <input
                type="date"
                required
                value={marketDate}
                onChange={(e) => setMarketDate(e.target.value)}
                className="w-full h-9 px-2 border border-slate-300 rounded font-mono"
              />
            </div>
          </div>

          <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
            {marketItems.map((row, index) => (
              <div
                key={row.key}
                className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-[#F8F9FA] p-2 rounded border border-slate-200"
              >
                <div className="sm:col-span-3">
                  <input
                    type="text"
                    required
                    placeholder={`#${index + 1} Item name`}
                    value={row.itemName}
                    onChange={(e) =>
                      setMarketItems((p) =>
                        p.map((x) => (x.key === row.key ? { ...x, itemName: e.target.value } : x))
                      )
                    }
                    className="w-full h-8 px-2 border border-slate-300 rounded bg-white"
                  />
                </div>
                <div className="sm:col-span-2">
                  <input
                    type="text"
                    placeholder="Supplier / Market"
                    value={row.supplierName}
                    onChange={(e) =>
                      setMarketItems((p) =>
                        p.map((x) =>
                          x.key === row.key ? { ...x, supplierName: e.target.value } : x
                        )
                      )
                    }
                    className="w-full h-8 px-2 border border-slate-300 rounded bg-white"
                  />
                </div>
                <div className="sm:col-span-1">
                  <input
                    type="number"
                    min={1}
                    required
                    value={row.qty}
                    onChange={(e) =>
                      setMarketItems((p) =>
                        p.map((x) =>
                          x.key === row.key ? { ...x, qty: Number(e.target.value) } : x
                        )
                      )
                    }
                    className="w-full h-8 px-2 border border-slate-300 rounded bg-white font-mono"
                  />
                </div>
                <div className="sm:col-span-1">
                  <input
                    type="text"
                    value={row.unit}
                    onChange={(e) =>
                      setMarketItems((p) =>
                        p.map((x) => (x.key === row.key ? { ...x, unit: e.target.value } : x))
                      )
                    }
                    className="w-full h-8 px-2 border border-slate-300 rounded bg-white"
                  />
                </div>
                <div className="sm:col-span-2">
                  <input
                    type="number"
                    min={0}
                    placeholder="Est. Unit ₦"
                    value={row.marketPriceNgn || ''}
                    onChange={(e) =>
                      setMarketItems((p) =>
                        p.map((x) =>
                          x.key === row.key
                            ? { ...x, marketPriceNgn: Number(e.target.value) }
                            : x
                        )
                      )
                    }
                    className="w-full h-8 px-2 border border-slate-300 rounded bg-white font-mono"
                  />
                </div>
                <div className="sm:col-span-2">
                  <input
                    type="number"
                    min={0}
                    placeholder="Actual Unit ₦"
                    value={row.actualPaidPriceNgn || ''}
                    onChange={(e) =>
                      setMarketItems((p) =>
                        p.map((x) =>
                          x.key === row.key
                            ? { ...x, actualPaidPriceNgn: Number(e.target.value) }
                            : x
                        )
                      )
                    }
                    className="w-full h-8 px-2 border border-slate-300 rounded bg-white font-mono"
                  />
                </div>
                <div className="sm:col-span-1 flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    title="Duplicate row"
                    onClick={() =>
                      setMarketItems((p) => {
                        const clone: MarketDraftRow = {
                          ...row,
                          key: `mkt_${Date.now()}_${p.length}_dup`,
                        };
                        const next = [...p];
                        next.splice(index + 1, 0, clone);
                        return next;
                      })
                    }
                    className="text-slate-500 hover:text-[#0B192C] cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                  {marketItems.length > 1 && (
                    <button
                      type="button"
                      title="Remove row"
                      onClick={() => setMarketItems((p) => p.filter((x) => x.key !== row.key))}
                      className="text-rose-600 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <div className="font-mono text-[11px] text-slate-600 space-x-4">
              <span>{marketItems.length} item row(s)</span>
              <span>Est: {formatNgn(liveEstTotal)}</span>
              <span className="font-bold text-[#0B192C]">Actual: {formatNgn(liveActualTotal)}</span>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="px-5 py-2 bg-[#0B192C] hover:bg-[#132844] text-white font-semibold rounded cursor-pointer"
            >
              {busy ? 'Saving...' : 'Save Market List'}
            </button>
          </div>
        </form>
      )}

      {/* Pending Auditor GRN Review Queue */}
      {pendingAuditGrns.length > 0 && pendingGrnsSection}

      {/* Market Lists & Individual / Batch GRN Receiving */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-[#0B192C]">
              Market Lists &amp; GRN Receiving Queue ({marketLists.length})
            </h3>
            <p className="text-xs text-slate-500">
              Approve market lists to unlock individual or batch Goods Received Note (GRN) submission to the Auditor.
            </p>
          </div>
        </div>

        <div className="divide-y divide-slate-100">
          {marketLists.length === 0 ? (
            <p className="p-6 text-xs text-slate-500 text-center">No market lists recorded yet.</p>
          ) : (
            marketLists.map((ml) => {
              const isOpen = expandedListId === ml.id;
              const isReceivable =
                ml.status === 'Approved' || ml.status === 'Partially Received';
              const remainingItems = ml.items
                .map((it, idx) => {
                  const received = it.receivedQty ?? 0;
                  const pending = it.pendingQty ?? 0;
                  const remaining = Math.max(0, it.qty - received - pending);
                  return { idx, it, received, pending, remaining };
                });

              const selectedBatch = remainingItems
                .filter((r) => r.remaining > 0 && selectedLines[lineKey(ml.id, r.idx)])
                .map((r) => ({
                  lineIndex: r.idx,
                  quantity: Math.min(
                    r.remaining,
                    Math.max(1, Number(receiveQtys[lineKey(ml.id, r.idx)] ?? r.remaining))
                  ),
                  actualUnitCostNgn: r.it.actualPaidPriceNgn || r.it.marketPriceNgn,
                  supplierName: r.it.supplierName,
                }));

              return (
                <div key={ml.id} className="p-4 text-xs space-y-3">
                  <div
                    onClick={() => setExpandedListId(isOpen ? null : ml.id)}
                    className="flex flex-wrap items-center justify-between gap-2 cursor-pointer"
                  >
                    <div className="flex items-center gap-2">
                      {isOpen ? (
                        <ChevronDown className="w-4 h-4 text-slate-400" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-slate-400" />
                      )}
                      <div>
                        <p className="font-semibold text-[#0B192C]">
                          <span className="font-mono text-[#A8802B]">{ml.listRef}</span> · {ml.title}
                        </p>
                        <p className="text-slate-500">
                          {ml.department} · {ml.listDate} · {ml.items.length} item(s) · By{' '}
                          {ml.createdByName}
                          {ml.receivedGrnRefs && ml.receivedGrnRefs.length > 0
                            ? ` · GRNs: ${ml.receivedGrnRefs.join(', ')}`
                            : ''}
                        </p>
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums">
                      <p className="font-bold text-[#0B192C]">
                        Actual: {formatNgn(ml.totalActualNgn)}
                      </p>
                      <span
                        className={`text-[11px] font-sans font-semibold ${
                          ml.status === 'Received'
                            ? 'text-emerald-700'
                            : ml.status === 'Approved' || ml.status === 'Partially Received'
                              ? 'text-sky-700'
                              : 'text-amber-700'
                        }`}
                      >
                        {ml.status}
                      </span>
                    </div>
                  </div>

                  {isOpen && (
                    <div className="ml-2 sm:ml-6 space-y-3">
                      {/* Approve buttons */}
                      {canApproveMarketList &&
                        (ml.status === 'Draft' || ml.status === 'Verified by Cost Control') && (
                          <div className="flex flex-wrap items-center gap-2 bg-amber-50/60 border border-amber-200 rounded p-2.5">
                            <span className="text-amber-900 font-medium">
                              Approve this market list to enable GRN receiving:
                            </span>
                            {ml.status === 'Draft' && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleStatusUpdate(ml, 'Verified by Cost Control')}
                                className="px-3 py-1 bg-white border border-slate-300 rounded font-semibold text-[#0B192C] cursor-pointer"
                              >
                                Verify (Cost Control)
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleStatusUpdate(ml, 'Approved')}
                              className="inline-flex items-center gap-1 px-3 py-1 bg-[#0B192C] text-white rounded font-semibold cursor-pointer"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5 text-[#D6B265]" />
                              Approve for GRN Receiving
                            </button>
                          </div>
                        )}

                      <div className="bg-[#F8F9FA] border border-slate-200 rounded overflow-x-auto">
                        <table className="w-full text-[11px]">
                          <thead>
                            <tr className="border-b border-slate-200 text-left text-slate-500">
                              {canReceiveGrn && isReceivable && (
                                <th className="py-2 px-2.5 w-8">Sel</th>
                              )}
                              <th className="py-2 px-2.5">Item &amp; Supplier</th>
                              <th className="py-2 px-2.5 text-right">Ordered</th>
                              <th className="py-2 px-2.5 text-right">Received</th>
                              <th className="py-2 px-2.5 text-right">Pending Audit</th>
                              <th className="py-2 px-2.5 text-right">Remaining</th>
                              <th className="py-2 px-2.5 text-right">Unit Price</th>
                              {canReceiveGrn && isReceivable && (
                                <th className="py-2 px-2.5 text-right">Receive Qty / Action</th>
                              )}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 bg-white">
                            {remainingItems.map(({ idx, it, received, pending, remaining }) => {
                              const k = lineKey(ml.id, idx);
                              const inputQty = receiveQtys[k] ?? remaining;
                              return (
                                <tr key={idx}>
                                  {canReceiveGrn && isReceivable && (
                                    <td className="py-2 px-2.5">
                                      <input
                                        type="checkbox"
                                        disabled={remaining <= 0}
                                        checked={Boolean(selectedLines[k])}
                                        onChange={(e) =>
                                          setSelectedLines((prev) => ({
                                            ...prev,
                                            [k]: e.target.checked,
                                          }))
                                        }
                                      />
                                    </td>
                                  )}
                                  <td className="py-2 px-2.5">
                                    <p className="font-semibold text-[#0B192C]">{it.itemName}</p>
                                    <p className="text-[10px] text-slate-500">{it.supplierName}</p>
                                  </td>
                                  <td className="py-2 px-2.5 text-right font-mono">
                                    {it.qty} {it.unit}
                                  </td>
                                  <td className="py-2 px-2.5 text-right font-mono text-emerald-700">
                                    {received}
                                  </td>
                                  <td className="py-2 px-2.5 text-right font-mono text-amber-700">
                                    {pending}
                                  </td>
                                  <td className="py-2 px-2.5 text-right font-mono font-bold text-[#0B192C]">
                                    {remaining}
                                  </td>
                                  <td className="py-2 px-2.5 text-right font-mono">
                                    {formatNgn(it.actualPaidPriceNgn || it.marketPriceNgn)}
                                  </td>
                                  {canReceiveGrn && isReceivable && (
                                    <td className="py-2 px-2.5 text-right whitespace-nowrap">
                                      {remaining > 0 ? (
                                        <div className="inline-flex items-center gap-1.5">
                                          <input
                                            type="number"
                                            min={1}
                                            max={remaining}
                                            value={inputQty}
                                            onChange={(e) =>
                                              setReceiveQtys((prev) => ({
                                                ...prev,
                                                [k]: Math.min(
                                                  remaining,
                                                  Math.max(1, Number(e.target.value))
                                                ),
                                              }))
                                            }
                                            className="w-16 h-7 px-1.5 border border-slate-300 rounded font-mono text-right"
                                          />
                                          <button
                                            type="button"
                                            disabled={busy}
                                            onClick={() =>
                                              receiveLines(ml, [
                                                {
                                                  lineIndex: idx,
                                                  quantity: Math.min(
                                                    remaining,
                                                    Math.max(1, Number(inputQty || remaining))
                                                  ),
                                                  actualUnitCostNgn:
                                                    it.actualPaidPriceNgn || it.marketPriceNgn,
                                                  supplierName: it.supplierName,
                                                },
                                              ])
                                            }
                                            className="px-2 py-1 bg-[#0B192C] text-white rounded text-[10px] font-semibold cursor-pointer"
                                          >
                                            Receive Item
                                          </button>
                                        </div>
                                      ) : (
                                        <span className="text-[10px] font-semibold text-emerald-700">
                                          {pending > 0 ? 'Pending Audit' : 'Fully Received'}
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

                      {canReceiveGrn &&
                        isReceivable &&
                        remainingItems.some((r) => r.remaining > 0) && (
                          <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded p-2.5">
                            <input
                              type="text"
                              value={grnSupplierNotes[ml.id] || ''}
                              onChange={(e) =>
                                setGrnSupplierNotes((prev) => ({
                                  ...prev,
                                  [ml.id]: e.target.value,
                                }))
                              }
                              placeholder="Delivery waybill / GRN remarks (optional)..."
                              className="flex-1 min-w-[200px] h-8 px-2.5 border border-slate-300 rounded"
                            />
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={busy || selectedBatch.length === 0}
                                onClick={() => receiveLines(ml, selectedBatch)}
                                className="inline-flex items-center gap-1 h-8 px-3 border border-[#0B192C] text-[#0B192C] rounded font-semibold disabled:opacity-40 cursor-pointer"
                              >
                                <PackageCheck className="w-3.5 h-3.5" />
                                Batch Receive Selected ({selectedBatch.length})
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  receiveLines(
                                    ml,
                                    remainingItems
                                      .filter((r) => r.remaining > 0)
                                      .map((r) => ({
                                        lineIndex: r.idx,
                                        quantity: r.remaining,
                                        actualUnitCostNgn:
                                          r.it.actualPaidPriceNgn || r.it.marketPriceNgn,
                                        supplierName: r.it.supplierName,
                                      }))
                                  )
                                }
                                className="inline-flex items-center gap-1 h-8 px-3 bg-[#C59B43] hover:bg-[#A8802B] text-[#0B192C] rounded font-bold cursor-pointer"
                              >
                                <PackageCheck className="w-3.5 h-3.5" />
                                Receive All Remaining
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
    </div>
  );
};
