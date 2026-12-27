import { expect, it } from 'vitest';
import { scenarios, resolveScenarioPaths, headingPrefixes } from './ui8-scenarios.mjs';
import { ROUTE_GROUP_READINESS } from '../src/app/route-readiness.js';
it('covers each of the 17 readiness groups exactly once', () => {
  const keys = scenarios.map(({ group }) => group);
  expect(keys).toHaveLength(17);
  expect(new Set(keys).size).toBe(17);
  expect([...keys].sort()).toEqual(Object.keys(ROUTE_GROUP_READINESS).sort());
  for (const scenario of scenarios)
    expect(headingPrefixes[scenario.group]).toHaveLength(scenario.paths.length);
});
it('requires actual resource IDs and safely constructs scenario paths', () => {
  const scenario = scenarios.find(({ group }) => group === 'staff-checkin');
  expect(() => resolveScenarioPaths(scenario, {})).toThrow('Missing resource');
  expect(resolveScenarioPaths(scenario, { showtimeId: 'fixture/segment' })[1]).toContain(
    'fixture%2Fsegment',
  );
});
