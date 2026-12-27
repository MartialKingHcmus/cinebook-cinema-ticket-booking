import { useEffect, useRef } from 'react';
import { Link, useNavigate, useRouteError } from 'react-router';

export function RouteError() {
  const error = useRouteError();
  const navigate = useNavigate();
  const mainRef = useRef(null);
  useEffect(() => {
    mainRef.current?.focus();
  }, []);
  async function recoverToHome(event) {
    const primaryActivation = event.button === 0 || event.detail === 0;
    if (!primaryActivation || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    const currentMain = mainRef.current;
    await navigate('/');
    await new Promise((resolve) => {
      let frames = 0;
      function focusDestination() {
        const destinationMain = document.getElementById('main-content');
        if (destinationMain && destinationMain !== currentMain) {
          destinationMain.focus();
          resolve();
          return;
        }
        if (++frames >= 60) {
          destinationMain?.focus();
          resolve();
          return;
        }
        window.requestAnimationFrame(focusDestination);
      }
      window.requestAnimationFrame(focusDestination);
    });
  }
  const missing = error?.status === 404;
  return (
    <main
      ref={mainRef}
      id="main-content"
      tabIndex={-1}
      className="mx-auto max-w-xl p-10 text-center"
      role="alert"
    >
      <h1 className="text-3xl font-bold">{missing ? 'Không tìm thấy trang' : 'Có lỗi xảy ra'}</h1>
      <p className="mt-3 text-muted">Vui lòng thử lại hoặc trở về trang chủ.</p>
      <Link className="mt-6 inline-block text-primary underline" to="/" onClick={recoverToHome}>
        Về trang chủ
      </Link>
    </main>
  );
}
