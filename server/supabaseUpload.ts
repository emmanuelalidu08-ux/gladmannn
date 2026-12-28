import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseConfig, requireSupabaseClient } from './supabaseClient.ts';

export type AllowedImageMimeType = 'image/jpeg' | 'image/png' | 'image/webp';
export type AllowedTextMimeType = 'text/plain' | 'text/csv' | 'text/markdown' | 'application/json';
export type AllowedUploadMimeType = AllowedImageMimeType | AllowedTextMimeType;

const IMAGE_MIME_TYPES: ReadonlySet<string> = new Set<AllowedImageMimeType>([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

const TEXT_MIME_TYPES: ReadonlySet<string> = new Set<AllowedTextMimeType>([
  'text/plain',
  'text/csv',
  'text/markdown',
  'application/json',
]);

const ALLOWED_MIME_TYPES: ReadonlySet<string> = new Set<AllowedUploadMimeType>([
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/plain',
  'text/csv',
  'text/markdown',
  'application/json',
]);

const EXTENSION_TO_TEXT_MIME: Record<string, AllowedTextMimeType> = {
  '.txt': 'text/plain',
  '.log': 'text/plain',
  '.csv': 'text/csv',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.json': 'application/json',
};

const ALLOWED_EXTENSIONS: ReadonlySet<string> = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.txt',
  '.log',
  '.csv',
  '.md',
  '.markdown',
  '.json',
]);

const MIME_TO_EXTENSION: Record<AllowedUploadMimeType, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'text/markdown': '.md',
  'application/json': '.json',
};

const DEFAULT_MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
const ABSOLUTE_MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
const DEFAULT_SIGNED_URL_SECONDS = 3600;
const MIN_SIGNED_URL_SECONDS = 60;
const MAX_SIGNED_URL_SECONDS = 86_400;

export interface SupabaseFileUploadInput {
  fileName: string;
  /** Either a full data URL (data:<mime>;base64,...) or raw base64 string. */
  dataUrl?: string;
  base64?: string;
  mimeType?: string;
  branchId: string;
  caption?: string;
  department?: string;
  uploadedByStaffId?: string;
  uploadedByName?: string;
  useSignedUrl?: boolean;
  signedUrlExpiresInSeconds?: number;
}

export interface SupabaseFileUploadOptions {
  /** Override bucket name (defaults to SUPABASE_STORAGE_BUCKET config). */
  bucket?: string;
  /** Override database table name (defaults to SUPABASE_PHOTOS_TABLE config). */
  tableName?: string;
  /** Max decoded binary size in bytes (defaults to 5 MB, capped at 10 MB). */
  maxSizeBytes?: number;
  /** Optional policy list from System Settings restricting permitted MIME types. */
  allowedMimeTypes?: AllowedUploadMimeType[];
  /** Optional injected client for unit tests; otherwise routes through server/supabaseClient.ts. */
  client?: SupabaseClient;
}

export interface SupabaseUploadedRecord {
  id: string;
  file_url: string;
  storage_path: string;
  branch_id: string;
  caption: string;
  file_name: string;
  mime_type: string;
  file_size_bytes: number;
  department?: string;
  uploaded_by_staff_id?: string;
  uploaded_by_name?: string;
  created_at?: string;
}

