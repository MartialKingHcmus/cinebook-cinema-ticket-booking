import { Link, useSearchParams } from 'react-router';
import { Button } from '../components/ui/button.jsx';
import { EmptyState } from '../components/async-state.jsx';
import { parseMockPaymentEntry } from './mock-payment-entry.js';
import { PaymentMock } from '../features/payment-result/payment-mock.jsx';
import { useAuth } from './auth-context.js';

// Intentionally no transport: attach only the formally confirmed Core public proxy.
export function MockPaymentRoute() {
  const [params] = useSearchParams();
  const entry = parseMockPaymentEntry(params);
  const auth = useAuth();
  if (entry) {
    // Reuse TV5 UI; missing transports keep its existing fail-closed behavior.
    // Attach only the officially confirmed Core public proxy in a later change.
    return <PaymentMock scopeKey={auth.sessionScope} />;
  }
  return (
    <section className="mx-auto max-w-xl space-y-4" aria-labelledby="mock-payment-title">
      <h1 id="mock-payment-title" className="text-2xl font-bold">
        Thanh toán thử nghiệm
      </h1>
      <EmptyState
        title="Đường dẫn thanh toán không hợp lệ"
        description="Bạn có thể tra cứu đặt chỗ để kiểm tra trạng thái hiện tại."
      />
      <Button asChild variant="outline">
        <Link to="/bookings">Tra cứu đặt chỗ</Link>
      </Button>
    </section>
  );
}
