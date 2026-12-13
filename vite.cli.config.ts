import { defineConfig } from 'vite';

/** Bundles the command-line runner (cli/) and the shared src/lib code into one Node ESM file. */
export default defineConfig({
  clearScreen: false,
  publicDir: false,
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: 'cli/index.ts',
    outDir: 'cli/dist',
    emptyOutDir: true,
    target: 'node20',
    minify: false,
    sourcemap: false,
    rollupOptions: {
      // One file: lazy chunks (YAML, the script sandbox) are inlined.
      output: { entryFileNames: 'pigeon.mjs', banner: '#!/usr/bin/env node', format: 'es', inlineDynamicImports: true },
    },
  },
});