function sanitizeCaption(value: string | undefined, maxLength = 300): string {
  return String(value || '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

export function sanitizeBranchSegment(branchId: string): string {
  const cleaned = String(branchId || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);

  if (!cleaned) {
    throw new Error('A valid branchId is required before uploading.');
  }
  return cleaned;
}

export function sanitizeUploadFileName(
  rawName: string,
  mimeType: AllowedUploadMimeType
): string {
  const canonicalExt = MIME_TO_EXTENSION[mimeType];
  const fallbackBase = TEXT_MIME_TYPES.has(mimeType) ? 'document' : 'photo';
  const leaf =
    String(rawName || fallbackBase)
      .replace(/[\u0000-\u001F\u007F]/g, '')
      .split(/[/\\]/)
      .pop() || fallbackBase;

  const withoutExt = leaf.replace(/\.[^.]*$/, '');
  const safeBase = withoutExt
    .normalize('NFKD')
    .replace(/[\u0300-\u036F]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

  return `${safeBase || fallbackBase}${canonicalExt}`;
}

function detectImageMagicMimeType(buffer: Buffer): AllowedImageMimeType | null {
  if (buffer.length < 3) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: "RIFF" (0..3) + size (4..7) + "WEBP" (8..11)
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return 'image/webp';
  }

  return null;
}

function isSafeUtf8TextBuffer(buffer: Buffer): boolean {
  // Reject null bytes and known binary/executable magic headers disguised as text
  if (buffer.includes(0x00)) return false;
  if (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) return false; // MZ (EXE)
  if (buffer.length >= 4 && buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) {
    return false; // ELF
  }
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) {
    return false; // ZIP
  }
  if (detectImageMagicMimeType(buffer)) return false;

  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    decoder.decode(buffer);
    return true;
  } catch {
    return false;
  }
}

function normalizeDeclaredMime(rawMime: string, ext: string): string {
  const lower = rawMime.trim().toLowerCase();
  if (lower === 'image/jpg') return 'image/jpeg';
  if (lower === 'text/x-markdown') return 'text/markdown';
  if (lower === 'application/csv' || lower === 'text/comma-separated-values') return 'text/csv';
  if (!lower || lower === 'application/octet-stream') {
    if (ext && EXTENSION_TO_TEXT_MIME[ext]) return EXTENSION_TO_TEXT_MIME[ext];
  }
  // If browser labels .md or .csv as text/plain, honor the safer extension type
  if (lower === 'text/plain' && (ext === '.md' || ext === '.markdown' || ext === '.csv' || ext === '.json')) {
    return EXTENSION_TO_TEXT_MIME[ext];
  }
  return lower;
}

