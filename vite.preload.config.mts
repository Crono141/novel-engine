import { defineConfig } from 'vite';
import path from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@domain': path.resolve(import.meta.dirname, 'src/domain'),
      '@infra': path.resolve(import.meta.dirname, 'src/infrastructure'),
      '@app': path.resolve(import.meta.dirname, 'src/application'),
    },
  },
  build: {
    rollupOptions: {
      output: {
        // The main process expects `preload.cjs` via path.join(import.meta.dirname, 'preload.cjs').
        // Without this, the preload entry (src/preload/index.ts) outputs as `index.js`,
        // colliding with the main process entry and never producing a `preload.cjs` file.
        entryFileNames: 'preload.cjs',
      },
    },
  },
});
