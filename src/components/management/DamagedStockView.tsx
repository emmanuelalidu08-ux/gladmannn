import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Upload,
  XCircle,
} from 'lucide-react';
import { api } from '../../lib/api';
import { formatLagosDateTime, formatNgn, getLagosShiftDate } from '../../lib/format';
import type { DamagedStockReport, ManagementStateSnapshot, StaffUser } from '../../types/hotel';

interface DamagedStockViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

export const DamagedStockView: React.FC<DamagedStockViewProps> = ({
  state,
  user,
  onRefresh,
}) => {
  const reports = state.damagedStockReports || [];
  const isAuditor = user.role === 'Auditor';
  const canReport =
    user.role === 'Super Administrator' ||
    user.role === 'Administrator' ||
    user.role === 'Supervisor' ||
    user.role === 'Inventory' ||
    user.role === 'Cost Control';

  const [expandedId, setExpandedId] = useState<string | null>(reports[0]?.id || null);
  const [form, setForm] = useState({
    itemId: state.inventoryItems[0]?.id || '',
    category: 'Damaged' as DamagedStockReport['category'],
    quantity: 1,
    location: 'Central Store' as 'Central Store' | 'Department',
    dateIdentified: getLagosShiftDate(),
    reason: '',
    evidenceName: '',
    evidenceDataUrl: '',
  });
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const handleEvidenceFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setForm((prev) => ({
        ...prev,
        evidenceName: file.name,
        evidenceDataUrl: typeof reader.result === 'string' ? reader.result : '',
      }));
    };
    reader.readAsDataURL(file);
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.reportDamagedStock(form);
      setForm({
        ...form,
        quantity: 1,
        reason: '',
        evidenceName: '',
        evidenceDataUrl: '',
      });
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Report ${res.report.reportRef} submitted for Auditor inspection. Stock balance remains unchanged pending Auditor write-off approval.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to log damaged stock report.' });
    } finally {
      setBusy(false);
    }
  };

  const handleAuditorDecision = async (report: DamagedStockReport, decision: 'Approve' | 'Reject') => {
    const note = (reviewNotes[report.id] || '').trim();
    if (decision === 'Reject' && note.length < 4) {
      setFeedback({ type: 'err', text: 'Enter a clear rejection reason before rejecting this write-off.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await api.reviewDamagedStock(report.id, {
        decision,
        reviewNote: note || (decision === 'Approve' ? 'Verified and approved for ledger write-off.' : ''),
        rejectionReason: decision === 'Reject' ? note : '',
      });
      await onRefresh();
      setFeedback({
        type: 'ok',
        text:
          decision === 'Approve'
            ? `Auditor approved ${report.reportRef}. ${report.quantity} ${report.unit} deducted from ${report.location}.`
            : `Auditor rejected write-off ${report.reportRef}. Stock balance remains intact.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to review stock report.' });
    } finally {
      setBusy(false);
    }
  };

  const pendingValue = reports
    .filter((r) => r.status === 'Pending Audit Approval')
    .reduce((s, r) => s + r.estimatedValueNgn, 0);
  const writtenOffValue = reports
    .filter((r) => r.status === 'Approved & Written Off')
    .reduce((s, r) => s + r.estimatedValueNgn, 0);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-slate-500">Pending Audit Approval</p>
          <p className="text-xl font-bold font-mono tabular-nums text-amber-700 mt-1">
            {reports.filter((r) => r.status === 'Pending Audit Approval').length} ({formatNgn(pendingValue)})
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">No stock deduction until Auditor approves</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-slate-500">Approved Write-Offs</p>
          <p className="text-xl font-bold font-mono tabular-nums text-rose-700 mt-1">
            {reports.filter((r) => r.status === 'Approved & Written Off').length} ({formatNgn(writtenOffValue)})
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">Logged in Bin Cards &amp; Security Audit</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-slate-500">Write-Off Approval Authority</p>
          <p className="text-base font-semibold text-[#0B192C] mt-1">Internal Auditor Exclusive</p>
          <p className="text-[11px] text-slate-400 mt-0.5">Store &amp; Cost Control can flag &amp; attach evidence</p>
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

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {canReport && (
          <form
            onSubmit={handleSubmitReport}
            className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs h-fit"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#C59B43]" />
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Flag Damaged, Expired or Unusable Stock
              </h3>
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Inventory Item</label>
              <select
                required
                value={form.itemId}
                onChange={(e) => setForm({ ...form, itemId: e.target.value })}
                className="w-full h-9 px-3 border border-slate-300 rounded bg-white"
              >
                {state.inventoryItems.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.sku} · {it.name} (Store: {it.storeStock} / Dept: {it.departmentStock} {it.unit})
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-600 mb-1">Issue Category</label>
                <select
                  value={form.category}
                  onChange={(e) =>
                    setForm({ ...form, category: e.target.value as DamagedStockReport['category'] })
                  }
                  className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                >
                  <option value="Damaged">Damaged</option>
                  <option value="Expired">Expired</option>
                  <option value="Spoiled">Spoiled</option>
                  <option value="Missing / Unaccounted">Missing / Unaccounted</option>
                  <option value="Unusable">Unusable</option>
                </select>
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Stock Location</label>
                <select
                  value={form.location}
                  onChange={(e) =>
                    setForm({ ...form, location: e.target.value as 'Central Store' | 'Department' })
                  }
                  className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                >
                  <option value="Central Store">Central Store</option>
                  <option value="Department">Department Floor</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-600 mb-1">Affected Quantity</label>
                <input
                  type="number"
                  min={0.5}
                  step="0.5"
                  required
                  value={form.quantity}
                  onChange={(e) => setForm({ ...form, quantity: Number(e.target.value) })}
                  className="w-full h-9 px-3 border border-slate-300 rounded font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-600 mb-1">Date Identified</label>
                <input
                  type="date"
                  required
                  value={form.dateIdentified}
                  onChange={(e) => setForm({ ...form, dateIdentified: e.target.value })}
                  className="w-full h-9 px-2 border border-slate-300 rounded font-mono"
                />
              </div>
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Inspection Findings &amp; Reason</label>
              <textarea
                rows={2}
                required
                value={form.reason}
                onChange={(e) => setForm({ ...form, reason: e.target.value })}
                placeholder="Describe breakage, spoilage, expiry batch, or missing variance..."
                className="w-full p-2 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Photo / Document Evidence (Optional)</label>
              <label className="flex items-center justify-center gap-2 h-9 px-3 border border-dashed border-slate-300 rounded bg-[#F8F9FA] text-slate-600 cursor-pointer hover:bg-slate-100">
                <Upload className="w-3.5 h-3.5" />
                <span className="truncate">{form.evidenceName || 'Attach photo or inspection slip'}</span>
                <input type="file" accept="image/*" onChange={handleEvidenceFile} className="hidden" />
              </label>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full h-10 bg-[#0B192C] text-white font-semibold rounded cursor-pointer"
            >
              Submit for Auditor Write-Off Review
            </button>
          </form>
        )}

        <div
          className={`${
            canReport ? 'lg:col-span-7' : 'lg:col-span-12'
          } bg-white border border-slate-200 rounded-lg overflow-hidden`}
        >
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#0B192C]">
              Damaged, Expired &amp; Unusable Stock Queue
            </h3>
            <span className="text-xs font-mono text-slate-500">{reports.length} reports</span>
          </div>
          <div className="divide-y divide-slate-100">
            {reports.length === 0 ? (
              <p className="p-6 text-xs text-slate-500">No damaged or expired stock reports recorded.</p>
            ) : (
              reports.map((rep) => {
                const open = expandedId === rep.id;
                return (
                  <div key={rep.id} className="p-4 text-xs">
                    <div
                      onClick={() => setExpandedId(open ? null : rep.id)}
                      className="flex items-start justify-between gap-2 cursor-pointer"
                    >
                      <div className="flex items-start gap-2">
                        {open ? (
                          <ChevronDown className="w-4 h-4 text-slate-400 mt-0.5" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-slate-400 mt-0.5" />
                        )}
                        <div>
                          <p className="font-semibold text-[#0B192C]">
                            <span className="font-mono">{rep.reportRef}</span> · {rep.itemName} (
                            {rep.quantity} {rep.unit})
                          </p>
                          <p className="text-slate-500">
                            {rep.category} · {rep.location} ({rep.department}) · Value:{' '}
                            <span className="font-mono font-semibold text-[#0B192C]">
                              {formatNgn(rep.estimatedValueNgn)}
                            </span>
                          </p>
                        </div>
                      </div>
                      <span
                        className={`font-semibold shrink-0 ${
                          rep.status === 'Approved & Written Off'
                            ? 'text-emerald-700'
                            : rep.status === 'Rejected'
                              ? 'text-rose-700'
                              : 'text-amber-700'
                        }`}
                      >
                        {rep.status}
                      </span>
                    </div>

                    {open && (
                      <div className="mt-3 ml-6 p-3.5 bg-[#F8F9FA] border border-slate-200 rounded space-y-2.5">
                        <p className="text-[#0B192C]">
                          <span className="text-slate-500">Reason:</span> {rep.reason}
                        </p>
                        <p className="font-mono text-[11px] text-slate-500">
                          Reported by {rep.reportedByName} on {rep.dateIdentified} ({formatLagosDateTime(rep.createdAt)}) · Evidence: {rep.evidenceName || 'None'}
                        </p>
                        {rep.evidenceDataUrl && (
                          <img
                            src={rep.evidenceDataUrl}
                            alt={rep.evidenceName}
                            className="max-h-40 rounded border border-slate-200"
                          />
                        )}
                        {rep.reviewedByName && (
                          <p className="text-xs text-slate-700">
                            <span className="font-semibold">Auditor Decision ({rep.reviewedByName}):</span>{' '}
                            {rep.status === 'Rejected' ? rep.rejectionReason : rep.reviewNote}
                          </p>
                        )}
                        {rep.status === 'Pending Audit Approval' && isAuditor && (
                          <div className="pt-2 border-t border-slate-200 space-y-2">
                            <input
                              type="text"
                              placeholder="Auditor review note or rejection reason (required for rejection)..."
                              value={reviewNotes[rep.id] || ''}
                              onChange={(e) =>
                                setReviewNotes({ ...reviewNotes, [rep.id]: e.target.value })
                              }
                              className="w-full h-9 px-3 border border-slate-300 rounded bg-white"
                            />
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleAuditorDecision(rep, 'Approve')}
                                className="inline-flex items-center gap-1.5 px-3.5 h-8 bg-emerald-700 text-white font-semibold rounded cursor-pointer"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Approve &amp; Deduct Stock
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleAuditorDecision(rep, 'Reject')}
                                className="inline-flex items-center gap-1.5 px-3.5 h-8 bg-rose-700 text-white font-semibold rounded cursor-pointer"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                Reject Write-Off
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
    </div>
  );
};
