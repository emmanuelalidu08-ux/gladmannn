import type { SupabaseClient } from '@supabase/supabase-js';
import {
  getSupabaseClient,
  SUPABASE_PHOTOS_TABLE,
  SUPABASE_STORAGE_BUCKET,
} from './supabaseClient';

export type AllowedPhotoMimeType = 'image/jpeg' | 'image/png' | 'image/webp';
export type CompressionOutputFormat = 'image/webp' | 'image/jpeg' | 'original';

export const ALLOWED_PHOTO_MIME_TYPES: ReadonlySet<string> = new Set<AllowedPhotoMimeType>([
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

const MIME_TO_EXTENSION: Record<AllowedPhotoMimeType, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

export interface CompressedPhotoResult {
  blob: Blob;
  mimeType: AllowedPhotoMimeType;
  fileName: string;
  originalFileName: string;
  originalSizeBytes: number;
  compressedSizeBytes: number;
  width: number;
  height: number;
  previewUrl: string;
}

export interface UploadedPhotoRecord {
  id: string;
  file_url: string;
  storage_path: string;
  branch_id: string;
  caption: string;
  file_name: string;
  mime_type: string;
  file_size_bytes: number;
  created_at?: string;
}

export interface UploadPhotoOptions {
  /** Optional injected client; defaults to the initialized singleton from supabaseClient.ts. */
  supabase?: SupabaseClient;
  /** Optional bucket name; defaults to SUPABASE_STORAGE_BUCKET. */
  bucket?: string;
  /** Optional database table name; defaults to SUPABASE_PHOTOS_TABLE. */
  tableName?: string;
  compressedPhoto: CompressedPhotoResult;
  branchId: string;
  caption: string;
  useSignedUrl?: boolean;
  signedUrlExpiresInSeconds?: number;
  uploadedByStaffId?: string;
  uploadedByName?: string;
  department?: string;
  extraColumns?: Record<string, unknown>;
  onStageChange?: (stage: 'uploading' | 'saving') => void;
}

/**
 * Strips path traversal segments, control characters, and unsafe symbols,
 * enforcing a lowercase ASCII filename with a canonical image extension.
 */
export function sanitizeStorageFileName(
  rawName: string,
  mimeType: AllowedPhotoMimeType
): string {
  const canonicalExt = MIME_TO_EXTENSION[mimeType];
  // Extract base filename only (strip Windows & POSIX directory separators)
  const leaf = String(rawName || 'photo')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .split(/[/\\]/)
    .pop() || 'photo';

  // Drop existing extension(s) to prevent double-extension spoofing (e.g. "x.html.jpg")
  const withoutExt = leaf.replace(/\.[^.]*$/, '');
  const safeBase = withoutExt
    .normalize('NFKD')
    .replace(/[\u0300-\u036F]/g, '') // remove combining diacritics
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-') // replace non-alphanumeric runs with hyphen
    .replace(/^-+|-+$/g, '') // trim leading/trailing hyphens
    .slice(0, 60);

  return `${safeBase || 'photo'}${canonicalExt}`;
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
    throw new Error('A valid Branch ID is required before uploading.');
  }
  return cleaned;
}

export function sanitizeCaption(caption: string, maxLength = 300): string {
  return String(caption || '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

/**
 * Validates binary magic bytes so renamed non-image files (e.g. SVG/HTML/EXE
 * renamed to .jpg) are rejected before decoding or uploading.
 */
async function detectMagicMimeType(file: File): Promise<AllowedPhotoMimeType | null> {
  const slice = file.slice(0, 12);
  const buffer = await slice.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  if (bytes.length < 3) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: "RIFF" (0..3) + size (4..7) + "WEBP" (8..11)
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }

  return null;
}

export async function validatePhotoFile(
  file: File,
  maxFileSizeMb = 10
): Promise<AllowedPhotoMimeType> {
  const declaredMime = (file.type || '').toLowerCase();
  const normalizedDeclared = declaredMime === 'image/jpg' ? 'image/jpeg' : declaredMime;

  if (!ALLOWED_PHOTO_MIME_TYPES.has(normalizedDeclared)) {
    throw new Error('Only JPEG, PNG, and WebP image files are allowed.');
  }

  const lowerName = (file.name || '').toLowerCase();
  const dotIdx = lowerName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : '';
  if (ext && !ALLOWED_EXTENSIONS.has(ext)) {
    throw new Error(`Unsupported file extension "${ext}". Use .jpg, .jpeg, .png, or .webp.`);
  }

  if (file.size <= 0) {
    throw new Error('The selected file is empty.');
  }

  const maxBytes = maxFileSizeMb * 1024 * 1024;
  if (file.size > maxBytes) {
    throw new Error(`File exceeds the ${maxFileSizeMb} MB limit. Please select a smaller image.`);
  }

  const magicMime = await detectMagicMimeType(file);
  if (!magicMime) {
    throw new Error(
      'File content does not match a valid JPEG, PNG, or WebP image header.'
    );
  }

  return magicMime;
}

function loadBitmap(file: File): Promise<{ img: HTMLImageElement; objectUrl: string }> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, objectUrl });
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Could not decode the selected image file.'));
    };
    img.src = objectUrl;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: AllowedPhotoMimeType,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

