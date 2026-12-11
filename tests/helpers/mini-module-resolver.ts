import { registerHooks } from 'node:module';
import path from 'node:path';

// Tests must declare their workspace explicitly; production no longer derives a fallback.
process.env.SENCHE_WORKSPACE_ID ??= '65bfcd63b4754c74';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!specifier.startsWith('.') && !specifier.startsWith('/')) return nextResolve(specifier, context);
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if ((error as { code?: string }).code !== 'MODULE_NOT_FOUND' || path.extname(specifier)) throw error;
      for (const extension of ['.ts', '.cts', '.mts']) {
        try {
          return nextResolve(specifier + extension, context);
        } catch (candidateError) {
          if ((candidateError as { code?: string }).code !== 'MODULE_NOT_FOUND') throw candidateError;
        }
      }
      throw error;
    }
  },
});
