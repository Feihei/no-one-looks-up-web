// Node loader hook: lets plain Node import the project's TypeScript sources.
//
// The core modules use extensionless relative imports ('./constants'), which
// Node's ESM resolver does not accept, but Node's built-in type stripping
// (Node >= 23) does handle the syntax. This hook only fills in the missing
// file extension; the types themselves are stripped by Node.
//
//   node --import ./tools/ts-resolve-hook.mjs tools/world-map.mjs

import { register } from 'node:module';

register('./ts-resolve-impl.mjs', import.meta.url);
