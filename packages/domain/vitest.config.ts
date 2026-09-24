import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // Barrels and type-only modules emit no runtime code to cover.
      exclude: ['src/**/index.ts', 'src/types/**', 'src/standings/types.ts'],
    },
  },
});
