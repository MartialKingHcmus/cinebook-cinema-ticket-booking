// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { router } from './router.jsx';

it('registers the shared UI showcase as a lazy development-only route', async () => {
  expect(import.meta.env.DEV).toBe(true);
  const customer = router.routes[0].children.find((route) => route.path === '/');
  const showcase = customer.children.find((route) => route.path === '__dev/shared-ui');

  expect(showcase?.lazy).toBeTypeOf('function');
  const loaded = await showcase.lazy();
  expect(loaded.Component.name).toBe('UIShowcasePage');
});
