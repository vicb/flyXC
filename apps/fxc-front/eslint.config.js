import baseConfig from '../../eslint.config.js';
import * as jsoncParser from 'jsonc-eslint-parser';

export default [
  ...baseConfig,
  {
    ignores: ['dist/**', '**/.vite', '**/node_modules', '**/.cache'],
  },
  {
    files: ['**/{package,project}.json'],
    rules: {
      '@nx/dependency-checks': [
        'error',
        {
          ignoredFiles: [
            '{projectRoot}/vite.config.ts',
            'vite.config.ts',
            '{projectRoot}/pwa.config.ts',
            'pwa.config.ts',
          ],
          ignoredDependencies: [
            '@date-fns/tz',
            '@dotenvx/dotenvx',
            '@nx/vite',
            'd3-array',
            'date-fns',
            'vite-plugin-checker',
            'vite',
            'vitest',
            'vite-plugin-pwa',
            'unplugin-icons',
            '@iconify-json/la',
            'workbox-build',
            `workbox-core`,
            `workbox-window`,
            'jsonc-eslint-parser',
            // Installed from a release tarball URL, which the version check cannot compare.
            'glide-ratio',
          ],
          checkMissingDependencies: true,
          checkObsoleteDependencies: true,
          checkVersionMismatches: true,
        },
      ],
    },
    languageOptions: {
      parser: jsoncParser,
    },
  },
];
