import { useRef, useState } from 'react';
import { apiRequest } from '../lib/api-client.js';
import { Input } from '../components/ui/fields.jsx';
import { isRouteGroupReady } from './route-readiness.js';
import { Link, useLocation, useSearchParams } from 'react-router';
import { Button } from '../components/ui/button.jsx';
import { EmptyState } from '../components/async-state.jsx';
import {
  parseMockPaymentEntry,
  bookingCodeSchema,
  paymentTransport,
} from './mock-payment-entry.js';
import { PaymentMock } from '../features/payment-result/payment-mock.jsx';
import { useAuth } from './auth-context.js';

import { PublicBookingBoundary } from './feature-auth-adapters.jsx';

export function MockPaymentRoute() {
  return (
    <PublicBookingBoundary>
      <PaymentContinuation />
    </PublicBookingBoundary>
  );
}

function PaymentContinuation() {
  const [params] = useSearchParams();
  const entry = parseMockPaymentEntry(params);
  const auth = useAuth();
  const location = useLocation();
  const stateCode = bookingCodeSchema.safeParse(location.state?.bookingCode).data;
  const code = entry?.bookingCode ?? stateCode;
  if (entry) {
    if (
      !code ||
      auth.authStatus === 'initializing' ||
      (auth.accessToken &&
        (!isRouteGroupReady('customer-booking-session') || !auth.user?.roles?.includes('customer')))
    )
      return <PaymentMock scopeKey={auth.sessionScope} />;
    return (
      <VerifiedContinuation
        key={JSON.stringify([auth.sessionScope, code, entry.paymentId])}
        bookingCode={code}
        paymentId={entry.paymentId}
        auth={auth}
      />
    );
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

function VerifiedContinuation({ bookingCode, paymentId, auth }) {
  const [email, setEmail] = useState('');
  const { accessToken, sessionScope } = auth;
  const deadline = useRef(0);
  const transport = paymentTransport({
    deadline,
    bookingCode,
    paymentId,
    accessToken,
    email,
    request: apiRequest,
  });
  return (
    <>
      {!accessToken && (
        <form
          className="mx-auto max-w-xl space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            setEmail(new FormData(e.currentTarget).get('email').trim());
          }}
        >
          <label htmlFor="guest-proof">Email đã dùng khi đặt vé</label>
          <Input type="email" name="email" id="guest-proof" required />
          <Button type="submit">{email ? 'Cập nhật email' : 'Tiếp tục'}</Button>
        </form>
      )}
      {(accessToken || email) && <PaymentMock scopeKey={sessionScope} {...transport} />}
      <Link className="underline" to={'/payment/result?bookingCode=' + bookingCode}>
        Kiểm tra trạng thái đơn
      </Link>
    </>
  );
}
