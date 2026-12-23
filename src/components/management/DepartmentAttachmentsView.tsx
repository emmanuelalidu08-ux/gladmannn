import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FileSpreadsheet,
  Image as ImageIcon,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../../lib/api';
import { exportToExcel } from '../../lib/exportPrint';
import { formatLagosDateTime, getLagosToday } from '../../lib/format';
import { compressAndValidateImageFile, isAllowedRasterDataUrl } from '../../lib/imageUpload';
import type {
  DepartmentName,
  ManagementStateSnapshot,
  StaffUser,
  UnifiedDepartmentAttachment,
} from '../../types/hotel';
import { ImageLightbox, type LightboxImageItem } from './ImageLightbox';

interface DepartmentAttachmentsViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  readOnly?: boolean;
  initialBranchId?: string;
  onRefresh?: () => Promise<void>;
}

const ALL_DEPARTMENTS: DepartmentName[] = [
  'Maintenance',
  'Housekeeping',
  'Inventory',
  'Front Desk',
  'Accommodation',
  'Restaurant',
  'Bar',
  'Laundry',
  'Events/Hall',
  'Finance',
];

const SOURCE_TYPES = ['All', 'Repair', 'Utility Log', 'Damaged Stock', 'Department Record'] as const;

export const DepartmentAttachmentsView: React.FC<DepartmentAttachmentsViewProps> = ({
  state,
  user,
  readOnly = false,
  initialBranchId = 'ALL',
  onRefresh,
}) => {
  const isMdReadOnly = readOnly || user.role === 'Managing Director';
  const activeBranches = useMemo(
    () => (state.branches || []).filter((b) => b.active !== false),
    [state.branches]
  );

  const [items, setItems] = useState<UnifiedDepartmentAttachment[]>([]);
  const [summary, setSummary] = useState<{
    byDepartment: Record<string, number>;
    bySource: Record<string, number>;
  }>({ byDepartment: {}, bySource: {} });
  const [allCount, setAllCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Filters
  const [departmentFilter, setDepartmentFilter] = useState<string>('All');
  const [sourceTypeFilter, setSourceTypeFilter] = useState<string>('All');
  const [branchFilter, setBranchFilter] = useState<string>(initialBranchId);
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Lightbox
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  // Upload modal (for non-MD authorized users)
  const [showUpload, setShowUpload] = useState(false);
  const [uploadDept, setUploadDept] = useState<DepartmentName>('Housekeeping');
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadSourceRef, setUploadSourceRef] = useState('');
  const [uploadCaption, setUploadCaption] = useState('');
  const [uploadPreview, setUploadPreview] = useState<{
    fileName: string;
    dataUrl: string;
  } | null>(null);
  const [uploadBusy, setUploadBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setBranchFilter(initialBranchId);
  }, [initialBranchId]);

  const fetchAttachments = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getDepartmentAttachments({
        department: departmentFilter,
        sourceType: sourceTypeFilter,
        branchId: branchFilter,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        q: searchQuery || undefined,
      });
      setItems(res.attachments);
      setAllCount(res.allCount);
      setSummary(res.summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load image attachments.');
    } finally {
      setLoading(false);
    }
  }, [departmentFilter, sourceTypeFilter, branchFilter, dateFrom, dateTo, searchQuery]);

  useEffect(() => {
    void fetchAttachments();
  }, [fetchAttachments]);

  const lightboxItems = useMemo<LightboxImageItem[]>(
    () =>
      items
        .filter((it) => isAllowedRasterDataUrl(it.dataUrl))
        .map((it) => ({
          id: it.id,
          dataUrl: it.dataUrl,
          fileName: it.fileName,
          title: it.title,
          caption: it.caption,
          sourceRef: `${it.sourceRef} · ${it.sourceType}`,
          department: it.department,
          uploadedByName: it.uploadedByName,
          uploadedByRole: it.uploadedByRole,
          uploadedAt: it.uploadedAt,
          status: it.status,
        })),
    [items]
  );

  const branchNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of state.branches || []) {
      map.set(b.id, `${b.code} · ${b.name}`);
    }
    return map;
  }, [state.branches]);

  const handleSelectFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFeedback(null);
    try {
      const prepared = await compressAndValidateImageFile(file);
      setUploadPreview({ fileName: prepared.fileName, dataUrl: prepared.dataUrl });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Invalid image file.' });
      setUploadPreview(null);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSubmitUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadPreview) {
      setFeedback({ type: 'err', text: 'Please select a JPEG, PNG, WebP, or GIF image first.' });
      return;
    }
    setUploadBusy(true);
    setFeedback(null);
    try {
      const res = await api.uploadDepartmentAttachment({
        department: uploadDept,
        title: uploadTitle.trim(),
        sourceRef: uploadSourceRef.trim() || undefined,
        caption: uploadCaption.trim() || undefined,
        fileName: uploadPreview.fileName,
        dataUrl: uploadPreview.dataUrl,
      });
      setFeedback({
        type: 'ok',
        text: `Attachment ${res.attachment.attachmentRef} uploaded for ${res.attachment.department}.`,
      });
      setShowUpload(false);
      setUploadTitle('');
      setUploadSourceRef('');
      setUploadCaption('');
      setUploadPreview(null);
      await fetchAttachments();
      if (onRefresh) await onRefresh();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Upload failed.' });
    } finally {
      setUploadBusy(false);
    }
  };

  const handleDelete = async (item: UnifiedDepartmentAttachment) => {
    if (item.sourceType !== 'Department Record') return;
    setFeedback(null);
    try {
      await api.deleteDepartmentAttachment(item.id);
      setFeedback({ type: 'ok', text: `Deleted attachment ${item.sourceRef}.` });
      await fetchAttachments();
      if (onRefresh) await onRefresh();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to delete attachment.' });
    }
  };

  const handleResetFilters = () => {
    setDepartmentFilter('All');
    setSourceTypeFilter('All');
    setBranchFilter(initialBranchId);
    setDateFrom('');
    setDateTo('');
    setSearchQuery('');
  };

  const handleExportManifest = () => {
    exportToExcel(
      `gladmann-department-attachments-${getLagosToday()}`,
      'Image Attachments',
      [
        { header: 'Reference', value: (it) => it.sourceRef },
        { header: 'Source Type', value: (it) => it.sourceType },
        { header: 'Department', value: (it) => it.department },
        { header: 'Branch', value: (it) => branchNameById.get(it.branchId) || it.branchId },
        { header: 'Title', value: (it) => it.title },
        { header: 'Caption', value: (it) => it.caption || '' },
        { header: 'File Name', value: (it) => it.fileName },
        { header: 'Uploaded By', value: (it) => it.uploadedByName },
        { header: 'Role / Location', value: (it) => it.uploadedByRole || '' },
        { header: 'Uploaded At (WAT)', value: (it) => formatLagosDateTime(it.uploadedAt) },
        { header: 'Status', value: (it) => it.status || '' },
      ],
      items
    );
  };

  const departmentsCovered = Object.keys(summary.byDepartment || {}).length;

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <ImageIcon className="w-5 h-5 text-[#A8802B]" />
            <h2 className="text-base font-bold text-[#0B192C]">
              Cross-Department Image Attachments Vault
            </h2>
            {isMdReadOnly && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-slate-100 border border-slate-300 rounded text-[10px] font-semibold text-slate-700">
                <Lock className="w-3 h-3" />
                View-Only
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Centralized visual evidence gallery combining repair work order photos, utility meter/receipt photos, damaged stock evidence, and departmental attachments across all active branches.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => void fetchAttachments()}
            className="h-9 px-3 border border-slate-300 bg-white hover:bg-slate-50 text-[#0B192C] font-semibold rounded inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={handleExportManifest}
            disabled={items.length === 0}
            className="h-9 px-3 border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-[#0B192C] font-semibold rounded inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#A8802B]" />
            Export Manifest
          </button>
          {!isMdReadOnly && (
            <button
              type="button"
              onClick={() => setShowUpload((v) => !v)}
              className="h-9 px-3.5 bg-[#0B192C] hover:bg-[#132844] text-white font-semibold rounded inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 text-[#D6B265]" />
              Attach Dept Photo
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={`px-4 py-2.5 rounded border text-xs font-medium ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Upload Form (for non-MD users) */}
      {showUpload && !isMdReadOnly && (
        <form
          onSubmit={handleSubmitUpload}
          className="bg-white border border-[#C59B43]/50 rounded-lg p-5 space-y-4 text-xs"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <div>
              <h3 className="text-sm font-semibold text-[#0B192C]">Upload Departmental Photo Attachment</h3>
              <p className="text-[11px] text-slate-500">
                Images are automatically compressed and shared with Auditor, Finance, GM, MD, and Super Administrator.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowUpload(false)}
              className="p-1 text-slate-500 hover:text-[#0B192C] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-slate-600 font-medium mb-1">Department</label>
              <select
                value={uploadDept}
                onChange={(e) => setUploadDept(e.target.value as DepartmentName)}
                className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white"
              >
                {ALL_DEPARTMENTS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-slate-600 font-medium mb-1">Title *</label>
              <input
                type="text"
                required
                value={uploadTitle}
                onChange={(e) => setUploadTitle(e.target.value)}
                placeholder="e.g. Room 302 Balcony Door Hinge Damage / Delivery Receipt"
                className="w-full h-9 px-2.5 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block text-slate-600 font-medium mb-1">Reference (Optional)</label>
              <input
                type="text"
                value={uploadSourceRef}
                onChange={(e) => setUploadSourceRef(e.target.value)}
                placeholder="e.g. HK-302 / INV-019"
                className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 items-start">
            <div className="lg:col-span-2">
              <label className="block text-slate-600 font-medium mb-1">Notes / Caption</label>
              <textarea
                rows={2}
                value={uploadCaption}
                onChange={(e) => setUploadCaption(e.target.value)}
                placeholder="Optional description of the photo evidence..."
                className="w-full p-2.5 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block text-slate-600 font-medium mb-1">Image File (JPEG/PNG/WebP/GIF) *</label>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                onChange={handleSelectFile}
                className="hidden"
              />
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="h-9 px-3 border border-slate-300 hover:bg-slate-50 rounded font-semibold text-[#0B192C] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {uploadPreview ? 'Replace Image' : 'Choose Image'}
                </button>
                {uploadPreview && (
                  <div className="flex items-center gap-2 min-w-0">
                    <img
                      src={uploadPreview.dataUrl}
                      alt="Preview"
                      className="w-10 h-10 object-cover rounded border border-slate-300 shrink-0"
                    />
                    <span className="text-[11px] text-slate-600 truncate">{uploadPreview.fileName}</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setShowUpload(false)}
              className="h-9 px-4 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={uploadBusy || !uploadPreview}
              className="h-9 px-4 bg-[#0B192C] hover:bg-[#132844] disabled:opacity-50 text-white font-semibold rounded cursor-pointer"
            >
              {uploadBusy ? 'Uploading...' : 'Save Attachment'}
            </button>
          </div>
        </form>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-[11px] text-slate-500">Total Images</p>
          <p className="text-xl font-bold font-mono tabular-nums text-[#0B192C] mt-0.5">{allCount}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-[11px] text-slate-500">Repair Photos</p>
          <p className="text-xl font-bold font-mono tabular-nums text-[#0B192C] mt-0.5">
            {summary.bySource['Repair'] || 0}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-[11px] text-slate-500">Utility Log Photos</p>
          <p className="text-xl font-bold font-mono tabular-nums text-[#0B192C] mt-0.5">
            {summary.bySource['Utility Log'] || 0}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-[11px] text-slate-500">Damaged Stock</p>
          <p className="text-xl font-bold font-mono tabular-nums text-amber-700 mt-0.5">
            {summary.bySource['Damaged Stock'] || 0}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <p className="text-[11px] text-slate-500">Depts Covered</p>
          <p className="text-xl font-bold font-mono tabular-nums text-emerald-700 mt-0.5">
            {departmentsCovered}
          </p>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 text-xs items-end">
        <div className="lg:col-span-2">
          <label className="block text-[11px] text-slate-500 mb-1">Search</label>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Ref, asset, item, uploader..."
              className="w-full h-9 pl-8 pr-2.5 border border-slate-300 rounded"
            />
          </div>
        </div>

        <div>
          <label className="block text-[11px] text-slate-500 mb-1">Department</label>
          <select
            value={departmentFilter}
            onChange={(e) => setDepartmentFilter(e.target.value)}
            className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
          >
            <option value="All">All Departments</option>
            {ALL_DEPARTMENTS.map((d) => (
              <option key={d} value={d}>
                {d} ({summary.byDepartment[d] || 0})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[11px] text-slate-500 mb-1">Source Record</label>
          <select
            value={sourceTypeFilter}
            onChange={(e) => setSourceTypeFilter(e.target.value)}
            className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
          >
            {SOURCE_TYPES.map((st) => (
              <option key={st} value={st}>
                {st === 'All' ? 'All Sources' : `${st} (${summary.bySource[st] || 0})`}
              </option>
            ))}
          </select>
        </div>

        {activeBranches.length > 1 ? (
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">Branch</label>
            <select
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
            >
              <option value="ALL">All Active Branches</option>
              {activeBranches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code} · {b.name}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">From Date</label>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-full h-9 px-2 border border-slate-300 rounded"
            />
          </div>
        )}

        <div className="flex items-end gap-2">
          {activeBranches.length > 1 && (
            <div className="flex-1 min-w-0">
              <label className="block text-[11px] text-slate-500 mb-1">From Date</label>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-full h-9 px-2 border border-slate-300 rounded"
              />
            </div>
          )}
          <div className="flex-1 min-w-0">
            <label className="block text-[11px] text-slate-500 mb-1">To Date</label>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-full h-9 px-2 border border-slate-300 rounded"
            />
          </div>
          <button
            type="button"
            onClick={handleResetFilters}
            title="Reset filters"
            className="h-9 px-2.5 border border-slate-300 hover:bg-slate-50 rounded text-slate-600 cursor-pointer shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Gallery Grid */}
      {error ? (
        <div className="bg-rose-50 border border-rose-200 rounded-lg p-5 text-xs text-rose-800">
          {error}
        </div>
      ) : loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-64 bg-white border border-slate-200 rounded-lg animate-pulse" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-lg p-12 text-center space-y-2">
          <ImageIcon className="w-8 h-8 text-slate-300 mx-auto" />
          <p className="text-sm font-semibold text-[#0B192C]">No matching image attachments found</p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Photos attached to Maintenance Repairs, Utility Logs, Damaged Stock write-offs, or Departmental Records will automatically appear here for Auditor, Finance, GM, MD, and Super Admin review.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {items.map((item, idx) => (
            <div
              key={item.id}
              className="bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col hover:border-[#C59B43] transition-colors"
            >
              <button
                type="button"
                onClick={() => setLightboxIndex(idx)}
                className="relative h-44 bg-slate-100 overflow-hidden group cursor-pointer text-left"
              >
                <img
                  src={item.dataUrl}
                  alt={item.caption || item.title}
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                />
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#0B192C]/80 to-transparent px-3 py-2 flex items-center justify-between text-[10px] text-white">
                  <span className="font-mono font-semibold text-[#D6B265]">{item.sourceRef}</span>
                  <span className="font-medium">{item.sourceType}</span>
                </div>
              </button>

              <div className="p-3.5 flex-1 flex flex-col justify-between gap-2 text-xs">
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-[#A8802B]">
                      {item.department}
                    </span>
                    {item.status && (
                      <span
                        className={`text-[10px] font-semibold ${
                          item.status.includes('Verified') || item.status === 'Approved'
                            ? 'text-emerald-700'
                            : item.status === 'Rejected'
                              ? 'text-rose-700'
                              : 'text-slate-500'
                        }`}
                      >
                        {item.status}
                      </span>
                    )}
                  </div>
                  <p className="font-semibold text-[#0B192C] line-clamp-1">{item.title}</p>
                  {item.caption && (
                    <p className="text-[11px] text-slate-600 line-clamp-2">{item.caption}</p>
                  )}
                </div>

                <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2 text-[11px] text-slate-500">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-slate-700">{item.uploadedByName}</p>
                    <p className="font-mono text-[10px]">{formatLagosDateTime(item.uploadedAt)}</p>
                  </div>
                  {!isMdReadOnly &&
                    item.sourceType === 'Department Record' &&
                    (user.role === 'Super Administrator' || item.uploadedByName === user.name) && (
                      <button
                        type="button"
                        onClick={() => void handleDelete(item)}
                        title="Delete attachment"
                        className="p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {lightboxIndex !== null && lightboxItems.length > 0 && (
        <ImageLightbox
          images={lightboxItems}
          initialIndex={lightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      )}
    </div>
  );
};
