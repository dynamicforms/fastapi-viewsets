/// <reference types="vitest" />
import vue from '@vitejs/plugin-vue';
import { readdirSync, readFileSync, renameSync } from 'fs';
import { resolve } from 'path';
import { defineConfig } from 'vite';
import dts from 'vite-plugin-dts';
import { visualizer } from 'rollup-plugin-visualizer';

/** @type {import('vite').UserConfig} */
export default defineConfig({
  plugins: [
    vue(),
    dts({
      tsconfigPath: './tsconfig.build.json',
      bundleTypes: true,
      // the bundled declarations are named after each entry; the main entry's are moved to the `types` path.
      // Fails the build when the generated declarations import a type by a node_modules path,
      // which does not resolve in a consumer's installation
      afterBuild: () => {
        const dist = resolve(import.meta.dirname, 'dist');
        renameSync(resolve(dist, 'fastapi-viewsets.d.ts'), resolve(dist, 'index.d.ts'));
        const paths = readdirSync(dist, { recursive: true, encoding: 'utf-8' })
          .filter((file) => file.endsWith('.d.ts'))
          .flatMap((file) => readFileSync(resolve(dist, file), 'utf-8')
            .match(/(?:from |import\()['"][^'"]*node_modules[^'"]*['"]/g) ?? []);
        if (paths.length) throw new Error(`declarations import from node_modules paths: ${paths.join(', ')}`);
      },
    }),
    visualizer({
      open: false,
      filename: 'coverage/stats.html',
      gzipSize: true,
      brotliSize: true,
    }),
  ],
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, './vue'),
      // '~': resolve(import.meta.dirname, '../../node_modules'),
    },
    extensions: [
      '.js',
      '.mjs',
      '.ts',
    ],
  },
  build: {
    target: 'es2015',
    sourcemap: true,
    lib: {
      entry: {
        'fastapi-viewsets': resolve(import.meta.dirname, 'vue/index.ts'),
        'vue-forms': resolve(import.meta.dirname, 'vue/vue-forms.ts'),
        // Node only: the generator and its CLI, which bin/fastapi-viewsets-codegen.js runs
        codegen: resolve(import.meta.dirname, 'vue/codegen/index.ts'),
        'codegen-cli': resolve(import.meta.dirname, 'vue/codegen/cli.ts'),
      },
      formats: ['es'],
    },
    rollupOptions: {
      external: ['axios', '@dynamicforms/vue-forms', /^node:/],
      output: { chunkFileNames: 'chunks/[name]-[hash].js' },
    }
  },
  test: {
    // The library's own specs only. demo/e2e is Playwright, which vitest would otherwise collect
    // and fail to run - two runners fighting over the same *.spec.ts glob.
    include: ['vue/**/*.spec.ts'],
    // the generated clients of demo/codegen import the package by name
    alias: [{ find: /^@dynamicforms\/fastapi-viewsets$/, replacement: resolve(import.meta.dirname, 'vue/index.ts') }],
    coverage: {
      provider: 'v8',
      include: [
        'vue/**/*'
      ],
      exclude: [
        '**/index.ts',
      ],
    },
    globals: true,
    environment: 'jsdom',
    setupFiles: './vue/test-setup.ts',
  },
});
