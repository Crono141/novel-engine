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
      external: ['better-sqlite3', 'archiver', 'undici'],
    },
  },
});
