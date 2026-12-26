import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['web/src/__tests__/**/*.test.ts'],
    environment: 'node',
  },
});
