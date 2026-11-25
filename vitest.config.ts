import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Tests run against core sources, so they never depend on a stale build.
    alias: { '@passw-share/core': fileURLToPath(new URL('./packages/core/src/index.ts', import.meta.url)) },
  },
  test: {
    projects: [
      {
        extends: true,
        test: { name: 'server', include: ['packages/*/test/**/*.test.ts', 'apps/api/test/**/*.test.ts'] },
      },
      {
        extends: true,
        plugins: [react()],
        test: {
          name: 'web',
          include: ['apps/web/test/**/*.test.ts', 'apps/web/test/**/*.test.tsx'],
          // Each web test file also declares `// @vitest-environment jsdom` (or node) explicitly.
          environment: 'jsdom',
          setupFiles: ['apps/web/test/setup.ts'],
        },
      },
      {
        extends: true,
        plugins: [react()],
        test: {
          name: 'extension',
          include: ['apps/extension/test/**/*.test.ts', 'apps/extension/test/**/*.test.tsx'],
          environment: 'jsdom',
          setupFiles: ['apps/extension/test/setup.ts'],
        },
      },
    ],
  },
});
