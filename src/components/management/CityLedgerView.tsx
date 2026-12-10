import React, { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Building2,
  Calendar,
  ChevronDown,
  ChevronRight,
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
import { addDaysToLagosDate, formatLagosDateTime, formatNgn, getLagosMonthStart, getLagosToday } from '../../lib/format';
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
  const [stmtFromDate, setStmtFromDate] = useState('');
  const [stmtToDate, setStmtToDate] = useState('');
  const [expandedStmtEntryId, setExpandedStmtEntryId] = useState<string | null>(null);
  const [txAmount, setTxAmount] = useState('');
  const [txMethod, setTxMethod] = useState('Bank Transfer');
  const [txDesc, setTxDesc] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const today = getLagosToday();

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

  const statementPeriod = useMemo(() => {
    if (!selectedRow) {
      return {
        openingBalanceNgn: 0,
        periodDebitsNgn: 0,
        periodPaymentsNgn: 0,
        periodAdjustmentsNgn: 0,
        closingBalanceNgn: 0,
        lines: [] as Array<{
          entry: FolioEntry;
          lagosDate: string;
          debitNgn: number;
          creditNgn: number;
          signedDeltaNgn: number;
          runningBalanceNgn: number;
        }>,
      };
    }

    const computeSignedDelta = (entry: FolioEntry) => {
      if (entry.entryType === 'Charge' || entry.entryType === 'Adjustment' || entry.entryType === 'Refund') {
        return entry.amountNgn;
      }
      if (entry.entryType === 'Discount' || entry.entryType === 'Payment') {
        return -entry.amountNgn;
      }
      return 0;
    };

    let openingBalanceNgn = 0;
    let periodDebitsNgn = 0;
    let periodPaymentsNgn = 0;
    let periodAdjustmentsNgn = 0;
    const lines: Array<{
      entry: FolioEntry;
      lagosDate: string;
      debitNgn: number;
      creditNgn: number;
      signedDeltaNgn: number;
      runningBalanceNgn: number;
    }> = [];

    let running = 0;
    for (const entry of selectedRow.entries) {
      const lagosDate = new Date(entry.createdAt).toLocaleDateString('en-CA', {
        timeZone: 'Africa/Lagos',
      });
      const signedDeltaNgn = computeSignedDelta(entry);

      if (stmtFromDate && lagosDate < stmtFromDate) {
        openingBalanceNgn += signedDeltaNgn;
        running = openingBalanceNgn;
        continue;
      }
      if (stmtToDate && lagosDate > stmtToDate) {
        continue;
      }

      if (entry.entryType === 'Charge') {
        periodDebitsNgn += entry.amountNgn;
      } else if (entry.entryType === 'Payment') {
        periodPaymentsNgn += entry.amountNgn;
      } else if (entry.entryType === 'Adjustment' || entry.entryType === 'Refund') {
        periodAdjustmentsNgn += entry.amountNgn;
      } else if (entry.entryType === 'Discount') {
        periodAdjustmentsNgn -= entry.amountNgn;
      }

      running += signedDeltaNgn;
      lines.push({
        entry,
        lagosDate,
        debitNgn: signedDeltaNgn > 0 ? signedDeltaNgn : 0,
        creditNgn: signedDeltaNgn < 0 ? Math.abs(signedDeltaNgn) : 0,
        signedDeltaNgn,
        runningBalanceNgn: running,
      });
    }

    const closingBalanceNgn = lines.length > 0 ? lines[lines.length - 1].runningBalanceNgn : openingBalanceNgn;
    return {
      openingBalanceNgn,
      periodDebitsNgn,
      periodPaymentsNgn,
      periodAdjustmentsNgn,
      closingBalanceNgn,
      lines,
    };
  }, [selectedRow, stmtFromDate, stmtToDate]);

  const canTransact =
    user.role === 'Super Administrator' ||
    user.role === 'Administrator' ||
    user.role === 'Receptionist' ||
    (user.role === 'Supervisor' &&
      (user.supervisorUnit === 'Front Desk & Rooms' || user.supervisorUnit === 'Finance & Accounts'));

  const handleOpenDrawer = (row: CityLedgerRow) => {
    setSelectedFolioId(row.folio.id);
    setStmtFromDate('');
    setStmtToDate('');
    setExpandedStmtEntryId(null);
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

  const formatBalLabel = (bal: number) =>
    `${formatNgn(Math.abs(bal))} ${bal > 0 ? '(Dr)' : bal < 0 ? '(Cr)' : '(Settled)'}`;

  const handlePrintStatement = () => {
    if (!selectedRow) return;
    const periodText =
      stmtFromDate || stmtToDate
        ? `${stmtFromDate || 'Beginning'} → ${stmtToDate || 'Current'}`
        : 'All Transactions (Full History)';
    const closingType =
      statementPeriod.closingBalanceNgn > 0
        ? 'Debit'
        : statementPeriod.closingBalanceNgn < 0
          ? 'Credit'
          : 'Settled';

    const statementRows: Array<Array<string | number>> = [];
    if (stmtFromDate) {
      statementRows.push([
        stmtFromDate,
        'Opening Balance Brought Forward (Prior to Period)',
        'OPEN-BAL',
        'System',
        statementPeriod.openingBalanceNgn > 0 ? formatNgn(statementPeriod.openingBalanceNgn) : '—',
        statementPeriod.openingBalanceNgn < 0 ? formatNgn(Math.abs(statementPeriod.openingBalanceNgn)) : '—',
        formatBalLabel(statementPeriod.openingBalanceNgn),
      ]);
    }
    for (const line of statementPeriod.lines) {
      statementRows.push([
        formatLagosDateTime(line.entry.createdAt),
        `${line.entry.entryType}: ${line.entry.description} (${line.entry.department} · ${line.entry.paymentMethod})`,
        line.entry.transactionRef,
        line.entry.staffName,
        line.debitNgn > 0 ? formatNgn(line.debitNgn) : '—',
        line.creditNgn > 0 ? formatNgn(line.creditNgn) : '—',
        formatBalLabel(line.runningBalanceNgn),
      ]);
    }

    printDocument({
      format: 'invoice',
      title: 'City Ledger Account Statement',
      docRef: selectedRow.folio.folioNumber,
      subtitle: `${selectedRow.accountName} · ${selectedRow.accountType} Account · Period: ${periodText}`,
      issuedBy: user.name,
      meta: [
        { label: 'Account Name', value: selectedRow.accountName },
        { label: 'Account Type', value: selectedRow.accountType },
        { label: 'Folio Number', value: selectedRow.folio.folioNumber },
        { label: 'Reporting Period', value: periodText },
        { label: 'Room / Check-Out', value: `Room ${selectedRow.folio.roomNumber} · ${selectedRow.checkOutDate}` },
        { label: 'Opening Balance', value: formatBalLabel(statementPeriod.openingBalanceNgn) },
      ],
      columns: [
        { header: 'Date (WAT)' },
        { header: 'Description & Channel' },
        { header: 'Reference' },
        { header: 'User' },
        { header: 'Debit (+)', align: 'right' },
        { header: 'Credit (-)', align: 'right' },
        { header: 'Running Bal.', align: 'right' },
      ],
      rows: statementRows,
      totals: [
        { label: 'Opening Balance (Before Period)', value: formatBalLabel(statementPeriod.openingBalanceNgn) },
        { label: 'Period Charges / Debits', value: formatNgn(statementPeriod.periodDebitsNgn) },
        { label: 'Period Payments / Credits', value: formatNgn(statementPeriod.periodPaymentsNgn) },
        {
          label: 'Period Net Adjustments (Adj/Refunds/Discounts)',
          value: formatNgn(statementPeriod.periodAdjustmentsNgn),
        },
        {
          label: `Closing Balance (${closingType})`,
          value: `${formatNgn(Math.abs(statementPeriod.closingBalanceNgn))} (${closingType})`,
          emphasis: true,
        },
      ],
    });
  };

  const handleExportStatementExcel = () => {
    if (!selectedRow) return;
    const rowsForExport = [
      ...(stmtFromDate
        ? [
            {
              dateWat: `${stmtFromDate} (Opening)`,
              type: 'Opening Balance',
              dept: 'Finance',
              method: '—',
              description: 'Opening Balance Brought Forward (Prior to Period)',
              ref: 'OPEN-BAL',
              staff: 'System',
              debitNgn: statementPeriod.openingBalanceNgn > 0 ? statementPeriod.openingBalanceNgn : 0,
              creditNgn:
                statementPeriod.openingBalanceNgn < 0 ? Math.abs(statementPeriod.openingBalanceNgn) : 0,
              runningBalanceNgn: statementPeriod.openingBalanceNgn,
            },
          ]
        : []),
      ...statementPeriod.lines.map((l) => ({
        dateWat: formatLagosDateTime(l.entry.createdAt),
        type: l.entry.entryType,
        dept: `${l.entry.department} (${l.entry.salesPoint})`,
        method: l.entry.paymentMethod,
        description: l.entry.description,
        ref: l.entry.transactionRef,
        staff: l.entry.staffName,
        debitNgn: l.debitNgn,
        creditNgn: l.creditNgn,
        runningBalanceNgn: l.runningBalanceNgn,
      })),
      {
        dateWat: stmtToDate || today,
        type: 'Closing Balance',
        dept: 'Finance',
        method: '—',
        description: `Closing Balance (${
          statementPeriod.closingBalanceNgn > 0
            ? 'Debit'
            : statementPeriod.closingBalanceNgn < 0
              ? 'Credit'
              : 'Settled'
        })`,
        ref: 'CLOSE-BAL',
        staff: user.name,
        debitNgn: statementPeriod.periodDebitsNgn,
        creditNgn: statementPeriod.periodPaymentsNgn,
        runningBalanceNgn: statementPeriod.closingBalanceNgn,
      },
    ];

    exportToExcel(
      `Statement_${selectedRow.folio.folioNumber}_${stmtFromDate || 'all'}_${stmtToDate || today}`,
      selectedRow.folio.folioNumber,
      [
        { header: 'Date (WAT)', value: (r) => r.dateWat },
        { header: 'Type', value: (r) => r.type },
        { header: 'Department / Point', value: (r) => r.dept },
        { header: 'Payment Method', value: (r) => r.method },
        { header: 'Description', value: (r) => r.description },
        { header: 'Reference', value: (r) => r.ref },
        { header: 'User', value: (r) => r.staff },
        { header: 'Debit (NGN)', value: (r) => r.debitNgn },
        { header: 'Credit (NGN)', value: (r) => r.creditNgn },
        { header: 'Running Balance (NGN)', value: (r) => r.runningBalanceNgn },
      ],
      rowsForExport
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

            <div className="p-6 space-y-5 flex-1">
              {/* Statement Period Date Range Filter */}
              <div className="bg-[#F8F9FA] border border-slate-200 rounded-lg p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#0B192C] flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-[#C59B43]" />
                    Statement Reporting Period
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        setStmtFromDate('');
                        setStmtToDate('');
                      }}
                      className={`px-2 py-1 border rounded cursor-pointer ${
                        !stmtFromDate && !stmtToDate
                          ? 'bg-[#0B192C] text-white border-[#0B192C]'
                          : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      All Time
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setStmtFromDate(getLagosMonthStart(today));
                        setStmtToDate(today);
                      }}
                      className="px-2 py-1 border border-slate-300 bg-white rounded text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      This Month
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setStmtFromDate(addDaysToLagosDate(today, -30));
                        setStmtToDate(today);
                      }}
                      className="px-2 py-1 border border-slate-300 bg-white rounded text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      Last 30 Days
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end text-xs">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">From Date</label>
                    <input
                      type="date"
                      value={stmtFromDate}
                      onChange={(e) => setStmtFromDate(e.target.value)}
                      className="w-full h-8 px-2.5 border border-slate-300 rounded bg-white font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">To Date</label>
                    <input
                      type="date"
                      value={stmtToDate}
                      onChange={(e) => setStmtToDate(e.target.value)}
                      className="w-full h-8 px-2.5 border border-slate-300 rounded bg-white font-mono"
                    />
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={handlePrintStatement}
                      className="inline-flex items-center gap-1.5 h-8 px-3 border border-slate-300 bg-white rounded text-xs font-medium text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      Print / PDF
                    </button>
                    <button
                      type="button"
                      onClick={handleExportStatementExcel}
                      className="inline-flex items-center gap-1.5 h-8 px-3 bg-[#0B192C] text-white rounded text-xs font-medium hover:bg-[#132844] cursor-pointer"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-[#D6B265]" />
                      Excel
                    </button>
                  </div>
                </div>
              </div>

              {/* Period Opening / Debits / Credits / Adjustments / Closing Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
                <div className="border border-slate-200 rounded p-2.5 bg-white">
                  <span className="text-[11px] text-slate-500 block">Opening Balance</span>
                  <span className="font-mono font-bold text-sm text-[#0B192C]">
                    {formatNgn(Math.abs(statementPeriod.openingBalanceNgn))}
                  </span>
                  <span className="block text-[10px] font-mono text-slate-500">
                    {statementPeriod.openingBalanceNgn > 0
                      ? 'Debit'
                      : statementPeriod.openingBalanceNgn < 0
                        ? 'Credit'
                        : 'Zero'}
                  </span>
                </div>
                <div className="border border-slate-200 rounded p-2.5 bg-white">
                  <span className="text-[11px] text-slate-500 block">Period Debits</span>
                  <span className="font-mono font-bold text-sm text-rose-700">
                    +{formatNgn(statementPeriod.periodDebitsNgn)}
                  </span>
                  <span className="block text-[10px] text-slate-500">Charges posted</span>
                </div>
                <div className="border border-slate-200 rounded p-2.5 bg-white">
                  <span className="text-[11px] text-slate-500 block">Period Credits</span>
                  <span className="font-mono font-bold text-sm text-emerald-700">
                    -{formatNgn(statementPeriod.periodPaymentsNgn)}
                  </span>
                  <span className="block text-[10px] text-slate-500">Payments received</span>
                </div>
                <div className="border border-slate-200 rounded p-2.5 bg-white">
                  <span className="text-[11px] text-slate-500 block">Adjustments</span>
                  <span className="font-mono font-bold text-sm text-amber-700">
                    {statementPeriod.periodAdjustmentsNgn >= 0 ? '+' : ''}
                    {formatNgn(statementPeriod.periodAdjustmentsNgn)}
                  </span>
                  <span className="block text-[10px] text-slate-500">Discounts / Refunds</span>
                </div>
                <div className="border border-[#0B192C] rounded p-2.5 bg-[#0B192C] text-white">
                  <span className="text-[11px] text-slate-300 block">Closing Balance</span>
                  <span className="font-mono font-bold text-sm text-[#D6B265]">
                    {formatNgn(Math.abs(statementPeriod.closingBalanceNgn))}
                  </span>
                  <span className="block text-[10px] font-mono text-slate-300">
                    {statementPeriod.closingBalanceNgn > 0
                      ? 'Debit (Receivable)'
                      : statementPeriod.closingBalanceNgn < 0
                        ? 'Credit (Owed to Guest)'
                        : 'Settled'}
                  </span>
                </div>
              </div>

              {/* Chronological Breakdown Table */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                    Chronological Transaction Statement ({statementPeriod.lines.length} entries)
                  </h3>
                  <span className="text-[11px] text-slate-500">Click any transaction row for full details</span>
                </div>
                <div className="border border-slate-200 rounded-md overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 text-[11px]">
                      <tr>
                        <th className="px-2 py-2 w-6" aria-label="Expand transaction" />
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
                      {stmtFromDate && (
                        <tr className="bg-slate-50/70 font-mono text-[11px]">
                          <td className="px-2 py-2" />
                          <td className="px-3 py-2 text-slate-600">{stmtFromDate}</td>
                          <td className="px-3 py-2 font-sans font-semibold text-[#0B192C]" colSpan={3}>
                            Opening Balance Brought Forward (Before {stmtFromDate})
                          </td>
                          <td className="px-3 py-2 text-right text-rose-700">
                            {statementPeriod.openingBalanceNgn > 0
                              ? formatNgn(statementPeriod.openingBalanceNgn)
                              : '—'}
                          </td>
                          <td className="px-3 py-2 text-right text-emerald-700">
                            {statementPeriod.openingBalanceNgn < 0
                              ? formatNgn(Math.abs(statementPeriod.openingBalanceNgn))
                              : '—'}
                          </td>
                          <td className="px-3 py-2 text-right font-bold text-[#0B192C] whitespace-nowrap">
                            {formatBalLabel(statementPeriod.openingBalanceNgn)}
                          </td>
                        </tr>
                      )}
                      {statementPeriod.lines.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                            No transactions recorded within the selected date range.
                          </td>
                        </tr>
                      ) : (
                        statementPeriod.lines.map(({ entry, debitNgn, creditNgn, runningBalanceNgn }) => {
                          const isExp = expandedStmtEntryId === entry.id;
                          return (
                            <React.Fragment key={entry.id}>
                              <tr
                                onClick={() => setExpandedStmtEntryId(isExp ? null : entry.id)}
                                className={`cursor-pointer hover:bg-slate-50 transition-colors ${
                                  entry.isCorporateSurcharge ? 'bg-amber-50/60' : ''
                                }`}
                              >
                                <td className="px-2 py-2 text-slate-400">
                                  {isExp ? (
                                    <ChevronDown className="w-3.5 h-3.5" />
                                  ) : (
                                    <ChevronRight className="w-3.5 h-3.5" />
                                  )}
                                </td>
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
                              {isExp && (
                                <tr className="bg-[#F8F9FA]">
                                  <td colSpan={8} className="px-6 py-3 text-[11px] text-slate-700">
                                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                                      <div>
                                        <span className="text-slate-500 block">Department / Sales Point</span>
                                        <span className="font-semibold text-[#0B192C]">
                                          {entry.department} · {entry.salesPoint}
                                        </span>
                                      </div>
                                      <div>
                                        <span className="text-slate-500 block">Payment Channel</span>
                                        <span className="font-semibold text-[#0B192C]">
                                          {entry.paymentMethod}
                                        </span>
                                      </div>
                                      <div>
                                        <span className="text-slate-500 block">Posted By (Staff)</span>
                                        <span className="font-semibold text-[#0B192C]">
                                          {entry.staffName} ({entry.staffId})
                                        </span>
                                      </div>
                                      <div>
                                        <span className="text-slate-500 block">Transaction Reference</span>
                                        <span className="font-mono font-semibold text-[#0B192C]">
                                          {entry.transactionRef}
                                        </span>
                                      </div>
                                    </div>
                                    {entry.terminalPayment && (
                                      <p className="mt-2 font-mono text-slate-600">
                                        POS Terminal: {entry.terminalPayment.terminalId} ·{' '}
                                        {entry.terminalPayment.provider} · RRN {entry.terminalPayment.rrn}
                                      </p>
                                    )}
                                    {entry.isCorporateSurcharge && entry.surchargeMeta && (
                                      <p className="mt-2 font-mono text-amber-800">
                                        Corporate Surcharge Formula: {entry.surchargeMeta.type} ·{' '}
                                        {entry.surchargeMeta.pct}% on{' '}
                                        {formatNgn(entry.surchargeMeta.subtotalNgn)} + Fixed{' '}
                                        {formatNgn(entry.surchargeMeta.fixedNgn)}
                                      </p>
                                    )}
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })
                      )}
                      <tr className="bg-[#0B192C]/5 border-t border-slate-300 font-semibold">
                        <td className="px-2 py-2.5" />
                        <td className="px-3 py-2.5 font-mono text-[11px] text-slate-600">
                          {stmtToDate || today}
                        </td>
                        <td className="px-3 py-2.5 text-[#0B192C]" colSpan={3}>
                          Closing Balance ({stmtFromDate || 'Start'} → {stmtToDate || 'Current'})
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-rose-700">
                          {formatNgn(statementPeriod.periodDebitsNgn)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-700">
                          {formatNgn(statementPeriod.periodPaymentsNgn)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums font-bold text-[#0B192C] whitespace-nowrap">
                          {formatBalLabel(statementPeriod.closingBalanceNgn)}
                        </td>
                      </tr>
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
