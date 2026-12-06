const MAX_EDGE_PX = 2200;
const WEBP_QUALITY = 0.84;
const JPEG_QUALITY = 0.86;
const EXIF_SCAN_BYTES = 65536;

export interface OptimizeUploadResult {
  file: File;
  optimized: boolean;
  originalBytes: number;
  finalBytes: number;
}

interface DecodedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}

function isPdfFile(file: File): boolean {
  return file.type.toLowerCase() === 'application/pdf' || /\.pdf$/i.test(file.name);
}

function isJpegFile(file: File): boolean {
  const mime = file.type.toLowerCase();
  return mime === 'image/jpeg' || mime === 'image/jpg' || /\.jpe?g$/i.test(file.name);
}

function isImageFile(file: File): boolean {
  const mime = file.type.toLowerCase();
  if (mime.startsWith('image/')) return true;
  return /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i.test(file.name);
}

function hasEmbeddedExifMarker(bytes: Uint8Array): boolean {
  // Check for ASCII "Exif" or PNG "eXIf" chunk signature in header region
  const limit = bytes.length - 4;
  for (let i = 0; i <= limit; i += 1) {
    const b0 = bytes[i];
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    const b3 = bytes[i + 3];
    if (
      (b0 === 0x45 && b1 === 0x78 && b2 === 0x69 && b3 === 0x66) || // Exif
      (b0 === 0x65 && b1 === 0x58 && b2 === 0x49 && b3 === 0x66) // eXIf
    ) {
      return true;
    }
  }
  return false;
}

async function needsMetadataStrip(file: File): Promise<boolean> {
  if (isJpegFile(file)) return true;
  try {
    const head = await file.slice(0, EXIF_SCAN_BYTES).arrayBuffer();
    return hasEmbeddedExifMarker(new Uint8Array(head));
  } catch {
    return false;
  }
}

function loadViaImageElement(file: File): Promise<DecodedImage> {
  return new Promise((resolve, reject) => {
    if (typeof Image === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
      reject(new Error('Image decoding unavailable'));
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      const width = img.naturalWidth || img.width;
      const height = img.naturalHeight || img.height;
      if (width <= 0 || height <= 0) {
        URL.revokeObjectURL(objectUrl);
        reject(new Error('Invalid image dimensions'));
        return;
      }
      resolve({
        source: img,
        width,
        height,
        cleanup: () => URL.revokeObjectURL(objectUrl),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Image decode failed'));
    };
    img.src = objectUrl;
  });
}

async function decodeImage(file: File): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      if (bitmap.width > 0 && bitmap.height > 0) {
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: () => bitmap.close(),
        };
      }
      bitmap.close();
    } catch {
      // Fall back to HTMLImageElement + object URL below.
    }
  }
  return loadViaImageElement(file);
}

async function renderToBlob(
  source: CanvasImageSource,
  width: number,
  height: number,
  mimeType: 'image/webp' | 'image/jpeg',
  quality: number,
): Promise<Blob | null> {
  const fillOpaque = mimeType === 'image/jpeg';

  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    if (fillOpaque) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((result) => resolve(result), mimeType, quality);
    });
    canvas.width = 0;
    canvas.height = 0;
    return blob;
  }

  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    if (fillOpaque) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, width, height);
    return canvas.convertToBlob({ type: mimeType, quality });
  }

  return null;
}

function renamedFileName(originalName: string, ext: 'webp' | 'jpg'): string {
  const trimmed = originalName.trim();
  const base = trimmed ? trimmed.replace(/\.[^/.]+$/, '') : 'solution';
  const safeBase = base.trim() || 'solution';
  return `${safeBase}.${ext}`;
}

/**
 * Optimizes image files before upload in the browser:
 * - Leaves PDFs untouched.
 * - Auto-orients via EXIF (`imageOrientation: 'from-image'`), scales down >2200px,
 *   redraws on canvas (stripping EXIF & GPS location metadata), and encodes to WebP
 *   (with JPEG fallback if WebP canvas encoding is unsupported).
 * - Always replaces JPEG files (or files containing EXIF chunks) to guarantee metadata removal.
 * - Falls back gracefully to the original file if decoding/canvas fails.
 */
export async function optimizeUploadFile(file: File): Promise<OptimizeUploadResult> {
  const originalBytes = file.size;
  const unchanged: OptimizeUploadResult = {
    file,
    optimized: false,
    originalBytes,
    finalBytes: originalBytes,
  };

  if (originalBytes <= 0 || isPdfFile(file) || !isImageFile(file)) {
    return unchanged;
  }

  if (typeof document === 'undefined' && typeof OffscreenCanvas === 'undefined') {
    return unchanged;
  }

  let decoded: DecodedImage | null = null;
  try {
    const mustStripExif = await needsMetadataStrip(file);
    decoded = await decodeImage(file);

    const maxSide = Math.max(decoded.width, decoded.height);
    const wasScaled = maxSide > MAX_EDGE_PX;
    const scale = wasScaled ? MAX_EDGE_PX / maxSide : 1;
    const targetWidth = Math.max(1, Math.round(decoded.width * scale));
    const targetHeight = Math.max(1, Math.round(decoded.height * scale));

    let chosenBlob: Blob | null = null;
    let chosenExt: 'webp' | 'jpg' = 'webp';

    const webpBlob = await renderToBlob(
      decoded.source,
      targetWidth,
      targetHeight,
      'image/webp',
      WEBP_QUALITY,
    );
    const webpSupported = Boolean(webpBlob && webpBlob.size > 0 && webpBlob.type === 'image/webp');

    if (webpSupported && webpBlob) {
      chosenBlob = webpBlob;
      chosenExt = 'webp';

      // If JPEG re-encoded to WebP somehow grew larger, try clean canvas JPEG too and pick smaller
      if (mustStripExif && webpBlob.size > originalBytes) {
        const jpegBlob = await renderToBlob(
          decoded.source,
          targetWidth,
          targetHeight,
          'image/jpeg',
          JPEG_QUALITY,
        );
        if (jpegBlob && jpegBlob.size > 0 && jpegBlob.size < webpBlob.size) {
          chosenBlob = jpegBlob;
          chosenExt = 'jpg';
        }
      }
    } else {
      const jpegBlob = await renderToBlob(
        decoded.source,
        targetWidth,
        targetHeight,
        'image/jpeg',
        JPEG_QUALITY,
      );
      if (jpegBlob && jpegBlob.size > 0) {
        chosenBlob = jpegBlob;
        chosenExt = 'jpg';
      }
    }

    if (!chosenBlob || chosenBlob.size === 0) {
      return unchanged;
    }

    const shouldReplace = mustStripExif || wasScaled || chosenBlob.size < originalBytes;
    if (!shouldReplace) {
      return unchanged;
    }

    const mimeType = chosenExt === 'webp' ? 'image/webp' : 'image/jpeg';
    const nextFile = new File([chosenBlob], renamedFileName(file.name, chosenExt), {
      type: mimeType,
      lastModified: file.lastModified || Date.now(),
    });

    return {
      file: nextFile,
      optimized: true,
      originalBytes,
      finalBytes: nextFile.size,
    };
  } catch {
    return unchanged;
  } finally {
    decoded?.cleanup();
  }
}
