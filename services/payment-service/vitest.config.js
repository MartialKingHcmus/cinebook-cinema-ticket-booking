import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.js'],
      thresholds: { lines: 60 },
      reporter: ['text', 'html', 'json-summary'],
    },
  },
});
