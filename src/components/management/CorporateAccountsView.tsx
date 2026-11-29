import React, { useMemo, useState } from 'react';
import {
  Briefcase,
  ChevronDown,
  ChevronRight,
  CreditCard,
  FileSpreadsheet,
  Link2,
  Plus,
  Printer,
  SlidersHorizontal,
} from 'lucide-react';
import { api } from '../../lib/api';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import { formatLagosDateTime, formatNgn } from '../../lib/format';
import type {
  CorporateAccount,
  ManagementStateSnapshot,
  StaffUser,
  SurchargeType,
} from '../../types/hotel';

interface CorporateAccountsViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

function formatCorpSurchargeLabel(corp: CorporateAccount): string {
  const sType: SurchargeType =
    corp.surchargeType || ((corp.surchargeNgn || 0) > 0 ? 'Fixed' : 'None');
  const pct = corp.surchargePct || 0;
  const fixed = corp.surchargeFixedNgn ?? corp.surchargeNgn ?? 0;
  if (sType === 'None' || (pct <= 0 && fixed <= 0)) return 'None';
  if (sType === 'Percentage') return `${pct}% on subtotal`;
  if (sType === 'Fixed') return `${formatNgn(fixed)} fixed`;
  return `${pct}% on subtotal + ${formatNgn(fixed)} fixed`;
}

