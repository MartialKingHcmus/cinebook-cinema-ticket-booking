import { isRouteGroupReady } from './route-readiness.js';

function LockedFeature() {
  return null;
}

// Data Router resolves lazy modules before rendering parent guards. Do not load
// an unaccepted feature merely to display its parent's locked state.
export function applyRouteReadiness(routes, inheritedGroup) {
  return routes.map((route) => {
    const group = route.handle?.readinessGroup ?? inheritedGroup;
    const lazy = route.lazy;
    return {
      ...route,
      ...(lazy && group
        ? {
            lazy: () =>
              isRouteGroupReady(group) ? lazy() : Promise.resolve({ Component: LockedFeature }),
          }
        : {}),
      ...(route.children ? { children: applyRouteReadiness(route.children, group) } : {}),
    };
  });
}
