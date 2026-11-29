import { Link } from 'react-router';
import { Button } from '../components/ui/button.jsx';

export function HomePage() {
  return (
    <section className="rounded-2xl border border-border bg-surface p-8 shadow-sm md:p-12">
      <p className="mb-3 text-sm font-semibold uppercase tracking-widest text-primary">
        Giai đoạn khởi tạo
      </p>
      <h1 className="max-w-2xl text-3xl font-bold tracking-tight md:text-5xl">
        Cùng xây dựng trải nghiệm đặt vé rõ ràng và tin cậy.
      </h1>
      <p className="mt-5 max-w-2xl text-muted">
        Các module phim, rạp, đặt chỗ, thanh toán và báo cáo sẽ được từng thành viên triển khai theo
        contract đã duyệt.
      </p>
      <div className="mt-8 flex flex-wrap gap-3">
        <Button asChild>
          <Link to="/">Trang chủ</Link>
        </Button>
        <a
          className="inline-flex items-center rounded-lg border border-border px-4 py-2 font-medium"
          href="/docs/index.html"
        >
          Tài liệu nhóm
        </a>
      </div>
    </section>
  );
}
