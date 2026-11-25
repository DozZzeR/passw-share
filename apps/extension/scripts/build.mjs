import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { build } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, 'dist');

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

// 1. Build Popup & Offscreen HTML entries
await build({
  root,
  configFile: false,
  base: './',
  plugins: [react()],
  build: {
    outDir,
    emptyOutDir: false,
    sourcemap: false,
    rollupOptions: {
      input: {
        popup: resolve(root, 'popup.html'),
        offscreen: resolve(root, 'offscreen.html'),
      },
    },
  },
});

// 2. Build Background Service Worker (MV3 ESM)
await build({
  root,
  configFile: false,
  build: {
    outDir,
    emptyOutDir: false,
    sourcemap: false,
    lib: {
      entry: resolve(root, 'src/background/index.ts'),
      formats: ['es'],
      fileName: () => 'background.js',
    },
  },
});

// 3. Build Content Script (self-contained IIFE)
await build({
  root,
  configFile: false,
  build: {
    outDir,
    emptyOutDir: false,
    sourcemap: false,
    lib: {
      entry: resolve(root, 'src/content/index.ts'),
      name: 'PasswShareContent',
      formats: ['iife'],
      fileName: () => 'content.js',
    },
  },
});

copyFileSync(resolve(root, 'public/manifest.json'), resolve(outDir, 'manifest.json'));
