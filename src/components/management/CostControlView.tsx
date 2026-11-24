import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileSpreadsheet,
  Plus,
  Printer,
  Scale,
  ShoppingBasket,
  Trash2,
  XCircle,
} from 'lucide-react';
import { api } from '../../lib/api';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import {
  formatLagosDateTime,
  formatNgn,
  getLagosToday,
  MEASUREMENT_UNITS,
} from '../../lib/format';
import type {
  ManagementStateSnapshot,
  PosRecipeCosting,
  StaffUser,
} from '../../types/hotel';
import { DamagedStockView } from './DamagedStockView';

interface CostControlViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

interface IngredientDraftLine {
  key: string;
  inventoryItemId: string;
  ingredientName: string;
  measurementQty: number;
  measurementUnit: string;
  unitCostNgn: number;
}

export const CostControlView: React.FC<CostControlViewProps> = ({ state, user, onRefresh }) => {
  const today = getLagosToday();

  const canAuthorCosting =
    user.role === 'Cost Control' ||
    user.role === 'Super Administrator' ||
    user.role === 'Administrator';

  const canSignAsAuditor = user.role === 'Auditor';
  const canSignAsAdmin = user.role === 'Administrator' || user.role === 'Super Administrator';
  const canSignAsPosSupervisor =
    user.role === 'Supervisor' && user.supervisorUnit === 'Restaurant & Bar POS';

  // Strictly Restaurant & Bar POS menu items ONLY
  const rbMenuItems = useMemo(
    () =>
      state.menuItems.filter(
        (m) =>
          m.active &&
          (m.salesPoint === 'Main Restaurant' ||
            m.salesPoint === 'Sky Lounge Bar' ||
            m.salesPoint === 'Pool Bar')
      ),
    [state.menuItems]
  );

  const [outletFilter, setOutletFilter] = useState<string>('All');
  const [statusFilter, setStatusFilter] = useState<string>('All');
  const [selectedMenuId, setSelectedMenuId] = useState<string>(rbMenuItems[0]?.id || '');
  const [portionSizeLabel, setPortionSizeLabel] = useState<string>('1 Standard Plated Portion');
  const [yieldPortions, setYieldPortions] = useState<number>(1);
  const [overheadAndPrepNgn, setOverheadAndPrepNgn] = useState<number>(800);
  const [proposedSellingPriceNgn, setProposedSellingPriceNgn] = useState<number>(
    rbMenuItems[0]?.priceNgn || 15000
  );
  const [notes, setNotes] = useState<string>('');
  const [ingredients, setIngredients] = useState<IngredientDraftLine[]>([
    {
      key: 'line_1',
      inventoryItemId: '',
      ingredientName: '',
      measurementQty: 1,
      measurementUnit: 'portions',
      unitCostNgn: 0,
    },
  ]);

  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [costSubTab, setCostSubTab] = useState<'costing' | 'market_lists' | 'damaged_stock'>('costing');
  const [expandedCostIds, setExpandedCostIds] = useState<Record<string, boolean>>({});
  const [expandedMarketId, setExpandedMarketId] = useState<string | null>(null);
  const [marketTitle, setMarketTitle] = useState('');
  const [marketDept, setMarketDept] = useState('Restaurant');
  const [marketDate, setMarketDate] = useState(today);
  const [marketItems, setMarketItems] = useState<
    Array<{
      key: string;
      itemName: string;
      inventoryItemId: string;
      unit: string;
      qty: number;
      marketPriceNgn: number;
      actualPaidPriceNgn: number;
      supplierName: string;
    }>
  >([
    {
      key: 'mkt_1',
      itemName: '',
      inventoryItemId: '',
      unit: 'kg',
      qty: 1,
      marketPriceNgn: 0,
      actualPaidPriceNgn: 0,
      supplierName: '',
    },
  ]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const selectedMenuItem = useMemo(
    () => rbMenuItems.find((m) => m.id === selectedMenuId) || rbMenuItems[0],
    [rbMenuItems, selectedMenuId]
  );

  const costings = state.recipeCostings || [];

  const filteredCostings = useMemo(() => {
    return costings.filter((c) => {
      if (outletFilter !== 'All' && c.salesPoint !== outletFilter) return false;
      if (statusFilter !== 'All' && c.status !== statusFilter) return false;
      return true;
    });
  }, [costings, outletFilter, statusFilter]);

  const metrics = useMemo(() => {
    const approvedCount = costings.filter((c) => c.status === 'Approved & Active').length;
    const pendingCount = costings.filter((c) => c.status === 'Pending Approvals').length;
    const avgFoodCost =
      costings.length > 0
        ? Math.round((costings.reduce((s, c) => s + c.foodCostPct, 0) / costings.length) * 10) / 10
        : 0;
    return {
      totalSheets: costings.length,
      approvedCount,
      pendingCount,
      avgFoodCost,
    };
  }, [costings]);

  const totalIngredientCost = ingredients.reduce(
    (sum, line) => sum + line.measurementQty * line.unitCostNgn,
    0
  );
  const costPerPortion = Math.round(
    (totalIngredientCost + Math.max(0, overheadAndPrepNgn)) / Math.max(1, yieldPortions)
  );
  const liveFoodCostPct =
    proposedSellingPriceNgn > 0
      ? Math.round((costPerPortion / proposedSellingPriceNgn) * 1000) / 10
      : 0;
  const liveMargin = proposedSellingPriceNgn - costPerPortion;

  const loadExistingIntoBuilder = (cst: PosRecipeCosting) => {
    setSelectedMenuId(cst.menuItemId);
    setPortionSizeLabel(cst.portionSizeLabel);
    setYieldPortions(cst.yieldPortions);
    setOverheadAndPrepNgn(cst.overheadAndPrepNgn);
    setProposedSellingPriceNgn(cst.proposedSellingPriceNgn);
    setNotes(cst.notes || '');
    setIngredients(
      cst.ingredients.map((ing, i) => ({
        key: `edit_${Date.now()}_${i}`,
        inventoryItemId: ing.inventoryItemId || '',
        ingredientName: ing.ingredientName,
        measurementQty: ing.measurementQty,
        measurementUnit: ing.measurementUnit,
        unitCostNgn: ing.unitCostNgn,
      }))
    );
    setFeedback(null);
  };

  const handleMenuChange = (menuId: string) => {
    setSelectedMenuId(menuId);
    const existing = costings.find((c) => c.menuItemId === menuId);
    if (existing) {
      loadExistingIntoBuilder(existing);
      return;
    }
    const item = rbMenuItems.find((m) => m.id === menuId);
    if (item) {
      setProposedSellingPriceNgn(item.priceNgn);
    }
  };

  const addIngredientRow = () => {
    setIngredients((prev) => [
      ...prev,
      {
        key: `line_${Date.now()}_${prev.length}`,
        inventoryItemId: '',
        ingredientName: '',
        measurementQty: 1,
        measurementUnit: 'g',
        unitCostNgn: 0,
      },
    ]);
  };

  const updateIngredientRow = (key: string, patch: Partial<IngredientDraftLine>) => {
    setIngredients((prev) =>
      prev.map((row) => (row.key === key ? { ...row, ...patch } : row))
    );
  };

  const removeIngredientRow = (key: string) => {
    setIngredients((prev) => (prev.length > 1 ? prev.filter((r) => r.key !== key) : prev));
  };

  const handleSaveRecipe = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAuthorCosting || !selectedMenuItem) return;

    const validLines = ingredients.filter(
      (i) => i.ingredientName.trim().length > 0 && i.measurementQty > 0
    );
    if (validLines.length === 0) {
      setFeedback({
        type: 'err',
        text: 'Add at least one measured ingredient or portion component with quantity > 0.',
      });
      return;
    }

    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.saveRecipeCosting({
        menuItemId: selectedMenuItem.id,
        portionSizeLabel,
        yieldPortions,
        overheadAndPrepNgn,
        proposedSellingPriceNgn,
        notes,
        ingredients: validLines.map((l) => ({
          inventoryItemId: l.inventoryItemId || null,
          ingredientName: l.ingredientName.trim(),
          measurementQty: l.measurementQty,
          measurementUnit: l.measurementUnit,
          unitCostNgn: l.unitCostNgn,
        })),
      });
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Costing sheet ${res.costing.costRef} for "${res.costing.menuItemName}" saved. Submitted for Auditor, Administrator & Restaurant/Bar POS Supervisor sign-off.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to save costing sheet.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleReviewCosting = async (
    cst: PosRecipeCosting,
    decision: 'Approve' | 'Reject',
    roleSlot?: 'auditor' | 'administrator' | 'posSupervisor'
  ) => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.reviewRecipeCosting(cst.id, {
        decision,
        note: (reviewNotes[cst.id] || '').trim() || undefined,
        roleSlot,
      });
      await onRefresh();
      setFeedback({
        type: 'ok',
        text:
          res.costing.status === 'Approved & Active'
            ? `3-party sign-off complete for ${cst.costRef}! "${cst.menuItemName}" POS selling price is now ${formatNgn(res.costing.proposedSellingPriceNgn)}.`
            : decision === 'Reject'
              ? `${cst.costRef} returned to Cost Control (${res.costing.rejectionReason}).`
              : `Recorded sign-off on ${cst.costRef} for ${cst.menuItemName}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to record pricing review.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveMarketList = async (e: React.FormEvent) => {
    e.preventDefault();
    const valid = marketItems.filter((i) => i.itemName.trim() && i.qty > 0);
    if (!marketTitle.trim() || valid.length === 0) {
      setFeedback({ type: 'err', text: 'Provide a market list title and at least one itemized purchase row.' });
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
          unit: i.unit || 'kg',
          qty: Number(i.qty),
          marketPriceNgn: Number(i.marketPriceNgn),
          actualPaidPriceNgn: Number(i.actualPaidPriceNgn),
          supplierName: i.supplierName.trim() || 'Open Market Vendor',
        })),
      });
      setMarketTitle('');
      setMarketItems([
        {
          key: `mkt_${Date.now()}`,
          itemName: '',
          inventoryItemId: '',
          unit: 'kg',
          qty: 1,
          marketPriceNgn: 0,
          actualPaidPriceNgn: 0,
          supplierName: '',
        },
      ]);
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Market list ${res.marketList.listRef} recorded (${formatNgn(res.marketList.totalActualNgn)} actual vs ${formatNgn(res.marketList.totalEstimatedNgn)} market).`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to save market list.' });
    } finally {
      setBusy(false);
    }
  };

  const renderSignOffCell = (
    label: string,
    signOff: PosRecipeCosting['approvals']['auditor']
  ) => (
    <div className="p-2.5 border border-slate-200 rounded bg-white text-[11px]">
      <div className="flex items-center justify-between gap-1">
        <span className="font-semibold text-[#0B192C]">{label}</span>
        {signOff.approved ? (
          <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
            <CheckCircle2 className="w-3 h-3" />
            Approved
          </span>
        ) : signOff.rejected ? (
          <span className="inline-flex items-center gap-1 text-rose-700 font-semibold">
            <XCircle className="w-3 h-3" />
            Rejected
          </span>
        ) : (
          <span className="text-amber-700 font-medium">Pending</span>
        )}
      </div>
      {signOff.actorName && (
        <p className="text-slate-600 mt-1">
          {signOff.actorName} · {formatLagosDateTime(signOff.approvedAt)}
        </p>
      )}
      {signOff.note && <p className="text-slate-500 mt-0.5 truncate">{signOff.note}</p>}
    </div>
  );

  return (
    <div className="space-y-6">
      {/* Header & Strict Scope Notice */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#0B192C]">
              Restaurant &amp; Bar POS Cost Control Dashboard
            </h2>
            <p className="text-xs text-slate-500">
              Dedicated to Restaurant &amp; Bar POS recipes, ingredient measurements, portion yields, and selling price proposals. Proposed selling prices activate only after approval by Auditor, Administrator, and Restaurant &amp; Bar POS Supervisor.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded text-xs">
              <button
                type="button"
                onClick={() => setCostSubTab('costing')}
                className={`px-3 py-1.5 rounded font-semibold cursor-pointer ${
                  costSubTab === 'costing' ? 'bg-[#0B192C] text-white' : 'text-slate-600'
                }`}
              >
                R&amp;B Recipe Costing ({costings.length})
              </button>
              <button
                type="button"
                onClick={() => setCostSubTab('market_lists')}
                className={`px-3 py-1.5 rounded font-semibold cursor-pointer ${
                  costSubTab === 'market_lists' ? 'bg-[#0B192C] text-white' : 'text-slate-600'
                }`}
              >
                Market Lists ({(state.marketLists || []).length})
              </button>
              <button
                type="button"
                onClick={() => setCostSubTab('damaged_stock')}
                className={`px-3 py-1.5 rounded font-semibold cursor-pointer ${
                  costSubTab === 'damaged_stock' ? 'bg-[#0B192C] text-white' : 'text-slate-600'
                }`}
              >
                Damaged &amp; Expired Stock ({(state.damagedStockReports || []).length})
              </button>
            </div>
            <button
              type="button"
              onClick={() =>
                printDocument({
                  format: 'invoice',
                  title: 'Restaurant & Bar POS Cost Control Schedule',
                  docRef: `CST-RPT-${today}`,
                  issuedBy: user.name,
                  meta: [
                    { label: 'Scope', value: 'Restaurant & Bar POS Only' },
                    { label: 'Total Costed Items', value: String(metrics.totalSheets) },
                    { label: 'Approved & Active', value: String(metrics.approvedCount) },
                  ],
                  columns: [
                    { header: 'Cost Ref' },
                    { header: 'Menu Item & Outlet' },
                    { header: 'Portion Spec' },
                    { header: 'Portion Cost', align: 'right' },
                    { header: 'Proposed Price', align: 'right' },
                    { header: 'Food Cost %', align: 'right' },
                    { header: 'Status' },
                  ],
                  rows: filteredCostings.map((c) => [
                    c.costRef,
                    `${c.menuItemName} (${c.salesPoint})`,
                    `${c.portionSizeLabel} (Yield ${c.yieldPortions})`,
                    formatNgn(c.totalCostPerPortionNgn),
                    formatNgn(c.proposedSellingPriceNgn),
                    `${c.foodCostPct}%`,
                    c.status,
                  ]),
                })
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Schedule
            </button>
            <button
              type="button"
              onClick={() =>
                exportToExcel(
                  `gladmann_cost_control_${today}`,
                  'Cost Control Sheets',
                  [
                    { header: 'Cost Ref', value: (c) => c.costRef },
                    { header: 'Menu Item', value: (c) => c.menuItemName },
                    { header: 'Sales Point', value: (c) => c.salesPoint },
                    { header: 'Portion Size', value: (c) => c.portionSizeLabel },
                    { header: 'Yield Portions', value: (c) => c.yieldPortions },
                    { header: 'Ingredient Cost (NGN)', value: (c) => c.totalIngredientCostNgn },
                    { header: 'Prep Overhead (NGN)', value: (c) => c.overheadAndPrepNgn },
                    { header: 'Cost Per Portion (NGN)', value: (c) => c.totalCostPerPortionNgn },
                    { header: 'Current Price (NGN)', value: (c) => c.currentSellingPriceNgn },
                    { header: 'Proposed Price (NGN)', value: (c) => c.proposedSellingPriceNgn },
                    { header: 'Food Cost %', value: (c) => c.foodCostPct },
                    { header: 'Auditor Signed', value: (c) => (c.approvals.auditor.approved ? 'Yes' : 'No') },
                    { header: 'Admin Signed', value: (c) => (c.approvals.administrator.approved ? 'Yes' : 'No') },
                    { header: 'R&B POS Sup Signed', value: (c) => (c.approvals.posSupervisor.approved ? 'Yes' : 'No') },
                    { header: 'Status', value: (c) => c.status },
                  ],
                  filteredCostings
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
              Export Excel
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
            <p className="text-slate-500">Costed R&amp;B POS Items</p>
            <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C]">
              {metrics.totalSheets} / {rbMenuItems.length}
            </p>
          </div>
          <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
            <p className="text-slate-500">Approved &amp; Active</p>
            <p className="text-lg font-bold font-mono tabular-nums text-emerald-700">
              {metrics.approvedCount}
            </p>
          </div>
          <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
            <p className="text-slate-500">Pending 3-Party Sign-Off</p>
            <p className="text-lg font-bold font-mono tabular-nums text-amber-700">
              {metrics.pendingCount}
            </p>
          </div>
          <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
            <p className="text-slate-500">Average Cost-to-Price %</p>
            <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C]">
              {metrics.avgFoodCost}%
            </p>
          </div>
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

      {costSubTab === 'damaged_stock' && (
        <DamagedStockView state={state} user={user} onRefresh={onRefresh} />
      )}

      {costSubTab === 'market_lists' && (
        <div className="space-y-6">
          {canAuthorCosting && (
            <form
              onSubmit={handleSaveMarketList}
              className="bg-white border border-slate-200 rounded-lg p-5 space-y-4 text-xs"
            >
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <ShoppingBasket className="w-4 h-4 text-[#C59B43]" />
                  <h3 className="text-sm font-semibold text-[#0B192C]">
                    Record Market Survey &amp; Procurement Cost Verification
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setMarketItems((prev) => [
                      ...prev,
                      {
                        key: `mkt_${Date.now()}_${prev.length}`,
                        itemName: '',
                        inventoryItemId: '',
                        unit: 'kg',
                        qty: 1,
                        marketPriceNgn: 0,
                        actualPaidPriceNgn: 0,
                        supplierName: '',
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  Add Row
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-slate-600 mb-1">Market List Title</label>
                  <input
                    type="text"
                    required
                    value={marketTitle}
                    onChange={(e) => setMarketTitle(e.target.value)}
                    placeholder="e.g. Mile 12 Produce & Protein Run"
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
              <div className="space-y-2">
                {marketItems.map((row) => (
                  <div
                    key={row.key}
                    className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-[#F8F9FA] p-2 rounded border border-slate-200"
                  >
                    <div className="sm:col-span-3">
                      <input
                        type="text"
                        required
                        placeholder="Item name"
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
                        placeholder="Supplier"
                        value={row.supplierName}
                        onChange={(e) =>
                          setMarketItems((p) =>
                            p.map((x) => (x.key === row.key ? { ...x, supplierName: e.target.value } : x))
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
                            p.map((x) => (x.key === row.key ? { ...x, qty: Number(e.target.value) } : x))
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
                        placeholder="Market Est ₦"
                        value={row.marketPriceNgn || ''}
                        onChange={(e) =>
                          setMarketItems((p) =>
                            p.map((x) =>
                              x.key === row.key ? { ...x, marketPriceNgn: Number(e.target.value) } : x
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
                        placeholder="Actual Paid ₦"
                        value={row.actualPaidPriceNgn || ''}
                        onChange={(e) =>
                          setMarketItems((p) =>
                            p.map((x) =>
                              x.key === row.key ? { ...x, actualPaidPriceNgn: Number(e.target.value) } : x
                            )
                          )
                        }
                        className="w-full h-8 px-2 border border-slate-300 rounded bg-white font-mono"
                      />
                    </div>
                    <div className="sm:col-span-1 text-right">
                      {marketItems.length > 1 && (
                        <button
                          type="button"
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
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={busy}
                  className="px-5 py-2 bg-[#0B192C] text-white font-semibold rounded cursor-pointer"
                >
                  Save &amp; Verify Market List
                </button>
              </div>
            </form>
          )}

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Verified Market Lists &amp; Price Variance Register
              </h3>
              <span className="text-xs font-mono text-slate-500">
                {(state.marketLists || []).length} lists
              </span>
            </div>
            <div className="divide-y divide-slate-100">
              {(state.marketLists || []).length === 0 ? (
                <p className="p-6 text-xs text-slate-500">No market lists recorded yet.</p>
              ) : (
                (state.marketLists || []).map((ml) => {
                  const open = expandedMarketId === ml.id;
                  return (
                    <div key={ml.id} className="p-4 text-xs">
                      <div
                        onClick={() => setExpandedMarketId(open ? null : ml.id)}
                        className="flex flex-wrap items-center justify-between gap-2 cursor-pointer"
                      >
                        <div className="flex items-center gap-2">
                          {open ? (
                            <ChevronDown className="w-4 h-4 text-slate-400" />
                          ) : (
                            <ChevronRight className="w-4 h-4 text-slate-400" />
                          )}
                          <div>
                            <p className="font-semibold text-[#0B192C]">
                              <span className="font-mono">{ml.listRef}</span> · {ml.title}
                            </p>
                            <p className="text-slate-500">
                              {ml.department} · {ml.listDate} · {ml.items.length} item(s) · By {ml.createdByName}
                            </p>
                          </div>
                        </div>
                        <div className="text-right font-mono tabular-nums">
                          <span className="font-bold text-[#0B192C]">
                            Actual: {formatNgn(ml.totalActualNgn)}
                          </span>
                          <span
                            className={`block text-[11px] ${
                              ml.varianceNgn <= 0 ? 'text-emerald-700' : 'text-rose-700'
                            }`}
                          >
                            Variance: {ml.varianceNgn > 0 ? `+${formatNgn(ml.varianceNgn)}` : formatNgn(ml.varianceNgn)} ({ml.status})
                          </span>
                        </div>
                      </div>
                      {open && (
                        <div className="mt-3 ml-6 bg-[#F8F9FA] border border-slate-200 rounded overflow-x-auto">
                          <table className="w-full text-[11px]">
                            <thead>
                              <tr className="border-b border-slate-200 text-left text-slate-500">
                                <th className="py-1.5 px-2.5">Item</th>
                                <th className="py-1.5 px-2.5">Supplier</th>
                                <th className="py-1.5 px-2.5 text-right">Qty</th>
                                <th className="py-1.5 px-2.5 text-right">Market Price</th>
                                <th className="py-1.5 px-2.5 text-right">Actual Paid</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {ml.items.map((it, idx) => (
                                <tr key={idx}>
                                  <td className="py-1.5 px-2.5 font-medium text-[#0B192C]">{it.itemName}</td>
                                  <td className="py-1.5 px-2.5 text-slate-600">{it.supplierName}</td>
                                  <td className="py-1.5 px-2.5 text-right font-mono">
                                    {it.qty} {it.unit}
                                  </td>
                                  <td className="py-1.5 px-2.5 text-right font-mono">
                                    {formatNgn(it.marketPriceNgn)}
                                  </td>
                                  <td className="py-1.5 px-2.5 text-right font-mono font-semibold">
                                    {formatNgn(it.actualPaidPriceNgn)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {costSubTab === 'costing' && (
        <>

      {/* Recipe Measurement & Portion Costing Builder */}
      {canAuthorCosting && (
        <form
          onSubmit={handleSaveRecipe}
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-4 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <Scale className="w-4 h-4 text-[#A8802B]" />
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Establish Measurement, Portion Size &amp; Selling Price (Restaurant &amp; Bar POS)
              </h3>
            </div>
            <span className="text-[11px] font-mono text-slate-500">
              Requires Auditor + Administrator + R&amp;B POS Supervisor sign-off
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="lg:col-span-2">
              <label className="block text-slate-600 mb-1">Restaurant / Bar POS Menu Item</label>
              <select
                value={selectedMenuItem?.id || ''}
                onChange={(e) => handleMenuChange(e.target.value)}
                className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white font-medium"
              >
                {rbMenuItems.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} · {m.salesPoint} ({formatNgn(m.priceNgn)})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Portion Size Specification</label>
              <input
                type="text"
                required
                value={portionSizeLabel}
                onChange={(e) => setPortionSizeLabel(e.target.value)}
                placeholder="e.g. 1 Plated Bowl (450g) / 300ml Glass"
                className="w-full h-9 px-2.5 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Yield Portions per Batch</label>
              <input
                type="number"
                min={1}
                required
                value={yieldPortions}
                onChange={(e) => setYieldPortions(Math.max(1, Number(e.target.value)))}
                className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono"
              />
            </div>
          </div>

          {/* Ingredient Measurements */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#0B192C]">Ingredient &amp; Beverage Measurements</span>
              <button
                type="button"
                onClick={addIngredientRow}
                className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded text-[11px] font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                Add Ingredient Line
              </button>
            </div>

            <div className="space-y-2">
              {ingredients.map((line) => (
                <div
                  key={line.key}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-[#F8F9FA] p-2 rounded border border-slate-200"
                >
                  <div className="sm:col-span-3">
                    <select
                      value={line.inventoryItemId}
                      onChange={(e) => {
                        const inv = state.inventoryItems.find((i) => i.id === e.target.value);
                        if (inv) {
                          updateIngredientRow(line.key, {
                            inventoryItemId: inv.id,
                            ingredientName: inv.name,
                            unitCostNgn: inv.unitCostNgn,
                          });
                        } else {
                          updateIngredientRow(line.key, { inventoryItemId: '' });
                        }
                      }}
                      className="w-full h-8 px-2 border border-slate-300 rounded bg-white text-[11px]"
                    >
                      <option value="">Custom Ingredient...</option>
                      {state.inventoryItems.map((inv) => (
                        <option key={inv.id} value={inv.id}>
                          Store: {inv.name} ({formatNgn(inv.unitCostNgn)}/{inv.unit})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-3">
                    <input
                      type="text"
                      required
                      placeholder="Ingredient name"
                      value={line.ingredientName}
                      onChange={(e) =>
                        updateIngredientRow(line.key, { ingredientName: e.target.value })
                      }
                      className="w-full h-8 px-2 border border-slate-300 rounded bg-white text-[11px]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      placeholder="Qty"
                      value={line.measurementQty}
                      onChange={(e) =>
                        updateIngredientRow(line.key, {
                          measurementQty: Number(e.target.value),
                        })
                      }
                      className="w-full h-8 px-2 border border-slate-300 rounded bg-white font-mono text-[11px]"
                    />
                  </div>
                  <div className="sm:col-span-1">
                    <select
                      value={line.measurementUnit}
                      onChange={(e) =>
                        updateIngredientRow(line.key, { measurementUnit: e.target.value })
                      }
                      className="w-full h-8 px-1.5 border border-slate-300 rounded bg-white text-[11px]"
                    >
                      {MEASUREMENT_UNITS.map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <input
                      type="number"
                      min={0}
                      required
                      placeholder="Unit Cost ₦"
                      value={line.unitCostNgn}
                      onChange={(e) =>
                        updateIngredientRow(line.key, { unitCostNgn: Number(e.target.value) })
                      }
                      className="w-full h-8 px-2 border border-slate-300 rounded bg-white font-mono text-[11px]"
                    />
                  </div>
                  <div className="sm:col-span-1 flex items-center justify-between gap-1">
                    <span className="font-mono tabular-nums font-semibold text-[#0B192C] text-[11px]">
                      {formatNgn(line.measurementQty * line.unitCostNgn)}
                    </span>
                    <button
                      type="button"
                      onClick={() => removeIngredientRow(line.key)}
                      className="text-slate-400 hover:text-rose-700 cursor-pointer"
                      aria-label="Remove line"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-slate-600 mb-1">Prep / Garnish / Fuel Overhead (₦)</label>
              <input
                type="number"
                min={0}
                value={overheadAndPrepNgn}
                onChange={(e) => setOverheadAndPrepNgn(Math.max(0, Number(e.target.value)))}
                className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Proposed POS Selling Price (₦)</label>
              <input
                type="number"
                min={1}
                required
                value={proposedSellingPriceNgn}
                onChange={(e) => setProposedSellingPriceNgn(Math.max(0, Number(e.target.value)))}
                className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono font-bold text-[#0B192C]"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Cost Control Notes</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Portion control & margin notes..."
                className="w-full h-9 px-2.5 border border-slate-300 rounded"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 p-3 bg-[#F8F9FA] border border-slate-200 rounded">
            <div>
              <p className="text-[11px] text-slate-500">Ingredient Cost</p>
              <p className="font-mono font-semibold text-[#0B192C]">{formatNgn(totalIngredientCost)}</p>
            </div>
            <div>
              <p className="text-[11px] text-slate-500">Cost / Portion</p>
              <p className="font-mono font-bold text-[#0B192C]">{formatNgn(costPerPortion)}</p>
            </div>
            <div>
              <p className="text-[11px] text-slate-500">Current Menu Price</p>
              <p className="font-mono font-semibold text-slate-700">
                {formatNgn(selectedMenuItem?.priceNgn || 0)}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-slate-500">Food Cost %</p>
              <p
                className={`font-mono font-bold ${
                  liveFoodCostPct > 40 ? 'text-rose-700' : 'text-emerald-700'
                }`}
              >
                {liveFoodCostPct}%
              </p>
            </div>
            <div>
              <p className="text-[11px] text-slate-500">Gross Margin</p>
              <p className="font-mono font-bold text-[#0B192C]">{formatNgn(liveMargin)}</p>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busy || !selectedMenuItem}
              className="px-5 py-2.5 bg-[#0B192C] hover:bg-[#132844] text-white font-semibold rounded cursor-pointer"
            >
              Submit Costing &amp; Selling Price for 3-Party Approval
            </button>
          </div>
        </form>
      )}

      {/* Cost Control Register & 3-Party Approval Workflow */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-[#0B192C]">
            Recipe Costing Sheets &amp; 3-Party Price Sign-Off ({filteredCostings.length})
          </h3>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={outletFilter}
              onChange={(e) => setOutletFilter(e.target.value)}
              className="h-9 px-2.5 border border-slate-300 rounded bg-white"
            >
              <option value="All">All R&amp;B Outlets</option>
              <option value="Main Restaurant">Main Restaurant</option>
              <option value="Sky Lounge Bar">Sky Lounge Bar</option>
              <option value="Pool Bar">Pool Bar</option>
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-9 px-2.5 border border-slate-300 rounded bg-white"
            >
              <option value="All">All Statuses</option>
              <option value="Pending Approvals">Pending Approvals</option>
              <option value="Approved & Active">Approved &amp; Active</option>
              <option value="Rejected">Rejected</option>
            </select>
          </div>
        </div>

        {filteredCostings.length === 0 ? (
          <p className="text-xs text-slate-500 py-8 text-center">
            No costing sheets match the selected outlet/status filter.
          </p>
        ) : (
          <div className="space-y-4">
            {filteredCostings.map((cst) => {
              const showAuditorBtn =
                canSignAsAuditor &&
                cst.status !== 'Approved & Active' &&
                !cst.approvals.auditor.approved;
              const showAdminBtn =
                canSignAsAdmin &&
                cst.status !== 'Approved & Active' &&
                !cst.approvals.administrator.approved;
              const showSupBtn =
                canSignAsPosSupervisor &&
                cst.status !== 'Approved & Active' &&
                !cst.approvals.posSupervisor.approved;
              const canTakeAction = showAuditorBtn || showAdminBtn || showSupBtn;
              const isExpanded = expandedCostIds[cst.id] ?? cst.status === 'Pending Approvals';

              return (
                <div
                  key={cst.id}
                  className="border border-slate-200 rounded-md p-4 bg-[#F8F9FA] text-xs space-y-3"
                >
                  <div
                    onClick={() =>
                      setExpandedCostIds((prev) => ({ ...prev, [cst.id]: !isExpanded }))
                    }
                    className="flex flex-wrap items-start justify-between gap-2 cursor-pointer"
                  >
                    <div className="flex items-start gap-2">
                      {isExpanded ? (
                        <ChevronDown className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
                      )}
                      <div>
                        <div className="flex flex-wrap items-center gap-2 font-mono text-slate-500">
                          <span className="font-bold text-[#0B192C]">{cst.costRef}</span>
                          <span aria-hidden="true">·</span>
                          <span>{cst.salesPoint}</span>
                          <span aria-hidden="true">·</span>
                          <span>{cst.category}</span>
                          <span aria-hidden="true">·</span>
                          <span>By {cst.createdByName}</span>
                        </div>
                        <h4 className="text-sm font-bold text-[#0B192C] mt-0.5">
                          {cst.menuItemName}{' '}
                          <span className="font-normal text-xs text-slate-600">
                            — {cst.portionSizeLabel} (Yield: {cst.yieldPortions})
                          </span>
                        </h4>
                      </div>
                    </div>

                    <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                      {canAuthorCosting && (
                        <button
                          type="button"
                          onClick={() => loadExistingIntoBuilder(cst)}
                          className="px-2.5 py-1 border border-slate-300 bg-white rounded text-[11px] font-medium text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                        >
                          Load in Builder
                        </button>
                      )}
                      <span
                        className={`px-2.5 py-1 border rounded text-[11px] font-semibold ${
                          cst.status === 'Approved & Active'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : cst.status === 'Rejected'
                              ? 'bg-rose-50 border-rose-200 text-rose-800'
                              : 'bg-amber-50 border-amber-200 text-amber-800'
                        }`}
                      >
                        {cst.status}
                      </span>
                    </div>
                  </div>

                  {isExpanded && (
                    <>
                      {/* Ingredient Measurement Breakdown */}
                  <div className="bg-white border border-slate-200 rounded overflow-x-auto">
                    <table className="w-full text-[11px]">
                      <thead className="border-b border-slate-200 text-slate-500 text-left">
                        <tr>
                          <th className="py-1.5 px-2.5">Measured Ingredient / Component</th>
                          <th className="py-1.5 px-2.5 text-right">Measurement</th>
                          <th className="py-1.5 px-2.5 text-right">Unit Cost</th>
                          <th className="py-1.5 px-2.5 text-right">Line Cost</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {cst.ingredients.map((ing) => (
                          <tr key={ing.id}>
                            <td className="py-1.5 px-2.5 font-medium text-[#0B192C]">
                              {ing.ingredientName}
                            </td>
                            <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">
                              {ing.measurementQty} {ing.measurementUnit}
                            </td>
                            <td className="py-1.5 px-2.5 text-right font-mono tabular-nums text-slate-600">
                              {formatNgn(ing.unitCostNgn)}
                            </td>
                            <td className="py-1.5 px-2.5 text-right font-mono tabular-nums font-semibold">
                              {formatNgn(ing.lineCostNgn)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Economics Strip */}
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]">
                    <div className="p-2 bg-white border border-slate-200 rounded">
                      <span className="text-slate-500 block">Prep Overhead</span>
                      <span className="font-mono font-semibold">{formatNgn(cst.overheadAndPrepNgn)}</span>
                    </div>
                    <div className="p-2 bg-white border border-slate-200 rounded">
                      <span className="text-slate-500 block">Cost / Portion</span>
                      <span className="font-mono font-bold text-[#0B192C]">
                        {formatNgn(cst.totalCostPerPortionNgn)}
                      </span>
                    </div>
                    <div className="p-2 bg-white border border-slate-200 rounded">
                      <span className="text-slate-500 block">Current POS Price</span>
                      <span className="font-mono font-semibold">
                        {formatNgn(cst.currentSellingPriceNgn)}
                      </span>
                    </div>
                    <div className="p-2 bg-white border border-slate-200 rounded">
                      <span className="text-slate-500 block">Proposed Price</span>
                      <span className="font-mono font-bold text-[#A8802B]">
                        {formatNgn(cst.proposedSellingPriceNgn)}
                      </span>
                    </div>
                    <div className="p-2 bg-white border border-slate-200 rounded">
                      <span className="text-slate-500 block">Food Cost / Margin</span>
                      <span className="font-mono font-bold text-emerald-700">
                        {cst.foodCostPct}% · {formatNgn(cst.grossMarginNgn)}
                      </span>
                    </div>
                  </div>

                  {/* 3-Party Sign-Off Matrix */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {renderSignOffCell('1. Auditor', cst.approvals.auditor)}
                    {renderSignOffCell('2. Administrator', cst.approvals.administrator)}
                    {renderSignOffCell('3. R&B POS Supervisor', cst.approvals.posSupervisor)}
                  </div>

                  {canTakeAction && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <input
                        type="text"
                        value={reviewNotes[cst.id] || ''}
                        onChange={(e) => setReviewNotes({ ...reviewNotes, [cst.id]: e.target.value })}
                        placeholder="Optional sign-off / rejection remark..."
                        className="flex-1 min-w-[220px] h-9 px-3 border border-slate-300 rounded bg-white text-xs"
                      />
                      {showAuditorBtn && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleReviewCosting(cst, 'Approve', 'auditor')}
                          className="h-9 px-3 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold rounded whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          Approve (Auditor)
                        </button>
                      )}
                      {showAdminBtn && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleReviewCosting(cst, 'Approve', 'administrator')}
                          className="h-9 px-3 bg-[#0B192C] hover:bg-[#132844] text-white font-semibold rounded whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          Approve (Administrator)
                        </button>
                      )}
                      {showSupBtn && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleReviewCosting(cst, 'Approve', 'posSupervisor')}
                          className="h-9 px-3 bg-[#C59B43] hover:bg-[#A8802B] text-[#0B192C] font-semibold rounded whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          Approve (R&amp;B POS Supervisor)
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          handleReviewCosting(
                            cst,
                            'Reject',
                            showAuditorBtn
                              ? 'auditor'
                              : showSupBtn
                                ? 'posSupervisor'
                                : 'administrator'
                          )
                        }
                        className="h-9 px-3 border border-rose-300 bg-white text-rose-700 font-semibold rounded hover:bg-rose-50 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Reject
                      </button>
                    </div>
                  )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
        </>
      )}
    </div>
  );
};
