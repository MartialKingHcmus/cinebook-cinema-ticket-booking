import { Link } from 'react-router';
export function NotFoundPage() {
  return (
    <section>
      <h1 className="text-heading-lg font-bold">Không tìm thấy trang</h1>
      <p className="my-4">Đường dẫn này hiện chưa có nội dung.</p>
      <Link className="inline-flex min-h-11 items-center text-primary underline" to="/">
        Về trang chủ
      </Link>
    </section>
  );
}
