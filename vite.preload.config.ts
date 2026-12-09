import { defineConfig } from 'vite';
import path from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@domain': path.resolve(__dirname, 'src/domain'),
      '@infra': path.resolve(__dirname, 'src/infrastructure'),
      '@app': path.resolve(__dirname, 'src/application'),
    },
  },
  build: {
    rollupOptions: {
      output: {
        // The main process expects `preload.cjs` via path.join(__dirname, 'preload.cjs').
        // Without this, the preload entry (src/preload/index.ts) outputs as `index.js`,
        // colliding with the main process entry and never producing a `preload.cjs` file.
        entryFileNames: 'preload.cjs',
      },
    },
  },
});