export function validateAndDecodeUploadFile(
  input: Pick<SupabaseFileUploadInput, 'fileName' | 'dataUrl' | 'base64' | 'mimeType'>,
  maxSizeBytes = DEFAULT_MAX_UPLOAD_BYTES,
  policyAllowedMimes?: AllowedUploadMimeType[]
): { buffer: Buffer; mimeType: AllowedUploadMimeType; safeFileName: string; fileKind: 'image' | 'text' } {
  const effectiveMaxBytes = Math.min(
    ABSOLUTE_MAX_UPLOAD_BYTES,
    Math.max(1024, Math.floor(maxSizeBytes))
  );

  const lowerName = String(input.fileName || '').toLowerCase();
  const dotIdx = lowerName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : '';
  if (ext && !ALLOWED_EXTENSIONS.has(ext)) {
    throw new Error(
      `Unsupported file extension "${ext}". Use images (.jpg, .png, .webp) or text files (.txt, .csv, .md, .json).`
    );
  }

  const rawDataUrl = typeof input.dataUrl === 'string' ? input.dataUrl.trim() : '';
  const rawBase64 = typeof input.base64 === 'string' ? input.base64.trim() : '';

  let declaredMime = String(input.mimeType || '').trim().toLowerCase();
  let encodedPayload = rawBase64;

  if (rawDataUrl) {
    const match = /^data:([^;,]+)(?:;[^;,]+)*;base64,([A-Za-z0-9+/=\s]+)$/i.exec(rawDataUrl);
    if (!match) {
      throw new Error('Invalid file dataUrl format. Expected a base64-encoded data URL.');
    }
    declaredMime = match[1].toLowerCase();
    encodedPayload = match[2];
  }

  declaredMime = normalizeDeclaredMime(declaredMime, ext);

  if (!ALLOWED_MIME_TYPES.has(declaredMime)) {
    throw new Error(
      'Only JPEG, PNG, WebP images and TXT, CSV, Markdown, or JSON text files are permitted.'
    );
  }

  const allowedSet =
    Array.isArray(policyAllowedMimes) && policyAllowedMimes.length > 0
      ? new Set(policyAllowedMimes.filter((m) => ALLOWED_MIME_TYPES.has(m)))
      : ALLOWED_MIME_TYPES;

  const stripped = encodedPayload.replace(/\s+/g, '');
  if (!stripped || !/^[A-Za-z0-9+/]+={0,2}$/.test(stripped)) {
    throw new Error('Uploaded file payload is empty or contains invalid base64 characters.');
  }

  const estimatedBytes = Math.floor((stripped.length * 3) / 4);
  if (estimatedBytes > effectiveMaxBytes * 1.05) {
    throw new Error(
      `File exceeds the ${(effectiveMaxBytes / (1024 * 1024)).toFixed(0)} MB upload limit.`
    );
  }

  const buffer = Buffer.from(stripped, 'base64');
  if (buffer.length === 0) {
    throw new Error('Decoded file is empty.');
  }
  if (buffer.length > effectiveMaxBytes) {
    throw new Error(
      `File exceeds the ${(effectiveMaxBytes / (1024 * 1024)).toFixed(0)} MB upload limit.`
    );
  }

  if (IMAGE_MIME_TYPES.has(declaredMime)) {
    const detectedMime = detectImageMagicMimeType(buffer);
    if (!detectedMime) {
      throw new Error('File content does not match a valid JPEG, PNG, or WebP image signature.');
    }
    if (!allowedSet.has(detectedMime)) {
      throw new Error(`Image format "${detectedMime}" is currently disabled in Storage Settings.`);
    }
    return {
      buffer,
      mimeType: detectedMime,
      safeFileName: sanitizeUploadFileName(input.fileName, detectedMime),
      fileKind: 'image',
    };
  }

  // Safe text upload verification
  const textMime = declaredMime as AllowedTextMimeType;
  if (!allowedSet.has(textMime)) {
    throw new Error(`Text file format "${textMime}" is currently disabled in Storage Settings.`);
  }
  if (!isSafeUtf8TextBuffer(buffer)) {
    throw new Error('File content must be valid plain UTF-8 text with no binary data.');
  }
  if (textMime === 'application/json') {
    try {
      JSON.parse(buffer.toString('utf8'));
    } catch {
      throw new Error('Uploaded JSON file contains invalid JSON syntax.');
    }
  }

  return {
    buffer,
    mimeType: textMime,
    safeFileName: sanitizeUploadFileName(input.fileName, textMime),
    fileKind: 'text',
  };
}

/** Backwards-compatible alias for callers importing validateAndDecodeUploadImage. */
export const validateAndDecodeUploadImage = validateAndDecodeUploadFile;

function validateStoragePathForDelete(storagePath: string): string {
  const cleaned = String(storagePath || '').trim().replace(/^\/+/, '');
  if (
    !cleaned ||
    cleaned.includes('..') ||
    cleaned.includes('\\') ||
    /[\u0000-\u001F\u007F]/.test(cleaned)
  ) {
    throw new Error('Invalid storage path.');
  }
  return cleaned;
}

/**
 * Validates an image or text file upload request and routes Storage upload, URL generation,
 * database metadata insertion, and error rollback through the initialized
 * Supabase client from server/supabaseClient.ts.
 */
