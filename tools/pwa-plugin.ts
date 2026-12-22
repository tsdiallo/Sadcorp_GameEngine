import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { Plugin } from 'vite';

/**
 * Écrit `sw.js` dans le dossier de build, avec la liste de tous les fichiers produits
 * et une version dérivée de leur contenu.
 */
export function pwaServiceWorker(): Plugin {
  let outDir = '';
  return {
    name: 'engine:pwa-service-worker',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    writeBundle: {
      order: 'post',
      handler() {
        const template = readFileSync(new URL('./sw-template.js', import.meta.url), 'utf8');
        const files = readdirSync(outDir, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile() && entry.name !== 'sw.js')
          .map((entry) => join(entry.parentPath, entry.name))
          .sort();

        const hash = createHash('sha256').update(template);
        const urls = files.map((file) => {
          const url = `./${relative(outDir, file).split(sep).join('/')}`;
          hash.update(url).update(readFileSync(file));
          return url;
        });

        writeFileSync(
          join(outDir, 'sw.js'),
          template
            .replace('__PRECACHE__', () => JSON.stringify(urls, null, 2))
            .replace('__VERSION__', () => JSON.stringify(hash.digest('hex').slice(0, 12))),
        );
      },
    },
  };
}
