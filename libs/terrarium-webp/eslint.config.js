import * as jsoncParser from 'jsonc-eslint-parser';

import baseConfig from '../../eslint.config.js';

export default [
  ...baseConfig,
  {
    ignores: ['dist/**', 'src/wasm-inline.ts'],
  },
  {
    // The examples import the package by name, as users do.
    files: ['examples/**/*.ts'],
    rules: {
      '@nx/enforce-module-boundaries': 'off',
    },
  },
  {
    files: ['**/{package,project}.json'],
    rules: {
      '@nx/dependency-checks': [
        'error',
        {
          // Only the published sources (src/) have runtime dependencies (none).
          ignoredFiles: [
            '{projectRoot}/vite.config.ts',
            '{projectRoot}/src/**/*.test.ts',
            '{projectRoot}/bench/**',
            '{projectRoot}/examples/**',
            '{projectRoot}/scripts/**',
          ],
          ignoredDependencies: ['jsonc-eslint-parser'],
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
