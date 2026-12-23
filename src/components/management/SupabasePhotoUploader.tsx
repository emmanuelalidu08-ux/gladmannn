import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  RotateCcw,
  Upload,
  X,
} from 'lucide-react';
import {
  getSupabaseClient,
  SUPABASE_PHOTOS_TABLE,
  SUPABASE_STORAGE_BUCKET,
} from '../../lib/supabaseClient';
import {
  formatFileSize,
  sanitizeStorageFileName,
  uploadPhotoToSupabase,
  validateAndCompressPhoto,
  type CompressedPhotoResult,
  type CompressionOutputFormat,
  type UploadedPhotoRecord,
} from '../../lib/supabasePhotoUpload';

export interface SupabaseBranchOption {
  id: string;
  code?: string;
  name: string;
}

export interface SupabasePhotoUploaderProps {
  /** Required default branch ID stored with the uploaded photo record. */
  branchId: string;
  /** Optional list of branches to render a branch selector dropdown. */
  branches?: SupabaseBranchOption[];
  /** Supabase Storage bucket name (defaults to VITE_SUPABASE_STORAGE_BUCKET or "department-photos"). */
  bucket?: string;
  /** Supabase database table name (defaults to VITE_SUPABASE_PHOTOS_TABLE or "department_photos"). */
  tableName?: string;
  /** Max allowed raw file size before compression, in MB. Defaults to 10. */
  maxFileSizeMb?: number;
  /** Target max compressed file size, in KB. Defaults to 500. */
  maxCompressedKb?: number;
  /** Max width/height in pixels after resizing. Defaults to 1280. */
  maxDimensionPx?: number;
  /** Set true for private buckets to generate a signed URL instead of a public URL. */
  useSignedUrl?: boolean;
  /** Expiry for signed URLs in seconds. Defaults to 3600 (1 hour). */
  signedUrlExpiresInSeconds?: number;
  /** Optional metadata saved alongside file_url, branch_id, and caption. */
  department?: string;
  uploadedByStaffId?: string;
  uploadedByName?: string;
  extraColumns?: Record<string, unknown>;
  /** Optional injected SupabaseClient (falls back to env-configured singleton). */
  supabaseClient?: SupabaseClient;
  /** Callback invoked after Storage upload and database insert both succeed. */
  onUploaded?: (record: UploadedPhotoRecord) => void;
  /** Optional callback invoked on validation or upload error. */
  onError?: (message: string) => void;
  /** Optional heading text. */
  title?: string;
  /** Optional extra container class name. */
  className?: string;
}

const MAX_CAPTION_LENGTH = 300;

