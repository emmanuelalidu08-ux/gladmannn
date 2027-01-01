import React, { useMemo, useState } from 'react';
import {
  Ban,
  CheckCircle2,
  CreditCard,
  FileSpreadsheet,
  Plus,
  Printer,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { api } from '../../lib/api';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import {
  formatLagosDateTime,
  formatNgn,
  getLagosToday,
  POS_TERMINAL_PROVIDERS,
} from '../../lib/format';
import type {
  ManagementStateSnapshot,
  PosTerminalProvider,
  SalesPointName,
  StaffUser,
} from '../../types/hotel';

interface PosCatalogAndVoidViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

type OutletFilter = 'All' | 'Main Restaurant' | 'Sky Lounge Bar' | 'Pool Bar' | 'Laundry Desk';

interface UnifiedCatalogItem {
  id: string;
  name: string;
  salesPoint: 'Main Restaurant' | 'Sky Lounge Bar' | 'Pool Bar' | 'Laundry Desk';
  department: string;
  category: string;
  priceNgn: number;
  active: boolean;
  linkedInventoryId?: string | null;
  linkedInventoryQty?: number;
}

export const PosCatalogAndVoidView: React.FC<PosCatalogAndVoidViewProps> = ({
  state,
  user,
  onRefresh,
}) => {
  const today = getLagosToday();
  const isAdmin = user.role === 'Super Administrator' || user.role === 'Administrator';
  const isAuditor = user.role === 'Auditor';
  const isSaleSource = (sourceType: string) =>
    sourceType === 'POS' || sourceType === 'Laundry' || sourceType === 'Front Desk';

  const [subTab, setSubTab] = useState<'catalog' | 'voids' | 'terminals'>('catalog');
  const [outletFilter, setOutletFilter] = useState<OutletFilter>('All');
  const [catalogSearch, setCatalogSearch] = useState('');
  const [voidStatusFilter, setVoidStatusFilter] = useState<string>('All');
  const [voidSourceFilter, setVoidSourceFilter] = useState<string>('All');

  // Add Item Form
  const [newItem, setNewItem] = useState({
    salesPoint: 'Main Restaurant' as 'Main Restaurant' | 'Sky Lounge Bar' | 'Pool Bar' | 'Laundry Desk',
    name: '',
    category: 'Nigerian Classics',
    priceNgn: 0,
    linkedInventoryId: '',
    linkedInventoryQty: 1,
    reason: '',
  });

  // Inline Remove / Restore confirmation state
  const [removingItemId, setRemovingItemId] = useState<string | null>(null);
  const [removeReason, setRemoveReason] = useState('');
  const [restoringItemId, setRestoringItemId] = useState<string | null>(null);
  const [restoreReason, setRestoreReason] = useState('');

  // Inline Admin Void Note state
  const [adminNotes, setAdminNotes] = useState<Record<string, string>>({});

  // Direct Flag for Void Form (POS / Laundry / Front Desk)
  const [directSourceType, setDirectSourceType] = useState<'POS' | 'Laundry' | 'Front Desk'>('POS');
  const [directSourceId, setDirectSourceId] = useState('');
  const [directFlagReason, setDirectFlagReason] = useState('');

  // New Terminal Registration Form
  const [termForm, setTermForm] = useState({
    terminalId: '',
    label: '',
    provider: 'Paystack Terminal' as PosTerminalProvider,
    salesPoint: 'Main Restaurant' as SalesPointName,
  });

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const unifiedItems = useMemo<UnifiedCatalogItem[]>(() => {
    const q = catalogSearch.trim().toLowerCase();
    const menuMapped: UnifiedCatalogItem[] = state.menuItems.map((m) => ({
      id: m.id,
      name: m.name,
      salesPoint: m.salesPoint,
      department: m.department,
      category: m.category,
      priceNgn: m.priceNgn,
      active: m.active !== false,
      linkedInventoryId: m.linkedInventoryId,
      linkedInventoryQty: m.linkedInventoryQty,
    }));
    const laundryMapped: UnifiedCatalogItem[] = state.laundryServices.map((l) => ({
      id: l.id,
      name: l.name,
      salesPoint: 'Laundry Desk',
      department: 'Laundry',
      category: l.category,
      priceNgn: l.priceNgn,
      active: l.active !== false,
    }));
    return [...menuMapped, ...laundryMapped].filter((it) => {
      if (outletFilter !== 'All' && it.salesPoint !== outletFilter) return false;
      if (q) {
        const hay = `${it.name} ${it.category} ${it.salesPoint} ${it.department}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [state.menuItems, state.laundryServices, outletFilter, catalogSearch]);

  const filteredLogs = useMemo(() => {
    return (state.posCatalogLogs || []).filter(
      (l) => outletFilter === 'All' || l.salesPoint === outletFilter
    );
  }, [state.posCatalogLogs, outletFilter]);

  const voidRequests = state.voidRequests || [];
  const filteredVoids = useMemo(() => {
    return voidRequests.filter((v) => {
      if (voidStatusFilter !== 'All' && v.status !== voidStatusFilter) return false;
      if (voidSourceFilter !== 'All' && v.sourceType !== voidSourceFilter) return false;
      return true;
    });
  }, [voidRequests, voidStatusFilter, voidSourceFilter]);

  const flaggableCandidates = useMemo(() => {
    if (directSourceType === 'POS') {
      return state.posOrders
        .filter((o) => o.voidStatus !== 'Voided' && o.voidStatus !== 'Flagged for Void')
        .slice(0, 40)
        .map((o) => ({
          id: o.id,
          label: `${o.orderRef} · ${o.salesPoint} (${o.tableOrRoom}) · ${formatNgn(o.totalNgn)} [${o.paymentMethod}]`,
        }));
    }
    if (directSourceType === 'Laundry') {
      return state.laundryOrders
        .filter((o) => o.voidStatus !== 'Voided' && o.voidStatus !== 'Flagged for Void')
        .slice(0, 40)
        .map((o) => ({
          id: o.id,
          label: `${o.orderRef} · ${o.guestName} · ${formatNgn(o.totalNgn)} [${o.paymentMethod}]`,
        }));
    }
    return state.folioEntries
      .filter((e) => e.voidStatus !== 'Voided' && e.voidStatus !== 'Flagged for Void')
      .slice(0, 40)
      .map((e) => ({
        id: e.id,
        label: `${e.transactionRef} · ${e.entryType} (${e.department}) · ${e.description} · ${formatNgn(e.amountNgn)}`,
      }));
  }, [directSourceType, state.posOrders, state.laundryOrders, state.folioEntries]);

  const handleAddCatalogItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setBusy(true);
    setFeedback(null);
    try {
      await api.addPosCatalogItem({
        salesPoint: newItem.salesPoint,
        name: newItem.name,
        category: newItem.category,
        priceNgn: newItem.priceNgn,
        linkedInventoryId:
          newItem.salesPoint !== 'Laundry Desk' && newItem.linkedInventoryId
            ? newItem.linkedInventoryId
            : undefined,
        linkedInventoryQty:
          newItem.salesPoint !== 'Laundry Desk' && newItem.linkedInventoryId
            ? newItem.linkedInventoryQty
            : undefined,
        reason: newItem.reason.trim() || undefined,
      });
      await onRefresh();
      setNewItem((prev) => ({ ...prev, name: '', priceNgn: 0, linkedInventoryId: '', reason: '' }));
      setFeedback({ type: 'ok', text: `Added "${newItem.name}" to ${newItem.salesPoint}.` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to add item.' });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmRemove = async (item: UnifiedCatalogItem) => {
    if (!removeReason.trim() || removeReason.trim().length < 3) {
      setFeedback({ type: 'err', text: 'Provide a clear reason (min 3 chars) before removing this item.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await api.removePosCatalogItem(item.id, removeReason.trim());
      await onRefresh();
      setRemovingItemId(null);
      setRemoveReason('');
      setFeedback({
        type: 'ok',
        text: `Removed "${item.name}" from ${item.salesPoint} and recorded actor & reason in catalog audit log.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to remove item.' });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmRestore = async (item: UnifiedCatalogItem) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.restorePosCatalogItem(item.id, restoreReason.trim() || 'Restored to active catalog');
      await onRefresh();
      setRestoringItemId(null);
      setRestoreReason('');
      setFeedback({ type: 'ok', text: `Restored "${item.name}" to ${item.salesPoint}.` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to restore item.' });
    } finally {
      setBusy(false);
    }
  };

  const handleResolveVoid = async (
    id: string,
    sourceType: string,
    decision: 'Voided' | 'Rejected'
  ) => {
    const isSale = isSaleSource(sourceType);
    if (isSale && !isAdmin) return;
    if (!isSale && !isAuditor) return;
    const note = (adminNotes[id] || '').trim();
    if (decision === 'Rejected' && note.length < 3) {
      setFeedback({
        type: 'err',
        text: 'Enter a rejection comment (minimum 3 characters) before rejecting this flag.',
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
      await onRefresh();
      setFeedback({
        type: 'ok',
        text:
          decision === 'Voided'
            ? `${isSale ? 'Finance Void' : 'Audit Void'} ${res.voidRequest.voidRef} executed (${res.voidRequest.sourceRef}). Ledger & audit records updated.`
            : `Flag ${res.voidRequest.voidRef} rejected and record kept active.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to resolve void request.' });
    } finally {
      setBusy(false);
    }
  };

  const handleDirectFlag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!directSourceId || directFlagReason.trim().length < 4) {
      setFeedback({ type: 'err', text: 'Select a transaction and enter the department reason (min 4 chars).' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.createVoidRequest({
        sourceType: directSourceType,
        sourceId: directSourceId,
        flagReason: directFlagReason.trim(),
      });
      await onRefresh();
      setDirectSourceId('');
      setDirectFlagReason('');
      setFeedback({
        type: 'ok',
        text: `Transaction flagged for void (${res.voidRequest.voidRef}). Ready for Admin review below.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to flag transaction.' });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateTerminal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.createPosTerminal(termForm);
      await onRefresh();
      setTermForm({ terminalId: '', label: '', provider: 'Paystack Terminal', salesPoint: 'Main Restaurant' });
      setFeedback({
        type: 'ok',
        text: `Registered terminal ${res.terminal.terminalId} (${res.terminal.provider}) at ${res.terminal.salesPoint}.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to register terminal.' });
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateTerminal = async (id: string, patch: Record<string, unknown>, label: string) => {
    if (!isAdmin) return;
    setBusy(true);
    setFeedback(null);
    try {
      await api.updatePosTerminal(id, patch);
      await onRefresh();
      setFeedback({ type: 'ok', text: label });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Terminal update failed.' });
    } finally {
      setBusy(false);
    }
  };

  const pendingVoidCount = voidRequests.filter((v) => v.status === 'Pending Void').length;
  const pendingSaleVoidCount = voidRequests.filter(
    (v) => v.status === 'Pending Void' && isSaleSource(v.sourceType)
  ).length;
  const pendingNonSaleVoidCount = voidRequests.filter(
    (v) => v.status === 'Pending Void' && !isSaleSource(v.sourceType)
  ).length;
  const executedVoids = voidRequests.filter((v) => v.status === 'Voided');
  const executedVoidValue = executedVoids.reduce((s, v) => s + v.amountNgn, 0);
  const voidedGrns = useMemo(
    () => (state.goodsReceivedNotes || []).filter((g) => g.status === 'Voided'),
    [state.goodsReceivedNotes]
  );

  return (
    <div className="space-y-6">
      {/* Header & Sub-Tabs */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-[#0B192C]">
            All-POS Catalog Governance, Transaction Voids &amp; Payment Terminals
          </h2>
          <p className="text-xs text-slate-500">
            Central control across Main Restaurant, Sky Lounge Bar, Pool Bar, Laundry Desk, and Front Desk.
            {!isAdmin && ' View-only audit oversight mode.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-md">
          <button
            type="button"
            onClick={() => setSubTab('catalog')}
            className={`px-3 py-1.5 rounded text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === 'catalog' ? 'bg-[#0B192C] text-white' : 'text-slate-600 hover:text-[#0B192C]'
            }`}
          >
            POS Catalog &amp; Removal Logs ({filteredLogs.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('voids')}
            className={`px-3 py-1.5 rounded text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === 'voids' ? 'bg-[#0B192C] text-white' : 'text-slate-600 hover:text-[#0B192C]'
            }`}
          >
            Transaction Voids {pendingVoidCount > 0 ? `(${pendingVoidCount} pending)` : `(${voidRequests.length})`}
          </button>
          <button
            type="button"
            onClick={() => setSubTab('terminals')}
            className={`px-3 py-1.5 rounded text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === 'terminals' ? 'bg-[#0B192C] text-white' : 'text-slate-600 hover:text-[#0B192C]'
            }`}
          >
            POS Terminal Systems ({(state.posTerminals || []).length})
          </button>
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

      {/* TAB 1: ALL-POS CATALOG MANAGEMENT & IMMUTABLE REMOVAL LOG */}
      {subTab === 'catalog' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              {(['All', 'Main Restaurant', 'Sky Lounge Bar', 'Pool Bar', 'Laundry Desk'] as OutletFilter[]).map(
                (out) => (
                  <button
                    key={out}
                    type="button"
                    onClick={() => setOutletFilter(out)}
                    className={`px-3 py-1.5 rounded border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                      outletFilter === out
                        ? 'bg-[#0B192C] border-[#0B192C] text-white'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {out}
                  </button>
                )
              )}
            </div>

            <input
              type="text"
              value={catalogSearch}
              onChange={(e) => setCatalogSearch(e.target.value)}
              placeholder="Search POS items or categories..."
              className="h-9 px-3 border border-slate-300 rounded w-64 text-xs"
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Catalog Items List */}
            <div className={`${isAdmin ? 'lg:col-span-8' : 'lg:col-span-12'} bg-white border border-slate-200 rounded-lg p-5`}>
              <h3 className="text-sm font-semibold text-[#0B192C] mb-3">
                All Points of Sale Items ({unifiedItems.length})
              </h3>
              <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="bg-[#F8F9FA] border-b border-slate-200 text-left text-slate-600 sticky top-0">
                    <tr>
                      <th className="py-2.5 px-3">Item Name</th>
                      <th className="py-2.5 px-3">Sales Point</th>
                      <th className="py-2.5 px-3">Category</th>
                      <th className="py-2.5 px-3 text-right">Price</th>
                      <th className="py-2.5 px-3">Status</th>
                      {isAdmin && <th className="py-2.5 px-3 text-right">Action</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {unifiedItems.map((item) => (
                      <React.Fragment key={item.id}>
                        <tr className={`h-11 ${!item.active ? 'bg-slate-50 text-slate-400' : ''}`}>
                          <td className="py-2 px-3 font-medium text-[#0B192C]">
                            <span className={!item.active ? 'line-through text-slate-400' : ''}>
                              {item.name}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-slate-600">{item.salesPoint}</td>
                          <td className="py-2 px-3 text-slate-600">{item.category}</td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold">
                            {formatNgn(item.priceNgn)}
                          </td>
                          <td className="py-2 px-3 font-semibold">
                            {item.active ? (
                              <span className="text-emerald-700">Active</span>
                            ) : (
                              <span className="text-rose-700">Removed</span>
                            )}
                          </td>
                          {isAdmin && (
                            <td className="py-2 px-3 text-right whitespace-nowrap">
                              {item.active ? (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => {
                                    setRemovingItemId(removingItemId === item.id ? null : item.id);
                                    setRestoringItemId(null);
                                    setRemoveReason('');
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 border border-rose-200 text-rose-700 rounded text-[11px] font-medium hover:bg-rose-50 cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  Remove
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => {
                                    setRestoringItemId(restoringItemId === item.id ? null : item.id);
                                    setRemovingItemId(null);
                                    setRestoreReason('');
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 border border-emerald-300 text-emerald-800 rounded text-[11px] font-medium hover:bg-emerald-50 cursor-pointer"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  Restore
                                </button>
                              )}
                            </td>
                          )}
                        </tr>
                        {isAdmin && removingItemId === item.id && (
                          <tr className="bg-rose-50/70">
                            <td colSpan={6} className="p-3">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="font-semibold text-rose-900">
                                  Mandatory Removal Reason ({user.name}):
                                </span>
                                <input
                                  type="text"
                                  value={removeReason}
                                  onChange={(e) => setRemoveReason(e.target.value)}
                                  placeholder="e.g. Discontinued seasonal dish, supplier out of stock..."
                                  className="flex-1 min-w-[220px] h-8 px-2.5 border border-rose-300 rounded bg-white text-xs"
                                />
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleConfirmRemove(item)}
                                  className="h-8 px-3 bg-rose-700 text-white font-semibold rounded whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  Confirm Removal &amp; Log
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setRemovingItemId(null)}
                                  className="h-8 px-2.5 text-slate-600 cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                        {isAdmin && restoringItemId === item.id && (
                          <tr className="bg-emerald-50/70">
                            <td colSpan={6} className="p-3">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="font-semibold text-emerald-900">Restore Note:</span>
                                <input
                                  type="text"
                                  value={restoreReason}
                                  onChange={(e) => setRestoreReason(e.target.value)}
                                  placeholder="Optional reason for restoring item..."
                                  className="flex-1 min-w-[200px] h-8 px-2.5 border border-emerald-300 rounded bg-white text-xs"
                                />
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleConfirmRestore(item)}
                                  className="h-8 px-3 bg-emerald-700 text-white font-semibold rounded whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  Confirm Restore
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setRestoringItemId(null)}
                                  className="h-8 px-2.5 text-slate-600 cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Add New POS / Laundry Item Form */}
            {isAdmin && (
              <form
                onSubmit={handleAddCatalogItem}
                className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs"
              >
                <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
                  <Plus className="w-4 h-4 text-[#A8802B]" />
                  <h3 className="text-sm font-semibold text-[#0B192C]">Add Item to POS</h3>
                </div>

                <div>
                  <label className="block text-slate-600 mb-1">Target Point of Sale</label>
                  <select
                    value={newItem.salesPoint}
                    onChange={(e) => {
                      const sp = e.target.value as typeof newItem.salesPoint;
                      setNewItem({
                        ...newItem,
                        salesPoint: sp,
                        category:
                          sp === 'Laundry Desk'
                            ? 'Wash & Fold'
                            : sp === 'Main Restaurant'
                              ? 'Nigerian Classics'
                              : 'Cocktails',
                      });
                    }}
                    className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white"
                  >
                    <option value="Main Restaurant">Main Restaurant</option>
                    <option value="Sky Lounge Bar">Sky Lounge Bar</option>
                    <option value="Pool Bar">Pool Bar</option>
                    <option value="Laundry Desk">Laundry Desk</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-600 mb-1">Item / Service Name</label>
                  <input
                    type="text"
                    required
                    value={newItem.name}
                    onChange={(e) => setNewItem({ ...newItem, name: e.target.value })}
                    placeholder={
                      newItem.salesPoint === 'Laundry Desk'
                        ? 'e.g. Agbada Three-Piece Valet'
                        : 'e.g. Lagos Chapman Pitcher'
                    }
                    className="w-full h-9 px-2.5 border border-slate-300 rounded"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-slate-600 mb-1">Category</label>
                    {newItem.salesPoint === 'Laundry Desk' ? (
                      <select
                        value={newItem.category}
                        onChange={(e) => setNewItem({ ...newItem, category: e.target.value })}
                        className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                      >
                        <option value="Wash & Fold">Wash &amp; Fold</option>
                        <option value="Dry Clean">Dry Clean</option>
                        <option value="Express Press">Express Press</option>
                      </select>
                    ) : (
                      <input
                        type="text"
                        required
                        value={newItem.category}
                        onChange={(e) => setNewItem({ ...newItem, category: e.target.value })}
                        placeholder="Cocktails / Mains"
                        className="w-full h-9 px-2.5 border border-slate-300 rounded"
                      />
                    )}
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Price (₦)</label>
                    <input
                      type="number"
                      min={1}
                      required
                      value={newItem.priceNgn || ''}
                      onChange={(e) => setNewItem({ ...newItem, priceNgn: Number(e.target.value) })}
                      className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono"
                    />
                  </div>
                </div>

                {newItem.salesPoint !== 'Laundry Desk' && (
                  <div className="grid grid-cols-3 gap-2">
                    <div className="col-span-2">
                      <label className="block text-slate-600 mb-1">Linked Inventory (Optional)</label>
                      <select
                        value={newItem.linkedInventoryId}
                        onChange={(e) => setNewItem({ ...newItem, linkedInventoryId: e.target.value })}
                        className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                      >
                        <option value="">No stock auto-deduction</option>
                        {state.inventoryItems.map((inv) => (
                          <option key={inv.id} value={inv.id}>
                            {inv.name} ({inv.department})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-600 mb-1">Qty / Sale</label>
                      <input
                        type="number"
                        min={1}
                        disabled={!newItem.linkedInventoryId}
                        value={newItem.linkedInventoryQty}
                        onChange={(e) =>
                          setNewItem({ ...newItem, linkedInventoryQty: Number(e.target.value) })
                        }
                        className="w-full h-9 px-2 border border-slate-300 rounded font-mono disabled:bg-slate-100"
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-slate-600 mb-1">Addition Reason / Memo</label>
                  <input
                    type="text"
                    value={newItem.reason}
                    onChange={(e) => setNewItem({ ...newItem, reason: e.target.value })}
                    placeholder="e.g. Executive chef weekend special"
                    className="w-full h-9 px-2.5 border border-slate-300 rounded"
                  />
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full h-10 bg-[#0B192C] hover:bg-[#132844] text-white font-semibold rounded cursor-pointer"
                >
                  Add Item to {newItem.salesPoint}
                </button>
              </form>
            )}
          </div>

          {/* Immutable Catalog Add / Removal Audit Log */}
          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  POS Catalog Addition &amp; Removal Log ({filteredLogs.length})
                </h3>
                <p className="text-xs text-slate-500">
                  Every removed or added POS item records the responsible administrator and mandatory reason.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    printDocument({
                      format: 'invoice',
                      title: 'POS Catalog Additions & Removals Log',
                      docRef: `CATLOG-${today}`,
                      issuedBy: user.name,
                      meta: [{ label: 'Outlet Scope', value: outletFilter }],
                      columns: [
                        { header: 'Log Ref' },
                        { header: 'Action' },
                        { header: 'Outlet' },
                        { header: 'Item' },
                        { header: 'Actor' },
                        { header: 'Reason' },
                      ],
                      rows: filteredLogs.map((l) => [
                        l.logRef,
                        l.action,
                        l.salesPoint,
                        `${l.itemName} (${formatNgn(l.priceNgn)})`,
                        `${l.actorName} (${l.actorRole})`,
                        l.reason,
                      ]),
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print Log
                </button>
                <button
                  type="button"
                  onClick={() =>
                    exportToExcel(
                      `gladmann_pos_catalog_logs_${today}`,
                      'Catalog Audit Log',
                      [
                        { header: 'Log Ref', value: (l) => l.logRef },
                        { header: 'Timestamp', value: (l) => formatLagosDateTime(l.createdAt) },
                        { header: 'Action', value: (l) => l.action },
                        { header: 'Sales Point', value: (l) => l.salesPoint },
                        { header: 'Department', value: (l) => l.department },
                        { header: 'Item Name', value: (l) => l.itemName },
                        { header: 'Category', value: (l) => l.category },
                        { header: 'Price (NGN)', value: (l) => l.priceNgn },
                        { header: 'Actor Name', value: (l) => l.actorName },
                        { header: 'Actor Role', value: (l) => l.actorRole },
                        { header: 'Reason', value: (l) => l.reason },
                      ],
                      filteredLogs
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                  Export Excel
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-slate-500">
                    <th className="py-2.5 pr-3">Log Ref / Time</th>
                    <th className="py-2.5 pr-3">Action</th>
                    <th className="py-2.5 pr-3">Sales Point</th>
                    <th className="py-2.5 pr-3">Item &amp; Price</th>
                    <th className="py-2.5 pr-3">Who Acted</th>
                    <th className="py-2.5">Mandatory Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredLogs.map((log) => (
                    <tr key={log.id} className="h-10">
                      <td className="py-2 pr-3 font-mono text-slate-600">
                        <span className="font-semibold text-[#0B192C]">{log.logRef}</span>
                        <span className="block text-[10px] text-slate-400">
                          {formatLagosDateTime(log.createdAt)}
                        </span>
                      </td>
                      <td
                        className={`py-2 pr-3 font-semibold ${
                          log.action === 'Removed'
                            ? 'text-rose-700'
                            : log.action === 'Added'
                              ? 'text-emerald-700'
                              : 'text-sky-700'
                        }`}
                      >
                        {log.action}
                      </td>
                      <td className="py-2 pr-3 text-slate-700">{log.salesPoint}</td>
                      <td className="py-2 pr-3">
                        <span className="font-medium text-[#0B192C]">{log.itemName}</span>
                        <span className="block text-[11px] font-mono text-slate-500">
                          {log.category} · {formatNgn(log.priceNgn)}
                        </span>
                      </td>
                      <td className="py-2 pr-3">
                        <span className="font-medium text-[#0B192C]">{log.actorName}</span>
                        <span className="block text-[11px] text-slate-500">{log.actorRole}</span>
                      </td>
                      <td className="py-2 text-slate-700">{log.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: ALL-POS TRANSACTION VOID QUEUE & REGISTER */}
      {subTab === 'voids' && (
        <div className="space-y-6">
          {/* Summary Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 text-xs">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-slate-500">Pending Sales Finance Voids</p>
              <p className="text-xl font-bold font-mono tabular-nums text-rose-700 mt-0.5">
                {pendingSaleVoidCount}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                Accountant (Admin) approval
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-slate-500">Pending Non-Sale Audit Voids</p>
              <p className="text-xl font-bold font-mono tabular-nums text-amber-700 mt-0.5">
                {pendingNonSaleVoidCount}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                Auditor approval only
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-slate-500">Executed Voids (All Channels)</p>
              <p className="text-xl font-bold font-mono tabular-nums text-[#0B192C] mt-0.5">
                {executedVoids.length} · {formatNgn(executedVoidValue)}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                Visible to both Accountant &amp; Auditor
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-slate-500">Voided GRNs</p>
              <p className="text-xl font-bold font-mono tabular-nums text-[#0B192C] mt-0.5">
                {voidedGrns.length}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                Reversed in Central Store
              </p>
            </div>
          </div>

          {/* Direct Department Flag Form (for Admin/Supervisor testing or quick flagging) */}
          {isAdmin && (
            <form
              onSubmit={handleDirectFlag}
              className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
                <div>
                  <h3 className="text-sm font-semibold text-[#0B192C]">
                    Flag Any Sales Point Transaction for Voiding
                  </h3>
                  <p className="text-xs text-slate-500">
                    Departments also flag orders directly inside Restaurant/Bar POS, Laundry Desk, and Guest Folios.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                <div className="md:col-span-2">
                  <label className="block text-slate-600 mb-1">Sales Channel</label>
                  <select
                    value={directSourceType}
                    onChange={(e) => {
                      setDirectSourceType(e.target.value as 'POS' | 'Laundry' | 'Front Desk');
                      setDirectSourceId('');
                    }}
                    className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                  >
                    <option value="POS">Restaurant &amp; Bar POS</option>
                    <option value="Laundry">Laundry Desk</option>
                    <option value="Front Desk">Front Desk Folio</option>
                  </select>
                </div>
                <div className="md:col-span-4">
                  <label className="block text-slate-600 mb-1">Transaction Record</label>
                  <select
                    value={directSourceId}
                    onChange={(e) => setDirectSourceId(e.target.value)}
                    className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                  >
                    <option value="">Select active transaction...</option>
                    {flaggableCandidates.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="md:col-span-4">
                  <label className="block text-slate-600 mb-1">Department Flag Reason (Mandatory)</label>
                  <input
                    type="text"
                    required
                    value={directFlagReason}
                    onChange={(e) => setDirectFlagReason(e.target.value)}
                    placeholder="e.g. Waiter punched duplicate order / Wrong card settlement..."
                    className="w-full h-9 px-2.5 border border-slate-300 rounded"
                  />
                </div>
                <div className="md:col-span-2 flex items-end">
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full h-9 bg-[#0B192C] text-white font-semibold rounded whitespace-nowrap cursor-pointer"
                  >
                    Flag for Void
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Void Queue & Register */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={voidStatusFilter}
                  onChange={(e) => setVoidStatusFilter(e.target.value)}
                  className="h-9 px-2.5 border border-slate-300 rounded bg-white"
                >
                  <option value="All">All Void Statuses</option>
                  <option value="Pending Void">Pending Void</option>
                  <option value="Voided">Voided</option>
                  <option value="Rejected">Rejected</option>
                </select>
                <select
                  value={voidSourceFilter}
                  onChange={(e) => setVoidSourceFilter(e.target.value)}
                  className="h-9 px-2.5 border border-slate-300 rounded bg-white"
                >
                  <option value="All">All Channels (Sales &amp; Non-Sales)</option>
                  <option value="POS">Restaurant &amp; Bar POS (Finance Void)</option>
                  <option value="Laundry">Laundry Desk (Finance Void)</option>
                  <option value="Front Desk">Front Desk Folio (Finance Void)</option>
                  <option value="Inventory">Central/Dept Inventory (Audit Void)</option>
                  <option value="Maintenance Store">Maintenance Store (Audit Void)</option>
                  <option value="Housekeeping Inventory">Housekeeping Inventory (Audit Void)</option>
                  <option value="Fuel Ledger">Fuel Ledger (Audit Void)</option>
                </select>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    printDocument({
                      format: 'invoice',
                      title: 'All-POS Void & Reversal Audit Register',
                      docRef: `VOID-REG-${today}`,
                      issuedBy: user.name,
                      meta: [
                        { label: 'Pending Flags', value: String(pendingVoidCount) },
                        { label: 'Executed Voids', value: `${executedVoids.length} (${formatNgn(executedVoidValue)})` },
                      ],
                      columns: [
                        { header: 'Void Ref' },
                        { header: 'Source' },
                        { header: 'Sales Point' },
                        { header: 'Amount (₦)', align: 'right' },
                        { header: 'Dept Reason' },
                        { header: 'Admin Note' },
                        { header: 'Status' },
                      ],
                      rows: filteredVoids.map((v) => [
                        v.voidRef,
                        `${v.sourceType} ${v.sourceRef}`,
                        v.salesPoint,
                        formatNgn(v.amountNgn),
                        `${v.flaggedByName}: ${v.flagReason}`,
                        v.adminNote || '—',
                        v.status,
                      ]),
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print Void Register
                </button>
                <button
                  type="button"
                  onClick={() =>
                    exportToExcel(
                      `gladmann_void_register_${today}`,
                      'Void Register',
                      [
                        { header: 'Void Ref', value: (v) => v.voidRef },
                        { header: 'Channel', value: (v) => v.sourceType },
                        { header: 'Source Ref', value: (v) => v.sourceRef },
                        { header: 'Department', value: (v) => v.department },
                        { header: 'Sales Point', value: (v) => v.salesPoint },
                        { header: 'Amount (NGN)', value: (v) => v.amountNgn },
                        { header: 'Payment Method', value: (v) => v.paymentMethod },
                        { header: 'Flagged By', value: (v) => `${v.flaggedByName} (${v.flaggedByRole})` },
                        { header: 'Department Reason', value: (v) => v.flagReason },
                        { header: 'Status', value: (v) => v.status },
                        { header: 'Admin Note', value: (v) => v.adminNote || '' },
                        { header: 'Reviewed By', value: (v) => v.reviewedByName || '' },
                      ],
                      filteredVoids
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                  Export Excel
                </button>
              </div>
            </div>

            {filteredVoids.length === 0 ? (
              <p className="text-xs text-slate-500 py-8 text-center">
                No void requests match your current filters.
              </p>
            ) : (
              <div className="space-y-3">
                {filteredVoids.map((vr) => {
                  const isSale = isSaleSource(vr.sourceType);
                  const canAct =
                    vr.status === 'Pending Void' &&
                    ((isSale && isAdmin) || (!isSale && isAuditor));
                  return (
                    <div
                      key={vr.id}
                      className="border border-slate-200 rounded-md p-4 bg-[#F8F9FA] text-xs space-y-2.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2 font-mono text-slate-600">
                            <span className="font-bold text-[#0B192C]">{vr.voidRef}</span>
                            <span aria-hidden="true">·</span>
                            <span>{vr.sourceType} {vr.sourceRef}</span>
                            <span aria-hidden="true">·</span>
                            <span>{vr.salesPoint}</span>
                            <span aria-hidden="true">·</span>
                            <span>{formatLagosDateTime(vr.createdAt)}</span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 mt-1">
                            <p className="text-sm font-bold text-[#0B192C] font-mono tabular-nums">
                              {formatNgn(vr.amountNgn)}{' '}
                              <span className="font-sans text-xs font-normal text-slate-600">
                                ({vr.paymentMethod})
                              </span>
                            </p>
                            <span
                              className={`text-[10px] font-semibold px-2 py-0.5 border rounded ${
                                isSale
                                  ? 'bg-rose-50 border-rose-200 text-rose-800'
                                  : 'bg-amber-50 border-amber-200 text-amber-800'
                              }`}
                            >
                              {isSale
                                ? 'Finance Void · Accountant'
                                : 'Audit Void · Auditor'}
                            </span>
                          </div>
                        </div>
                        <span
                          className={`px-2.5 py-1 border rounded text-[11px] font-semibold ${
                            vr.status === 'Voided'
                              ? 'bg-rose-50 border-rose-200 text-rose-800'
                              : vr.status === 'Rejected'
                                ? 'bg-slate-100 border-slate-300 text-slate-700'
                                : 'bg-amber-50 border-amber-200 text-amber-800'
                          }`}
                        >
                          {vr.status}
                        </span>
                      </div>

                      <div className="bg-white border border-slate-200 rounded p-3 space-y-1">
                        <p className="text-slate-700">
                          <strong className="text-[#0B192C]">Department Flag Reason:</strong> {vr.flagReason}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          Flagged by {vr.flaggedByName} ({vr.flaggedByRole})
                        </p>
                        {vr.status !== 'Pending Void' && (
                          <p className="text-slate-700 pt-1 border-t border-slate-100">
                            <strong className="text-[#0B192C]">Decision Note:</strong>{' '}
                            {vr.adminNote || 'No note attached'} ·{' '}
                            <span className="text-slate-500">
                              {vr.reviewedByName} ({vr.reviewedByRole}) · {formatLagosDateTime(vr.resolvedAt)}
                            </span>
                          </p>
                        )}
                      </div>

                      {canAct ? (
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <input
                            type="text"
                            value={adminNotes[vr.id] || ''}
                            onChange={(e) => setAdminNotes({ ...adminNotes, [vr.id]: e.target.value })}
                            placeholder={
                              isSale
                                ? 'Accountant note (mandatory on reject)...'
                                : 'Auditor verification comment (mandatory on reject)...'
                            }
                            className="flex-1 min-w-[240px] h-9 px-3 border border-slate-300 rounded bg-white text-xs"
                          />
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleResolveVoid(vr.id, vr.sourceType, 'Voided')}
                            className="inline-flex items-center gap-1.5 h-9 px-3.5 bg-rose-700 hover:bg-rose-800 text-white font-semibold rounded whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <Ban className="w-3.5 h-3.5" />
                            {isSale ? 'Execute Finance Void' : 'Approve Audit Void'}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleResolveVoid(vr.id, vr.sourceType, 'Rejected')}
                            className="inline-flex items-center gap-1.5 h-9 px-3 border border-slate-300 bg-white hover:bg-slate-50 text-[#0B192C] font-semibold rounded whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                            Reject Flag
                          </button>
                        </div>
                      ) : vr.status === 'Pending Void' ? (
                        <p className="text-[11px] text-slate-500 italic">
                          {isSale
                            ? 'Awaiting Accountant (Administrator) for Finance Void decision.'
                            : 'Awaiting Internal Auditor for Audit Void decision.'}
                        </p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {voidedGrns.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Voided Goods Received Notes ({voidedGrns.length})
                </h3>
                <p className="text-xs text-slate-500">
                  Shared audit visibility of GRNs reversed by Internal Audit across Central Store.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-left text-slate-500">
                      <th className="py-2 pr-3">GRN #</th>
                      <th className="py-2 pr-3">Supplier</th>
                      <th className="py-2 pr-3 text-right">Value</th>
                      <th className="py-2 pr-3">Reason</th>
                      <th className="py-2">Auditor Decision</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {voidedGrns.map((grn) => (
                      <tr key={grn.id}>
                        <td className="py-2 pr-3 font-mono font-semibold text-rose-700">
                          {grn.grnNumber}
                        </td>
                        <td className="py-2 pr-3 text-slate-700">{grn.supplierName}</td>
                        <td className="py-2 pr-3 text-right font-mono tabular-nums font-semibold">
                          {formatNgn(grn.totalValueNgn)}
                        </td>
                        <td className="py-2 pr-3 text-slate-600">
                          {grn.voidRequest?.reason || 'Store void request'}
                        </td>
                        <td className="py-2 text-slate-600">
                          {grn.voidResolution?.actorName || 'Auditor'}
                          {grn.voidResolution?.comment ? ` — ${grn.voidResolution.comment}` : ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: POS TERMINAL PAYMENT SYSTEMS */}
      {subTab === 'terminals' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className={`${isAdmin ? 'lg:col-span-8' : 'lg:col-span-12'} bg-white border border-slate-200 rounded-lg p-5`}>
            <div className="flex items-center justify-between gap-2 mb-3">
              <div>
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Integrated POS Card Payment Terminals
                </h3>
                <p className="text-xs text-slate-500">
                  Live hardware status, daily batch volume, and NIBSS/Paystack terminal mapping across sales points.
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-slate-500">
                    <th className="py-2.5 pr-3">Terminal ID</th>
                    <th className="py-2.5 pr-3">Station Label</th>
                    <th className="py-2.5 pr-3">Provider</th>
                    <th className="py-2.5 pr-3">Sales Point</th>
                    <th className="py-2.5 pr-3 text-right">Today Tx</th>
                    <th className="py-2.5 pr-3 text-right">Today Volume</th>
                    <th className="py-2.5 pr-3">Status</th>
                    {isAdmin && <th className="py-2.5 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(state.posTerminals || []).map((term) => (
                    <tr key={term.id} className="h-12">
                      <td className="py-2 pr-3 font-mono font-bold text-[#0B192C]">{term.terminalId}</td>
                      <td className="py-2 pr-3 font-medium text-[#0B192C]">{term.label}</td>
                      <td className="py-2 pr-3 text-slate-600">{term.provider}</td>
                      <td className="py-2 pr-3 text-slate-700">{term.salesPoint}</td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums">
                        {term.settledCountToday}
                      </td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums font-semibold text-[#0B192C]">
                        {formatNgn(term.settledVolumeTodayNgn)}
                      </td>
                      <td className="py-2 pr-3 font-semibold">
                        <span
                          className={
                            term.status === 'Online' ? 'text-emerald-700' : 'text-amber-700'
                          }
                        >
                          {term.status}
                        </span>
                      </td>
                      {isAdmin && (
                        <td className="py-2 text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              handleUpdateTerminal(
                                term.id,
                                { status: term.status === 'Online' ? 'Maintenance' : 'Online' },
                                `${term.terminalId} marked ${term.status === 'Online' ? 'Maintenance' : 'Online'}.`
                              )
                            }
                            className="px-2.5 py-1 border border-slate-300 rounded text-[11px] hover:bg-slate-50 cursor-pointer"
                          >
                            {term.status === 'Online' ? 'Set Maintenance' : 'Bring Online'}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              handleUpdateTerminal(
                                term.id,
                                { resetBatch: true },
                                `Closed EOD batch for ${term.terminalId}.`
                              )
                            }
                            className="px-2.5 py-1 bg-[#0B192C] text-white rounded text-[11px] font-medium hover:bg-[#132844] cursor-pointer"
                          >
                            Close EOD Batch
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {isAdmin && (
            <form
              onSubmit={handleCreateTerminal}
              className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs"
            >
              <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
                <CreditCard className="w-4 h-4 text-[#A8802B]" />
                <h3 className="text-sm font-semibold text-[#0B192C]">Register POS Terminal</h3>
              </div>

              <div>
                <label className="block text-slate-600 mb-1">NIBSS / Acquirer Terminal ID</label>
                <input
                  type="text"
                  required
                  value={termForm.terminalId}
                  onChange={(e) => setTermForm({ ...termForm, terminalId: e.target.value.toUpperCase() })}
                  placeholder="e.g. TID-2055"
                  className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono"
                />
              </div>

              <div>
                <label className="block text-slate-600 mb-1">Station Label</label>
                <input
                  type="text"
                  required
                  value={termForm.label}
                  onChange={(e) => setTermForm({ ...termForm, label: e.target.value })}
                  placeholder="e.g. Restaurant Counter #2"
                  className="w-full h-9 px-2.5 border border-slate-300 rounded"
                />
              </div>

              <div>
                <label className="block text-slate-600 mb-1">Payment System Provider</label>
                <select
                  value={termForm.provider}
                  onChange={(e) => setTermForm({ ...termForm, provider: e.target.value as PosTerminalProvider })}
                  className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                >
                  {POS_TERMINAL_PROVIDERS.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-slate-600 mb-1">Assigned Sales Point</label>
                <select
                  value={termForm.salesPoint}
                  onChange={(e) => setTermForm({ ...termForm, salesPoint: e.target.value as SalesPointName })}
                  className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                >
                  <option value="Front Desk">Front Desk</option>
                  <option value="Main Restaurant">Main Restaurant</option>
                  <option value="Sky Lounge Bar">Sky Lounge Bar</option>
                  <option value="Pool Bar">Pool Bar</option>
                  <option value="Laundry Desk">Laundry Desk</option>
                </select>
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full h-10 bg-[#0B192C] hover:bg-[#132844] text-white font-semibold rounded cursor-pointer"
              >
                Register Payment Terminal
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
};
