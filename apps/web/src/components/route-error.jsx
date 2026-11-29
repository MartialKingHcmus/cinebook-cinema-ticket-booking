import { Link, useRouteError } from 'react-router';

export function RouteError() {
  const error = useRouteError();
  const missing = error?.status === 404;
  return (
    <main className="mx-auto max-w-xl p-10 text-center" role="alert">
      <h1 className="text-3xl font-bold">{missing ? 'Không tìm thấy trang' : 'Có lỗi xảy ra'}</h1>
      <p className="mt-3 text-muted">Vui lòng thử lại hoặc trở về trang chủ.</p>
      <Link className="mt-6 inline-block text-primary underline" to="/">
        Về trang chủ
      </Link>
    </main>
  );
}