export const SupabasePhotoUploader: React.FC<SupabasePhotoUploaderProps> = ({
  branchId,
  branches,
  bucket = SUPABASE_STORAGE_BUCKET,
  tableName = SUPABASE_PHOTOS_TABLE,
  maxFileSizeMb = 10,
  maxCompressedKb = 500,
  maxDimensionPx = 1280,
  useSignedUrl = false,
  signedUrlExpiresInSeconds = 3600,
  department,
  uploadedByStaffId,
  uploadedByName,
  extraColumns,
  supabaseClient,
  onUploaded,
  onError,
  title = 'Upload Photo to Supabase Storage',
  className = '',
}) => {
  const activeClient = supabaseClient ?? getSupabaseClient();
  const isConfigured = Boolean(activeClient);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedBranchId, setSelectedBranchId] = useState<string>(branchId);
  const [caption, setCaption] = useState<string>('');
  const [outputFormat, setOutputFormat] = useState<CompressionOutputFormat>('image/webp');
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [prepared, setPrepared] = useState<CompressedPhotoResult | null>(null);
  const [compressing, setCompressing] = useState<boolean>(false);
  const [uploadStage, setUploadStage] = useState<'idle' | 'uploading' | 'saving'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastRecord, setLastRecord] = useState<UploadedPhotoRecord | null>(null);

  useEffect(() => {
    setSelectedBranchId(branchId);
  }, [branchId]);

  // Revoke object preview URLs cleanly on replace/unmount
  useEffect(() => {
    return () => {
      if (prepared?.previewUrl) {
        URL.revokeObjectURL(prepared.previewUrl);
      }
    };
  }, [prepared]);

  const savingsPct = useMemo(() => {
    if (!prepared || prepared.originalSizeBytes <= 0) return 0;
    const saved = prepared.originalSizeBytes - prepared.compressedSizeBytes;
    return Math.max(0, Math.round((saved / prepared.originalSizeBytes) * 100));
  }, [prepared]);

  const reportError = (msg: string) => {
    setErrorMsg(msg);
    onError?.(msg);
  };

  const processFile = async (file: File, format: CompressionOutputFormat = outputFormat) => {
    setErrorMsg(null);
    setLastRecord(null);
    setCompressing(true);
    try {
      const result = await validateAndCompressPhoto(file, {
        maxFileSizeMb,
        maxCompressedKb,
        maxDimensionPx,
        outputFormat: format,
      });
      setSourceFile(file);
      setPrepared(result);
    } catch (err) {
      setSourceFile(null);
      setPrepared(null);
      reportError(err instanceof Error ? err.message : 'Unable to process the selected image.');
    } finally {
      setCompressing(false);
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    void processFile(file);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    void processFile(file);
  };

  const handleFormatChange = (nextFormat: CompressionOutputFormat) => {
    setOutputFormat(nextFormat);
    if (sourceFile) {
      void processFile(sourceFile, nextFormat);
    }
  };

  const handleClear = () => {
    setSourceFile(null);
    setPrepared(null);
    setCaption('');
    setErrorMsg(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!activeClient) {
      reportError(
        'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in your environment, or pass a supabaseClient prop.'
      );
      return;
    }

    if (!prepared) {
      reportError('Select a valid JPEG, PNG, or WebP photo before uploading.');
      return;
    }

    if (!selectedBranchId.trim()) {
      reportError('Please choose a Branch ID before uploading.');
      return;
    }

    setUploadStage('uploading');
    try {
      const record = await uploadPhotoToSupabase({
        supabase: activeClient,
        bucket,
        tableName,
        compressedPhoto: prepared,
        branchId: selectedBranchId,
        caption,
        useSignedUrl,
        signedUrlExpiresInSeconds,
        uploadedByStaffId,
        uploadedByName,
        department,
        extraColumns,
        onStageChange: (stage) => setUploadStage(stage),
      });

      setLastRecord(record);
      setSourceFile(null);
      setPrepared(null);
      setCaption('');
      onUploaded?.(record);
    } catch (err) {
      reportError(err instanceof Error ? err.message : 'Photo upload failed.');
    } finally {
      setUploadStage('idle');
    }
  };

  const isBusy = compressing || uploadStage !== 'idle';

  return (
    <form
      onSubmit={handleUpload}
      className={`bg-white border border-slate-200 rounded-lg p-5 space-y-4 text-xs ${className}`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-slate-100">
        <div>
          <h3 className="text-sm font-semibold text-[#0B192C] flex items-center gap-2">
            <ImageIcon className="w-4 h-4 text-[#A8802B]" />
            {title}
          </h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Accepts JPEG, PNG, and WebP up to {maxFileSizeMb} MB. Images are validated, compressed client-side, renamed safely, uploaded to storage, and logged with branch ID &amp; caption.
          </p>
        </div>
        {prepared && (
          <button
            type="button"
            disabled={isBusy}
            onClick={handleClear}
            className="h-8 px-2.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-semibold rounded inline-flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            <RotateCcw className="w-3 h-3" />
            Clear
          </button>
        )}
      </div>

      {/* Config Notice when env vars are missing */}
      {!isConfigured && (
        <div className="px-3.5 py-2.5 bg-amber-50 border border-amber-200 rounded text-[11px] text-amber-900 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <span>
            Configure <span className="font-mono font-semibold">VITE_SUPABASE_URL</span> and{' '}
            <span className="font-mono font-semibold">VITE_SUPABASE_ANON_KEY</span> (or pass a{' '}
            <span className="font-mono">supabaseClient</span> prop) to enable live uploads. You can still test client-side validation, compression, and filename sanitization below.
          </span>
        </div>
      )}

      {/* Dropzone / Preview */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        onChange={handleFileInputChange}
        className="hidden"
      />

      {!prepared ? (
        <div
          role="button"
          tabIndex={0}
          onClick={() => fileInputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`border-2 border-dashed rounded-lg p-8 text-center transition-colors cursor-pointer ${
            isDragging
              ? 'border-[#C59B43] bg-[#C59B43]/5'
              : 'border-slate-300 bg-[#F8F9FA] hover:border-[#C59B43]'
          }`}
        >
          {compressing ? (
            <div className="flex flex-col items-center gap-2 text-[#0B192C]">
              <Loader2 className="w-7 h-7 animate-spin text-[#A8802B]" />
              <p className="font-semibold">Validating &amp; compressing image...</p>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2">
              <div className="w-10 h-10 rounded bg-white border border-slate-200 flex items-center justify-center">
                <Upload className="w-5 h-5 text-[#A8802B]" />
              </div>
              <p className="font-semibold text-[#0B192C]">
                Drop a photo here, or <span className="text-[#A8802B] underline">browse files</span>
              </p>
              <p className="text-[11px] text-slate-500">
                JPEG, PNG, or WebP · Max {maxFileSizeMb} MB raw · Resized to {maxDimensionPx}px max
              </p>
            </div>
          )}
        </div>
      ) : (
        <div className="border border-slate-200 rounded-lg p-3.5 bg-[#F8F9FA] flex flex-col sm:flex-row gap-4">
          <div className="relative w-full sm:w-36 h-36 bg-white border border-slate-200 rounded overflow-hidden shrink-0">
            <img
              src={prepared.previewUrl}
              alt={caption || prepared.fileName}
              className="w-full h-full object-cover"
            />
            <button
              type="button"
              disabled={isBusy}
              onClick={handleClear}
              aria-label="Remove selected photo"
              className="absolute top-1.5 right-1.5 w-6 h-6 rounded bg-[#0B192C]/80 hover:bg-rose-600 text-white flex items-center justify-center cursor-pointer disabled:opacity-50"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-mono font-semibold text-[#0B192C] truncate" title={prepared.fileName}>
                {sanitizeStorageFileName(prepared.fileName, prepared.mimeType)}
              </p>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => fileInputRef.current?.click()}
                className="text-[11px] font-semibold text-[#A8802B] hover:underline cursor-pointer whitespace-nowrap disabled:opacity-50"
              >
                Replace photo
              </button>
            </div>

            <p className="text-[11px] text-slate-500 truncate">
              Original: <span className="font-mono">{prepared.originalFileName}</span>
            </p>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
              <div className="bg-white border border-slate-200 rounded px-2.5 py-1.5">
                <span className="block text-[10px] text-slate-500">Original Size</span>
                <span className="font-mono tabular-nums font-semibold text-slate-700">
                  {formatFileSize(prepared.originalSizeBytes)}
                </span>
              </div>
              <div className="bg-white border border-slate-200 rounded px-2.5 py-1.5">
                <span className="block text-[10px] text-slate-500">Compressed</span>
                <span className="font-mono tabular-nums font-semibold text-emerald-700">
                  {formatFileSize(prepared.compressedSizeBytes)}
                  {savingsPct > 0 ? ` (-${savingsPct}%)` : ''}
                </span>
              </div>
              <div className="bg-white border border-slate-200 rounded px-2.5 py-1.5">
                <span className="block text-[10px] text-slate-500">Dimensions</span>
                <span className="font-mono tabular-nums font-semibold text-[#0B192C]">
                  {prepared.width} × {prepared.height}
                </span>
              </div>
              <div className="bg-white border border-slate-200 rounded px-2.5 py-1.5">
                <span className="block text-[10px] text-slate-500">Format</span>
                <span className="font-mono font-semibold text-[#0B192C] uppercase">
                  {prepared.mimeType.replace('image/', '')}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Metadata Fields */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-slate-600 font-medium mb-1">Branch ID *</label>
          {branches && branches.length > 0 ? (
            <select
              value={selectedBranchId}
              disabled={isBusy}
              onChange={(e) => setSelectedBranchId(e.target.value)}
              className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white text-[#0B192C]"
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code ? `${b.code} · ` : ''}
                  {b.name} ({b.id})
                </option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              value={selectedBranchId}
              readOnly
              className="w-full h-9 px-2.5 border border-slate-200 rounded bg-slate-50 font-mono text-slate-700"
            />
          )}
        </div>

        <div>
          <label className="block text-slate-600 font-medium mb-1">Compression Output</label>
          <select
            value={outputFormat}
            disabled={isBusy}
            onChange={(e) => handleFormatChange(e.target.value as CompressionOutputFormat)}
            className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white text-[#0B192C]"
          >
            <option value="image/webp">WebP (Smallest size, recommended)</option>
            <option value="image/jpeg">JPEG (Broadest compatibility)</option>
            <option value="original">Keep original format</option>
          </select>
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between mb-1">
          <label htmlFor="supabase-photo-caption" className="text-slate-600 font-medium">
            Caption
          </label>
          <span className="text-[10px] font-mono tabular-nums text-slate-400">
            {caption.length} / {MAX_CAPTION_LENGTH}
          </span>
        </div>
        <textarea
          id="supabase-photo-caption"
          rows={2}
          maxLength={MAX_CAPTION_LENGTH}
          disabled={isBusy}
          value={caption}
          onChange={(e) => setCaption(e.target.value)}
          placeholder="Describe the photo (e.g. Room 204 AC leak before repair)..."
          className="w-full p-2.5 border border-slate-300 rounded bg-white text-[#0B192C]"
        />
      </div>

      {/* Error Message */}
      {errorMsg && (
        <div
          role="alert"
          className="px-3.5 py-2.5 bg-rose-50 border border-rose-200 rounded text-rose-800 flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Upload Success Summary */}
      {lastRecord && (
        <div className="px-3.5 py-3 bg-emerald-50 border border-emerald-200 rounded text-emerald-900 space-y-1.5">
          <div className="flex items-center gap-2 font-semibold">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>Photo uploaded and database record created.</span>
          </div>
          <div className="text-[11px] font-mono text-emerald-800 space-y-0.5 break-all">
            <p>Record ID: {lastRecord.id}</p>
            <p>Branch ID: {lastRecord.branch_id}</p>
            <p>Path: {lastRecord.storage_path}</p>
            {lastRecord.caption && <p className="font-sans">Caption: {lastRecord.caption}</p>}
          </div>
          <a
            href={lastRecord.file_url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-800 underline hover:text-emerald-950"
          >
            Open stored file URL
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      )}

      {/* Submit Row */}
      <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
        <button
          type="submit"
          disabled={!prepared || isBusy || !isConfigured}
          className="h-9 px-4 bg-[#0B192C] hover:bg-[#132844] disabled:opacity-50 text-white font-semibold rounded inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
        >
          {uploadStage !== 'idle' ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D6B265]" />
              {uploadStage === 'uploading' ? 'Uploading to Storage...' : 'Saving Record...'}
            </>
          ) : (
            <>
              <Upload className="w-3.5 h-3.5 text-[#D6B265]" />
              Upload Photo
            </>
          )}
        </button>
      </div>
    </form>
  );
};