export async function validateAndCompressPhoto(
  file: File,
  options?: {
    maxFileSizeMb?: number;
    maxCompressedKb?: number;
    maxDimensionPx?: number;
    outputFormat?: CompressionOutputFormat;
  }
): Promise<CompressedPhotoResult> {
  const maxFileSizeMb = options?.maxFileSizeMb ?? 10;
  const maxCompressedBytes = (options?.maxCompressedKb ?? 500) * 1024;
  const maxDimensionPx = options?.maxDimensionPx ?? 1280;
  const requestedFormat = options?.outputFormat ?? 'image/webp';

  const detectedMime = await validatePhotoFile(file, maxFileSizeMb);

  const targetMime: AllowedPhotoMimeType =
    requestedFormat === 'original' ? detectedMime : requestedFormat;

  const { img, objectUrl } = await loadBitmap(file);
  try {
    let width = img.naturalWidth || img.width;
    let height = img.naturalHeight || img.height;

    if (width <= 0 || height <= 0) {
      throw new Error('Selected image has invalid dimensions.');
    }

    const scale = Math.min(1, maxDimensionPx / Math.max(width, height));
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Image compression is not supported in this browser.');
    }

    const drawSource = (targetCanvas: HTMLCanvasElement, mime: AllowedPhotoMimeType) => {
      const c = targetCanvas.getContext('2d');
      if (!c) return;
      c.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
      if (mime === 'image/jpeg') {
        c.fillStyle = '#FFFFFF';
        c.fillRect(0, 0, targetCanvas.width, targetCanvas.height);
      }
      c.drawImage(img, 0, 0, targetCanvas.width, targetCanvas.height);
    };

    drawSource(canvas, targetMime);

    // If PNG is requested and already fits after resize, keep lossless PNG
    if (targetMime === 'image/png') {
      const pngBlob = await canvasToBlob(canvas, 'image/png', 1);
      if (pngBlob && pngBlob.size <= maxCompressedBytes) {
        const fileName = sanitizeStorageFileName(file.name, 'image/png');
        return {
          blob: pngBlob,
          mimeType: 'image/png',
          fileName,
          originalFileName: file.name,
          originalSizeBytes: file.size,
          compressedSizeBytes: pngBlob.size,
          width,
          height,
          previewUrl: URL.createObjectURL(pngBlob),
        };
      }
      // Fall back to WebP/JPEG if PNG still exceeds budget
    }

    // Try target format (fallback to JPEG if browser cannot encode WebP)
    let chosenMime: AllowedPhotoMimeType =
      targetMime === 'image/png' ? 'image/jpeg' : targetMime;

    const qualitySteps = [0.82, 0.72, 0.6, 0.48, 0.36];
    let bestBlob: Blob | null = null;

    for (const q of qualitySteps) {
      let attempt = await canvasToBlob(canvas, chosenMime, q);
      // Safari/older WebView fallback when WebP encoder returns PNG/null
      if (attempt && chosenMime === 'image/webp' && attempt.type !== 'image/webp') {
        chosenMime = 'image/jpeg';
        drawSource(canvas, chosenMime);
        attempt = await canvasToBlob(canvas, chosenMime, q);
      }
      if (!attempt) continue;
      bestBlob = attempt;
      if (attempt.size <= maxCompressedBytes) {
        const finalMime: AllowedPhotoMimeType =
          attempt.type === 'image/webp'
            ? 'image/webp'
            : attempt.type === 'image/png'
              ? 'image/png'
              : 'image/jpeg';
        return {
          blob: attempt,
          mimeType: finalMime,
          fileName: sanitizeStorageFileName(file.name, finalMime),
          originalFileName: file.name,
          originalSizeBytes: file.size,
          compressedSizeBytes: attempt.size,
          width,
          height,
          previewUrl: URL.createObjectURL(attempt),
        };
      }
    }

    // Final downscale pass if still over target budget
    const reducedCanvas = document.createElement('canvas');
    reducedCanvas.width = Math.max(1, Math.round(width * 0.65));
    reducedCanvas.height = Math.max(1, Math.round(height * 0.65));
    drawSource(reducedCanvas, chosenMime);
    const reducedBlob = await canvasToBlob(reducedCanvas, chosenMime, 0.55);

    const finalBlob = reducedBlob && (!bestBlob || reducedBlob.size < bestBlob.size)
      ? reducedBlob
      : bestBlob;

    if (!finalBlob) {
      throw new Error('Unable to compress the selected image.');
    }

    if (finalBlob.size > maxCompressedBytes * 1.5) {
      throw new Error(
        `Image is still ${(finalBlob.size / 1024).toFixed(0)} KB after compression. Please pick a smaller photo.`
      );
    }

    const finalMime: AllowedPhotoMimeType =
      finalBlob.type === 'image/webp'
        ? 'image/webp'
        : finalBlob.type === 'image/png'
          ? 'image/png'
          : 'image/jpeg';

    return {
      blob: finalBlob,
      mimeType: finalMime,
      fileName: sanitizeStorageFileName(file.name, finalMime),
      originalFileName: file.name,
      originalSizeBytes: file.size,
      compressedSizeBytes: finalBlob.size,
      width: reducedBlob === finalBlob ? reducedCanvas.width : width,
      height: reducedBlob === finalBlob ? reducedCanvas.height : height,
      previewUrl: URL.createObjectURL(finalBlob),
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function buildUniqueObjectId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Uploads a compressed photo Blob to Supabase Storage under a branch-scoped,
 * sanitized path, then inserts a database record containing the file URL,
 * branch ID, and caption. Rolls back the uploaded file if the DB insert fails.
 */
export async function uploadPhotoToSupabase(
  opts: UploadPhotoOptions
): Promise<UploadedPhotoRecord> {
  const {
    supabase: providedClient,
    bucket = SUPABASE_STORAGE_BUCKET,
    tableName = SUPABASE_PHOTOS_TABLE,
    compressedPhoto,
    branchId,
    caption,
    useSignedUrl = false,
    signedUrlExpiresInSeconds = 3600,
    uploadedByStaffId,
    uploadedByName,
    department,
    extraColumns,
    onStageChange,
  } = opts;

  const supabase = providedClient ?? getSupabaseClient();
  if (!supabase) {
    throw new Error(
      'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (or pass a supabase client) before uploading.'
    );
  }

  const safeBranch = sanitizeBranchSegment(branchId);
  const safeCaption = sanitizeCaption(caption);
  const safeFileName = sanitizeStorageFileName(
    compressedPhoto.fileName,
    compressedPhoto.mimeType
  );

  const now = new Date();
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const storagePath = `${safeBranch}/${year}/${month}/${buildUniqueObjectId()}-${safeFileName}`;

  onStageChange?.('uploading');
  const { error: uploadError } = await supabase.storage
    .from(bucket)
    .upload(storagePath, compressedPhoto.blob, {
      contentType: compressedPhoto.mimeType,
      cacheControl: '3600',
      upsert: false,
    });

  if (uploadError) {
    console.error('Supabase Storage upload error:', uploadError);
    throw new Error('Failed to upload image to storage. Check bucket policies and try again.');
  }

  let fileUrl = '';
  if (useSignedUrl) {
    const { data: signedData, error: signedError } = await supabase.storage
      .from(bucket)
      .createSignedUrl(storagePath, signedUrlExpiresInSeconds);
    if (signedError || !signedData?.signedUrl) {
      await supabase.storage.from(bucket).remove([storagePath]);
      console.error('Supabase signed URL error:', signedError);
      throw new Error('Image uploaded, but generating an access URL failed.');
    }
    fileUrl = signedData.signedUrl;
  } else {
    const { data: publicData } = supabase.storage.from(bucket).getPublicUrl(storagePath);
    fileUrl = publicData?.publicUrl || '';
  }

  if (!fileUrl || !/^https?:\/\//i.test(fileUrl)) {
    await supabase.storage.from(bucket).remove([storagePath]);
    throw new Error('Storage returned an invalid file URL.');
  }

  const recordPayload: Record<string, unknown> = {
    file_url: fileUrl,
    storage_path: storagePath,
    branch_id: safeBranch,
    caption: safeCaption,
    file_name: safeFileName,
    mime_type: compressedPhoto.mimeType,
    file_size_bytes: compressedPhoto.compressedSizeBytes,
    ...(department ? { department: sanitizeCaption(department, 80) } : {}),
    ...(uploadedByStaffId ? { uploaded_by_staff_id: uploadedByStaffId } : {}),
    ...(uploadedByName ? { uploaded_by_name: sanitizeCaption(uploadedByName, 120) } : {}),
    ...(extraColumns || {}),
  };

  onStageChange?.('saving');
  const { data: inserted, error: insertError } = await supabase
    .from(tableName)
    .insert(recordPayload)
    .select()
    .single();

  if (insertError) {
    // Clean up orphaned storage object if DB insert fails
    await supabase.storage.from(bucket).remove([storagePath]).catch(() => undefined);
    console.error('Supabase DB insert error:', insertError);
    throw new Error('Image upload was rolled back because saving the database record failed.');
  }

  return inserted as UploadedPhotoRecord;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
