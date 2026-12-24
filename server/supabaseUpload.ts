import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseConfig, requireSupabaseClient } from './supabaseClient.ts';

export type AllowedUploadMimeType = 'image/jpeg' | 'image/png' | 'image/webp';

const ALLOWED_MIME_TYPES: ReadonlySet<string> = new Set<AllowedUploadMimeType>([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

const ALLOWED_EXTENSIONS: ReadonlySet<string> = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
]);

const MIME_TO_EXTENSION: Record<AllowedUploadMimeType, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

const DEFAULT_MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
const ABSOLUTE_MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
const DEFAULT_SIGNED_URL_SECONDS = 3600;
const MIN_SIGNED_URL_SECONDS = 60;
const MAX_SIGNED_URL_SECONDS = 86_400;

export interface SupabaseFileUploadInput {
  fileName: string;
  /** Either a full data URL (data:image/...;base64,...) or raw base64 string. */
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
  const leaf =
    String(rawName || 'photo')
      .replace(/[\u0000-\u001F\u007F]/g, '')
      .split(/[/\\]/)
      .pop() || 'photo';

  const withoutExt = leaf.replace(/\.[^.]*$/, '');
  const safeBase = withoutExt
    .normalize('NFKD')
    .replace(/[\u0300-\u036F]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

  return `${safeBase || 'photo'}${canonicalExt}`;
}

function detectMagicMimeType(buffer: Buffer): AllowedUploadMimeType | null {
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

export function validateAndDecodeUploadImage(
  input: Pick<SupabaseFileUploadInput, 'fileName' | 'dataUrl' | 'base64' | 'mimeType'>,
  maxSizeBytes = DEFAULT_MAX_UPLOAD_BYTES
): { buffer: Buffer; mimeType: AllowedUploadMimeType; safeFileName: string } {
  const effectiveMaxBytes = Math.min(
    ABSOLUTE_MAX_UPLOAD_BYTES,
    Math.max(1024, Math.floor(maxSizeBytes))
  );

  const rawDataUrl = typeof input.dataUrl === 'string' ? input.dataUrl.trim() : '';
  const rawBase64 = typeof input.base64 === 'string' ? input.base64.trim() : '';

  let declaredMime = String(input.mimeType || '').trim().toLowerCase();
  let encodedPayload = rawBase64;

  if (rawDataUrl) {
    const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(rawDataUrl);
    if (!match) {
      throw new Error('Invalid image dataUrl format. Expected a base64-encoded image data URL.');
    }
    declaredMime = match[1].toLowerCase();
    encodedPayload = match[2];
  }

  if (declaredMime === 'image/jpg') {
    declaredMime = 'image/jpeg';
  }

  if (!ALLOWED_MIME_TYPES.has(declaredMime)) {
    throw new Error('Only JPEG, PNG, and WebP image uploads are permitted.');
  }

  const lowerName = String(input.fileName || '').toLowerCase();
  const dotIdx = lowerName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : '';
  if (ext && !ALLOWED_EXTENSIONS.has(ext)) {
    throw new Error(`Unsupported file extension "${ext}". Use .jpg, .jpeg, .png, or .webp.`);
  }

  const stripped = encodedPayload.replace(/\s+/g, '');
  if (!stripped || !/^[A-Za-z0-9+/]+={0,2}$/.test(stripped)) {
    throw new Error('Uploaded image payload is empty or contains invalid base64 characters.');
  }

  const estimatedBytes = Math.floor((stripped.length * 3) / 4);
  if (estimatedBytes > effectiveMaxBytes * 1.05) {
    throw new Error(
      `File exceeds the ${(effectiveMaxBytes / (1024 * 1024)).toFixed(0)} MB upload limit.`
    );
  }

  const buffer = Buffer.from(stripped, 'base64');
  if (buffer.length === 0) {
    throw new Error('Decoded image file is empty.');
  }
  if (buffer.length > effectiveMaxBytes) {
    throw new Error(
      `File exceeds the ${(effectiveMaxBytes / (1024 * 1024)).toFixed(0)} MB upload limit.`
    );
  }

  const detectedMime = detectMagicMimeType(buffer);
  if (!detectedMime) {
    throw new Error(
      'File content does not match a valid JPEG, PNG, or WebP image signature.'
    );
  }

  return {
    buffer,
    mimeType: detectedMime,
    safeFileName: sanitizeUploadFileName(input.fileName, detectedMime),
  };
}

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
 * Validates an image upload request and routes Storage upload, URL generation,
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

  const { buffer, mimeType, safeFileName } = validateAndDecodeUploadImage(
    input,
    options?.maxSizeBytes ?? DEFAULT_MAX_UPLOAD_BYTES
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
  const storagePath = `${safeBranch}/${year}/${month}/${crypto.randomUUID()}-${safeFileName}`;

  const { error: uploadError } = await supabase.storage
    .from(bucket)
    .upload(storagePath, buffer, {
      contentType: mimeType,
      cacheControl: '3600',
      upsert: false,
    });

  if (uploadError) {
    console.error('Supabase Storage upload error:', uploadError.message);
    throw new Error('Failed to upload image to Supabase Storage.');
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
      throw new Error('Image uploaded, but generating a signed access URL failed.');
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
    throw new Error('Image upload was rolled back because saving the database record failed.');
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
