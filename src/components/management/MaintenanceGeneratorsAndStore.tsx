import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Fuel,
  Gauge,
  Package,
  Plus,
  Zap,
} from 'lucide-react';
import { api } from '../../lib/api';
import { formatLagosDateTime, formatNgn, getLagosToday } from '../../lib/format';
import type {
  FuelLedgerEntry,
  GeneratorAsset,
  MaintenanceStoreCategory,
  MaintenanceStoreItem,
  ManagementStateSnapshot,
  StaffUser,
} from '../../types/hotel';

interface MaintenanceGeneratorsAndStoreProps {
  mode: 'generators' | 'store';
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
  /** When true (inside Audit Dashboard), enables Add/Edit Generator and Edit Store Item controls exclusively for Auditor. */
  auditMode?: boolean;
}

const STORE_CATEGORIES: MaintenanceStoreCategory[] = [
  'Hardware',
  'Fuel',
  'Gas',
  'Electrical',
  'Plumbing',
  'HVAC & Cooling',
  'Paints & Civil',
  'Tools',
  'Spare Parts',
  'Other',
];

export const MaintenanceGeneratorsAndStore: React.FC<MaintenanceGeneratorsAndStoreProps> = ({
  mode,
  state,
  user,
  onRefresh,
  auditMode = false,
}) => {
  const today = getLagosToday();
  const isAuditor = user.role === 'Auditor';
  const canManageRegistry = auditMode && isAuditor;
  const canEdit =
    !auditMode &&
    (user.role === 'Super Administrator' ||
      user.role === 'Administrator' ||
      user.role === 'General Manager' ||
      (user.role === 'Supervisor' && user.supervisorUnit === 'Maintenance & Utilities'));

  const generators = state.generators || [];
  const fuelLedger = state.fuelLedger || [];
  const centralTank = state.centralFuelTankLiters ?? 0;

  const storeItems = state.maintenanceStoreItems || [];
  const storeMovements = state.maintenanceStoreMovements || [];
  const approvedMprs = (state.maintenancePurchaseRequests || []).filter(
    (m) => m.status === 'Approved'
  );

  // Generator forms
  const [showAddGen, setShowAddGen] = useState(false);
  const [genForm, setGenForm] = useState({
    name: '',
    ratedCapacityKva: 100,
    fuelConsumptionLph: 18,
    tankCapacityLiters: 500,
    currentTankLiters: 0,
    status: 'Standby' as GeneratorAsset['status'],
    notes: '',
  });
  const [fuelAction, setFuelAction] = useState<'Received' | 'Discharged' | 'Run Log'>('Run Log');
  const [fuelForm, setFuelForm] = useState({
    generatorId: generators[0]?.id || '',
    quantityLiters: 200,
    runtimeHours: 4,
    unitCostNgn: 1380,
    supplierOrReceiver: '',
    invoiceRef: '',
    logDate: today,
    notes: '',
  });

  // Maintenance Store forms
  const [catFilter, setCatFilter] = useState<string>('All');
  const [storeSearch, setStoreSearch] = useState('');
  const [editingStoreId, setEditingStoreId] = useState<string | null>(null);
  const [storeItemForm, setStoreItemForm] = useState({
    name: '',
    category: 'Hardware' as MaintenanceStoreCategory,
    unit: 'pcs',
    currentStock: 0,
    reorderLevel: 5,
    unitCostNgn: 0,
    location: 'Maintenance Store Bay A',
    supplierName: '',
    notes: '',
  });
  const [moveForm, setMoveForm] = useState({
    itemId: storeItems[0]?.id || '',
    movementType: 'Receipt' as 'Receipt' | 'Issue' | 'Purchase Receipt',
    quantity: 1,
    unitCostNgn: '',
    issuedTo: '',
    supplierName: '',
    purchaseRequestRef: '',
    notes: '',
  });
  const [editingGenId, setEditingGenId] = useState<string | null>(null);
  const [flaggingStoreId, setFlaggingStoreId] = useState<string | null>(null);
  const [flaggingFuelId, setFlaggingFuelId] = useState<string | null>(null);
  const [flagReason, setFlagReason] = useState('');

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const selectedGen =
    generators.find((g) => g.id === (fuelForm.generatorId || generators[0]?.id)) || generators[0];
  const autoCalculatedFuelLiters = useMemo(() => {
    if (!selectedGen) return 0;
    return Math.round(Number(fuelForm.runtimeHours || 0) * selectedGen.fuelConsumptionLph * 100) / 100;
  }, [selectedGen, fuelForm.runtimeHours]);

  const filteredStoreItems = useMemo(() => {
    const q = storeSearch.trim().toLowerCase();
    return storeItems.filter((it) => {
      if (catFilter !== 'All' && it.category !== catFilter) return false;
      if (q && !`${it.name} ${it.sku} ${it.category} ${it.supplierName}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [storeItems, catFilter, storeSearch]);

  const lowStockCount = storeItems.filter((i) => i.currentStock <= i.reorderLevel).length;
  const totalStoreValue = storeItems.reduce((s, i) => s + i.currentStock * i.unitCostNgn, 0);

  const handleSaveGenerator = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageRegistry) return;
    setBusy(true);
    setFeedback(null);
    try {
      if (editingGenId) {
        await api.updateGenerator(editingGenId, {
          name: genForm.name.trim(),
          ratedCapacityKva: Number(genForm.ratedCapacityKva),
          fuelConsumptionLph: Number(genForm.fuelConsumptionLph),
          tankCapacityLiters: Number(genForm.tankCapacityLiters),
          status: genForm.status,
          notes: genForm.notes.trim(),
        });
      } else {
        await api.createGenerator({
          name: genForm.name.trim(),
          ratedCapacityKva: Number(genForm.ratedCapacityKva),
          fuelConsumptionLph: Number(genForm.fuelConsumptionLph),
          tankCapacityLiters: Number(genForm.tankCapacityLiters),
          currentTankLiters: Number(genForm.currentTankLiters || 0),
          status: genForm.status,
          notes: genForm.notes.trim(),
        });
      }
      setEditingGenId(null);
      setGenForm({
        name: '',
        ratedCapacityKva: 100,
        fuelConsumptionLph: 18,
        tankCapacityLiters: 500,
        currentTankLiters: 0,
        status: 'Standby',
        notes: '',
      });
      setShowAddGen(false);
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: editingGenId
          ? 'Generator specifications updated by Audit.'
          : 'New generator registered in fleet registry by Audit.',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to save generator.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleFlagForAuditVoid = async (
    sourceType: 'Maintenance Store' | 'Fuel Ledger',
    sourceId: string,
    label: string
  ) => {
    const clean = flagReason.trim();
    if (clean.length < 4) {
      setFeedback({
        type: 'err',
        text: 'Enter a mandatory reason (at least 4 characters) to flag for Audit Void.',
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.createVoidRequest({
        sourceType,
        sourceId,
        flagReason: clean,
      });
      setFlaggingStoreId(null);
      setFlaggingFuelId(null);
      setFlagReason('');
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Flagged ${label} for Audit Void (${res.voidRequest.voidRef}). Sent to Auditor for review.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to flag record for Audit Void.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleGenStatus = async (gen: GeneratorAsset, status: GeneratorAsset['status']) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.updateGenerator(gen.id, { status });
      await onRefresh();
      setFeedback({ type: 'ok', text: `${gen.name} status set to ${status}.` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update generator status.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitFuelEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const payload =
        fuelAction === 'Received'
          ? {
              entryType: 'Received' as const,
              quantityLiters: Number(fuelForm.quantityLiters),
              unitCostNgn: Number(fuelForm.unitCostNgn || 0),
              supplierOrReceiver: fuelForm.supplierOrReceiver.trim() || 'Fuel Supplier',
              invoiceRef: fuelForm.invoiceRef.trim(),
              logDate: fuelForm.logDate,
              notes: fuelForm.notes.trim(),
            }
          : fuelAction === 'Discharged'
            ? {
                entryType: 'Discharged' as const,
                generatorId: selectedGen?.id,
                quantityLiters: Number(fuelForm.quantityLiters),
                unitCostNgn: Number(fuelForm.unitCostNgn || 0),
                supplierOrReceiver: fuelForm.supplierOrReceiver.trim() || selectedGen?.name || '',
                invoiceRef: fuelForm.invoiceRef.trim(),
                logDate: fuelForm.logDate,
                notes: fuelForm.notes.trim(),
              }
            : {
                entryType: 'Run Log' as const,
                generatorId: selectedGen?.id,
                runtimeHours: Number(fuelForm.runtimeHours),
                unitCostNgn: Number(fuelForm.unitCostNgn || 0),
                logDate: fuelForm.logDate,
                notes: fuelForm.notes.trim(),
              };

      const res = await api.recordFuelLedgerEntry(payload);
      await onRefresh();
      setFuelForm((prev) => ({ ...prev, invoiceRef: '', notes: '' }));
      setFeedback({
        type: 'ok',
        text:
          fuelAction === 'Run Log'
            ? `Logged ${res.entry.runtimeHours}h run on ${res.entry.generatorName}. Auto-calculated fuel burned: ${res.entry.calculatedConsumptionLiters} L.`
            : fuelAction === 'Discharged'
              ? `Discharged ${res.entry.quantityLiters} L from Central Tank to ${res.entry.generatorName}. Central Tank balance: ${res.centralFuelTankLiters} L.`
              : `Received ${res.entry.quantityLiters} L into Central Fuel Tank. New balance: ${res.centralFuelTankLiters} L.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to record fuel entry.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyFuel = async (entry: FuelLedgerEntry) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.verifyFuelLedgerEntry(entry.id);
      await onRefresh();
      setFeedback({ type: 'ok', text: `Auditor verified ${entry.entryRef}.` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Verification failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveStoreItem = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      await api.saveMaintenanceStoreItem({
        ...(editingStoreId ? { id: editingStoreId } : {}),
        name: storeItemForm.name.trim(),
        category: storeItemForm.category,
        unit: storeItemForm.unit.trim() || 'pcs',
        currentStock: Number(storeItemForm.currentStock || 0),
        reorderLevel: Number(storeItemForm.reorderLevel || 0),
        unitCostNgn: Number(storeItemForm.unitCostNgn || 0),
        location: storeItemForm.location.trim(),
        supplierName: storeItemForm.supplierName.trim(),
        notes: storeItemForm.notes.trim(),
      });
      await onRefresh();
      setEditingStoreId(null);
      setStoreItemForm({
        name: '',
        category: 'Hardware',
        unit: 'pcs',
        currentStock: 0,
        reorderLevel: 5,
        unitCostNgn: 0,
        location: 'Maintenance Store Bay A',
        supplierName: '',
        notes: '',
      });
      setFeedback({
        type: 'ok',
        text: editingStoreId ? 'Maintenance store item updated.' : 'New maintenance store item added.',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to save store item.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleStoreMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetId = moveForm.itemId || storeItems[0]?.id;
    if (!targetId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.recordMaintenanceStoreMovement({
        itemId: targetId,
        movementType: moveForm.movementType,
        quantity: Number(moveForm.quantity),
        ...(moveForm.unitCostNgn !== '' ? { unitCostNgn: Number(moveForm.unitCostNgn) } : {}),
        issuedTo: moveForm.issuedTo.trim() || undefined,
        supplierName: moveForm.supplierName.trim() || undefined,
        purchaseRequestRef: moveForm.purchaseRequestRef || undefined,
        notes: moveForm.notes.trim() || undefined,
      });
      setMoveForm((prev) => ({
        ...prev,
        quantity: 1,
        issuedTo: '',
        notes: '',
        purchaseRequestRef: '',
      }));
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Recorded ${res.movement.moveRef} (${res.movement.movementType}: ${res.movement.quantityDelta > 0 ? '+' : ''}${res.movement.quantityDelta} ${res.item.unit}). Balance: ${res.item.currentStock}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to record store movement.',
      });
    } finally {
      setBusy(false);
    }
  };

  if (mode === 'generators') {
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

        {/* Central Tank + Generator Fleet */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 text-xs">
          <div className="bg-[#0B192C] text-white rounded-lg p-5 flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#D6B265]">
                Central Fuel Reserve
              </span>
              <Fuel className="w-4 h-4 text-[#D6B265]" />
            </div>
            <p className="text-2xl font-bold font-mono tabular-nums">
              {centralTank.toLocaleString('en-NG')} L
            </p>
            <p className="text-[11px] text-slate-300">
              Main diesel tank feeding {generators.length} registered generator{generators.length === 1 ? '' : 's'}.
            </p>
          </div>

          {generators.map((g) => {
            const fillPct =
              g.tankCapacityLiters > 0
                ? Math.min(100, Math.round((g.currentTankLiters / g.tankCapacityLiters) * 100))
                : 0;
            return (
              <div
                key={g.id}
                className="bg-white border border-slate-200 rounded-lg p-4 space-y-2.5 flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-mono text-[10px] text-slate-500">{g.code}</p>
                      <h4 className="text-sm font-semibold text-[#0B192C]">{g.name}</h4>
                    </div>
                    <span
                      className={`px-2 py-0.5 text-[10px] font-semibold rounded border ${
                        g.status === 'Running'
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : g.status === 'Maintenance'
                            ? 'bg-rose-50 text-rose-800 border-rose-200'
                            : 'bg-slate-100 text-slate-700 border-slate-200'
                      }`}
                    >
                      {g.status}
                    </span>
                  </div>

                  <div className="mt-2 grid grid-cols-2 gap-2 font-mono text-[11px] text-slate-600">
                    <span>{g.ratedCapacityKva} kVA</span>
                    <span className="text-right font-semibold text-[#A8802B]">
                      {g.fuelConsumptionLph} L/hr
                    </span>
                  </div>

                  <div className="mt-2">
                    <div className="flex justify-between text-[11px] font-mono mb-1">
                      <span className="text-slate-500">Day Tank</span>
                      <span className="font-bold text-[#0B192C]">
                        {g.currentTankLiters.toLocaleString()} / {g.tankCapacityLiters} L ({fillPct}%)
                      </span>
                    </div>
                    <div className="h-2 bg-slate-100 rounded overflow-hidden">
                      <div
                        className={`h-full ${fillPct < 20 ? 'bg-rose-600' : 'bg-[#C59B43]'}`}
                        style={{ width: `${fillPct}%` }}
                      />
                    </div>
                  </div>

                  <div className="mt-2 text-[10px] font-mono text-slate-500 space-y-0.5">
                    <p>Runtime: {g.totalRuntimeHours.toFixed(1)} hrs</p>
                    <p>Auto-Consumed: {g.totalFuelConsumedCalculatedLiters.toLocaleString()} L</p>
                    <p>Total Discharged: {g.totalFuelDischargedLiters.toLocaleString()} L</p>
                  </div>
                </div>

                {(canEdit || canManageRegistry) && (
                  <div className="space-y-1.5 pt-2 border-t border-slate-100">
                    <div className="flex gap-1.5">
                      {(['Standby', 'Running', 'Maintenance'] as const).map((st) => (
                        <button
                          key={st}
                          type="button"
                          disabled={busy || g.status === st}
                          onClick={() => handleToggleGenStatus(g, st)}
                          className={`flex-1 py-1 text-[10px] font-semibold rounded border cursor-pointer disabled:opacity-50 ${
                            g.status === st
                              ? 'bg-[#0B192C] text-white border-[#0B192C]'
                              : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          {st}
                        </button>
                      ))}
                    </div>
                    {canManageRegistry && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingGenId(g.id);
                          setGenForm({
                            name: g.name,
                            ratedCapacityKva: g.ratedCapacityKva,
                            fuelConsumptionLph: g.fuelConsumptionLph,
                            tankCapacityLiters: g.tankCapacityLiters,
                            currentTankLiters: g.currentTankLiters,
                            status: g.status,
                            notes: g.notes || '',
                          });
                          setShowAddGen(true);
                        }}
                        className="w-full py-1 text-[10px] font-semibold border border-slate-300 rounded text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                      >
                        Edit Generator Specs (Audit)
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Add / Edit Generator Drawer — Strictly Audit Dashboard (Auditor) */}
        {canManageRegistry ? (
          <div className="bg-white border border-slate-200 rounded-lg p-4 text-xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-semibold text-[#0B192C]">
                <Zap className="w-4 h-4 text-[#A8802B]" />
                Generator Fleet Registry — Audit Controlled ({generators.length} Units)
              </div>
              <button
                type="button"
                onClick={() => {
                  if (showAddGen && editingGenId) setEditingGenId(null);
                  setShowAddGen((v) => !v);
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 border border-slate-300 rounded font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                {showAddGen ? 'Close Form' : 'Add Another Generator'}
              </button>
            </div>
            {showAddGen && (
              <form
                onSubmit={handleSaveGenerator}
                className="mt-4 pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-end"
              >
                <div className="lg:col-span-2">
                  <label className="block text-slate-600 mb-1">Generator Name</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Generator 3 (150 kVA CAT)"
                    value={genForm.name}
                    onChange={(e) => setGenForm({ ...genForm, name: e.target.value })}
                    className="w-full h-9 px-2.5 border border-slate-300 rounded"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Capacity (kVA)</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={genForm.ratedCapacityKva}
                    onChange={(e) =>
                      setGenForm({ ...genForm, ratedCapacityKva: Number(e.target.value) })
                    }
                    className="w-full h-9 px-2 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Consumption (L/hr)</label>
                  <input
                    type="number"
                    step="0.1"
                    min={0.1}
                    required
                    value={genForm.fuelConsumptionLph}
                    onChange={(e) =>
                      setGenForm({ ...genForm, fuelConsumptionLph: Number(e.target.value) })
                    }
                    className="w-full h-9 px-2 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Tank Cap. (L)</label>
                  <input
                    type="number"
                    min={10}
                    required
                    value={genForm.tankCapacityLiters}
                    onChange={(e) =>
                      setGenForm({ ...genForm, tankCapacityLiters: Number(e.target.value) })
                    }
                    className="w-full h-9 px-2 border border-slate-300 rounded font-mono"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="h-9 bg-[#0B192C] text-white font-semibold rounded cursor-pointer"
                >
                  {editingGenId ? 'Update Generator' : 'Save Generator'}
                </button>
              </form>
            )}
          </div>
        ) : (
          <div className="bg-slate-50 border border-slate-200 rounded-lg px-4 py-3 text-xs text-slate-600 flex items-center justify-between gap-2">
            <span>
              Adding new generators and editing generator specifications are restricted to the <strong className="text-[#0B192C]">Audit Dashboard</strong>.
            </span>
          </div>
        )}

        {/* Fuel Receive / Discharge / Auto Run Log + Ledger */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {canEdit && (
            <form
              onSubmit={handleSubmitFuelEntry}
              className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs"
            >
              <div className="flex items-center gap-1.5 border-b border-slate-100 pb-2 font-semibold text-[#0B192C]">
                <Gauge className="w-4 h-4 text-[#A8802B]" />
                Fuel Movement &amp; Auto Run Calculator
              </div>

              <div className="grid grid-cols-3 border border-slate-300 rounded overflow-hidden">
                {(['Received', 'Discharged', 'Run Log'] as const).map((act) => (
                  <button
                    key={act}
                    type="button"
                    onClick={() => setFuelAction(act)}
                    className={`py-2 font-semibold cursor-pointer ${
                      fuelAction === act ? 'bg-[#0B192C] text-white' : 'bg-white text-slate-600'
                    }`}
                  >
                    {act === 'Received' ? 'Receive' : act === 'Discharged' ? 'Discharge' : 'Run Log'}
                  </button>
                ))}
              </div>

              {fuelAction !== 'Received' && (
                <div>
                  <label className="block text-slate-600 mb-1">Select Generator</label>
                  <select
                    required
                    value={fuelForm.generatorId || generators[0]?.id || ''}
                    onChange={(e) => setFuelForm({ ...fuelForm, generatorId: e.target.value })}
                    className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                  >
                    {generators.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name} ({g.fuelConsumptionLph} L/hr · Tank: {g.currentTankLiters} L)
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {fuelAction === 'Run Log' ? (
                <>
                  <div>
                    <label className="block text-slate-600 mb-1">Runtime Hours</label>
                    <input
                      type="number"
                      step="0.25"
                      min={0.1}
                      required
                      value={fuelForm.runtimeHours}
                      onChange={(e) =>
                        setFuelForm({ ...fuelForm, runtimeHours: Number(e.target.value) })
                      }
                      className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono"
                    />
                  </div>
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded space-y-1">
                    <p className="text-[11px] font-semibold text-amber-900">
                      Auto-Calculated Fuel Consumption
                    </p>
                    <p className="font-mono text-base font-bold text-[#0B192C]">
                      {autoCalculatedFuelLiters.toLocaleString()} Liters
                    </p>
                    <p className="text-[10px] font-mono text-amber-800">
                      {fuelForm.runtimeHours} hrs × {selectedGen?.fuelConsumptionLph || 0} L/hr
                    </p>
                  </div>
                </>
              ) : (
                <div>
                  <label className="block text-slate-600 mb-1">
                    {fuelAction === 'Received'
                      ? 'Quantity Received into Central Tank (L)'
                      : 'Quantity Discharged to Generator (L)'}
                  </label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={fuelForm.quantityLiters}
                    onChange={(e) =>
                      setFuelForm({ ...fuelForm, quantityLiters: Number(e.target.value) })
                    }
                    className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-600 mb-1">Cost / Liter (₦)</label>
                  <input
                    type="number"
                    min={0}
                    value={fuelForm.unitCostNgn}
                    onChange={(e) =>
                      setFuelForm({ ...fuelForm, unitCostNgn: Number(e.target.value) })
                    }
                    className="w-full h-9 px-2 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Date</label>
                  <input
                    type="date"
                    required
                    value={fuelForm.logDate}
                    onChange={(e) => setFuelForm({ ...fuelForm, logDate: e.target.value })}
                    className="w-full h-9 px-2 border border-slate-300 rounded font-mono"
                  />
                </div>
              </div>

              {fuelAction !== 'Run Log' && (
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    placeholder={fuelAction === 'Received' ? 'Supplier Name' : 'Discharged By / To'}
                    value={fuelForm.supplierOrReceiver}
                    onChange={(e) =>
                      setFuelForm({ ...fuelForm, supplierOrReceiver: e.target.value })
                    }
                    className="h-9 px-2.5 border border-slate-300 rounded"
                  />
                  <input
                    type="text"
                    placeholder="Waybill / Ref"
                    value={fuelForm.invoiceRef}
                    onChange={(e) => setFuelForm({ ...fuelForm, invoiceRef: e.target.value })}
                    className="h-9 px-2.5 border border-slate-300 rounded font-mono"
                  />
                </div>
              )}

              <input
                type="text"
                placeholder="Notes (optional)"
                value={fuelForm.notes}
                onChange={(e) => setFuelForm({ ...fuelForm, notes: e.target.value })}
                className="w-full h-9 px-2.5 border border-slate-300 rounded"
              />

              <button
                type="submit"
                disabled={busy || (fuelAction !== 'Received' && generators.length === 0)}
                className="w-full h-10 bg-[#0B192C] hover:bg-[#132844] text-white font-semibold rounded cursor-pointer"
              >
                {busy
                  ? 'Saving...'
                  : fuelAction === 'Received'
                    ? 'Receive Fuel into Central Tank'
                    : fuelAction === 'Discharged'
                      ? `Discharge Fuel to ${selectedGen?.name || 'Generator'}`
                      : 'Log Run & Auto-Deduct Fuel'}
              </button>
            </form>
          )}

          {/* Fuel Ledger Table */}
          <div
            className={`${
              canEdit ? 'lg:col-span-8' : 'lg:col-span-12'
            } bg-white border border-slate-200 rounded-lg overflow-hidden`}
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Diesel Tank &amp; Generator Fuel Ledger ({fuelLedger.length})
              </h3>
              <span className="text-[11px] font-mono text-slate-500">
                Central Reserve: {centralTank.toLocaleString()} L
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                    <th className="py-2.5 px-4 font-semibold">Ref &amp; Date</th>
                    <th className="py-2.5 px-3 font-semibold">Action / Generator</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Qty / Calc. Burn</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Tank Balance</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Est. Cost</th>
                    <th className="py-2.5 px-4 font-semibold text-right">Audit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {fuelLedger.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400">
                        No fuel receipts, discharges, or generator run logs recorded yet.
                      </td>
                    </tr>
                  ) : (
                    fuelLedger.map((entry) => (
                    <React.Fragment key={entry.id}>
                      <tr className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-mono">
                          <span className="font-bold text-[#0B192C] block">{entry.entryRef}</span>
                          <span className="text-[11px] text-slate-500">{entry.logDate}</span>
                        </td>
                        <td className="py-2.5 px-3">
                          <span className="font-semibold text-[#0B192C] block">
                            {entry.entryType}
                            {entry.generatorName ? ` · ${entry.generatorName}` : ' · Central Tank'}
                          </span>
                          <span className="text-[11px] text-slate-500">
                            {entry.runtimeHours
                              ? `${entry.runtimeHours}h × ${entry.fuelConsumptionRateLph} L/hr`
                              : entry.supplierOrReceiver || entry.recordedByName}
                          </span>
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-mono tabular-nums font-bold ${
                            entry.entryType === 'Received'
                              ? 'text-emerald-700'
                              : entry.entryType === 'Discharged'
                                ? 'text-sky-700'
                                : 'text-amber-700'
                          }`}
                        >
                          {entry.entryType === 'Received' ? '+' : '-'}
                          {entry.quantityLiters.toLocaleString()} L
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">
                          {entry.openingTankLiters.toLocaleString()} →{' '}
                          {entry.closingTankLiters.toLocaleString()} L
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold">
                          {formatNgn(entry.totalCostNgn)}
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-1.5">
                          {entry.voidStatus === 'Voided' ? (
                            <span className="text-rose-700 text-[11px] font-semibold">Voided</span>
                          ) : entry.voidStatus === 'Flagged for Void' ? (
                            <span className="text-amber-700 text-[11px] font-semibold">Flagged (Audit Void)</span>
                          ) : entry.auditorVerified ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 text-[11px] font-semibold">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Verified
                            </span>
                          ) : isAuditor ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleVerifyFuel(entry)}
                              className="px-2.5 py-1 bg-[#0B192C] text-white text-[11px] font-semibold rounded cursor-pointer"
                            >
                              Verify
                            </button>
                          ) : (
                            <span className="text-amber-700 text-[11px]">Pending</span>
                          )}
                          {!auditMode && entry.voidStatus !== 'Voided' && entry.voidStatus !== 'Flagged for Void' && (
                            <button
                              type="button"
                              onClick={() => {
                                setFlaggingFuelId(flaggingFuelId === entry.id ? null : entry.id);
                                setFlagReason('');
                              }}
                              className="px-2 py-1 border border-amber-300 bg-amber-50/60 text-amber-800 rounded text-[11px] font-semibold hover:bg-amber-100 cursor-pointer"
                            >
                              Flag Void
                            </button>
                          )}
                        </td>
                      </tr>
                      {flaggingFuelId === entry.id && (
                        <tr className="bg-amber-50/60">
                          <td colSpan={6} className="px-4 py-2.5">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className="font-semibold text-amber-900">
                                Flag {entry.entryRef} for Audit Void:
                              </span>
                              <input
                                type="text"
                                value={flagReason}
                                onChange={(e) => setFlagReason(e.target.value)}
                                placeholder="Mandatory reason (e.g. Wrong liters recorded)..."
                                className="flex-1 min-w-[200px] h-8 px-2.5 border border-amber-300 bg-white rounded"
                              />
                              <button
                                type="button"
                                disabled={busy || flagReason.trim().length < 4}
                                onClick={() => handleFlagForAuditVoid('Fuel Ledger', entry.id, entry.entryRef)}
                                className="h-8 px-3 bg-[#0B192C] text-white font-semibold rounded cursor-pointer disabled:opacity-50"
                              >
                                Submit to Auditor
                              </button>
                              <button
                                type="button"
                                onClick={() => setFlaggingFuelId(null)}
                                className="h-8 px-2.5 border border-slate-300 bg-white text-slate-600 rounded cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // MAINTENANCE STORE MODE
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

      {/* Store KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-slate-500">Maintenance Store SKUs</p>
          <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {storeItems.length}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-slate-500">Low Stock Alerts</p>
          <p className="text-lg font-bold font-mono tabular-nums text-rose-700 mt-1">
            {lowStockCount}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-slate-500">Estimated Store Value</p>
          <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {formatNgn(totalStoreValue)}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-slate-500">Recorded Movements</p>
          <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {storeMovements.length}
          </p>
        </div>
      </div>

      {/* Forms */}
      {(canEdit || canManageRegistry) && (
        <div className={`grid grid-cols-1 ${canEdit && !canManageRegistry ? 'lg:grid-cols-2' : 'lg:grid-cols-1'} gap-5 text-xs`}>
          {(!auditMode || editingStoreId) && (
          <form
            onSubmit={handleSaveStoreItem}
            className="bg-white border border-slate-200 rounded-lg p-4 space-y-2.5"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <span className="inline-flex items-center gap-1.5 font-semibold text-[#0B192C]">
                <Package className="w-4 h-4 text-[#A8802B]" />
                {editingStoreId && canManageRegistry
                  ? 'Edit Maintenance Store Item (Audit Dashboard)'
                  : 'Add New Item to Maintenance Store'}
              </span>
              {editingStoreId && (
                <button
                  type="button"
                  onClick={() => setEditingStoreId(null)}
                  className="underline text-slate-500 cursor-pointer"
                >
                  Cancel
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                required
                placeholder="Item Name (e.g. Copper Pipe, Diesel, LPG)"
                value={storeItemForm.name}
                onChange={(e) => setStoreItemForm({ ...storeItemForm, name: e.target.value })}
                className="h-9 px-2.5 border border-slate-300 rounded col-span-2"
              />
              <select
                value={storeItemForm.category}
                onChange={(e) =>
                  setStoreItemForm({
                    ...storeItemForm,
                    category: e.target.value as MaintenanceStoreCategory,
                  })
                }
                className="h-9 px-2 border border-slate-300 rounded bg-white"
              >
                {STORE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <input
                type="text"
                placeholder="Unit (pcs, L, kg, roll)"
                value={storeItemForm.unit}
                onChange={(e) => setStoreItemForm({ ...storeItemForm, unit: e.target.value })}
                className="h-9 px-2.5 border border-slate-300 rounded"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="text-[10px] text-slate-500 block">
                  {editingStoreId ? 'Stock (Locked)' : 'Opening Stock'}
                </label>
                <input
                  type="number"
                  min={0}
                  disabled={Boolean(editingStoreId)}
                  value={storeItemForm.currentStock}
                  onChange={(e) =>
                    setStoreItemForm({ ...storeItemForm, currentStock: Number(e.target.value) })
                  }
                  className="w-full h-8 px-2 border border-slate-300 rounded font-mono disabled:bg-slate-100 disabled:text-slate-500"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500 block">Reorder Level</label>
                <input
                  type="number"
                  min={0}
                  value={storeItemForm.reorderLevel}
                  onChange={(e) =>
                    setStoreItemForm({ ...storeItemForm, reorderLevel: Number(e.target.value) })
                  }
                  className="w-full h-8 px-2 border border-slate-300 rounded font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500 block">Unit Cost (₦)</label>
                <input
                  type="number"
                  min={0}
                  value={storeItemForm.unitCostNgn}
                  onChange={(e) =>
                    setStoreItemForm({ ...storeItemForm, unitCostNgn: Number(e.target.value) })
                  }
                  className="w-full h-8 px-2 border border-slate-300 rounded font-mono"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                placeholder="Rack / Storage Location"
                value={storeItemForm.location}
                onChange={(e) => setStoreItemForm({ ...storeItemForm, location: e.target.value })}
                className="h-8 px-2 border border-slate-300 rounded"
              />
              <input
                type="text"
                placeholder="Default Supplier"
                value={storeItemForm.supplierName}
                onChange={(e) =>
                  setStoreItemForm({ ...storeItemForm, supplierName: e.target.value })
                }
                className="h-8 px-2 border border-slate-300 rounded"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full h-9 bg-[#0B192C] text-white font-semibold rounded cursor-pointer"
            >
              {editingStoreId ? 'Update Store Item' : 'Save Item to Maintenance Store'}
            </button>
          </form>
          )}

          {canEdit && (
          <form
            onSubmit={handleStoreMovement}
            className="bg-white border border-slate-200 rounded-lg p-4 space-y-2.5"
          >
            <div className="border-b border-slate-100 pb-2 font-semibold text-[#0B192C]">
              Receive Purchases or Issue Stock from Store
            </div>
            <select
              required
              value={moveForm.itemId || storeItems[0]?.id || ''}
              onChange={(e) => setMoveForm({ ...moveForm, itemId: e.target.value })}
              className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
            >
              {storeItems.length === 0 ? (
                <option value="">Add an item first</option>
              ) : (
                storeItems.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.name} ({it.category}) — Bal: {it.currentStock} {it.unit}
                  </option>
                ))
              )}
            </select>
            <div className="grid grid-cols-3 gap-2">
              <select
                value={moveForm.movementType}
                onChange={(e) =>
                  setMoveForm({
                    ...moveForm,
                    movementType: e.target.value as typeof moveForm.movementType,
                  })
                }
                className="h-9 px-2 border border-slate-300 rounded bg-white"
              >
                <option value="Purchase Receipt">Purchase Receipt (+)</option>
                <option value="Receipt">Direct Receipt (+)</option>
                <option value="Issue">Issue to Job (-)</option>
              </select>
              <input
                type="number"
                min={1}
                required
                value={moveForm.quantity}
                onChange={(e) =>
                  setMoveForm({ ...moveForm, quantity: Math.max(1, Number(e.target.value)) })
                }
                placeholder="Qty"
                className="h-9 px-2 border border-slate-300 rounded font-mono"
              />
              <input
                type="number"
                min={0}
                value={moveForm.unitCostNgn}
                onChange={(e) => setMoveForm({ ...moveForm, unitCostNgn: e.target.value })}
                placeholder="Unit ₦ (opt)"
                className="h-9 px-2 border border-slate-300 rounded font-mono"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                placeholder={
                  moveForm.movementType === 'Issue' ? 'Issued to (Technician / Area)' : 'Supplier Name'
                }
                value={moveForm.movementType === 'Issue' ? moveForm.issuedTo : moveForm.supplierName}
                onChange={(e) =>
                  moveForm.movementType === 'Issue'
                    ? setMoveForm({ ...moveForm, issuedTo: e.target.value })
                    : setMoveForm({ ...moveForm, supplierName: e.target.value })
                }
                className="h-8 px-2 border border-slate-300 rounded"
              />
              <select
                value={moveForm.purchaseRequestRef}
                onChange={(e) => setMoveForm({ ...moveForm, purchaseRequestRef: e.target.value })}
                className="h-8 px-2 border border-slate-300 rounded bg-white"
              >
                <option value="">Link Approved MPR (optional)</option>
                {approvedMprs.map((m) => (
                  <option key={m.id} value={m.mprRef}>
                    {m.mprRef} · {m.itemName}
                  </option>
                ))}
              </select>
            </div>
            <input
              type="text"
              placeholder="Work order / delivery note reference"
              value={moveForm.notes}
              onChange={(e) => setMoveForm({ ...moveForm, notes: e.target.value })}
              className="w-full h-8 px-2 border border-slate-300 rounded"
            />
            <button
              type="submit"
              disabled={busy || storeItems.length === 0}
              className="w-full h-9 bg-[#C59B43] hover:bg-[#A8802B] text-[#0B192C] font-bold rounded cursor-pointer"
            >
              Record Store Movement
            </button>
          </form>
          )}
        </div>
      )}

      {/* Store Inventory Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-[#0B192C]">
            Maintenance Store Inventory ({filteredStoreItems.length})
          </h3>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <input
              type="text"
              value={storeSearch}
              onChange={(e) => setStoreSearch(e.target.value)}
              placeholder="Search hardware, fuel, gas..."
              className="h-8 px-2.5 border border-slate-300 rounded"
            />
            <select
              value={catFilter}
              onChange={(e) => setCatFilter(e.target.value)}
              className="h-8 px-2 border border-slate-300 rounded bg-white"
            >
              <option value="All">All Categories</option>
              {STORE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5 px-5 py-2.5 border-b border-slate-100 bg-slate-50/60">
          {['All', ...STORE_CATEGORIES].map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCatFilter(cat)}
              className={`px-2.5 py-1 text-[11px] font-semibold rounded border cursor-pointer ${
                catFilter === cat
                  ? 'bg-[#0B192C] text-white border-[#0B192C]'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                <th className="py-2.5 px-4 font-semibold">SKU &amp; Item</th>
                <th className="py-2.5 px-3 font-semibold">Category</th>
                <th className="py-2.5 px-3 font-semibold text-right">Stock</th>
                <th className="py-2.5 px-3 font-semibold text-right">Reorder</th>
                <th className="py-2.5 px-3 font-semibold text-right">Unit Cost</th>
                <th className="py-2.5 px-3 font-semibold text-right">Value</th>
                <th className="py-2.5 px-3 font-semibold">Location / Supplier</th>
                <th className="py-2.5 px-4 text-right font-semibold">
                  {canManageRegistry ? 'Audit Edit' : 'Audit Void'}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredStoreItems.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-400">
                    No maintenance store items match your filter.
                  </td>
                </tr>
              ) : (
                filteredStoreItems.map((it) => {
                  const low = it.currentStock <= it.reorderLevel;
                  const isFlagging = flaggingStoreId === it.id;
                  return (
                    <React.Fragment key={it.id}>
                    <tr className={it.voidStatus === 'Voided' ? 'bg-rose-50/40' : low ? 'bg-rose-50/20' : 'hover:bg-slate-50'}>
                      <td className="py-2.5 px-4">
                        <p className={`font-semibold text-[#0B192C] ${it.voidStatus === 'Voided' ? 'line-through text-slate-400' : ''}`}>
                          {it.name}
                        </p>
                        <p className="text-[11px] font-mono text-slate-500">
                          {it.sku}
                          {it.voidStatus === 'Flagged for Void' && (
                            <span className="ml-2 text-amber-700 font-sans font-semibold">Flagged for Audit Void</span>
                          )}
                          {it.voidStatus === 'Voided' && (
                            <span className="ml-2 text-rose-700 font-sans font-semibold">Audit Voided</span>
                          )}
                        </p>
                      </td>
                      <td className="py-2.5 px-3 text-slate-700">{it.category}</td>
                      <td
                        className={`py-2.5 px-3 text-right font-mono tabular-nums font-bold ${
                          low ? 'text-rose-700' : 'text-emerald-700'
                        }`}
                      >
                        {it.currentStock.toLocaleString()} {it.unit}
                        {low && <AlertTriangle className="inline w-3 h-3 ml-1 text-rose-600" />}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-slate-500">
                        {it.reorderLevel}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {formatNgn(it.unitCostNgn)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold">
                        {formatNgn(it.currentStock * it.unitCostNgn)}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600">
                        {it.location || '—'}
                        {it.supplierName ? ` · ${it.supplierName}` : ''}
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        {canManageRegistry ? (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingStoreId(it.id);
                              setStoreItemForm({
                                name: it.name,
                                category: it.category,
                                unit: it.unit,
                                currentStock: it.currentStock,
                                reorderLevel: it.reorderLevel,
                                unitCostNgn: it.unitCostNgn,
                                location: it.location,
                                supplierName: it.supplierName,
                                notes: it.notes,
                              });
                            }}
                            className="px-2.5 py-1 border border-slate-300 rounded text-[11px] font-semibold text-[#0B192C] hover:bg-slate-100 cursor-pointer"
                          >
                            Edit Item
                          </button>
                        ) : it.voidStatus === 'Voided' ? (
                          <span className="text-[11px] font-semibold text-rose-700">Voided</span>
                        ) : it.voidStatus === 'Flagged for Void' ? (
                          <span className="text-[11px] font-semibold text-amber-700">Pending Audit</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setFlaggingStoreId(isFlagging ? null : it.id);
                              setFlagReason('');
                            }}
                            className="px-2.5 py-1 border border-amber-300 bg-amber-50/70 text-amber-900 rounded text-[11px] font-semibold hover:bg-amber-100 cursor-pointer whitespace-nowrap"
                          >
                            Flag for Audit Void
                          </button>
                        )}
                      </td>
                    </tr>
                    {isFlagging && (
                      <tr className="bg-amber-50/60">
                        <td colSpan={8} className="px-4 py-2.5">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-semibold text-amber-900">
                              Flag {it.sku} ({it.name}) for Audit Void:
                            </span>
                            <input
                              type="text"
                              value={flagReason}
                              onChange={(e) => setFlagReason(e.target.value)}
                              placeholder="Mandatory reason (e.g. Wrong unit cost / duplicate entry / discrepancy)..."
                              className="flex-1 min-w-[240px] h-8 px-2.5 border border-amber-300 bg-white rounded"
                            />
                            <button
                              type="button"
                              disabled={busy || flagReason.trim().length < 4}
                              onClick={() => handleFlagForAuditVoid('Maintenance Store', it.id, `${it.sku} · ${it.name}`)}
                              className="h-8 px-3 bg-[#0B192C] text-white font-semibold rounded cursor-pointer disabled:opacity-50"
                            >
                              Submit to Auditor
                            </button>
                            <button
                              type="button"
                              onClick={() => setFlaggingStoreId(null)}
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
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Store Movements Ledger */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-[#0B192C]">
            Recent Maintenance Store Movements ({storeMovements.length})
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                <th className="py-2 px-4 font-semibold">Ref</th>
                <th className="py-2 px-3 font-semibold">Item</th>
                <th className="py-2 px-3 font-semibold">Type</th>
                <th className="py-2 px-3 font-semibold text-right">Delta</th>
                <th className="py-2 px-3 font-semibold text-right">Balance</th>
                <th className="py-2 px-3 font-semibold">Party / Notes</th>
                <th className="py-2 px-4 font-semibold text-right">Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {storeMovements.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-6 text-center text-slate-400">
                    No maintenance store movements recorded yet.
                  </td>
                </tr>
              ) : (
                storeMovements.slice(0, 30).map((mv) => (
                  <tr key={mv.id}>
                    <td className="py-2 px-4 font-mono font-semibold text-[#0B192C]">
                      {mv.moveRef}
                    </td>
                    <td className="py-2 px-3">{mv.itemName}</td>
                    <td className="py-2 px-3">{mv.movementType}</td>
                    <td
                      className={`py-2 px-3 text-right font-mono font-bold ${
                        mv.quantityDelta >= 0 ? 'text-emerald-700' : 'text-rose-700'
                      }`}
                    >
                      {mv.quantityDelta >= 0 ? '+' : ''}
                      {mv.quantityDelta}
                    </td>
                    <td className="py-2 px-3 text-right font-mono text-slate-600">
                      {mv.previousStock} → {mv.newStock}
                    </td>
                    <td className="py-2 px-3 text-slate-600">
                      {mv.issuedTo || mv.supplierName || mv.staffName}
                      {mv.purchaseRequestRef ? ` · ${mv.purchaseRequestRef}` : ''}
                    </td>
                    <td className="py-2 px-4 text-right font-mono text-[11px] text-slate-500">
                      {formatLagosDateTime(mv.createdAt)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
