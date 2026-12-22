import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Resolves `@polygonlabs/oms-wallet` to its source, so tests run without a build.
  resolve: { conditions: ['@polygonlabs/source'] },
  ssr: { resolve: { conditions: ['@polygonlabs/source'] } },
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.ts']
  }
});
