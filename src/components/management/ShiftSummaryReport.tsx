import React, { useMemo, useState } from 'react';
import { FileSpreadsheet, Printer } from 'lucide-react';
import { exportToExcel, printShiftSummary, type ShiftSummaryCategorySection } from '../../lib/exportPrint';
import { formatAmountTwoDecimals, getLagosShiftDateFromIso, getLagosToday } from '../../lib/format';
import type { ManagementStateSnapshot, SalesPointName, StaffUser } from '../../types/hotel';

interface ShiftSummaryReportProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  unitFilter?: 'Restaurant & Bar' | 'Restaurant' | 'Bar' | 'Laundry';
  initialPoint?: 'All' | SalesPointName;
}

export const ShiftSummaryReport: React.FC<ShiftSummaryReportProps> = ({
  state,
  user,
  unitFilter,
  initialPoint,
}) => {
  const today = getLagosToday();
  const branch = useMemo(
    () => state.branches?.find((b) => b.id === (user.branchId || 'br_vi')) || state.branches?.[0],
    [state.branches, user.branchId]
  );

  const availablePoints = useMemo(() => {
    if (unitFilter === 'Restaurant') return ['Main Restaurant'] as const;
    if (unitFilter === 'Bar') return ['Sky Lounge Bar', 'Pool Bar'] as const;
    if (unitFilter === 'Restaurant & Bar') return ['All', 'Main Restaurant', 'Sky Lounge Bar', 'Pool Bar'] as const;
    if (unitFilter === 'Laundry') return ['Laundry Desk'] as const;
    return ['All', 'Main Restaurant', 'Sky Lounge Bar', 'Pool Bar', 'Laundry Desk'] as const;
  }, [unitFilter]);

  const [selectedPoint, setSelectedPoint] = useState<string>(
    () =>
      initialPoint ||
      (unitFilter === 'Restaurant'
        ? 'Main Restaurant'
        : unitFilter === 'Laundry'
          ? 'Laundry Desk'
          : 'All')
  );
  const [selectedUser, setSelectedUser] = useState<string>('All');
  const [dateFrom, setDateFrom] = useState<string>(today);
  const [dateTo, setDateTo] = useState<string>(today);
  const [costCenterInput, setCostCenterInput] = useState<string>('AUTO');

  const menuMap = useMemo(() => new Map(state.menuItems.map((m) => [m.id, m])), [state.menuItems]);
  const laundryMap = useMemo(
    () => new Map(state.laundryServices.map((s) => [s.id, s])),
    [state.laundryServices]
  );

  const staffOptions = useMemo(() => {
    const names = new Set<string>();
    if (unitFilter !== 'Laundry') {
      for (const o of state.posOrders) names.add(o.staffName);
    }
    if (!unitFilter || unitFilter === 'Laundry') {
      for (const o of state.laundryOrders) names.add(o.staffName);
    }
    return ['All', ...Array.from(names).sort()];
  }, [state.posOrders, state.laundryOrders, unitFilter]);

  const reportData = useMemo(() => {
    const matchesPoint = (sp: SalesPointName) => {
      if (selectedPoint === 'All') {
        if (unitFilter === 'Restaurant') return sp === 'Main Restaurant';
        if (unitFilter === 'Bar') return sp === 'Sky Lounge Bar' || sp === 'Pool Bar';
        if (unitFilter === 'Restaurant & Bar') {
          return sp === 'Main Restaurant' || sp === 'Sky Lounge Bar' || sp === 'Pool Bar';
        }
        if (unitFilter === 'Laundry') return sp === 'Laundry Desk';
        return true;
      }
      return sp === selectedPoint;
    };

    const matchesDate = (iso: string) => {
      const sDate = getLagosShiftDateFromIso(iso, today);
      if (dateFrom && sDate < dateFrom) return false;
      if (dateTo && sDate > dateTo) return false;
      return true;
    };

    const matchingPos =
      unitFilter === 'Laundry'
        ? []
        : state.posOrders.filter(
            (o) =>
              matchesPoint(o.salesPoint) &&
              matchesDate(o.createdAt) &&
              (selectedUser === 'All' || o.staffName === selectedUser)
          );

    const includeLaundry =
      unitFilter === 'Laundry' || (!unitFilter && (selectedPoint === 'All' || selectedPoint === 'Laundry Desk'));
    const matchingLaundry = includeLaundry
      ? state.laundryOrders.filter(
          (l) =>
            matchesDate(l.createdAt) &&
            (selectedUser === 'All' || l.staffName === selectedUser)
        )
      : [];

    // Group active sales lines by Menu/Service Category
    const categoryBuckets = new Map<
      string,
      Map<string, { description: string; qty: number; amountNgn: number }>
    >();

    const addItemToCategory = (catName: string, desc: string, qty: number, lineTotal: number) => {
      if (!categoryBuckets.has(catName)) categoryBuckets.set(catName, new Map());
      const bucket = categoryBuckets.get(catName)!;
      const existing = bucket.get(desc) || { description: desc, qty: 0, amountNgn: 0 };
      existing.qty += qty;
      existing.amountNgn += lineTotal;
      bucket.set(desc, existing);
    };

    let totalDiscountsNgn = 0;
    let discountOrderCount = 0;
    let totalVoidsNgn = 0;
    let voidOrderCount = 0;

    // Receipts buckets
    const receiptBuckets = new Map<string, { description: string; qty: number; amountNgn: number }>();
    const addReceipt = (label: string, amt: number) => {
      const existing = receiptBuckets.get(label) || { description: label, qty: 0, amountNgn: 0 };
      existing.qty += 1;
      existing.amountNgn += amt;
      receiptBuckets.set(label, existing);
    };

    for (const o of matchingPos) {
      if (o.voidStatus === 'Voided') {
        totalVoidsNgn += o.totalNgn;
        voidOrderCount += 1;
        continue;
      }
      for (const line of o.items) {
        const menu = menuMap.get(line.itemId);
        const catName =
          menu?.category ||
          (o.department === 'Bar' ? 'Beverage' : 'Food');
        addItemToCategory(catName, line.name, line.qty, line.lineTotalNgn);
      }
      if ((o.discountNgn || 0) > 0) {
        totalDiscountsNgn += o.discountNgn;
        discountOrderCount += 1;
      }
      // Categorize receipt
      if (o.paymentMethod === 'POS') {
        const label = o.terminalPayment?.provider
          ? `POS (${o.terminalPayment.provider})`
          : 'POS Terminal';
        addReceipt(label, o.totalNgn);
      } else if (o.paymentMethod === 'Room Charge') {
        addReceipt('Guest Account (Room Charge)', o.totalNgn);
      } else if (o.paymentMethod === 'Corporate Account') {
        addReceipt('Corporate / Company Account', o.totalNgn);
      } else if (o.paymentMethod === 'Complimentary') {
        addReceipt('Complimentary (House / Zero-Charge)', o.totalNgn);
      } else if (o.paymentMethod === 'Cash') {
        addReceipt('Cash', o.totalNgn);
      } else if (o.paymentMethod === 'Bank Transfer') {
        addReceipt('Bank Transfer', o.totalNgn);
      } else {
        addReceipt(o.paymentMethod || 'Other', o.totalNgn);
      }
    }

    for (const l of matchingLaundry) {
      if (l.voidStatus === 'Voided') {
        totalVoidsNgn += l.totalNgn;
        voidOrderCount += 1;
        continue;
      }
      for (const line of l.items) {
        const svc = laundryMap.get(line.itemId);
        addItemToCategory(svc?.category || 'Laundry Services', line.name, line.qty, line.lineTotalNgn);
      }
      if ((l.discountNgn || 0) > 0) {
        totalDiscountsNgn += l.discountNgn || 0;
        discountOrderCount += 1;
      }
      if (l.paymentMethod === 'POS') {
        const label = l.terminalPayment?.provider
          ? `POS (${l.terminalPayment.provider})`
          : 'POS Terminal';
        addReceipt(label, l.totalNgn);
      } else if (l.paymentMethod === 'Room Charge') {
        addReceipt('Guest Account (Room Charge)', l.totalNgn);
      } else if (l.paymentMethod === 'Corporate Account') {
        addReceipt('Corporate / Company Account', l.totalNgn);
      } else if (l.paymentMethod === 'Complimentary') {
        addReceipt('Complimentary (House / Zero-Charge)', l.totalNgn);
      } else {
        addReceipt(l.paymentMethod || 'Cash', l.totalNgn);
      }
    }

    const salesCategories: ShiftSummaryCategorySection[] = Array.from(categoryBuckets.entries()).map(
      ([categoryName, itemMap]) => {
        const items = Array.from(itemMap.values()).sort((a, b) => b.amountNgn - a.amountNgn);
        const categoryTotalNgn = items.reduce((s, i) => s + i.amountNgn, 0);
        return { categoryName, items, categoryTotalNgn };
      }
    );

    const grossSalesNgn = salesCategories.reduce((s, c) => s + c.categoryTotalNgn, 0);
    const netSalesNgn = grossSalesNgn - totalDiscountsNgn;

    const others: Array<{ description: string; qty: number; amountNgn: number }> = [];
    if (totalDiscountsNgn > 0) {
      others.push({
        description: 'Discounts Granted',
        qty: discountOrderCount,
        amountNgn: -totalDiscountsNgn,
      });
    }
    if (totalVoidsNgn > 0) {
      others.push({
        description: 'Voided / Cancelled Transactions',
        qty: voidOrderCount,
        amountNgn: totalVoidsNgn,
      });
    }

    const receipts = Array.from(receiptBuckets.values()).sort((a, b) => b.amountNgn - a.amountNgn);
    const totalReceiptsNgn = receipts.reduce((s, r) => s + r.amountNgn, 0);
    const netReceiptsNgn = totalReceiptsNgn;
    const reconciliationDiffNgn = netReceiptsNgn - netSalesNgn;

    const matchingShifts = state.shiftReports.filter((sh) => {
      if (selectedPoint !== 'All' && sh.salesPoint !== selectedPoint) return false;
      if (dateFrom && sh.shiftDate < dateFrom) return false;
      if (dateTo && sh.shiftDate > dateTo) return false;
      return true;
    });

    const autoCostCenter = `${branch?.code || 'LOS-VI'} · ${matchingShifts.length || 1} Shift(s)`;

    return {
      salesCategories,
      grossSalesNgn,
      netSalesNgn,
      others,
      receipts,
      totalReceiptsNgn,
      netReceiptsNgn,
      reconciliationDiffNgn,
      autoCostCenter,
    };
  }, [
    state.posOrders,
    state.laundryOrders,
    state.shiftReports,
    selectedPoint,
    selectedUser,
    dateFrom,
    dateTo,
    unitFilter,
    today,
    menuMap,
    laundryMap,
    branch,
  ]);

  const effectivePointLabel =
    selectedPoint === 'All'
      ? unitFilter === 'Bar'
        ? 'Sky Lounge Bar & Pool Bar'
        : unitFilter === 'Restaurant & Bar'
          ? 'Restaurant & Bar Outlets'
          : 'All POS Outlets'
      : selectedPoint;
  const effectiveUserLabel = selectedUser === 'All' ? 'All Shift Cashiers / Staff' : selectedUser;
  const effectiveDateRange = dateFrom === dateTo ? `${dateFrom} (07:30 – 07:30 WAT)` : `${dateFrom} to ${dateTo}`;
  const effectiveCC = costCenterInput === 'AUTO' ? reportData.autoCostCenter : costCenterInput;

  const triggerPrint = (format: 'invoice' | 'docket') => {
    printShiftSummary({
      format,
      hotelName: branch?.name || 'GLADMANN HOTEL',
      address: branch?.address || '14 Adeola Odeku Street, Victoria Island, Lagos',
      phone: branch?.phone || '+234 800 452 3626',
      email: branch?.email || 'vi.concierge@gladmannhotel.ng',
      point: effectivePointLabel,
      user: effectiveUserLabel,
      dateRange: effectiveDateRange,
      costCenter: effectiveCC,
      salesCategories: reportData.salesCategories,
      netSalesNgn: reportData.netSalesNgn,
      others: reportData.others,
      receipts: reportData.receipts,
      totalReceiptsNgn: reportData.totalReceiptsNgn,
      netReceiptsNgn: reportData.netReceiptsNgn,
      reconciliationDiffNgn: reportData.reconciliationDiffNgn,
      generatedBy: user.name,
    });
  };

  const handleExportExcel = () => {
    const flatRows: Array<{ section: string; description: string; qty: number | ''; amount: number | ''; total: number | '' }> = [];
    for (const cat of reportData.salesCategories) {
      flatRows.push({ section: 'CATEGORY', description: cat.categoryName, qty: '', amount: '', total: '' });
      for (const item of cat.items) {
        flatRows.push({
          section: cat.categoryName,
          description: item.description,
          qty: item.qty,
          amount: item.amountNgn,
          total: '',
        });
      }
      flatRows.push({
        section: 'SUBTOTAL',
        description: `TOTAL: ${cat.categoryName.toUpperCase()}`,
        qty: '',
        amount: '',
        total: cat.categoryTotalNgn,
      });
    }
    flatRows.push({ section: 'NET SALES', description: 'NET SALES:', qty: '', amount: '', total: reportData.netSalesNgn });
    for (const o of reportData.others) {
      flatRows.push({ section: 'Others', description: o.description, qty: o.qty, amount: o.amountNgn, total: '' });
    }
    for (const r of reportData.receipts) {
      flatRows.push({ section: 'Receipts', description: r.description, qty: r.qty, amount: r.amountNgn, total: '' });
    }
    flatRows.push({ section: 'RECEIPTS', description: 'TOTAL: RECEIPTS', qty: '', amount: '', total: reportData.totalReceiptsNgn });
    flatRows.push({ section: 'RECEIPTS', description: 'NET RECEIPTS:', qty: '', amount: '', total: reportData.netReceiptsNgn });

    exportToExcel(
      `Shift_Summary_${effectivePointLabel}_${dateFrom}`,
      'SHIFT SUMMARY',
      [
        { header: 'Section', value: (r) => r.section },
        { header: 'Description', value: (r) => r.description },
        { header: 'Quantity', value: (r) => r.qty },
        { header: 'Amount (NGN)', value: (r) => r.amount },
        { header: 'Total (NGN)', value: (r) => r.total },
      ],
      flatRows
    );
  };

  return (
    <div className="space-y-4">
      {/* Filter & Export Controls */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 flex-1">
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">POINT (Outlet)</label>
            <select
              value={selectedPoint}
              onChange={(e) => setSelectedPoint(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
            >
              {availablePoints.map((pt) => (
                <option key={pt} value={pt}>
                  {pt === 'All' ? 'All POS Outlets' : pt}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">USER (Cashier / Staff)</label>
            <select
              value={selectedUser}
              onChange={(e) => setSelectedUser(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
            >
              {staffOptions.map((st) => (
                <option key={st} value={st}>
                  {st === 'All' ? 'All Shift Staff' : st}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">Date From</label>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">Date To</label>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">C.C. (Cost Center)</label>
            <input
              type="text"
              value={costCenterInput === 'AUTO' ? '' : costCenterInput}
              onChange={(e) => setCostCenterInput(e.target.value || 'AUTO')}
              placeholder={reportData.autoCostCenter}
              className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded"
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => triggerPrint('invoice')}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white rounded text-xs font-medium text-[#0B192C] hover:bg-slate-50 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            Print / PDF (A4)
          </button>
          <button
            type="button"
            onClick={() => triggerPrint('docket')}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white rounded text-xs font-medium text-[#0B192C] hover:bg-slate-50 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            80mm Thermal
          </button>
          <button
            type="button"
            onClick={handleExportExcel}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#0B192C] text-white rounded text-xs font-medium hover:bg-[#132844] cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#D6B265]" />
            Excel
          </button>
        </div>
      </div>

      {/* Formal SHIFT SUMMARY Document Sheet */}
      <div className="bg-white border border-slate-300 rounded-lg p-6 sm:p-8 max-w-4xl mx-auto shadow-sm">
        {/* Header: Left SVG Logo + Hotel Details */}
        <div className="flex items-start gap-4">
          <svg
            width="52"
            height="52"
            viewBox="0 0 64 64"
            xmlns="http://www.w3.org/2000/svg"
            className="shrink-0"
            aria-label="Gladmann Hotel Crest"
          >
            <rect x="2" y="2" width="60" height="60" rx="10" fill="#0B192C" />
            <rect x="6" y="6" width="52" height="52" rx="7" fill="none" stroke="#C59B43" strokeWidth="2" />
            <path d="M22 44V20h20v5H27v5h12v5H27v4h15v5H22z" fill="#C59B43" />
            <circle cx="44" cy="20" r="3" fill="#FFFFFF" />
          </svg>
          <div>
            <h2 className="text-lg font-extrabold tracking-wide uppercase text-[#0B192C]">
              {branch?.name || 'GLADMANN HOTEL'}
            </h2>
            <p className="text-xs text-slate-600">
              {branch?.address || '14 Adeola Odeku Street, Victoria Island, Lagos'}
            </p>
            <p className="text-xs text-slate-600">
              Tel: {branch?.phone || '+234 800 452 3626'} · Email: {branch?.email || 'vi.concierge@gladmannhotel.ng'}
            </p>
          </div>
        </div>

        {/* Centered Report Title */}
        <h3 className="text-center text-lg font-extrabold tracking-[0.2em] uppercase text-[#0B192C] mt-5 mb-2">
          SHIFT SUMMARY
        </h3>

        {/* Divider */}
        <div className="border-t-2 border-[#0B192C] my-3" />

        {/* Metadata Block */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-1.5 text-xs mb-5">
          <div className="flex gap-2">
            <span className="font-extrabold text-[#0B192C] w-16">POINT:</span>
            <span className="font-semibold text-slate-800">{effectivePointLabel}</span>
          </div>
          <div className="flex gap-2">
            <span className="font-extrabold text-[#0B192C] w-16">DATE:</span>
            <span className="font-semibold text-slate-800 font-mono">{effectiveDateRange}</span>
          </div>
          <div className="flex gap-2">
            <span className="font-extrabold text-[#0B192C] w-16">USER:</span>
            <span className="font-semibold text-slate-800">{effectiveUserLabel}</span>
          </div>
          <div className="flex gap-2">
            <span className="font-extrabold text-[#0B192C] w-16">C.C.:</span>
            <span className="font-semibold text-slate-800 font-mono">{effectiveCC}</span>
          </div>
        </div>

        {/* Body Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-y-2 border-[#0B192C] bg-slate-50 text-[#0B192C] uppercase">
                <th className="py-2 px-2 text-left font-bold">Description</th>
                <th className="py-2 px-2 text-right font-bold">Quantity</th>
                <th className="py-2 px-2 text-right font-bold">Amount (₦)</th>
                <th className="py-2 px-2 text-right font-bold">Total (₦)</th>
              </tr>
            </thead>
            <tbody>
              {reportData.salesCategories.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-6 text-center text-slate-500 italic">
                    No active sales recorded for the selected POS Point / Date window.
                  </td>
                </tr>
              ) : (
                reportData.salesCategories.map((cat) => (
                  <React.Fragment key={cat.categoryName}>
                    <tr>
                      <td colSpan={4} className="pt-4 pb-1 px-2 font-extrabold underline text-[#0B192C]">
                        {cat.categoryName}
                      </td>
                    </tr>
                    {cat.items.map((item, idx) => (
                      <tr key={item.description}>
                        <td className="py-1 pl-7 pr-2 text-slate-800">{item.description}</td>
                        <td className="py-1 px-2 text-right font-mono tabular-nums text-slate-700">
                          {item.qty}
                        </td>
                        <td
                          className={`py-1 px-2 text-right font-mono tabular-nums text-slate-800 ${
                            idx === cat.items.length - 1 ? 'border-b border-[#0B192C]' : ''
                          }`}
                        >
                          {formatAmountTwoDecimals(item.amountNgn)}
                        </td>
                        <td className="py-1 px-2" />
                      </tr>
                    ))}
                    <tr>
                      <td className="py-1.5 pl-4 pr-2 font-bold text-[#0B192C]">
                        TOTAL: {cat.categoryName.toUpperCase()}
                      </td>
                      <td />
                      <td />
                      <td className="py-1.5 px-2 text-right font-mono font-extrabold tabular-nums text-[#0B192C]">
                        {formatAmountTwoDecimals(cat.categoryTotalNgn)}
                      </td>
                    </tr>
                  </React.Fragment>
                ))
              )}

              {/* NET SALES with double underline */}
              <tr>
                <td className="py-2.5 px-2 font-extrabold text-[#0B192C] text-sm">NET SALES:</td>
                <td />
                <td />
                <td className="py-2.5 px-2 text-right font-mono font-extrabold text-sm tabular-nums text-[#0B192C]">
                  <span className="inline-block border-t border-[#0B192C] border-b-4 border-double pb-0.5 pt-0.5">
                    {formatAmountTwoDecimals(reportData.netSalesNgn)}
                  </span>
                </td>
              </tr>

              {/* Others Section */}
              <tr>
                <td colSpan={4} className="pt-5 pb-1 px-2 font-extrabold underline text-[#0B192C]">
                  Others
                </td>
              </tr>
              {reportData.others.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-1.5 pl-7 text-slate-500 italic">
                    No discounts, voids, or returns recorded
                  </td>
                </tr>
              ) : (
                reportData.others.map((o) => (
                  <tr key={o.description}>
                    <td className="py-1 pl-7 pr-2 text-slate-800">{o.description}</td>
                    <td className="py-1 px-2 text-right font-mono tabular-nums">{o.qty}</td>
                    <td className="py-1 px-2 text-right font-mono tabular-nums">
                      {formatAmountTwoDecimals(o.amountNgn)}
                    </td>
                    <td />
                  </tr>
                ))
              )}

              {/* Receipts Section */}
              <tr>
                <td colSpan={4} className="pt-5 pb-1 px-2 font-extrabold underline text-[#0B192C]">
                  Receipts
                </td>
              </tr>
              {reportData.receipts.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-1.5 pl-7 text-slate-500 italic">
                    No receipts settled in selected period
                  </td>
                </tr>
              ) : (
                reportData.receipts.map((r, idx) => (
                  <tr key={r.description}>
                    <td className="py-1 pl-7 pr-2 text-slate-800">{r.description}</td>
                    <td className="py-1 px-2 text-right font-mono tabular-nums text-slate-700">{r.qty}</td>
                    <td
                      className={`py-1 px-2 text-right font-mono tabular-nums text-slate-800 ${
                        idx === reportData.receipts.length - 1 ? 'border-b border-[#0B192C]' : ''
                      }`}
                    >
                      {formatAmountTwoDecimals(r.amountNgn)}
                    </td>
                    <td />
                  </tr>
                ))
              )}
              <tr>
                <td className="py-1.5 pl-4 pr-2 font-bold text-[#0B192C]">TOTAL: RECEIPTS</td>
                <td />
                <td />
                <td className="py-1.5 px-2 text-right font-mono font-extrabold tabular-nums text-[#0B192C]">
                  {formatAmountTwoDecimals(reportData.totalReceiptsNgn)}
                </td>
              </tr>
              <tr>
                <td className="py-2.5 px-2 font-extrabold text-[#0B192C] text-sm">NET RECEIPTS:</td>
                <td />
                <td />
                <td className="py-2.5 px-2 text-right font-mono font-extrabold text-sm tabular-nums text-[#0B192C]">
                  <span className="inline-block border-t border-[#0B192C] border-b-4 border-double pb-0.5 pt-0.5">
                    {formatAmountTwoDecimals(reportData.netReceiptsNgn)}
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Reconciliation Bar */}
        <div
          className={`mt-5 px-4 py-2.5 rounded border text-xs flex flex-wrap items-center justify-between gap-2 ${
            Math.abs(reportData.reconciliationDiffNgn) < 1
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <span>
            <strong>Reconciliation Check (NET SALES vs NET RECEIPTS):</strong>{' '}
            {Math.abs(reportData.reconciliationDiffNgn) < 1
              ? 'BALANCED — Collections match Net Sales'
              : 'DISCREPANCY — Net Receipts differ from Net Sales'}
          </span>
          <span className="font-mono font-bold">
            Variance: ₦{formatAmountTwoDecimals(reportData.reconciliationDiffNgn)}
          </span>
        </div>
      </div>
    </div>
  );
};
