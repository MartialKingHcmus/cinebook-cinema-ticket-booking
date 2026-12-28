import { Camera, CameraOff, ImageUp, ScanLine } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/button.jsx';
import { decodeAlignedQrImageData } from '../tickets/qr-code.js';

const CANVAS_FALLBACK_INTERVAL_MS = 350;
const CANVAS_FALLBACK_MAX_SIZE = 480;

function extractQrFromVideoFrame(video, canvas) {
  if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
  const side = Math.min(video.videoWidth, video.videoHeight);
  const cropSide = Math.round(side * 0.78);
  const sx = Math.round((video.videoWidth - cropSide) / 2);
  const sy = Math.round((video.videoHeight - cropSide) / 2);
  const target = Math.min(CANVAS_FALLBACK_MAX_SIZE, cropSide);
  if (target < 32) return null;

  canvas.width = target;
  canvas.height = target;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.drawImage(video, sx, sy, cropSide, cropSide, 0, 0, target, target);
  const imageData = ctx.getImageData(0, 0, target, target);
  return decodeAlignedQrImageData(imageData);
}

async function decodeQrFromImageFile(file) {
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

export function QrCameraScanner({ active, onDetect, onClose }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const rafRef = useRef(null);
  const intervalRef = useRef(null);
  const fileInputRef = useRef(null);
  const [cameraError, setCameraError] = useState(null);
  const [fileError, setFileError] = useState(null);
  const [decodingFile, setDecodingFile] = useState(false);
  const [statusText, setStatusText] = useState('Đang khởi động camera…');

  useEffect(() => {
    if (!active) return undefined;

    let cancelled = false;
    let detector = null;
    const fallbackCanvas = document.createElement('canvas');

    async function startCamera() {
      setCameraError(null);
      setFileError(null);
      setStatusText('Đang mở camera…');

      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          'Trình duyệt không hỗ trợ truy cập camera trên kết nối này. Bạn vẫn có thể tải ảnh mã QR lên hoặc dán mã vào ô bên dưới.',
        );
        return;
      }

      if (typeof window.BarcodeDetector === 'function') {
        try {
          detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        } catch {
          detector = null;
        }
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }

        if (detector) {
          setStatusText('Đưa mã QR vé vào khung hình để tự động nhận diện…');

          const scanFrame = async () => {
            if (cancelled) return;
            const video = videoRef.current;
            if (video && video.readyState >= 2) {
              try {
                const codes = await detector.detect(video);
                const matched = codes.find(
                  (code) => typeof code.rawValue === 'string' && code.rawValue.trim(),
                );
                if (matched) {
                  onDetect(matched.rawValue.trim());
                  return;
                }
              } catch {
                // Ignore transient frame decode errors while camera focuses
              }
            }
            rafRef.current = window.requestAnimationFrame(scanFrame);
          };

          rafRef.current = window.requestAnimationFrame(scanFrame);
          return;
        }

        setStatusText(
          'Đang dùng bộ giải mã QR cục bộ (giữ thẳng mã QR trong khung) hoặc bấm "Quét từ ảnh QR".',
        );

        intervalRef.current = window.setInterval(() => {
          if (cancelled) return;
          const decoded = extractQrFromVideoFrame(videoRef.current, fallbackCanvas);
          if (decoded) {
            onDetect(decoded);
          }
        }, CANVAS_FALLBACK_INTERVAL_MS);
      } catch (err) {
        if (!cancelled) {
          setCameraError(
            err?.name === 'NotAllowedError'
              ? 'Quyền camera bị từ chối. Cấp quyền camera cho trình duyệt, tải ảnh QR lên hoặc dán mã QR thủ công.'
              : 'Không thể mở camera trên thiết bị này. Bạn vẫn có thể tải ảnh QR lên hoặc nhập mã QR thủ công.',
          );
        }
      }
    }

    void startCamera();

    return () => {
      cancelled = true;
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (intervalRef.current !== null) {
        window.clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
    };
  }, [active, onDetect]);

  async function handleFileSelected(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setFileError(null);
    setDecodingFile(true);
    try {
      const decoded = await decodeQrFromImageFile(file);
      if (decoded) {
        onDetect(decoded);
      } else {
        setFileError(
          'Không nhận diện được mã QR từ ảnh này. Hãy chọn ảnh PNG rõ nét hoặc ảnh chụp thẳng màn hình vé.',
        );
      }
    } catch {
      setFileError('Không thể đọc file ảnh đã chọn.');
    } finally {
      setDecodingFile(false);
    }
  }

  if (!active) return null;

  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--background)]/70 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--foreground)]">
          <Camera className="h-4 w-4 text-[var(--primary)]" aria-hidden="true" />
          Quét mã QR bằng camera
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handleFileSelected}
            className="sr-only"
            aria-label="Chọn ảnh chứa mã QR vé"
          />
          <Button
            type="button"
            variant="outline"
            disabled={decodingFile}
            onClick={() => fileInputRef.current?.click()}
          >
            <ImageUp className="mr-1.5 h-4 w-4" aria-hidden="true" />
            {decodingFile ? 'Đang giải mã…' : 'Quét từ ảnh QR'}
          </Button>
          <Button type="button" variant="outline" onClick={onClose}>
            <CameraOff className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Tắt camera
          </Button>
        </div>
      </div>

      {fileError && (
        <p role="alert" className="mb-3 text-xs font-medium text-[var(--destructive)]">
          {fileError}
        </p>
      )}

      {cameraError ? (
        <p role="alert" className="text-sm text-[var(--destructive)]">
          {cameraError}
        </p>
      ) : (
        <div className="space-y-2.5">
          <div className="relative mx-auto aspect-video max-h-60 w-full overflow-hidden rounded-lg border border-[var(--border)] bg-black">
            <video
              ref={videoRef}
              muted
              playsInline
              className="h-full w-full object-cover"
              aria-label="Khung hình camera quét mã QR"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 flex items-center justify-center"
            >
              <div className="h-36 w-36 rounded-xl border-2 border-[var(--primary)] shadow-[0_0_0_9999px_rgba(0,0,0,0.42)]" />
            </div>
          </div>
          <p className="flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
            <ScanLine className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" aria-hidden="true" />
            {statusText}
          </p>
        </div>
      )}
    </div>
  );
}
