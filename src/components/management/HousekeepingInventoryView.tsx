import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  PackagePlus,
  Plus,
  Trash2,
  XCircle,
} from 'lucide-react';
import { api } from '../../lib/api';
import { formatLagosDateTime, formatNgn } from '../../lib/format';
import type {
  HousekeepingInventoryItem,
  HousekeepingItemCategory,
  HousekeepingWriteOffRequest,
  ManagementStateSnapshot,
  StaffUser,
} from '../../types/hotel';

interface HousekeepingInventoryViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
  /** When true, only render the pending write-off approval queue (used inside Audit Dashboard). */
  approvalsOnly?: boolean;
}

const HK_CATEGORIES: HousekeepingItemCategory[] = [
  'Linen & Bedding',
  'Pillows & Cases',
  'Beds & Mattresses',
  'Furniture & Tables',
  'Towels & Bath',
  'Guest Amenities',
  'Curtains & Decor',
  'Cleaning Supplies',
];

const WRITE_OFF_REASONS: HousekeepingWriteOffRequest['reason'][] = [
  'Damaged / Torn',
  'Worn Out',
  'Stained Beyond Recovery',
  'Lost / Missing',
  'Broken Furniture',
  'Expired Amenity',
];

export const HousekeepingInventoryView: React.FC<HousekeepingInventoryViewProps> = ({
  state,
  user,
  onRefresh,
  approvalsOnly = false,
}) => {
  const canRecordInventory =
    user.role === 'Super Administrator' ||
    user.role === 'Administrator' ||
    user.role === 'Operations Manager' ||
    user.role === 'General Manager' ||
    (user.role === 'Supervisor' && user.supervisorUnit === 'Housekeeping');

  const canApproveWriteOff =
    user.role === 'Auditor' ||
    user.role === 'Operations Manager' ||
    user.role === 'General Manager' ||
    user.role === 'Super Administrator';

  const items = state.housekeepingInventoryItems || [];
  const writeOffs = state.housekeepingWriteOffs || [];

  const [catFilter, setCatFilter] = useState<string>('All');
  const [search, setSearch] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [itemForm, setItemForm] = useState({
    name: '',
    category: 'Linen & Bedding' as HousekeepingItemCategory,
    unit: 'pcs',
    storeStock: 20,
    inUseStock: 10,
    damagedStock: 0,
    reorderLevel: 10,
    unitValueNgn: 15000,
    condition: 'Good' as HousekeepingInventoryItem['condition'],
    location: 'Main Linen Store',
    notes: '',
  });

  const [adjustState, setAdjustState] = useState<{
    itemId: string;
    action:
      | 'restock'
      | 'issue_to_rooms'
      | 'return_to_store'
      | 'mark_damaged_from_use'
      | 'mark_damaged_from_store';
    quantity: number;
  }>({
    itemId: items[0]?.id || '',
    action: 'issue_to_rooms',
    quantity: 1,
  });

  const [writeOffForm, setWriteOffForm] = useState({
    itemId: items[0]?.id || '',
    sourceBucket: 'damagedStock' as HousekeepingWriteOffRequest['sourceBucket'],
    quantity: 1,
    reason: 'Damaged / Torn' as HousekeepingWriteOffRequest['reason'],
    conditionNote: '',
  });

  const [reviewComments, setReviewComments] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((it) => {
      if (catFilter !== 'All' && it.category !== catFilter) return false;
      if (q && !`${it.name} ${it.code} ${it.category} ${it.location}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [items, catFilter, search]);

  const metrics = useMemo(() => {
    const totalUnits = items.reduce((s, i) => s + i.totalStock, 0);
    const inUse = items.reduce((s, i) => s + i.inUseStock, 0);
    const inStore = items.reduce((s, i) => s + i.storeStock, 0);
    const damaged = items.reduce((s, i) => s + i.damagedStock, 0);
    const pendingWriteOffs = writeOffs.filter((w) => w.status === 'Pending').length;
    const writtenOffValue = writeOffs
      .filter((w) => w.status === 'Approved')
      .reduce((s, w) => s + w.estimatedLossNgn, 0);
    return { totalUnits, inUse, inStore, damaged, pendingWriteOffs, writtenOffValue };
  }, [items, writeOffs]);

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      await api.saveHousekeepingItem({
        ...(editingId ? { id: editingId } : {}),
        name: itemForm.name.trim(),
        category: itemForm.category,
        unit: itemForm.unit.trim() || 'pcs',
        storeStock: Number(itemForm.storeStock || 0),
        inUseStock: Number(itemForm.inUseStock || 0),
        damagedStock: Number(itemForm.damagedStock || 0),
        reorderLevel: Number(itemForm.reorderLevel || 0),
        unitValueNgn: Number(itemForm.unitValueNgn || 0),
        condition: itemForm.condition,
        location: itemForm.location.trim(),
        notes: itemForm.notes.trim(),
      });
      await onRefresh();
      setEditingId(null);
      setItemForm({
        name: '',
        category: 'Linen & Bedding',
        unit: 'pcs',
        storeStock: 20,
        inUseStock: 10,
        damagedStock: 0,
        reorderLevel: 10,
        unitValueNgn: 15000,
        condition: 'Good',
        location: 'Main Linen Store',
        notes: '',
      });
      setFeedback({
        type: 'ok',
        text: editingId ? 'Housekeeping inventory item updated.' : 'New housekeeping item recorded.',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to save housekeeping item.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetId = adjustState.itemId || items[0]?.id;
    if (!targetId) return;
    setBusy(true);
    setFeedback(null);
    try {
      await api.adjustHousekeepingItem(targetId, adjustState.action, Number(adjustState.quantity));
      await onRefresh();
      setFeedback({ type: 'ok', text: 'Housekeeping stock movement recorded.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Stock adjustment failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitWriteOff = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetId = writeOffForm.itemId || items[0]?.id;
    if (!targetId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.submitHousekeepingWriteOff({
        itemId: targetId,
        sourceBucket: writeOffForm.sourceBucket,
        quantity: Number(writeOffForm.quantity),
        reason: writeOffForm.reason,
        conditionNote: writeOffForm.conditionNote.trim(),
      });
      setWriteOffForm((prev) => ({ ...prev, quantity: 1, conditionNote: '' }));
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Write-off request ${res.writeOff.writeOffRef} submitted for Auditor, Operations Manager, or General Manager approval.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to submit write-off request.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleReviewWriteOff = async (
    req: HousekeepingWriteOffRequest,
    decision: 'Approved' | 'Rejected'
  ) => {
    const comment = (reviewComments[req.id] || '').trim();
    if (decision === 'Rejected' && comment.length < 3) {
      setFeedback({
        type: 'err',
        text: 'Enter a brief rejection reason (minimum 3 characters).',
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await api.reviewHousekeepingWriteOff(req.id, decision, comment || undefined);
      setReviewComments((prev) => ({ ...prev, [req.id]: '' }));
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Write-off ${req.writeOffRef} ${decision.toLowerCase()} by ${user.name} (${user.role}).`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to record write-off decision.',
      });
    } finally {
      setBusy(false);
    }
  };

  const loadForEdit = (it: HousekeepingInventoryItem) => {
    setEditingId(it.id);
    setItemForm({
      name: it.name,
      category: it.category,
      unit: it.unit,
      storeStock: it.storeStock,
      inUseStock: it.inUseStock,
      damagedStock: it.damagedStock,
      reorderLevel: it.reorderLevel,
      unitValueNgn: it.unitValueNgn,
      condition: it.condition,
      location: it.location,
      notes: it.notes,
    });
  };

  const writeOffQueueSection = (
    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-[#0B192C]">
            Housekeeping Write-Off Requests ({writeOffs.length})
          </h3>
          <p className="text-xs text-slate-500">
            Approved exclusively by Auditor, Operations Manager, General Manager, or Super Administrator.
          </p>
        </div>
        <span className="font-mono text-xs text-amber-800 font-semibold">
          {metrics.pendingWriteOffs} Pending Approval
        </span>
      </div>
      <div className="divide-y divide-slate-100">
        {writeOffs.length === 0 ? (
          <p className="p-6 text-xs text-slate-500 text-center">
            No housekeeping write-off requests recorded.
          </p>
        ) : (
          writeOffs.map((req) => (
            <div key={req.id} className="p-4 text-xs space-y-2.5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-semibold text-[#0B192C]">
                    <span className="font-mono text-[#A8802B] mr-2">{req.writeOffRef}</span>
                    {req.itemName} — {req.quantity} unit(s)
                  </p>
                  <p className="text-slate-600 mt-0.5">
                    {req.category} · Bucket:{' '}
                    <span className="font-mono">
                      {req.sourceBucket === 'damagedStock'
                        ? 'Damaged Pool'
                        : req.sourceBucket === 'inUseStock'
                          ? 'In Use (Rooms)'
                          : 'Store Stock'}
                    </span>{' '}
                    · Reason: <strong>{req.reason}</strong>
                  </p>
                  {req.conditionNote && (
                    <p className="text-slate-500 mt-0.5">Note: {req.conditionNote}</p>
                  )}
                  <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                    Submitted by {req.requestedByName} · {formatLagosDateTime(req.createdAt)}
                  </p>
                </div>
                <div className="text-right font-mono tabular-nums">
                  <p className="font-bold text-[#0B192C] text-sm">
                    {formatNgn(req.estimatedLossNgn)}
                  </p>
                  <span
                    className={`inline-block mt-0.5 text-[11px] font-sans font-semibold ${
                      req.status === 'Approved'
                        ? 'text-emerald-700'
                        : req.status === 'Rejected'
                          ? 'text-rose-700'
                          : 'text-amber-700'
                    }`}
                  >
                    {req.status}
                  </span>
                  {req.reviewedByName && (
                    <p className="text-[10px] font-sans text-slate-500">
                      By {req.reviewedByName} ({req.reviewedByRole})
                    </p>
                  )}
                </div>
              </div>

              {req.reviewComment && req.status !== 'Pending' && (
                <p className="text-[11px] bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5 text-slate-600">
                  Review comment: {req.reviewComment}
                </p>
              )}

              {req.status === 'Pending' && canApproveWriteOff && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <input
                    type="text"
                    value={reviewComments[req.id] || ''}
                    onChange={(e) =>
                      setReviewComments((prev) => ({ ...prev, [req.id]: e.target.value }))
                    }
                    placeholder="Approval / rejection comment (required on reject)..."
                    className="flex-1 min-w-[220px] h-8 px-2.5 border border-slate-300 rounded bg-white"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleReviewWriteOff(req, 'Approved')}
                    className="inline-flex items-center gap-1 h-8 px-3 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold rounded cursor-pointer whitespace-nowrap"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Approve Write-Off
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleReviewWriteOff(req, 'Rejected')}
                    className="inline-flex items-center gap-1 h-8 px-3 border border-rose-300 text-rose-700 hover:bg-rose-50 font-semibold rounded cursor-pointer whitespace-nowrap"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    Reject
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );

  if (approvalsOnly) {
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
        {writeOffQueueSection}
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

      {/* KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 text-xs">
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-slate-500">Total Items / Units</p>
          <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {metrics.totalUnits.toLocaleString()}
          </p>
          <p className="text-[11px] text-slate-400">{items.length} asset types</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-slate-500">In Use (Rooms)</p>
          <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {metrics.inUse.toLocaleString()}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-slate-500">In Linen Store</p>
          <p className="text-lg font-bold font-mono tabular-nums text-emerald-700 mt-1">
            {metrics.inStore.toLocaleString()}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-slate-500">Damaged Pool</p>
          <p className="text-lg font-bold font-mono tabular-nums text-amber-700 mt-1">
            {metrics.damaged.toLocaleString()}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-slate-500">Pending Write-Offs</p>
          <p className="text-lg font-bold font-mono tabular-nums text-rose-700 mt-1">
            {metrics.pendingWriteOffs}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-slate-500">Written-Off Value</p>
          <p className="text-base font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {formatNgn(metrics.writtenOffValue)}
          </p>
        </div>
      </div>

      {/* Forms Grid */}
      {canRecordInventory && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 text-xs">
          {/* Add / Edit Item */}
          <form
            onSubmit={handleSaveItem}
            className="bg-white border border-slate-200 rounded-lg p-4 space-y-2.5"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <span className="inline-flex items-center gap-1.5 font-semibold text-[#0B192C]">
                <PackagePlus className="w-4 h-4 text-[#A8802B]" />
                {editingId ? 'Edit Inventory Item' : 'Record Linen / Asset / Amenity'}
              </span>
              {editingId && (
                <button
                  type="button"
                  onClick={() => setEditingId(null)}
                  className="text-[11px] text-slate-500 underline cursor-pointer"
                >
                  Cancel
                </button>
              )}
            </div>
            <input
              type="text"
              required
              placeholder="Item name (e.g. King Bed Sheet, Bedside Table)"
              value={itemForm.name}
              onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })}
              className="w-full h-9 px-2.5 border border-slate-300 rounded"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={itemForm.category}
                onChange={(e) =>
                  setItemForm({ ...itemForm, category: e.target.value as HousekeepingItemCategory })
                }
                className="h-9 px-2 border border-slate-300 rounded bg-white"
              >
                {HK_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <input
                type="text"
                placeholder="Unit (pcs, sets)"
                value={itemForm.unit}
                onChange={(e) => setItemForm({ ...itemForm, unit: e.target.value })}
                className="h-9 px-2.5 border border-slate-300 rounded"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="text-[10px] text-slate-500 block">Store Qty</label>
                <input
                  type="number"
                  min={0}
                  value={itemForm.storeStock}
                  onChange={(e) => setItemForm({ ...itemForm, storeStock: Number(e.target.value) })}
                  className="w-full h-8 px-2 border border-slate-300 rounded font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500 block">In Use Qty</label>
                <input
                  type="number"
                  min={0}
                  value={itemForm.inUseStock}
                  onChange={(e) => setItemForm({ ...itemForm, inUseStock: Number(e.target.value) })}
                  className="w-full h-8 px-2 border border-slate-300 rounded font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500 block">Damaged</label>
                <input
                  type="number"
                  min={0}
                  value={itemForm.damagedStock}
                  onChange={(e) =>
                    setItemForm({ ...itemForm, damagedStock: Number(e.target.value) })
                  }
                  className="w-full h-8 px-2 border border-slate-300 rounded font-mono"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] text-slate-500 block">Unit Value (₦)</label>
                <input
                  type="number"
                  min={0}
                  value={itemForm.unitValueNgn}
                  onChange={(e) =>
                    setItemForm({ ...itemForm, unitValueNgn: Number(e.target.value) })
                  }
                  className="w-full h-8 px-2 border border-slate-300 rounded font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500 block">Reorder Level</label>
                <input
                  type="number"
                  min={0}
                  value={itemForm.reorderLevel}
                  onChange={(e) =>
                    setItemForm({ ...itemForm, reorderLevel: Number(e.target.value) })
                  }
                  className="w-full h-8 px-2 border border-slate-300 rounded font-mono"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                placeholder="Storage / Location"
                value={itemForm.location}
                onChange={(e) => setItemForm({ ...itemForm, location: e.target.value })}
                className="h-8 px-2 border border-slate-300 rounded"
              />
              <select
                value={itemForm.condition}
                onChange={(e) =>
                  setItemForm({
                    ...itemForm,
                    condition: e.target.value as HousekeepingInventoryItem['condition'],
                  })
                }
                className="h-8 px-2 border border-slate-300 rounded bg-white"
              >
                <option value="Good">Condition: Good</option>
                <option value="Fair">Condition: Fair</option>
                <option value="Needs Replacement">Needs Replacement</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full h-9 bg-[#0B192C] hover:bg-[#132844] text-white font-semibold rounded cursor-pointer inline-flex items-center justify-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              {editingId ? 'Save Changes' : 'Add Housekeeping Item'}
            </button>
          </form>

          {/* Quick Stock Movement */}
          <form
            onSubmit={handleAdjust}
            className="bg-white border border-slate-200 rounded-lg p-4 space-y-2.5"
          >
            <div className="flex items-center gap-1.5 border-b border-slate-100 pb-2 font-semibold text-[#0B192C]">
              <ArrowRightLeft className="w-4 h-4 text-[#A8802B]" />
              Quick Stock Movement
            </div>
            <select
              required
              value={adjustState.itemId || items[0]?.id || ''}
              onChange={(e) => setAdjustState({ ...adjustState, itemId: e.target.value })}
              className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
            >
              {items.length === 0 ? (
                <option value="">No items yet</option>
              ) : (
                items.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.name} (Store: {it.storeStock} · Use: {it.inUseStock} · Dmg: {it.damagedStock})
                  </option>
                ))
              )}
            </select>
            <select
              value={adjustState.action}
              onChange={(e) =>
                setAdjustState({
                  ...adjustState,
                  action: e.target.value as typeof adjustState.action,
                })
              }
              className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
            >
              <option value="restock">Restock into Store (+Store)</option>
              <option value="issue_to_rooms">Issue to Rooms (Store → In Use)</option>
              <option value="return_to_store">Return to Store (In Use → Store)</option>
              <option value="mark_damaged_from_use">Mark Damaged from Rooms</option>
              <option value="mark_damaged_from_store">Mark Damaged from Store</option>
            </select>
            <div>
              <label className="text-[10px] text-slate-500 block">Quantity</label>
              <input
                type="number"
                min={1}
                required
                value={adjustState.quantity}
                onChange={(e) =>
                  setAdjustState({ ...adjustState, quantity: Math.max(1, Number(e.target.value)) })
                }
                className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono"
              />
            </div>
            <p className="text-[11px] text-slate-500 pt-1">
              Move linens, pillows, beds, tables, or guest amenities cleanly between store, rooms, and the damaged pool before submitting write-offs.
            </p>
            <button
              type="submit"
              disabled={busy || items.length === 0}
              className="w-full h-9 bg-[#0B192C] hover:bg-[#132844] text-white font-semibold rounded cursor-pointer"
            >
              Record Movement
            </button>
          </form>

          {/* Submit Write-Off Request */}
          <form
            onSubmit={handleSubmitWriteOff}
            className="bg-white border border-slate-200 rounded-lg p-4 space-y-2.5"
          >
            <div className="flex items-center gap-1.5 border-b border-slate-100 pb-2 font-semibold text-[#0B192C]">
              <Trash2 className="w-4 h-4 text-rose-700" />
              Submit Item Write-Off Request
            </div>
            <select
              required
              value={writeOffForm.itemId || items[0]?.id || ''}
              onChange={(e) => setWriteOffForm({ ...writeOffForm, itemId: e.target.value })}
              className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
            >
              {items.length === 0 ? (
                <option value="">No items yet</option>
              ) : (
                items.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.name} ({formatNgn(it.unitValueNgn)}/{it.unit})
                  </option>
                ))
              )}
            </select>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={writeOffForm.sourceBucket}
                onChange={(e) =>
                  setWriteOffForm({
                    ...writeOffForm,
                    sourceBucket: e.target.value as HousekeepingWriteOffRequest['sourceBucket'],
                  })
                }
                className="h-9 px-2 border border-slate-300 rounded bg-white"
              >
                <option value="damagedStock">From Damaged Pool</option>
                <option value="inUseStock">From In Use (Rooms)</option>
                <option value="storeStock">From Store Stock</option>
              </select>
              <input
                type="number"
                min={1}
                required
                value={writeOffForm.quantity}
                onChange={(e) =>
                  setWriteOffForm({
                    ...writeOffForm,
                    quantity: Math.max(1, Number(e.target.value)),
                  })
                }
                className="h-9 px-2 border border-slate-300 rounded font-mono"
              />
            </div>
            <select
              value={writeOffForm.reason}
              onChange={(e) =>
                setWriteOffForm({
                  ...writeOffForm,
                  reason: e.target.value as HousekeepingWriteOffRequest['reason'],
                })
              }
              className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
            >
              {WRITE_OFF_REASONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <textarea
              rows={2}
              value={writeOffForm.conditionNote}
              onChange={(e) =>
                setWriteOffForm({ ...writeOffForm, conditionNote: e.target.value })
              }
              placeholder="Room number / damage details for Auditor, Ops Manager & GM..."
              className="w-full p-2 border border-slate-300 rounded"
            />
            <button
              type="submit"
              disabled={busy || items.length === 0}
              className="w-full h-9 bg-[#C59B43] hover:bg-[#A8802B] text-[#0B192C] font-bold rounded cursor-pointer"
            >
              Submit for Write-Off Approval
            </button>
          </form>
        </div>
      )}

      {/* Inventory Register Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-[#0B192C]">
            Housekeeping Asset &amp; Linen Register ({filteredItems.length})
          </h3>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search linen, pillows, beds, tables..."
              className="h-8 px-2.5 border border-slate-300 rounded bg-white"
            />
            <select
              value={catFilter}
              onChange={(e) => setCatFilter(e.target.value)}
              className="h-8 px-2 border border-slate-300 rounded bg-white"
            >
              <option value="All">All Categories</option>
              {HK_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                <th className="py-2.5 px-4 font-semibold">Code &amp; Item</th>
                <th className="py-2.5 px-3 font-semibold">Category</th>
                <th className="py-2.5 px-3 font-semibold text-right">Store</th>
                <th className="py-2.5 px-3 font-semibold text-right">In Use</th>
                <th className="py-2.5 px-3 font-semibold text-right">Damaged</th>
                <th className="py-2.5 px-3 font-semibold text-right">Total</th>
                <th className="py-2.5 px-3 font-semibold text-right">Written Off</th>
                <th className="py-2.5 px-3 font-semibold text-right">Unit Value</th>
                <th className="py-2.5 px-3 font-semibold">Condition</th>
                {canRecordInventory && <th className="py-2.5 px-4 text-right font-semibold">Edit</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-slate-400">
                    No housekeeping items match your filter.
                  </td>
                </tr>
              ) : (
                filteredItems.map((it) => {
                  const lowStock = it.storeStock <= it.reorderLevel;
                  return (
                    <tr key={it.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4">
                        <p className="font-semibold text-[#0B192C]">{it.name}</p>
                        <p className="text-[11px] font-mono text-slate-500">
                          {it.code} · {it.location}
                        </p>
                      </td>
                      <td className="py-2.5 px-3 text-slate-600">{it.category}</td>
                      <td
                        className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold ${
                          lowStock ? 'text-rose-700' : 'text-emerald-700'
                        }`}
                      >
                        {it.storeStock} {it.unit}
                        {lowStock && (
                          <AlertTriangle className="inline w-3 h-3 ml-1 text-rose-600" />
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {it.inUseStock}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-amber-700">
                        {it.damagedStock}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-[#0B192C]">
                        {it.totalStock}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-500">
                        {it.writtenOffTotal}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {formatNgn(it.unitValueNgn)}
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`font-semibold ${
                            it.condition === 'Good'
                              ? 'text-emerald-700'
                              : it.condition === 'Fair'
                                ? 'text-amber-700'
                                : 'text-rose-700'
                          }`}
                        >
                          {it.condition}
                        </span>
                      </td>
                      {canRecordInventory && (
                        <td className="py-2.5 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => loadForEdit(it)}
                            className="px-2.5 py-1 border border-slate-300 rounded text-[11px] hover:bg-slate-100 cursor-pointer"
                          >
                            Edit
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Write-Off Approvals Queue */}
      {writeOffQueueSection}
    </div>
  );
};
