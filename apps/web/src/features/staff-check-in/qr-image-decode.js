import { decodeAlignedQrImageData } from '../tickets/qr-code.js';

export async function decodeQrFromImageFile(file) {
  const bitmap =
    typeof window.createImageBitmap === 'function' ? await window.createImageBitmap(file) : null;

  try {
    if (bitmap && typeof window.BarcodeDetector === 'function') {
      try {
        const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        const codes = await detector.detect(bitmap);
        const match = codes.find(
          (code) => typeof code.rawValue === 'string' && code.rawValue.trim(),
        );
        if (match) return match.rawValue.trim();
      } catch {
        // Fall through to local pure-JS decoder
      }
    }

    const canvas = document.createElement('canvas');
    if (bitmap) {
      const scale = Math.min(1, 900 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return decodeAlignedQrImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
    }

    // Fallback path for environments without createImageBitmap
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = url;
      });
      const scale = Math.min(1, 900 / Math.max(img.width, img.height));
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return decodeAlignedQrImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
    } finally {
      URL.revokeObjectURL(url);
    }
  } finally {
    if (bitmap && typeof bitmap.close === 'function') bitmap.close();
  }
}
