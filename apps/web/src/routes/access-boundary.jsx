import { Link } from 'react-router';
export function AccessBoundary() {
  return (
    <main id="main-content" tabIndex={-1} className="content-container py-12">
      <h1 className="text-heading-lg font-bold">Khu vực điều hành</h1>
      <p className="my-4">
        Truy cập khu vực này cần xác thực. Chức năng đăng nhập đang được tích hợp.
      </p>
      <Link className="inline-flex min-h-11 items-center text-primary underline" to="/">
        Về trang chủ
      </Link>
    </main>
  );
}
