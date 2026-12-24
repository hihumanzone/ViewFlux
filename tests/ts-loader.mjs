import { existsSync, statSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { resolve as pathResolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const EXTENSIONS = ['.ts', '.tsx', '/index.ts', '/index.tsx']

// Resolve extensionless TypeScript imports (used with tsconfig "moduleResolution": "Bundler")
// so Node 24's built-in type stripper can execute main, shared, and pure renderer modules directly.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.(ts|tsx|js|jsx|mjs|cjs|json)$/i.test(specifier) &&
      context.parentURL?.startsWith('file:')
    ) {
      const base = pathResolve(fileURLToPath(context.parentURL), '..', specifier)
      for (const ext of EXTENSIONS) {
        const candidate = `${base}${ext}`
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          return nextResolve(pathToFileURL(candidate).href, context)
        }
      }
    }
    return nextResolve(specifier, context)
  }
})
