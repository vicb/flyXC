// Lets Node.js run the TypeScript sources directly: the sources import `./foo.js` (the published file names), which
// is resolved to `./foo.ts` when the `.js` file does not exist.
//
// Usage: node --import ./bench/register.ts bench/index.ts

import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith('.') && specifier.endsWith('.js')) {
        return nextResolve(specifier.slice(0, -3) + '.ts', context);
      }
      throw error;
    }
  },
});
