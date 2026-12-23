export interface PreparedImageAttachment {
  fileName: string;
  mimeType: string;
  dataUrl: string;
  caption?: string;
}

const ALLOWED_INPUT_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const MAX_RAW_FILE_BYTES = 10 * 1024 * 1024; // 10 MB before compression
const MAX_DIMENSION_PX = 1280;
const MAX_OUTPUT_BASE64_CHARS = 440_000; // Must stay under server 450,000 char ceiling

export function isAllowedRasterDataUrl(dataUrl: string | undefined | null): boolean {
  if (!dataUrl || typeof dataUrl !== 'string') return false;
  return /^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(dataUrl);
}

function cleanFileName(name: string): string {
  return String(name || 'photo.jpg')
    .replace(/[/\\:*?"<>|\u0000-\u001F]/g, '_')
    .trim()
    .slice(0, 120) || 'photo.jpg';
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode selected image file.'));
    img.src = src;
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read image file.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });
}

export async function compressAndValidateImageFile(file: File): Promise<PreparedImageAttachment> {
  const mime = (file.type || '').toLowerCase();
  if (!ALLOWED_INPUT_MIME_TYPES.has(mime)) {
    throw new Error(`Unsupported file type "${file.name}". Please upload JPEG, PNG, WebP, or GIF images only.`);
  }
  if (file.size > MAX_RAW_FILE_BYTES) {
    throw new Error(`"${file.name}" exceeds the 10 MB limit. Please select a smaller image.`);
  }

  const rawDataUrl = await readFileAsDataUrl(file);
  const safeName = cleanFileName(file.name);

  // If already a small valid raster image (e.g., animated GIF or tiny PNG), keep it intact
  if (mime === 'image/gif' && rawDataUrl.length <= MAX_OUTPUT_BASE64_CHARS && isAllowedRasterDataUrl(rawDataUrl)) {
    return { fileName: safeName, mimeType: 'image/gif', dataUrl: rawDataUrl };
  }

  const img = await loadImageElement(rawDataUrl);
  let width = img.naturalWidth || img.width;
  let height = img.naturalHeight || img.height;

  if (width <= 0 || height <= 0) {
    throw new Error(`"${file.name}" has invalid image dimensions.`);
  }

  const scale = Math.min(1, MAX_DIMENSION_PX / Math.max(width, height));
  width = Math.max(1, Math.round(width * scale));
  height = Math.max(1, Math.round(height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    if (rawDataUrl.length <= MAX_OUTPUT_BASE64_CHARS && isAllowedRasterDataUrl(rawDataUrl)) {
      return { fileName: safeName, mimeType: mime === 'image/jpg' ? 'image/jpeg' : mime, dataUrl: rawDataUrl };
    }
    throw new Error('Unable to compress image in this browser.');
  }

  // Paint white backdrop for transparent images converted to JPEG
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  // Try progressive JPEG qualities until under max base64 size
  const qualities = [0.78, 0.65, 0.5, 0.36];
  for (const q of qualities) {
    const outUrl = canvas.toDataURL('image/jpeg', q);
    if (outUrl.length <= MAX_OUTPUT_BASE64_CHARS && isAllowedRasterDataUrl(outUrl)) {
      const jpgName = safeName.replace(/\.[^.]+$/, '') + '.jpg';
      return { fileName: jpgName, mimeType: 'image/jpeg', dataUrl: outUrl };
    }
  }

  // Final downscale pass if still oversized
  const smallCanvas = document.createElement('canvas');
  const smallScale = 0.65;
  smallCanvas.width = Math.max(1, Math.round(width * smallScale));
  smallCanvas.height = Math.max(1, Math.round(height * smallScale));
  const sCtx = smallCanvas.getContext('2d');
  if (sCtx) {
    sCtx.fillStyle = '#FFFFFF';
    sCtx.fillRect(0, 0, smallCanvas.width, smallCanvas.height);
    sCtx.drawImage(canvas, 0, 0, smallCanvas.width, smallCanvas.height);
    const smallUrl = smallCanvas.toDataURL('image/jpeg', 0.5);
    if (smallUrl.length <= MAX_OUTPUT_BASE64_CHARS && isAllowedRasterDataUrl(smallUrl)) {
      const jpgName = safeName.replace(/\.[^.]+$/, '') + '.jpg';
      return { fileName: jpgName, mimeType: 'image/jpeg', dataUrl: smallUrl };
    }
  }

  throw new Error(`"${file.name}" is still too large after compression. Please pick a smaller photo.`);
}

export async function prepareMultipleImages(
  files: FileList | File[],
  maxCount = 6,
  existingCount = 0
): Promise<PreparedImageAttachment[]> {
  const list = Array.from(files);
  const remaining = Math.max(0, maxCount - existingCount);
  if (remaining <= 0) {
    throw new Error(`Maximum of ${maxCount} images allowed.`);
  }
  const slice = list.slice(0, remaining);
  const results: PreparedImageAttachment[] = [];
  for (const file of slice) {
    results.push(await compressAndValidateImageFile(file));
  }
  return results;
}
