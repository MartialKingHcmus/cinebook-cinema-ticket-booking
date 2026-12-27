import { Link } from 'react-router';
import { Button } from '../components/ui/button.jsx';

export function HomePage() {
  return (
    <section className="rounded-2xl border border-border bg-surface p-8 shadow-sm md:p-12">
      <p className="mb-3 text-sm font-semibold uppercase tracking-widest text-primary">
        Cinebook Cinema
      </p>
      <h1 className="max-w-2xl text-3xl font-bold tracking-tight md:text-5xl">
        Tìm phim, chọn suất chiếu và bắt đầu đặt vé.
      </h1>
      <p className="mt-5 max-w-2xl text-muted">
        Khám phá phim đang chiếu, xem lịch suất tại các rạp và chọn hành trình điện ảnh phù hợp.
      </p>
      <div className="mt-8 flex flex-wrap gap-3">
        <Button asChild>
          <Link to="/movies">Khám phá phim</Link>
        </Button>
        <Button asChild variant="outline">
          <Link to="/showtimes">Xem lịch chiếu</Link>
        </Button>
      </div>
    </section>
  );
}