export const CorporateAccountsView: React.FC<CorporateAccountsViewProps> = ({
  state,
  user,
  onRefresh,
}) => {
  const accounts = state.corporateAccounts || [];
  const payments = state.corporatePayments || [];

  const canEditSurcharge =
    user.role === 'Super Administrator' ||
    user.role === 'Administrator' ||
    (user.role === 'Supervisor' &&
      (user.supervisorUnit === 'Front Desk & Rooms' ||
        user.supervisorUnit === 'Finance & Accounts'));

  const [selectedCorpId, setSelectedCorpId] = useState<string>(accounts[0]?.id || '');
  const [expandedCorpId, setExpandedCorpId] = useState<string | null>(accounts[0]?.id || null);
  const [expandedFolioId, setExpandedFolioId] = useState<string | null>(null);
  const [showCreateForm, setShowCreateForm] = useState(false);

  const [corpForm, setCorpForm] = useState({
    organizationName: '',
    contactPerson: '',
    contactEmail: '',
    contactPhone: '',
    agreedRateDiscountPct: 10,
    creditLimitNgn: 3000000,
    paymentTerms: 'Net 15' as CorporateAccount['paymentTerms'],
    surchargeType: 'None' as SurchargeType,
    surchargePct: 0,
    surchargeFixedNgn: 0,
    surchargeDescription: '',
    notes: '',
  });

  const [editingCorpId, setEditingCorpId] = useState<string | null>(null);
  const [editSurchargeForm, setEditSurchargeForm] = useState<{
    surchargeType: SurchargeType;
    surchargePct: number;
    surchargeFixedNgn: number;
    surchargeDescription: string;
    agreedRateDiscountPct: number;
    creditLimitNgn: number;
    paymentTerms: CorporateAccount['paymentTerms'];
  }>({
    surchargeType: 'None',
    surchargePct: 0,
    surchargeFixedNgn: 0,
    surchargeDescription: '',
    agreedRateDiscountPct: 10,
    creditLimitNgn: 3000000,
    paymentTerms: 'Net 15',
  });

  const [linkFolioId, setLinkFolioId] = useState('');
  const [applyAgreedDiscount, setApplyAgreedDiscount] = useState(true);
  const [applySurcharge, setApplySurcharge] = useState(true);

  const [payMethod, setPayMethod] = useState<'Bank Transfer' | 'POS' | 'Cash' | 'Corporate Account'>('Bank Transfer');
  const [payNote, setPayNote] = useState('');
  const [allocInputs, setAllocInputs] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const selectedCorp = accounts.find((c) => c.id === selectedCorpId) || accounts[0] || null;

  const getLinkedFolios = (corpId: string) =>
    state.folios.filter((f) => f.corporateAccountId === corpId);

  const selectedLinkedFolios = useMemo(
    () => (selectedCorp ? getLinkedFolios(selectedCorp.id) : []),
    [selectedCorp, state.folios]
  );

  const unlinkedOpenFolios = useMemo(
    () => state.folios.filter((f) => f.status === 'Open' && !f.corporateAccountId),
    [state.folios]
  );

  const totalAllocationNgn = useMemo(() => {
    return selectedLinkedFolios
      .filter((f) => f.status === 'Open')
      .reduce((sum, f) => sum + Math.max(0, Number(allocInputs[f.id] || 0)), 0);
  }, [selectedLinkedFolios, allocInputs]);

  const handleCreateCorp = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.createCorporateAccount({
        ...corpForm,
        surchargeNgn: corpForm.surchargeFixedNgn,
      });
      setSelectedCorpId(res.account.id);
      setExpandedCorpId(res.account.id);
      setShowCreateForm(false);
      setCorpForm({
        organizationName: '',
        contactPerson: '',
        contactEmail: '',
        contactPhone: '',
        agreedRateDiscountPct: 10,
        creditLimitNgn: 3000000,
        paymentTerms: 'Net 15',
        surchargeType: 'None',
        surchargePct: 0,
        surchargeFixedNgn: 0,
        surchargeDescription: '',
        notes: '',
      });
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Corporate account ${res.account.accountNumber} (${res.account.organizationName}) registered.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to register corporate account.' });
    } finally {
      setBusy(false);
    }
  };

  const openEditCorpSurcharge = (corp: CorporateAccount) => {
    const resolvedType: SurchargeType =
      corp.surchargeType || ((corp.surchargeNgn || 0) > 0 ? 'Fixed' : 'None');
    setEditingCorpId(editingCorpId === corp.id ? null : corp.id);
    setEditSurchargeForm({
      surchargeType: resolvedType,
      surchargePct: corp.surchargePct || 0,
      surchargeFixedNgn: corp.surchargeFixedNgn ?? corp.surchargeNgn ?? 0,
      surchargeDescription: corp.surchargeDescription || '',
      agreedRateDiscountPct: corp.agreedRateDiscountPct,
      creditLimitNgn: corp.creditLimitNgn,
      paymentTerms: corp.paymentTerms,
    });
  };

  const handleSaveCorpSurcharge = async (e: React.FormEvent, corpId: string) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.updateCorporateAccount(corpId, editSurchargeForm);
      setEditingCorpId(null);
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Updated corporate terms & surcharge (${formatCorpSurchargeLabel(res.account)}) for ${res.account.organizationName}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to update corporate surcharge.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleLinkFolio = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCorp || !linkFolioId) return;
    setBusy(true);
    setFeedback(null);
    try {
      await api.linkFolioToCorporateAccount(selectedCorp.id, {
        folioId: linkFolioId,
        applyAgreedDiscount,
        applySurcharge,
      });
      setLinkFolioId('');
      await onRefresh();
      setFeedback({ type: 'ok', text: 'Guest folio linked to corporate group account.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to link folio.' });
    } finally {
      setBusy(false);
    }
  };

  const handleGroupPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCorp) return;
    const allocations = selectedLinkedFolios
      .filter((f) => f.status === 'Open')
      .map((f) => ({ folioId: f.id, amountNgn: Math.round(Number(allocInputs[f.id] || 0)) }))
      .filter((a) => a.amountNgn > 0);

    if (allocations.length === 0) {
      setFeedback({ type: 'err', text: 'Enter positive settlement amounts against one or more corporate folios.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.postCorporateGroupPayment(selectedCorp.id, {
        paymentMethod: payMethod,
        referenceNote: payNote,
        allocations,
      });
      setAllocInputs({});
      setPayNote('');
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Corporate payment ${res.payment.paymentRef} (${formatNgn(res.payment.totalAmountNgn)}) allocated across ${res.payment.allocations.length} folios.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to post group payment.' });
    } finally {
      setBusy(false);
    }
  };

  const handlePrintStatement = (corp: CorporateAccount) => {
    const folios = getLinkedFolios(corp.id);
    const totalCharges = folios.reduce((s, f) => s + f.totalChargesNgn, 0);
    const totalPaid = folios.reduce((s, f) => s + f.totalPaymentsNgn, 0);
    const totalBal = folios.reduce((s, f) => s + f.balanceNgn, 0);

    printDocument({
      format: 'invoice',
      title: 'Consolidated Corporate Account Statement',
      docRef: corp.accountNumber,
      subtitle: `${corp.organizationName} · Contact: ${corp.contactPerson}`,
      issuedBy: user.name,
      meta: [
        { label: 'Corporate ID', value: corp.accountNumber },
        { label: 'Payment Terms', value: corp.paymentTerms },
        { label: 'Agreed Discount', value: `${corp.agreedRateDiscountPct}%` },
        { label: 'Surcharge Policy', value: formatCorpSurchargeLabel(corp) },
        { label: 'Linked Folios', value: String(folios.length) },
      ],
      columns: [
        { header: 'Folio #' },
        { header: 'Room' },
        { header: 'Delegate Name' },
        { header: 'Charges (₦)', align: 'right' },
        { header: 'Paid (₦)', align: 'right' },
        { header: 'Balance (₦)', align: 'right' },
      ],
      rows: folios.map((f) => [
        f.folioNumber,
        f.roomNumber,
        f.guestName,
        formatNgn(f.totalChargesNgn),
        formatNgn(f.totalPaymentsNgn),
        formatNgn(f.balanceNgn),
      ]),
      totals: [
        { label: 'Consolidated Charges', value: formatNgn(totalCharges) },
        { label: 'Consolidated Group Payments', value: formatNgn(totalPaid) },
        { label: 'Net Corporate Outstanding Balance', value: formatNgn(totalBal), emphasis: true },
      ],
    });
  };

  const handleExportCorporateExcel = (corp: CorporateAccount) => {
    const folios = getLinkedFolios(corp.id);
    exportToExcel(
      `gladmann_corporate_${corp.accountNumber}`,
      corp.organizationName.slice(0, 28),
      [
        { header: 'Folio Number', value: (f) => f.folioNumber },
        { header: 'Room', value: (f) => f.roomNumber },
        { header: 'Delegate Name', value: (f) => f.guestName },
        { header: 'Status', value: (f) => f.status },
        { header: 'Total Charges (NGN)', value: (f) => f.totalChargesNgn },
        { header: 'Discounts (NGN)', value: (f) => f.totalDiscountsNgn },
        { header: 'Payments (NGN)', value: (f) => f.totalPaymentsNgn },
        { header: 'Outstanding Balance (NGN)', value: (f) => f.balanceNgn },
      ],
      folios
    );
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-[#0B192C]">
            Corporate Guest Accounts &amp; Group Folios
          </h2>
          <p className="text-xs text-slate-500">
            Manage corporate blocks (e.g. ABC Limited), agreed rate discounts, surcharges, linked delegate folios, and consolidated group payments.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreateForm(!showCreateForm)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#0B192C] text-white text-xs font-semibold rounded cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          {showCreateForm ? 'Close Form' : 'New Corporate Account'}
        </button>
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

      {showCreateForm && (
        <form
          onSubmit={handleCreateCorp}
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-4 text-xs"
        >
          <h3 className="text-sm font-semibold text-[#0B192C]">Register Corporate / Group Organization</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-slate-600 mb-1">Organization Name</label>
              <input
                type="text"
                required
                placeholder="e.g. Zenith Energy Partners Ltd"
                value={corpForm.organizationName}
                onChange={(e) => setCorpForm({ ...corpForm, organizationName: e.target.value })}
                className="w-full h-9 px-3 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Contact Liaison</label>
              <input
                type="text"
                required
                value={corpForm.contactPerson}
                onChange={(e) => setCorpForm({ ...corpForm, contactPerson: e.target.value })}
                className="w-full h-9 px-3 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Contact Phone / Email</label>
              <input
                type="text"
                placeholder="+234 803..."
                value={corpForm.contactPhone}
                onChange={(e) => setCorpForm({ ...corpForm, contactPhone: e.target.value })}
                className="w-full h-9 px-3 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Agreed Discount (%)</label>
              <input
                type="number"
                min={0}
                max={50}
                value={corpForm.agreedRateDiscountPct}
                onChange={(e) => setCorpForm({ ...corpForm, agreedRateDiscountPct: Number(e.target.value) })}
                className="w-full h-9 px-3 border border-slate-300 rounded font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Credit Limit (₦)</label>
              <input
                type="number"
                min={0}
                value={corpForm.creditLimitNgn}
                onChange={(e) => setCorpForm({ ...corpForm, creditLimitNgn: Number(e.target.value) })}
                className="w-full h-9 px-3 border border-slate-300 rounded font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Payment Terms</label>
              <select
                value={corpForm.paymentTerms}
                onChange={(e) =>
                  setCorpForm({ ...corpForm, paymentTerms: e.target.value as CorporateAccount['paymentTerms'] })
                }
                className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
              >
                <option value="Net 15">Net 15</option>
                <option value="Net 30">Net 30</option>
                <option value="Prepaid">Prepaid</option>
                <option value="On Checkout">On Checkout</option>
              </select>
            </div>
          </div>
          <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[#0B192C]">Corporate Surcharge Configuration</span>
              <span className="text-[11px] text-slate-500">
                When Both are set, percentage is calculated on folio subtotal first, then fixed amount is added.
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div>
                <label className="block text-slate-600 mb-1">Surcharge Mode</label>
                <select
                  value={corpForm.surchargeType}
                  onChange={(e) =>
                    setCorpForm({ ...corpForm, surchargeType: e.target.value as SurchargeType })
                  }
                  className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                >
                  <option value="None">None</option>
                  <option value="Percentage">Percentage (%)</option>
                  <option value="Fixed">Fixed Amount (₦)</option>
                  <option value="Both">Both (% + Fixed ₦)</option>
                </select>
              </div>
              {(corpForm.surchargeType === 'Percentage' || corpForm.surchargeType === 'Both') && (
                <div>
                  <label className="block text-slate-600 mb-1">Percentage Rate (%)</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={0.5}
                    value={corpForm.surchargePct}
                    onChange={(e) => setCorpForm({ ...corpForm, surchargePct: Number(e.target.value) })}
                    className="w-full h-9 px-3 border border-slate-300 rounded font-mono bg-white"
                  />
                </div>
              )}
              {(corpForm.surchargeType === 'Fixed' || corpForm.surchargeType === 'Both') && (
                <div>
                  <label className="block text-slate-600 mb-1">Fixed Amount (₦)</label>
                  <input
                    type="number"
                    min={0}
                    value={corpForm.surchargeFixedNgn}
                    onChange={(e) =>
                      setCorpForm({ ...corpForm, surchargeFixedNgn: Number(e.target.value) })
                    }
                    className="w-full h-9 px-3 border border-slate-300 rounded font-mono bg-white"
                  />
                </div>
              )}
              <div className={corpForm.surchargeType === 'Both' ? '' : 'md:col-span-2'}>
                <label className="block text-slate-600 mb-1">Surcharge Description</label>
                <input
                  type="text"
                  placeholder="e.g. Executive meeting & service surcharge"
                  value={corpForm.surchargeDescription}
                  onChange={(e) =>
                    setCorpForm({ ...corpForm, surchargeDescription: e.target.value })
                  }
                  className="w-full h-9 px-3 border border-slate-300 rounded bg-white"
                />
              </div>
            </div>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="px-5 h-9 bg-[#0B192C] text-white font-semibold rounded cursor-pointer"
          >
            Create Corporate Account
          </button>
        </form>
      )}

      {/* Corporate Accounts Directory (Expandable Rows) */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Briefcase className="w-4 h-4 text-[#C59B43]" />
            <h3 className="text-sm font-semibold text-[#0B192C]">Corporate Accounts Directory</h3>
          </div>
          <span className="text-xs font-mono text-slate-500">{accounts.length} organizations</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                <th className="py-2.5 px-4 w-8"></th>
                <th className="py-2.5 px-4 font-semibold">Corporate Account</th>
                <th className="py-2.5 px-4 font-semibold">Terms &amp; Discount</th>
                <th className="py-2.5 px-4 font-semibold text-right">Linked Folios</th>
                <th className="py-2.5 px-4 font-semibold text-right">Consolidated Charges</th>
                <th className="py-2.5 px-4 font-semibold text-right">Paid</th>
                <th className="py-2.5 px-4 font-semibold text-right">Outstanding</th>
                <th className="py-2.5 px-4 font-semibold text-right">Statement</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {accounts.map((corp) => {
                const folios = getLinkedFolios(corp.id);
                const charges = folios.reduce((s, f) => s + f.totalChargesNgn, 0);
                const paid = folios.reduce((s, f) => s + f.totalPaymentsNgn, 0);
                const balance = folios.reduce((s, f) => s + f.balanceNgn, 0);
                const isOpen = expandedCorpId === corp.id;
                const isSelected = selectedCorp?.id === corp.id;

                return (
                  <React.Fragment key={corp.id}>
                    <tr
                      onClick={() => {
                        setSelectedCorpId(corp.id);
                        setExpandedCorpId(isOpen ? null : corp.id);
                      }}
                      className={`cursor-pointer ${isSelected ? 'bg-[#0B192C]/5' : 'hover:bg-slate-50'}`}
                    >
                      <td className="py-3 px-4 text-slate-400">
                        {isOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-semibold text-[#0B192C]">{corp.organizationName}</p>
                        <p className="font-mono text-[11px] text-slate-500">
                          {corp.accountNumber} · {corp.contactPerson}
                        </p>
                      </td>
                      <td className="py-3 px-4 text-slate-600">
                        <span>{corp.paymentTerms} · {corp.agreedRateDiscountPct}% discount</span>
                        <span className="block text-[11px] font-mono text-amber-800">
                          Surcharge: {formatCorpSurchargeLabel(corp)}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{folios.length}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{formatNgn(charges)}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">
                        {formatNgn(paid)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-bold text-amber-700">
                        {formatNgn(balance)}
                      </td>
                      <td
                        className="py-3 px-4 text-right space-x-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => handlePrintStatement(corp)}
                          className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded text-[11px] hover:bg-slate-50 cursor-pointer"
                        >
                          <Printer className="w-3 h-3" />
                          Print
                        </button>
                        <button
                          type="button"
                          onClick={() => handleExportCorporateExcel(corp)}
                          className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded text-[11px] hover:bg-slate-50 cursor-pointer"
                        >
                          <FileSpreadsheet className="w-3 h-3 text-emerald-700" />
                          Excel
                        </button>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="bg-[#F8F9FA]">
                        <td colSpan={8} className="px-6 py-4 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="space-y-0.5">
                              <p className="text-slate-600">
                                Contact: {corp.contactPhone} · {corp.contactEmail} · Credit Limit:{' '}
                                <span className="font-mono font-semibold">{formatNgn(corp.creditLimitNgn)}</span>
                              </p>
                              <p className="font-mono text-[#0B192C]">
                                Default Surcharge: <strong>{formatCorpSurchargeLabel(corp)}</strong>
                                {corp.surchargeDescription ? ` — ${corp.surchargeDescription}` : ''}
                                {corp.surchargeUpdatedByName && corp.surchargeUpdatedAt && (
                                  <span className="text-slate-500">
                                    {' '}· Configured by {corp.surchargeUpdatedByName} ({formatLagosDateTime(corp.surchargeUpdatedAt)})
                                  </span>
                                )}
                              </p>
                            </div>
                            {canEditSurcharge && (
                              <button
                                type="button"
                                onClick={() => openEditCorpSurcharge(corp)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#0B192C] text-[#0B192C] bg-white hover:bg-slate-100 rounded text-[11px] font-semibold cursor-pointer"
                              >
                                <SlidersHorizontal className="w-3.5 h-3.5 text-[#C59B43]" />
                                {editingCorpId === corp.id ? 'Close Surcharge Editor' : 'Configure Surcharge & Terms'}
                              </button>
                            )}
                          </div>

                          {canEditSurcharge && editingCorpId === corp.id && (
                            <form
                              onSubmit={(e) => handleSaveCorpSurcharge(e, corp.id)}
                              className="bg-white border border-slate-300 rounded p-4 space-y-3 text-xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold text-[#0B192C]">
                                  Edit Corporate Surcharge &amp; Terms — {corp.organizationName}
                                </span>
                                <span className="text-[11px] text-slate-500">
                                  Order of application when Both: % on subtotal first, then + fixed ₦.
                                </span>
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                                <div>
                                  <label className="block text-slate-600 mb-1">Surcharge Mode</label>
                                  <select
                                    value={editSurchargeForm.surchargeType}
                                    onChange={(e) =>
                                      setEditSurchargeForm({
                                        ...editSurchargeForm,
                                        surchargeType: e.target.value as SurchargeType,
                                      })
                                    }
                                    className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                                  >
                                    <option value="None">None</option>
                                    <option value="Percentage">Percentage (%)</option>
                                    <option value="Fixed">Fixed Amount (₦)</option>
                                    <option value="Both">Both (% + Fixed ₦)</option>
                                  </select>
                                </div>
                                {(editSurchargeForm.surchargeType === 'Percentage' ||
                                  editSurchargeForm.surchargeType === 'Both') && (
                                  <div>
                                    <label className="block text-slate-600 mb-1">Rate (%)</label>
                                    <input
                                      type="number"
                                      min={0}
                                      max={100}
                                      step={0.5}
                                      value={editSurchargeForm.surchargePct}
                                      onChange={(e) =>
                                        setEditSurchargeForm({
                                          ...editSurchargeForm,
                                          surchargePct: Number(e.target.value),
                                        })
                                      }
                                      className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono"
                                    />
                                  </div>
                                )}
                                {(editSurchargeForm.surchargeType === 'Fixed' ||
                                  editSurchargeForm.surchargeType === 'Both') && (
                                  <div>
                                    <label className="block text-slate-600 mb-1">Fixed Amount (₦)</label>
                                    <input
                                      type="number"
                                      min={0}
                                      value={editSurchargeForm.surchargeFixedNgn}
                                      onChange={(e) =>
                                        setEditSurchargeForm({
                                          ...editSurchargeForm,
                                          surchargeFixedNgn: Number(e.target.value),
                                        })
                                      }
                                      className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono"
                                    />
                                  </div>
                                )}
                                <div>
                                  <label className="block text-slate-600 mb-1">Discount (%)</label>
                                  <input
                                    type="number"
                                    min={0}
                                    max={50}
                                    value={editSurchargeForm.agreedRateDiscountPct}
                                    onChange={(e) =>
                                      setEditSurchargeForm({
                                        ...editSurchargeForm,
                                        agreedRateDiscountPct: Number(e.target.value),
                                      })
                                    }
                                    className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono"
                                  />
                                </div>
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                <div className="sm:col-span-2">
                                  <label className="block text-slate-600 mb-1">Surcharge Line Description</label>
                                  <input
                                    type="text"
                                    value={editSurchargeForm.surchargeDescription}
                                    onChange={(e) =>
                                      setEditSurchargeForm({
                                        ...editSurchargeForm,
                                        surchargeDescription: e.target.value,
                                      })
                                    }
                                    placeholder="e.g. Corporate Billing & Service Surcharge"
                                    className="w-full h-9 px-2.5 border border-slate-300 rounded"
                                  />
                                </div>
                                <div className="flex items-end gap-2">
                                  <button
                                    type="submit"
                                    disabled={busy}
                                    className="flex-1 h-9 bg-[#0B192C] text-white font-semibold rounded cursor-pointer"
                                  >
                                    Save Surcharge Policy
                                  </button>
                                </div>
                              </div>
                            </form>
                          )}

                          {folios.length === 0 ? (
                            <p className="text-xs text-slate-500">No guest folios linked yet.</p>
                          ) : (
                            <div className="border border-slate-200 rounded bg-white overflow-x-auto">
                              <table className="w-full text-xs">
                                <thead>
                                  <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                                    <th className="py-2 px-3 w-8"></th>
                                    <th className="py-2 px-3 font-semibold">Folio / Delegate</th>
                                    <th className="py-2 px-3 font-semibold">Room</th>
                                    <th className="py-2 px-3 font-semibold">Folio Surcharge</th>
                                    <th className="py-2 px-3 font-semibold text-right">Charges</th>
                                    <th className="py-2 px-3 font-semibold text-right">Payments</th>
                                    <th className="py-2 px-3 font-semibold text-right">Balance</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                  {folios.map((f) => {
                                    const fOpen = expandedFolioId === f.id;
                                    const entries = state.folioEntries.filter((e) => e.folioId === f.id);
                                    return (
                                      <React.Fragment key={f.id}>
                                        <tr
                                          onClick={() => setExpandedFolioId(fOpen ? null : f.id)}
                                          className="hover:bg-slate-50 cursor-pointer"
                                        >
                                          <td className="py-2 px-3 text-slate-400">
                                            {fOpen ? (
                                              <ChevronDown className="w-3.5 h-3.5" />
                                            ) : (
                                              <ChevronRight className="w-3.5 h-3.5" />
                                            )}
                                          </td>
                                          <td className="py-2 px-3">
                                            <span className="font-mono font-semibold text-[#0B192C]">
                                              {f.folioNumber}
                                            </span>{' '}
                                            · {f.guestName}
                                          </td>
                                          <td className="py-2 px-3 font-mono">{f.roomNumber}</td>
                                          <td className="py-2 px-3 text-[11px] font-mono text-amber-800">
                                            {f.surchargeType && f.surchargeType !== 'None' && (f.surchargeAmountNgn || 0) > 0
                                              ? `${f.surchargeType}: ${formatNgn(f.surchargeAmountNgn || 0)}`
                                              : '—'}
                                          </td>
                                          <td className="py-2 px-3 text-right font-mono tabular-nums">
                                            {formatNgn(f.totalChargesNgn)}
                                          </td>
                                          <td className="py-2 px-3 text-right font-mono tabular-nums text-emerald-700">
                                            {formatNgn(f.totalPaymentsNgn)}
                                          </td>
                                          <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-[#0B192C]">
                                            {formatNgn(f.balanceNgn)}
                                          </td>
                                        </tr>
                                        {fOpen && (
                                          <tr className="bg-slate-50/70">
                                            <td colSpan={7} className="px-6 py-2 space-y-1">
                                              {entries.map((fe) => (
                                                <div
                                                  key={fe.id}
                                                  className={`flex justify-between text-[11px] font-mono ${
                                                    fe.isCorporateSurcharge
                                                      ? 'text-amber-900 font-semibold bg-amber-50/70 px-2 py-0.5 rounded'
                                                      : 'text-slate-600'
                                                  }`}
                                                >
                                                  <span>
                                                    [{fe.isCorporateSurcharge ? 'SURCHARGE' : fe.entryType}] {fe.department} — {fe.description}
                                                  </span>
                                                  <span>{formatNgn(fe.amountNgn)}</span>
                                                </div>
                                              ))}
                                            </td>
                                          </tr>
                                        )}
                                      </React.Fragment>
                                    );
                                  })}
                                </tbody>
                              </table>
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

      {/* Selected Corporate Group Payment Allocation & Link Folio */}
      {selectedCorp && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Group Payment Allocation */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CreditCard className="w-4 h-4 text-[#C59B43]" />
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Post Consolidated Payment Allocation — {selectedCorp.organizationName}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  const full: Record<string, number> = {};
                  for (const f of selectedLinkedFolios) {
                    if (f.status === 'Open' && f.balanceNgn > 0) full[f.id] = f.balanceNgn;
                  }
                  setAllocInputs(full);
                }}
                className="text-xs font-semibold text-[#0B192C] underline cursor-pointer"
              >
                Auto-Fill Full Balances
              </button>
            </div>

            <form onSubmit={handleGroupPayment} className="space-y-3 text-xs">
              <div className="border border-slate-200 rounded overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                      <th className="py-2 px-3 font-semibold">Delegate Folio</th>
                      <th className="py-2 px-3 font-semibold text-right">Outstanding</th>
                      <th className="py-2 px-3 font-semibold text-right">Allocate Payment (₦)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {selectedLinkedFolios
                      .filter((f) => f.status === 'Open')
                      .map((f) => (
                        <tr key={f.id}>
                          <td className="py-2 px-3">
                            <p className="font-semibold text-[#0B192C]">
                              {f.guestName} (Rm {f.roomNumber})
                            </p>
                            <p className="font-mono text-[11px] text-slate-400">{f.folioNumber}</p>
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold">
                            {formatNgn(f.balanceNgn)}
                          </td>
                          <td className="py-2 px-3 text-right">
                            <input
                              type="number"
                              min={0}
                              max={f.balanceNgn}
                              value={allocInputs[f.id] ?? ''}
                              placeholder="0"
                              onChange={(e) =>
                                setAllocInputs({ ...allocInputs, [f.id]: Number(e.target.value) })
                              }
                              className="w-32 h-8 px-2 border border-slate-300 rounded font-mono text-right"
                            />
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-slate-600 mb-1">Settlement Channel</label>
                  <select
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value as any)}
                    className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                  >
                    <option value="Bank Transfer">Bank Transfer</option>
                    <option value="POS">POS Terminal</option>
                    <option value="Cash">Cash</option>
                    <option value="Corporate Account">Corporate / Company Account</option>
                    <option value="Complimentary">Complimentary</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-slate-600 mb-1">Transfer Reference / Narration</label>
                  <input
                    type="text"
                    placeholder="e.g. Zenith Corporate Batch Ref..."
                    value={payNote}
                    onChange={(e) => setPayNote(e.target.value)}
                    className="w-full h-9 px-3 border border-slate-300 rounded"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-slate-200">
                <span className="font-mono font-bold text-[#0B192C]">
                  Total Group Payment: {formatNgn(totalAllocationNgn)}
                </span>
                <button
                  type="submit"
                  disabled={busy || totalAllocationNgn <= 0}
                  className="px-5 h-9 bg-[#0B192C] disabled:opacity-50 text-white font-semibold rounded cursor-pointer"
                >
                  Apply Allocation (No Duplicate Postings)
                </button>
              </div>
            </form>
          </div>

          {/* Link Additional Folio + Group Payment Audit History */}
          <div className="lg:col-span-5 space-y-6">
            <form
              onSubmit={handleLinkFolio}
              className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs"
            >
              <div className="flex items-center gap-2">
                <Link2 className="w-4 h-4 text-[#C59B43]" />
                <h3 className="text-sm font-semibold text-[#0B192C]">
                  Link Guest Folio to {selectedCorp.accountNumber}
                </h3>
              </div>
              <select
                required
                value={linkFolioId}
                onChange={(e) => setLinkFolioId(e.target.value)}
                className="w-full h-9 px-3 border border-slate-300 rounded bg-white"
              >
                <option value="">Select open guest folio...</option>
                {unlinkedOpenFolios.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.folioNumber} — {f.guestName} (Rm {f.roomNumber} · Bal {formatNgn(f.balanceNgn)})
                  </option>
                ))}
              </select>
              <div className="flex flex-wrap gap-4">
                <label className="inline-flex items-center gap-1.5 text-slate-700">
                  <input
                    type="checkbox"
                    checked={applyAgreedDiscount}
                    onChange={(e) => setApplyAgreedDiscount(e.target.checked)}
                  />
                  Apply {selectedCorp.agreedRateDiscountPct}% agreed discount
                </label>
                {((selectedCorp.surchargeType && selectedCorp.surchargeType !== 'None') ||
                  selectedCorp.surchargeNgn > 0) && (
                  <label className="inline-flex items-center gap-1.5 text-slate-700">
                    <input
                      type="checkbox"
                      checked={applySurcharge}
                      onChange={(e) => setApplySurcharge(e.target.checked)}
                    />
                    Apply surcharge ({formatCorpSurchargeLabel(selectedCorp)})
                  </label>
                )}
              </div>
              <button
                type="submit"
                disabled={busy || !linkFolioId}
                className="w-full h-9 bg-[#0B192C] disabled:opacity-50 text-white font-semibold rounded cursor-pointer"
              >
                Link Folio to Corporate Block
              </button>
            </form>

            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200">
                <h3 className="text-sm font-semibold text-[#0B192C]">Group Settlement History</h3>
              </div>
              <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
                {payments
                  .filter((p) => p.corporateAccountId === selectedCorp.id)
                  .map((p) => (
                    <div key={p.id} className="p-3.5 text-xs space-y-1">
                      <div className="flex justify-between font-semibold text-[#0B192C]">
                        <span className="font-mono">{p.paymentRef}</span>
                        <span className="font-mono tabular-nums">{formatNgn(p.totalAmountNgn)}</span>
                      </div>
                      <p className="text-slate-600">
                        {p.paymentMethod} · {p.referenceNote}
                      </p>
                      <p className="font-mono text-[11px] text-slate-400">
                        Split across {p.allocations.length} folios · {formatLagosDateTime(p.createdAt)}
                      </p>
                    </div>
                  ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
