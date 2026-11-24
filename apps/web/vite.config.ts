import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** The API listens without a prefix; the browser talks to `/api/*` on the Vite origin. */
const apiTarget = 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: apiTarget,
        // Keep the browser's Origin (http://localhost:5173) so the API's CSRF allow-list accepts mutations.
        changeOrigin: false,
        rewrite: (path) => path.replace(/^\/api(?=\/|$)/, ''),
      },
    },
  },
  build: { outDir: 'dist/app', emptyOutDir: true, sourcemap: false },
});
