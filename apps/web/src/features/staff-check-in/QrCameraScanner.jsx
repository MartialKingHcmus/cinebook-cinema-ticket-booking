import { Camera, CameraOff, ImageUp, ScanLine } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/button.jsx';
import { decodeAlignedQrImageData } from '../tickets/qr-code.js';
import { decodeQrFromImageFile } from './qr-image-decode.js';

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

export function QrCameraScanner({ active, onDetect, onClose, getInputRevision }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const rafRef = useRef(null);
  const intervalRef = useRef(null);
  const fileInputRef = useRef(null);
  const onDetectRef = useRef(onDetect);
  const onCloseRef = useRef(onClose);
  const mountedRef = useRef(true);
  const activeRef = useRef(active);
  const fileDecodeIdRef = useRef(0);
  const [cameraError, setCameraError] = useState(null);
  const [fileError, setFileError] = useState(null);
  const [decodingFile, setDecodingFile] = useState(false);
  const [statusText, setStatusText] = useState('Đang khởi động camera…');

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      fileDecodeIdRef.current += 1;
    };
  }, []);

  useEffect(() => {
    activeRef.current = active;
    if (!active) {
      fileDecodeIdRef.current += 1;
      setDecodingFile(false);
      setFileError(null);
    }
  }, [active]);

  useEffect(() => {
    onDetectRef.current = onDetect;
  }, [onDetect]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!active) return undefined;

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current?.();
      }
    }

    const previousOverflow = document.body.style.overflow;
    const isNarrow =
      typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 767px)').matches;
    if (isNarrow) {
      document.body.style.overflow = 'hidden';
    }
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      if (isNarrow) {
        document.body.style.overflow = previousOverflow;
      }
    };
  }, [active]);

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
          'Trình duyệt không hỗ trợ truy cập camera trên kết nối này. Bạn vẫn có thể chọn ảnh mã QR hoặc nhập tay.',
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
          setStatusText('Đưa mã QR vé vào khung hình để tự động nhận diện.');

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
                  onDetectRef.current?.(matched.rawValue.trim());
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

        setStatusText('Giữ thẳng mã QR trong khung hoặc chọn ảnh QR.');

        intervalRef.current = window.setInterval(() => {
          if (cancelled) return;
          const decoded = extractQrFromVideoFrame(videoRef.current, fallbackCanvas);
          if (decoded) {
            onDetectRef.current?.(decoded);
          }
        }, CANVAS_FALLBACK_INTERVAL_MS);
      } catch (err) {
        if (!cancelled) {
          setCameraError(
            err?.name === 'NotAllowedError'
              ? 'Quyền camera bị từ chối. Cấp quyền camera cho trình duyệt, chọn ảnh QR hoặc dán mã thủ công.'
              : 'Không thể mở camera trên thiết bị này. Bạn vẫn có thể chọn ảnh QR hoặc nhập mã thủ công.',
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
  }, [active]);

  async function handleFileSelected(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    const decodeId = fileDecodeIdRef.current + 1;
    fileDecodeIdRef.current = decodeId;
    const inputRevision = getInputRevision?.();
    const isStale = () =>
      !mountedRef.current ||
      !activeRef.current ||
      fileDecodeIdRef.current !== decodeId ||
      getInputRevision?.() !== inputRevision;
    setFileError(null);
    setDecodingFile(true);
    try {
      const decoded = await decodeQrFromImageFile(file);
      if (isStale()) return;
      if (decoded) {
        onDetectRef.current?.(decoded);
      } else {
        setFileError(
          'Không nhận diện được mã QR từ ảnh này. Hãy chọn ảnh rõ nét hoặc chụp thẳng màn hình vé.',
        );
      }
    } catch {
      if (isStale()) return;
      setFileError('Không thể đọc file ảnh đã chọn.');
    } finally {
      if (mountedRef.current && fileDecodeIdRef.current === decodeId) {
        setDecodingFile(false);
      }
    }
  }

  if (!active) return null;

  return (
    <div
      role="region"
      aria-label="Quét mã QR bằng camera"
      className="tv4-qr-scanner-panel rounded-xl border border-[var(--border)] bg-[var(--background)]/70 p-3 sm:p-4"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="inline-flex min-w-0 items-center gap-2 text-sm font-semibold text-inherit">
          <Camera className="h-4 w-4 shrink-0 text-[var(--primary)]" aria-hidden="true" />
          <span className="truncate">Quét mã QR</span>
        </span>
        <div className="flex shrink-0 items-center gap-2">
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
            className="min-h-10 px-3 text-xs sm:text-sm max-md:border-white/30 max-md:bg-white/10 max-md:text-white max-md:hover:bg-white/20"
          >
            <ImageUp className="mr-1.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {decodingFile ? 'Đang giải mã…' : 'Quét từ ảnh QR'}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            className="min-h-10 px-3 text-xs sm:text-sm max-md:border-white/30 max-md:bg-white/10 max-md:text-white max-md:hover:bg-white/20"
          >
            <CameraOff className="mr-1.5 h-4 w-4 shrink-0" aria-hidden="true" />
            Đóng
          </Button>
        </div>
      </div>

      {fileError && (
        <p
          role="alert"
          className="mb-3 rounded-lg border border-[var(--destructive)]/50 bg-[var(--destructive)]/15 px-3 py-2 text-xs font-medium text-[var(--destructive)] max-md:text-rose-200"
        >
          {fileError}
        </p>
      )}

      {cameraError ? (
        <div
          role="alert"
          className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-[var(--border)]/60 bg-[var(--surface)]/10 p-5 text-center text-sm text-[var(--destructive)] max-md:text-rose-200"
        >
          <p>{cameraError}</p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button
              type="button"
              variant="primary"
              disabled={decodingFile}
              onClick={() => fileInputRef.current?.click()}
            >
              <ImageUp className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Chọn ảnh QR
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              className="max-md:border-white/30 max-md:bg-white/10 max-md:text-white"
            >
              Nhập tay
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-2.5">
          <div className="tv4-qr-viewport relative mx-auto aspect-video max-h-64 w-full overflow-hidden rounded-xl border border-[var(--border)] bg-black">
            <video
              ref={videoRef}
              muted
              playsInline
              className="h-full w-full object-cover"
              aria-label="Khung hình camera quét mã QR"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 flex items-center justify-center p-4"
            >
              <div className="tv4-qr-reticle rounded-2xl border-2 border-[var(--primary)] shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]" />
            </div>
          </div>
          <p className="flex items-center gap-1.5 text-xs text-[var(--muted-foreground)] max-md:text-white/80">
            <ScanLine className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" aria-hidden="true" />
            <span>{statusText}</span>
          </p>
        </div>
      )}
    </div>
  );
}
