import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { InlineConfig } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '../../..');

/** The real app with the firmware and the model swapped for test doubles. */
export function fixtureBuild(outDir: string): InlineConfig {
  return {
    root: ROOT,
    configFile: false,
    logLevel: 'error',
    publicDir: false,
    plugins: [
      {
        name: 'txsim-fixtures',
        enforce: 'pre',
        resolveId(source, importer) {
          if (!importer?.replaceAll('\\', '/').endsWith('/src/main.ts')) return null;
          if (source === './firmware') return path.join(here, 'firmware.ts');
          if (source === './radio') return path.join(here, 'radio.ts');
          return null;
        },
      },
    ],
    build: { outDir, emptyOutDir: true, target: 'es2022' },
  };
}
