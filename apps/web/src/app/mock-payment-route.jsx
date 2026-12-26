import { Link, useSearchParams } from 'react-router';
import { Button } from '../components/ui/button.jsx';
import { EmptyState } from '../components/async-state.jsx';
import { parseMockPaymentEntry } from './mock-payment-entry.js';

// Intentionally no transport: attach only the formally confirmed Core public proxy.
export function MockPaymentRoute() {
  const [params] = useSearchParams();
  const entry = parseMockPaymentEntry(params);
  return (
    <section className="mx-auto max-w-xl space-y-4" aria-labelledby="mock-payment-title">
      <h1 id="mock-payment-title" className="text-2xl font-bold">
        Thanh toán thử nghiệm
      </h1>
      <EmptyState
        title={entry ? 'Thanh toán thử nghiệm chưa khả dụng' : 'Đường dẫn thanh toán không hợp lệ'}
        description="Bạn có thể tra cứu đặt chỗ để kiểm tra trạng thái hiện tại."
      />
      <Button asChild variant="outline">
        <Link to="/bookings">Tra cứu đặt chỗ</Link>
      </Button>
    </section>
  );
}
