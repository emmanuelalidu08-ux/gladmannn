import React, { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Building2,
  CreditCard,
  FileSpreadsheet,
  Filter,
  Printer,
  Search,
  User,
  X,
} from 'lucide-react';
import { api } from '../../lib/api';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import { formatLagosDateTime, formatNgn } from '../../lib/format';
import type { Folio, FolioEntry, ManagementStateSnapshot, StaffUser } from '../../types/hotel';

interface CityLedgerViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

interface CityLedgerRow {
  folio: Folio;
  accountName: string;
  accountType: 'Individual' | 'Corporate';
  checkOutDate: string;
  totalChargesNgn: number;
  totalPaymentsNgn: number;
  balanceNgn: number;
  balanceType: 'Debit' | 'Credit' | 'Settled';
  entries: FolioEntry[];
}

export const CityLedgerView: React.FC<CityLedgerViewProps> = ({ state, user, onRefresh }) => {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'All' | 'Individual' | 'Corporate'>('All');
  const [balanceFilter, setBalanceFilter] = useState<'All' | 'Debit' | 'Credit'>('All');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [includeSettled, setIncludeSettled] = useState(false);

  const [selectedFolioId, setSelectedFolioId] = useState<string | null>(null);
  const [txAmount, setTxAmount] = useState('');
  const [txMethod, setTxMethod] = useState('Bank Transfer');
  const [txDesc, setTxDesc] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const allLedgerRows = useMemo<CityLedgerRow[]>(() => {
    const resMap = new Map(state.reservations.map((r) => [r.id, r]));
    return state.folios
      .filter((f) => {
        const resv = resMap.get(f.reservationId);
        const isCheckedOut = f.status === 'Closed' || resv?.status === 'Checked Out';
        if (!isCheckedOut) return false;
        if (!includeSettled && f.balanceNgn === 0) return false;
        return true;
      })
      .map((f) => {
        const resv = resMap.get(f.reservationId);
        const isCorp = Boolean(f.corporateAccountId || f.corporateOrganizationName);
        const checkOutDate = (
          resv?.checkedOutAt ||
          f.closedAt ||
          resv?.checkOutDate ||
          f.openedAt
        ).slice(0, 10);
        const entries = state.folioEntries
          .filter((e) => e.folioId === f.id && e.voidStatus !== 'Voided')
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

        const accountType: 'Corporate' | 'Individual' = isCorp ? 'Corporate' : 'Individual';
        const balanceType: 'Debit' | 'Credit' | 'Settled' =
          f.balanceNgn > 0 ? 'Debit' : f.balanceNgn < 0 ? 'Credit' : 'Settled';

        return {
          folio: f,
          accountName: isCorp ? `${f.corporateOrganizationName} (${f.guestName})` : f.guestName,
          accountType,
          checkOutDate,
          totalChargesNgn: f.totalChargesNgn,
          totalPaymentsNgn: f.totalPaymentsNgn,
          balanceNgn: f.balanceNgn,
          balanceType,
          entries,
        };
      })
      .sort((a, b) => b.checkOutDate.localeCompare(a.checkOutDate));
  }, [state.folios, state.reservations, state.folioEntries, includeSettled]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allLedgerRows.filter((row) => {
      if (typeFilter !== 'All' && row.accountType !== typeFilter) return false;
      if (balanceFilter !== 'All' && row.balanceType !== balanceFilter) return false;
      if (dateFrom && row.checkOutDate < dateFrom) return false;
      if (dateTo && row.checkOutDate > dateTo) return false;
      if (q) {
        const hay = `${row.accountName} ${row.folio.folioNumber} ${row.folio.roomNumber} ${row.folio.corporateAccountNumber || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allLedgerRows, typeFilter, balanceFilter, dateFrom, dateTo, search]);

  const totals = useMemo(() => {
    let totalDebit = 0;
    let totalCredit = 0;
    let debitCount = 0;
    let creditCount = 0;
    for (const r of filteredRows) {
      if (r.balanceNgn > 0) {
        totalDebit += r.balanceNgn;
        debitCount++;
      } else if (r.balanceNgn < 0) {
        totalCredit += Math.abs(r.balanceNgn);
        creditCount++;
      }
    }
    return { totalDebit, totalCredit, debitCount, creditCount, netPosition: totalDebit - totalCredit };
  }, [filteredRows]);

  const selectedRow = useMemo(
    () => allLedgerRows.find((r) => r.folio.id === selectedFolioId) || null,
    [allLedgerRows, selectedFolioId]
  );

  const selectedStatement = useMemo(() => {
    if (!selectedRow) return [];
    let running = 0;
    return selectedRow.entries.map((entry) => {
      let delta = 0;
      if (entry.entryType === 'Charge' || entry.entryType === 'Adjustment') {
        delta = entry.amountNgn;
      } else if (entry.entryType === 'Discount' || entry.entryType === 'Payment') {
        delta = -entry.amountNgn;
      } else if (entry.entryType === 'Refund') {
        delta = entry.amountNgn;
      }
      running += delta;
      return {
        entry,
        debitNgn: delta > 0 ? delta : 0,
        creditNgn: delta < 0 ? Math.abs(delta) : 0,
        runningBalanceNgn: running,
      };
    });
  }, [selectedRow]);

  const canTransact =
    user.role === 'Super Administrator' ||
    user.role === 'Administrator' ||
    user.role === 'Receptionist' ||
    (user.role === 'Supervisor' &&
      (user.supervisorUnit === 'Front Desk & Rooms' || user.supervisorUnit === 'Finance & Accounts'));

  const handleOpenDrawer = (row: CityLedgerRow) => {
    setSelectedFolioId(row.folio.id);
    setTxAmount(String(Math.abs(row.balanceNgn) || ''));
    setTxDesc('');
    setFeedback(null);
  };

  const handlePostLedgerTx = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRow) return;
    const actionType: 'Payment' | 'Refund' = selectedRow.balanceNgn < 0 ? 'Refund' : 'Payment';
    const amt = Math.round(Number(txAmount || 0));
    if (amt <= 0) {
      setFeedback({ type: 'err', text: 'Enter a valid NGN amount greater than zero.' });
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      await api.postCityLedgerTransaction(selectedRow.folio.id, {
        actionType,
        amountNgn: amt,
        paymentMethod: txMethod,
        description: txDesc.trim() || undefined,
      });
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `${actionType} of ${formatNgn(amt)} posted and City Ledger balance updated.`,
      });
      setTxAmount('');
      setTxDesc('');
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Transaction failed.' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportListExcel = () => {
    exportToExcel(
      `Gladmann_City_Ledger_${new Date().toISOString().slice(0, 10)}`,
      'City Ledger',
      [
        { header: 'Account Name', value: (r) => r.accountName },
        { header: 'Type', value: (r) => r.accountType },
        { header: 'Folio Number', value: (r) => r.folio.folioNumber },
        { header: 'Check-Out Date', value: (r) => r.checkOutDate },
        { header: 'Total Charges (NGN)', value: (r) => r.totalChargesNgn },
        { header: 'Total Payments (NGN)', value: (r) => r.totalPaymentsNgn },
        { header: 'Balance (NGN)', value: (r) => Math.abs(r.balanceNgn) },
        { header: 'Balance Type', value: (r) => r.balanceType },
      ],
      filteredRows
    );
  };

  const handlePrintList = () => {
    printDocument({
      format: 'invoice',
      title: 'City Ledger Accounts Receivable / Payable Summary',
      docRef: `CL-${new Date().toISOString().slice(0, 10)}`,
      subtitle: 'Checked-out guest and corporate folios carrying Debit (receivable) or Credit (unused guest credit) balances',
      issuedBy: user.name,
      meta: [
        { label: 'Total Debit (Owed to Hotel)', value: formatNgn(totals.totalDebit) },
        { label: 'Total Credit (Owed to Guests)', value: formatNgn(totals.totalCredit) },
        { label: 'Net City Ledger Balance', value: formatNgn(totals.netPosition) },
        { label: 'Accounts Listed', value: String(filteredRows.length) },
      ],
      columns: [
        { header: 'Account Name' },
        { header: 'Type' },
        { header: 'Folio #' },
        { header: 'Check-Out' },
        { header: 'Charges', align: 'right' },
        { header: 'Payments', align: 'right' },
        { header: 'Balance', align: 'right' },
        { header: 'Dr/Cr' },
      ],
      rows: filteredRows.map((r) => [
        r.accountName,
        r.accountType,
        r.folio.folioNumber,
        r.checkOutDate,
        formatNgn(r.totalChargesNgn),
        formatNgn(r.totalPaymentsNgn),
        formatNgn(Math.abs(r.balanceNgn)),
        r.balanceType,
      ]),
      totals: [
        { label: 'Total Debit Balance (Receivable)', value: formatNgn(totals.totalDebit) },
        { label: 'Total Credit Balance (Unused Guest Credit)', value: formatNgn(totals.totalCredit) },
        { label: 'Net City Ledger Position', value: formatNgn(totals.netPosition), emphasis: true },
      ],
    });
  };

  const handlePrintStatement = () => {
    if (!selectedRow) return;
    printDocument({
      format: 'invoice',
      title: 'City Ledger Account Statement',
      docRef: selectedRow.folio.folioNumber,
      subtitle: `${selectedRow.accountName} · ${selectedRow.accountType} Account`,
      issuedBy: user.name,
      meta: [
        { label: 'Account Name', value: selectedRow.accountName },
        { label: 'Account Type', value: selectedRow.accountType },
        { label: 'Folio Number', value: selectedRow.folio.folioNumber },
        { label: 'Room / Check-Out', value: `Room ${selectedRow.folio.roomNumber} · ${selectedRow.checkOutDate}` },
      ],
      columns: [
        { header: 'Date (WAT)' },
        { header: 'Description' },
        { header: 'Reference' },
        { header: 'User' },
        { header: 'Amount', align: 'right' },
        { header: 'Running Bal.', align: 'right' },
      ],
      rows: selectedStatement.map((line) => [
        formatLagosDateTime(line.entry.createdAt),
        `${line.entry.entryType}: ${line.entry.description}`,
        line.entry.transactionRef,
        line.entry.staffName,
        line.debitNgn > 0 ? `+${formatNgn(line.debitNgn)}` : `-${formatNgn(line.creditNgn)}`,
        `${formatNgn(Math.abs(line.runningBalanceNgn))} ${
          line.runningBalanceNgn > 0 ? 'Dr' : line.runningBalanceNgn < 0 ? 'Cr' : ''
        }`,
      ]),
      totals: [
        { label: 'Total Charges (incl. adjustments/refunds)', value: formatNgn(selectedRow.totalChargesNgn) },
        { label: 'Total Payments & Credits', value: formatNgn(selectedRow.totalPaymentsNgn + selectedRow.folio.totalDiscountsNgn) },
        {
          label: `Closing Balance (${selectedRow.balanceType})`,
          value: `${formatNgn(Math.abs(selectedRow.balanceNgn))} (${selectedRow.balanceType})`,
          emphasis: true,
        },
      ],
    });
  };

  const handleExportStatementExcel = () => {
    if (!selectedRow) return;
    exportToExcel(
      `Statement_${selectedRow.folio.folioNumber}`,
      selectedRow.folio.folioNumber,
      [
        { header: 'Date (WAT)', value: (l) => formatLagosDateTime(l.entry.createdAt) },
        { header: 'Type', value: (l) => l.entry.entryType },
        { header: 'Description', value: (l) => l.entry.description },
        { header: 'Reference', value: (l) => l.entry.transactionRef },
        { header: 'User', value: (l) => l.entry.staffName },
        { header: 'Debit (NGN)', value: (l) => l.debitNgn },
        { header: 'Credit (NGN)', value: (l) => l.creditNgn },
        {
          header: 'Running Balance (NGN)',
          value: (l) => l.runningBalanceNgn,
        },
      ],
      selectedStatement
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 style={{ fontFamily: 'var(--font-display)' }} className="text-2xl font-semibold text-[#0B192C]">
            City Ledger
          </h1>
          <p className="text-xs text-slate-600 mt-0.5">
            Checked-out guest & corporate folios with outstanding Debit receivables or unused guest Credit balances.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handlePrintList}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white rounded-md text-xs font-medium text-[#0B192C] hover:bg-slate-50 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            Print / PDF
          </button>
          <button
            type="button"
            onClick={handleExportListExcel}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#0B192C] text-white rounded-md text-xs font-medium hover:bg-[#132844] cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#D6B265]" />
            Export Excel
          </button>
        </div>
      </div>

      {/* KPI Totals Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Total Debit (Owed to Hotel)</span>
            <ArrowUpRight className="w-4 h-4 text-rose-600" />
          </div>
          <p className="text-xl font-bold font-mono tabular-nums text-rose-700 mt-1">
            {formatNgn(totals.totalDebit)}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">{totals.debitCount} account(s) in Debit</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Total Credit (Hotel Owes Guest)</span>
            <ArrowDownLeft className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="text-xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
            {formatNgn(totals.totalCredit)}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">{totals.creditCount} account(s) with unused Credit</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs text-slate-500">Net City Ledger Position</p>
          <p className="text-xl font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {formatNgn(totals.netPosition)}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">Receivable minus unrefunded credit</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs text-slate-500">Filtered Accounts</p>
          <p className="text-xl font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {filteredRows.length}
          </p>
          <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 mt-1 cursor-pointer">
            <input
              type="checkbox"
              checked={includeSettled}
              onChange={(e) => setIncludeSettled(e.target.checked)}
              className="rounded border-slate-300"
            />
            Include settled zero-balance folios
          </label>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
        <div className="lg:col-span-2">
          <label className="block text-[11px] font-medium text-slate-600 mb-1">Search Account / Folio</label>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Guest, corporate org, folio #, or room..."
              className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md"
            />
          </div>
        </div>
        <div>
          <label className="block text-[11px] font-medium text-slate-600 mb-1">Account Type</label>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as any)}
            className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
          >
            <option value="All">All Types</option>
            <option value="Individual">Individual</option>
            <option value="Corporate">Corporate</option>
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-medium text-slate-600 mb-1">Balance Type</label>
          <select
            value={balanceFilter}
            onChange={(e) => setBalanceFilter(e.target.value as any)}
            className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
          >
            <option value="All">All Balances</option>
            <option value="Debit">Debit (Receivable)</option>
            <option value="Credit">Credit (Unused Credit)</option>
          </select>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">From</label>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded-md"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">To</label>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded-md"
            />
          </div>
        </div>
      </div>

      {/* Ledger Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[11px]">
              <tr>
                <th className="px-4 py-3 font-semibold">Account Name</th>
                <th className="px-4 py-3 font-semibold">Type</th>
                <th className="px-4 py-3 font-semibold">Folio Number</th>
                <th className="px-4 py-3 font-semibold">Check-Out Date</th>
                <th className="px-4 py-3 font-semibold text-right">Total Charges</th>
                <th className="px-4 py-3 font-semibold text-right">Total Payments</th>
                <th className="px-4 py-3 font-semibold text-right">Balance</th>
                <th className="px-4 py-3 font-semibold text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                    <Filter className="w-5 h-5 mx-auto mb-1.5 text-slate-400" />
                    No checked-out folios match your City Ledger filters.
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => (
                  <tr
                    key={row.folio.id}
                    onClick={() => handleOpenDrawer(row)}
                    className="hover:bg-slate-50/80 cursor-pointer transition-colors"
                  >
                    <td className="px-4 py-3">
                      <div className="font-semibold text-[#0B192C]">{row.accountName}</div>
                      <div className="text-[11px] text-slate-500">
                        Room {row.folio.roomNumber}
                        {row.folio.corporateAccountNumber ? ` · ${row.folio.corporateAccountNumber}` : ''}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700">
                        {row.accountType === 'Corporate' ? (
                          <Building2 className="w-3.5 h-3.5 text-[#C59B43]" />
                        ) : (
                          <User className="w-3.5 h-3.5 text-slate-500" />
                        )}
                        {row.accountType}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono font-semibold text-[#0B192C]">
                      {row.folio.folioNumber}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-600">{row.checkOutDate}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                      {formatNgn(row.totalChargesNgn)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                      {formatNgn(row.totalPaymentsNgn)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <span className="font-mono font-bold tabular-nums text-[#0B192C]">
                        {formatNgn(Math.abs(row.balanceNgn))}
                      </span>{' '}
                      <span
                        className={`inline-block ml-1 px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                          row.balanceType === 'Debit'
                            ? 'bg-rose-50 text-rose-800 border-rose-200'
                            : row.balanceType === 'Credit'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : 'bg-slate-100 text-slate-600 border-slate-200'
                        }`}
                      >
                        {row.balanceType}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenDrawer(row);
                        }}
                        className="px-2.5 py-1 border border-slate-300 rounded text-[11px] font-medium text-[#0B192C] hover:bg-slate-100 cursor-pointer"
                      >
                        Statement
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* City Ledger Entry Statement Drawer */}
      {selectedRow && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/40">
          <div className="w-full max-w-3xl bg-white h-full overflow-y-auto shadow-2xl flex flex-col">
            <div className="px-6 py-4 bg-[#0B192C] text-white flex items-center justify-between sticky top-0 z-10">
              <div>
                <p className="text-[11px] font-mono text-[#D6B265]">
                  CITY LEDGER STATEMENT · {selectedRow.folio.folioNumber}
                </p>
                <h2 className="text-lg font-semibold">{selectedRow.accountName}</h2>
                <p className="text-xs text-slate-300">
                  {selectedRow.accountType} · Checked Out {selectedRow.checkOutDate} · Room {selectedRow.folio.roomNumber}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedFolioId(null)}
                className="p-2 text-slate-300 hover:text-white cursor-pointer"
                aria-label="Close statement"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-6 flex-1">
              {/* Statement Header Summary */}
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
                <div className="flex flex-wrap gap-6 text-xs">
                  <div>
                    <span className="text-slate-500 block">Total Charges</span>
                    <span className="font-mono font-bold text-sm text-[#0B192C]">
                      {formatNgn(selectedRow.totalChargesNgn)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Payments & Discounts</span>
                    <span className="font-mono font-bold text-sm text-[#0B192C]">
                      {formatNgn(selectedRow.totalPaymentsNgn + selectedRow.folio.totalDiscountsNgn)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Current Balance</span>
                    <span
                      className={`font-mono font-bold text-base ${
                        selectedRow.balanceNgn > 0
                          ? 'text-rose-700'
                          : selectedRow.balanceNgn < 0
                            ? 'text-emerald-700'
                            : 'text-slate-700'
                      }`}
                    >
                      {formatNgn(Math.abs(selectedRow.balanceNgn))} ({selectedRow.balanceType})
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handlePrintStatement}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-medium text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    Print / PDF
                  </button>
                  <button
                    type="button"
                    onClick={handleExportStatementExcel}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-medium text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    Excel
                  </button>
                </div>
              </div>

              {/* Chronological Breakdown Table */}
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 mb-2">
                  Chronological Balance Breakdown
                </h3>
                <div className="border border-slate-200 rounded-md overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 text-[11px]">
                      <tr>
                        <th className="px-3 py-2 font-semibold">Date (WAT)</th>
                        <th className="px-3 py-2 font-semibold">Description</th>
                        <th className="px-3 py-2 font-semibold">Reference</th>
                        <th className="px-3 py-2 font-semibold">User</th>
                        <th className="px-3 py-2 font-semibold text-right">Debit (+)</th>
                        <th className="px-3 py-2 font-semibold text-right">Credit (-)</th>
                        <th className="px-3 py-2 font-semibold text-right">Running Bal.</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {selectedStatement.map(({ entry, debitNgn, creditNgn, runningBalanceNgn }) => (
                        <tr
                          key={entry.id}
                          className={entry.isCorporateSurcharge ? 'bg-amber-50/60' : undefined}
                        >
                          <td className="px-3 py-2 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                            {formatLagosDateTime(entry.createdAt)}
                          </td>
                          <td className="px-3 py-2">
                            <span className="font-medium text-[#0B192C]">{entry.description}</span>
                            <span className="block text-[10px] text-slate-500">
                              {entry.entryType} · {entry.department}
                              {entry.isCorporateSurcharge && entry.surchargeMeta
                                ? ` · Rate: ${entry.surchargeMeta.type} (${entry.surchargeMeta.pct}% / ${formatNgn(entry.surchargeMeta.fixedNgn)})`
                                : ''}
                            </span>
                          </td>
                          <td className="px-3 py-2 font-mono text-[11px] text-slate-600">
                            {entry.transactionRef}
                          </td>
                          <td className="px-3 py-2 text-slate-700">{entry.staffName}</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-rose-700">
                            {debitNgn > 0 ? formatNgn(debitNgn) : '—'}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-700">
                            {creditNgn > 0 ? formatNgn(creditNgn) : '—'}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums whitespace-nowrap">
                            {formatNgn(Math.abs(runningBalanceNgn))}{' '}
                            <span className="text-[10px] text-slate-500">
                              {runningBalanceNgn > 0 ? 'Dr' : runningBalanceNgn < 0 ? 'Cr' : ''}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Settlement / Refund Form */}
              {canTransact && selectedRow.balanceNgn !== 0 && (
                <form
                  onSubmit={handlePostLedgerTx}
                  className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-[#0B192C] flex items-center gap-1.5">
                      <CreditCard className="w-4 h-4 text-[#C59B43]" />
                      {selectedRow.balanceNgn > 0
                        ? 'Record City Ledger Debit Payment'
                        : 'Issue Refund Against Unused Guest Credit'}
                    </h4>
                    <span className="text-[11px] font-mono text-slate-500">
                      Max: {formatNgn(Math.abs(selectedRow.balanceNgn))}
                    </span>
                  </div>

                  {feedback && (
                    <div
                      className={`px-3 py-2 rounded text-xs border ${
                        feedback.type === 'ok'
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                          : 'bg-rose-50 border-rose-200 text-rose-800'
                      }`}
                    >
                      {feedback.text}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">Amount (₦)</label>
                      <input
                        type="number"
                        min={1}
                        required
                        value={txAmount}
                        onChange={(e) => setTxAmount(e.target.value)}
                        className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">Method</label>
                      <select
                        value={txMethod}
                        onChange={(e) => setTxMethod(e.target.value)}
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded bg-white"
                      >
                        <option value="Bank Transfer">Bank Transfer</option>
                        <option value="POS">POS Terminal</option>
                        <option value="Cash">Cash</option>
                        <option value="Corporate Account">Corporate / Company Account</option>
                        <option value="Complimentary">Complimentary</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">Reference / Note</label>
                      <input
                        type="text"
                        value={txDesc}
                        onChange={(e) => setTxDesc(e.target.value)}
                        placeholder={
                          selectedRow.balanceNgn > 0 ? 'e.g. Zenith transfer ref...' : 'e.g. Refund to guest bank...'
                        }
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded bg-white"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={submitting}
                      className="px-4 py-2 bg-[#0B192C] text-white rounded text-xs font-semibold hover:bg-[#132844] disabled:opacity-50 cursor-pointer"
                    >
                      {submitting
                        ? 'Posting...'
                        : selectedRow.balanceNgn > 0
                          ? 'Post City Ledger Payment'
                          : 'Issue Credit Refund'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
