import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

import { TZDate } from '@date-fns/tz';
import dotenvx from '@dotenvx/dotenvx';
import { literalsHtmlCssMinifier } from '@literals/rollup-plugin-html-css-minifier';
import { nxReadySignal } from '@nx/vite/plugins/nx-ready-signal.plugin';
import { format } from 'date-fns';
import { visualizer } from 'rollup-plugin-visualizer';
import Icons from 'unplugin-icons/vite';
import { checker } from 'vite-plugin-checker';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';

import { getPwaConfig } from './pwa.config.ts';

const assetFileNames = (assetInfo: any) => {
  if (!assetInfo.name) {
    return '-';
  }
  const info = assetInfo.name.split('.');
  let extType = info[info.length - 1];
  if (/png|jpe?g|svg|gif|tiff|bmp|ico/i.test(extType)) {
    extType = 'img';
  } else if (/woff|woff2/i.test(extType)) {
    extType = 'css';
  }
  return `static/${extType}/[name]-[hash][extname]`;
};

export default defineConfig(({ mode }) => {
  const isTest = mode === 'test' || Boolean(process.env.VITEST);

  // Load and decrypt development variables (API keys, URLs) into process.env so Vite can expose VITE_* to the client.
  if (mode === 'development') {
    dotenvx.config({
      path: join(import.meta.dirname, '.env.development'),
      envKeysFile: join(import.meta.dirname, '../../.env.keys'),
    });
  }

  return {
    root: import.meta.dirname,
    cacheDir: 'node_modules/.vite/apps/fxc-front',

    server: {
      port: 8080,
      host: '0.0.0.0',
      allowedHosts: ['.flyxc.app'],
      proxy: {
        '/api': {
          target: 'http://localhost:8082',
          secure: false,
        },
        '/oauth': {
          target: 'http://localhost:8082',
          secure: false,
        },
      },
    },

    preview: {
      port: 8080,
      host: '0.0.0.0',
    },

    resolve: {
      tsconfigPaths: true,
    },

    build: {
      outDir: 'apps/fxc-front/dist',
      reportCompressedSize: true,
      commonjsOptions: { transformMixedEsModules: true },
      emptyOutDir: true,
      rolldownOptions: {
        output: {
          assetFileNames,
          chunkFileNames: 'static/js/[name]-[hash].js',
          entryFileNames: 'static/js/[name]-[hash].js',
        },
      },

      chunkSizeWarningLimit: 3900,
    },

    plugins: [
      nxReadySignal(),
      {
        name: 'force-full-reload',
        apply: 'serve',
        handleHotUpdate({ file, server }) {
          if (/\.(test|spec)\.[jt]sx?$/.test(file) || file.endsWith('test-setup.ts')) {
            return [];
          }
          server.ws.send({ type: 'full-reload' });
          return [];
        },
      },
      VitePWA(getPwaConfig(mode)),
      Icons({
        compiler: 'raw',
        collectionsNodeResolvePath: import.meta.dirname,
        defaultClass: 'la-icon',
        iconCustomizer(_collection, _icon, props) {
          props['aria-hidden'] = 'true';
          props.style = 'display:inline-block;vertical-align:middle;flex-shrink:0;';
        },
      }),
      ...(isTest
        ? []
        : [
            // Exclude @esri/calcite-components because its dynamic Lit properties (e.g. .ariaBusy=) fail the html minifier parse check.
            literalsHtmlCssMinifier({
              exclude: ['**/node_modules/@esri/calcite-components/**'],
            }),
            checker({
              typescript: {
                tsconfigPath: 'tsconfig.app.json',
              },
            }),
          ]),
      // Enabled by `nx visualizer fxc-front` (sets VISUALIZER env var)
      ...(process.env.VISUALIZER
        ? [
            {
              ...visualizer(),
              apply: 'build' as const,
            },
          ]
        : []),
    ],

    worker: {
      rolldownOptions: {
        output: {
          assetFileNames,
          chunkFileNames: 'static/js/worker/[name]-[hash].js',
          entryFileNames: 'static/js/worker/[name]-[hash].js',
        },
      },
    },

    define: {
      __BUILD_TIMESTAMP__: JSON.stringify(getBuildTimestamp()),
    },

    // Vitest configuration
    test: {
      globals: true,
      environment: 'jsdom',
      setupFiles: [join(import.meta.dirname, 'src/test-setup.ts')],
      include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
      coverage: {
        reportsDirectory: '../../coverage/apps/fxc-front',
        provider: 'v8',
      },
      passWithNoTests: true,
    },
  };
});

let buildTimestamp: string | undefined;

/**
 * Returns a unique build version string formatted as 'yyyyMMdd-HHmm-xxxxxxxx' in Paris time.
 *
 * Caches the value in a local variable so that the two separate Vite build passes executed
 * by vite-plugin-pwa (Pass 1: client application, Pass 2: injectManifest service worker) share
 * the exact same timestamp string.
 */
function getBuildTimestamp(): string {
  return (buildTimestamp ??= `${format(new TZDate(new Date(), 'Europe/Paris'), 'yyyyMMdd-HHmm')}-${randomBytes(
    4,
  ).toString('hex')}`);
}
