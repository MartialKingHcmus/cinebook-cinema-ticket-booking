export { sandboxPaymentUrl } from './vnpay-url.js';
export const paymentResultRoute = {
  path: 'payment/result',
  lazy: async () => ({ Component: (await import('./payment-result.jsx')).PaymentResult }),
};
export const paymentMockRoute = {
  path: 'payment/mock',
  lazy: async () => ({ Component: (await import('./payment-mock.jsx')).PaymentMock }),
};
export const routes = [paymentResultRoute, paymentMockRoute];
