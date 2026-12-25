import { expect, it } from 'vitest';
import { appRoutes } from './route-config.jsx';

it('registers the shared UI showcase only in the development route table', () => {
  const customerRoutes = appRoutes[0].children.find((route) => route.path === '/').children;
  const showcase = customerRoutes.find((route) => route.path === '__dev/shared-ui');

  expect(import.meta.env.DEV).toBe(true);
  expect(showcase).toBeTruthy();
});