export async function handleSupabaseFileUpload(
  input: SupabaseFileUploadInput,
  options?: SupabaseFileUploadOptions
): Promise<SupabaseUploadedRecord> {
  const supabase = options?.client ?? requireSupabaseClient();
  const config = getSupabaseConfig();
  const bucket = options?.bucket || config.bucket;
  const tableName = options?.tableName || config.tableName;

  const { buffer, mimeType, safeFileName, fileKind } = validateAndDecodeUploadFile(
    input,
    options?.maxSizeBytes ?? DEFAULT_MAX_UPLOAD_BYTES,
    options?.allowedMimeTypes
  );

  const safeBranch = sanitizeBranchSegment(input.branchId);
  const safeCaption = sanitizeCaption(input.caption, 300);
  const safeDepartment = input.department ? sanitizeCaption(input.department, 80) : '';
  const safeStaffName = input.uploadedByName
    ? sanitizeCaption(input.uploadedByName, 120)
    : '';

  const now = new Date();
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const folder = fileKind === 'image' ? 'images' : 'text';
  const storagePath = `${safeBranch}/${folder}/${year}/${month}/${crypto.randomUUID()}-${safeFileName}`;

  const { error: uploadError } = await supabase.storage
    .from(bucket)
    .upload(storagePath, buffer, {
      contentType: mimeType,
      cacheControl: '3600',
      upsert: false,
    });

  if (uploadError) {
    console.error('Supabase Storage upload error:', uploadError.message);
    throw new Error('Failed to upload file to Supabase Storage.');
  }

  let fileUrl = '';
  if (input.useSignedUrl) {
    const rawExpiry = Number(input.signedUrlExpiresInSeconds ?? DEFAULT_SIGNED_URL_SECONDS);
    const expiresIn = Number.isFinite(rawExpiry)
      ? Math.min(MAX_SIGNED_URL_SECONDS, Math.max(MIN_SIGNED_URL_SECONDS, Math.floor(rawExpiry)))
      : DEFAULT_SIGNED_URL_SECONDS;

    const { data: signedData, error: signedError } = await supabase.storage
      .from(bucket)
      .createSignedUrl(storagePath, expiresIn);

    if (signedError || !signedData?.signedUrl) {
      await supabase.storage.from(bucket).remove([storagePath]).catch(() => undefined);
      console.error('Supabase signed URL error:', signedError?.message);
      throw new Error('File uploaded, but generating a signed access URL failed.');
    }
    fileUrl = signedData.signedUrl;
  } else {
    const { data: publicData } = supabase.storage.from(bucket).getPublicUrl(storagePath);
    fileUrl = publicData?.publicUrl || '';
  }

  if (!fileUrl || !/^https?:\/\//i.test(fileUrl)) {
    await supabase.storage.from(bucket).remove([storagePath]).catch(() => undefined);
    throw new Error('Supabase Storage returned an invalid file URL.');
  }

  const recordPayload: Record<string, unknown> = {
    file_url: fileUrl,
    storage_path: storagePath,
    branch_id: safeBranch,
    caption: safeCaption,
    file_name: safeFileName,
    mime_type: mimeType,
    file_size_bytes: buffer.length,
    ...(safeDepartment ? { department: safeDepartment } : {}),
    ...(input.uploadedByStaffId ? { uploaded_by_staff_id: input.uploadedByStaffId } : {}),
    ...(safeStaffName ? { uploaded_by_name: safeStaffName } : {}),
  };

  const { data: inserted, error: insertError } = await supabase
    .from(tableName)
    .insert(recordPayload)
    .select()
    .single();

  if (insertError) {
    await supabase.storage.from(bucket).remove([storagePath]).catch(() => undefined);
    console.error('Supabase DB insert error:', insertError.message);
    throw new Error('File upload was rolled back because saving the database record failed.');
  }

  return inserted as SupabaseUploadedRecord;
}

/**
 * Removes an uploaded file from Supabase Storage through the initialized client.
 */
export async function handleSupabaseFileDelete(
  storagePath: string,
  options?: Pick<SupabaseFileUploadOptions, 'bucket' | 'client'>
): Promise<void> {
  const supabase = options?.client ?? requireSupabaseClient();
  const bucket = options?.bucket || getSupabaseConfig().bucket;
  const safePath = validateStoragePathForDelete(storagePath);

  const { error } = await supabase.storage.from(bucket).remove([safePath]);
  if (error) {
    console.error('Supabase Storage delete error:', error.message);
    throw new Error('Failed to remove file from Supabase Storage.');
  }
}
