import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
  },
  test: {
    // The workspace tooling keeps copies of the files it edits under
    // `.zwork/`, and a copy of a test file is a test file as far as the
    // runner is concerned -- one that cannot resolve a single import.
    exclude: ['**/node_modules/**', '**/dist/**', '**/.zwork/**'],
  },
});
