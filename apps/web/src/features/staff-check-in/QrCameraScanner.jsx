import { Camera, CameraOff, ScanLine } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/button.jsx';

export function QrCameraScanner({ active, onDetect, onClose }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const rafRef = useRef(null);
  const [cameraError, setCameraError] = useState(null);
  const [statusText, setStatusText] = useState('Đang khởi động camera…');

  useEffect(() => {
    if (!active) return undefined;

    let cancelled = false;
    let detector = null;

    async function startCamera() {
      setCameraError(null);
      setStatusText('Đang mở camera…');

      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          'Trình duyệt không hỗ trợ truy cập camera trên kết nối này. Hãy dùng máy quét USB hoặc dán mã QR vào ô bên dưới.',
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

        if (!detector) {
          setStatusText(
            'Camera đã mở nhưng trình duyệt chưa hỗ trợ giải mã QR tự động (BarcodeDetector). Dùng máy quét cầm tay hoặc nhập mã QR trực tiếp.',
          );
          return;
        }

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
      } catch (err) {
        if (!cancelled) {
          setCameraError(
            err?.name === 'NotAllowedError'
              ? 'Quyền camera bị từ chối. Cấp quyền camera cho trình duyệt hoặc dán mã QR thủ công.'
              : 'Không thể mở camera trên thiết bị này. Bạn vẫn có thể dùng máy quét USB hoặc nhập mã QR thủ công.',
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
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
    };
  }, [active, onDetect]);

  if (!active) return null;

  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--background)]/70 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--foreground)]">
          <Camera className="h-4 w-4 text-[var(--primary)]" aria-hidden="true" />
          Quét mã QR bằng camera
        </span>
        <Button type="button" variant="outline" onClick={onClose}>
          <CameraOff className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Tắt camera
        </Button>
      </div>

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
