export const paymentResultRoute = {
  path: 'payment/result',
  lazy: async () => ({ Component: (await import('./payment-result.jsx')).PaymentResult }),
};
export const routes = [paymentResultRoute];
