// The resolver half of tools/ts-resolve-hook.mjs.
//
// A relative specifier without an extension is tried as `.ts` first, then as
// `/index.ts`, so the project's extensionless imports resolve to their
// TypeScript sources.

import { existsSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const EXTENSIONS = ['.ts', '/index.ts'];

export async function resolve(specifier, context, nextResolve) {
  const relative = specifier.startsWith('./') || specifier.startsWith('../');
  if (relative && !/\.[cm]?[jt]sx?$/.test(specifier)) {
    const parentPath = context.parentURL
      ? dirname(fileURLToPath(context.parentURL))
      : process.cwd();
    const base = resolvePath(parentPath, specifier);
    for (const extension of EXTENSIONS) {
      const candidate = base + extension;
      if (existsSync(candidate)) {
        return {
          url: pathToFileURL(candidate).href,
          shortCircuit: true,
          format: 'module-typescript',
        };
      }
    }
  }
  return nextResolve(specifier, context);
}
