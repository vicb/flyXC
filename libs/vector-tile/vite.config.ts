import { resolve } from 'node:path';

import dts from 'vite-plugin-dts';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  build: {
    lib: {
      entry: resolve(import.meta.dirname, 'src/index.ts'),
      formats: ['es'],
      fileName: () => 'index.js',
    },
    rolldownOptions: {
      external: [/^@bufbuild\/protobuf(\/.*)?$/, '@types/geojson'],
      output: {
        preserveModules: true,
        entryFileNames: '[name].js',
      },
    },
    sourcemap: true,
    emptyOutDir: true,
  },
  plugins: [
    dts({
      entryRoot: 'src',
      include: ['src'],
      exclude: ['src/**/*.{test,spec}.ts', 'src/test-helper.ts', 'src/fixtures/**'],
    }),
  ],
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.{test,spec}.ts'],
    coverage: {
      exclude: ['src/fixtures/**', 'src/test-helper.ts', 'dist/**'],
    },
  },
});
