import React, { useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { formatLagosDateTime } from '../../lib/format';
import { isAllowedRasterDataUrl } from '../../lib/imageUpload';

export interface LightboxImageItem {
  id: string;
  dataUrl: string;
  fileName: string;
  title: string;
  caption?: string;
  sourceRef?: string;
  department?: string;
  uploadedByName?: string;
  uploadedByRole?: string;
  uploadedAt?: string;
  status?: string;
}

interface ImageLightboxProps {
  images: LightboxImageItem[];
  initialIndex?: number;
  onClose: () => void;
}

export const ImageLightbox: React.FC<ImageLightboxProps> = ({
  images,
  initialIndex = 0,
  onClose,
}) => {
  const safeImages = images.filter((img) => isAllowedRasterDataUrl(img.dataUrl));
  const [index, setIndex] = useState(() =>
    Math.min(Math.max(0, initialIndex), Math.max(0, safeImages.length - 1))
  );
  const [zoomed, setZoomed] = useState(false);

  const current = safeImages[index];

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowRight' && safeImages.length > 1) {
        setZoomed(false);
        setIndex((i) => (i + 1) % safeImages.length);
      } else if (e.key === 'ArrowLeft' && safeImages.length > 1) {
        setZoomed(false);
        setIndex((i) => (i - 1 + safeImages.length) % safeImages.length);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, safeImages.length]);

  if (!current) return null;

  const canPrev = safeImages.length > 1;
  const canNext = safeImages.length > 1;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0B192C]/90 flex flex-col"
      role="dialog"
      aria-modal="true"
      aria-label={`Image preview: ${current.title}`}
    >
      {/* Top Toolbar */}
      <div className="px-4 sm:px-6 py-3 border-b border-white/15 bg-[#0B192C] flex items-center justify-between gap-4 text-white">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {current.sourceRef && (
              <span className="font-mono font-semibold text-[#D6B265]">{current.sourceRef}</span>
            )}
            {current.department && (
              <span className="text-slate-300">· {current.department}</span>
            )}
            {current.status && (
              <span className="text-emerald-300 font-medium">· {current.status}</span>
            )}
          </div>
          <p className="text-sm font-semibold truncate">{current.title}</p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {safeImages.length > 1 && (
            <span className="text-xs font-mono text-slate-300 mr-1">
              {index + 1} / {safeImages.length}
            </span>
          )}
          <button
            type="button"
            onClick={() => setZoomed((z) => !z)}
            title={zoomed ? 'Reset zoom' : 'Zoom in'}
            className="h-8 px-2.5 bg-white/10 hover:bg-white/20 rounded text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            {zoomed ? <ZoomOut className="w-3.5 h-3.5" /> : <ZoomIn className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{zoomed ? 'Fit' : 'Zoom'}</span>
          </button>
          <a
            href={current.dataUrl}
            download={current.fileName || 'photo.jpg'}
            className="h-8 px-2.5 bg-[#C59B43] hover:bg-[#A8802B] text-[#0B192C] rounded text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Download</span>
          </a>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            className="h-8 w-8 bg-white/10 hover:bg-white/20 rounded inline-flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Main Image Canvas */}
      <div
        className="flex-1 relative overflow-auto flex items-center justify-center p-4 sm:p-8"
        onClick={onClose}
      >
        {canPrev && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setZoomed(false);
              setIndex((i) => (i - 1 + safeImages.length) % safeImages.length);
            }}
            aria-label="Previous image"
            className="fixed left-3 sm:left-6 top-1/2 -translate-y-1/2 w-10 h-10 bg-black/50 hover:bg-black/75 border border-white/20 text-white rounded flex items-center justify-center cursor-pointer z-10"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}

        <img
          src={current.dataUrl}
          alt={current.caption || current.title}
          onClick={(e) => {
            e.stopPropagation();
            setZoomed((z) => !z);
          }}
          className={`transition-transform duration-200 rounded shadow-2xl border border-white/15 bg-white ${
            zoomed
              ? 'max-w-none w-auto cursor-zoom-out scale-125 sm:scale-150'
              : 'max-h-[72vh] max-w-full object-contain cursor-zoom-in'
          }`}
        />

        {canNext && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setZoomed(false);
              setIndex((i) => (i + 1) % safeImages.length);
            }}
            aria-label="Next image"
            className="fixed right-3 sm:right-6 top-1/2 -translate-y-1/2 w-10 h-10 bg-black/50 hover:bg-black/75 border border-white/20 text-white rounded flex items-center justify-center cursor-pointer z-10"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* Footer Metadata Bar */}
      <div className="px-4 sm:px-6 py-3 border-t border-white/15 bg-[#0B192C] text-xs text-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 max-w-3xl">
          {current.caption ? (
            <p className="text-white font-medium">{current.caption}</p>
          ) : (
            <p className="text-slate-400">No caption provided.</p>
          )}
          <p className="text-[11px] text-slate-400 font-mono truncate mt-0.5">{current.fileName}</p>
        </div>
        <div className="text-right text-[11px] text-slate-300 shrink-0">
          <p>
            Uploaded by <span className="font-semibold text-white">{current.uploadedByName || 'Staff'}</span>
            {current.uploadedByRole ? ` (${current.uploadedByRole})` : ''}
          </p>
          {current.uploadedAt && (
            <p className="font-mono text-slate-400">{formatLagosDateTime(current.uploadedAt)}</p>
          )}
        </div>
      </div>
    </div>
  );
};
