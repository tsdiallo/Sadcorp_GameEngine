import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, sep } from 'node:path';
import type { Plugin } from 'vite';
import type { CatalogAsset } from '../engine/assets/catalog.ts';

const LIBRARY_FILE = /^assets\/.+\.(glb|png|webp|json)$/;
const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() === true;
const toUrl = (path: string) => path.split(sep).join('/');

const listFiles = (folder: string) =>
  existsSync(folder) ? readdirSync(folder, { recursive: true, encoding: 'utf8' }).map(toUrl).sort() : [];

/** Catalogue commun, réduit aux modèles présents sur ce disque, puis les `.glb` du jeu qui n'y sont pas. */
export function listAssets(folder: string, publicDir: string): CatalogAsset[] {
  const file = join(folder, 'catalog.json');
  const { assets } = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { assets: CatalogAsset[] }) : { assets: [] };
  const isThere = (url: string) => isFile(join(publicDir, url)) || isFile(join(folder, '..', url));
  const known = assets.filter(({ glb }) => isThere(glb));
  const urls = new Set(known.map(({ glb }) => glb));
  const others = listFiles(publicDir)
    .filter((path) => /\.glb$/i.test(path) && !urls.has(`./${path}`))
    .map((path): CatalogAsset => ({ id: `jeu/${path}`, name: basename(path).replace(/\.glb$/i, ''), library: 'jeu', category: 'Fichiers du jeu', tags: [], glb: `./${path}` }));
  return [...known, ...others];
}

/** Toutes les chaînes d'un JSON, à n'importe quelle profondeur. */
function* strings(value: unknown): Generator<string> {
  if (typeof value === 'string') yield value;
  else if (value && typeof value === 'object') for (const child of Object.values(value)) yield* strings(child);
}

/**
 * Bibliothèque d'assets commune à tous les jeux : le dossier `assets/` du projet.
 *  - en développement, ses fichiers sont servis comme s'ils étaient dans le dossier `public/` du jeu ;
 *  - au build, seuls les modèles cités par le jeu (`level.json` ou code) sont livrés aux joueurs.
 */
export function assetLibrary(folder: string): Plugin[] {
  let publicDir = '';
  const configResolved = (config: { publicDir: string }) => {
    publicDir = config.publicDir;
  };
  return [
    {
      name: 'engine:asset-library:serve',
      apply: 'serve',
      configResolved,
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          const { pathname } = new URL(request.url ?? '/', 'http://localhost');
          if (pathname === '/asset-catalog.json') {
            try {
              const text = JSON.stringify(listAssets(folder, publicDir));
              response.setHeader('Content-Type', 'application/json; charset=utf-8');
              response.end(text);
            } catch (error) {
              response.statusCode = 500;
              response.end(`assets/catalog.json : ${(error as Error).message}`);
            }
            return;
          }
          const path = decodeURIComponent(pathname.slice(1));
          const file = join(folder, '..', path);
          if (LIBRARY_FILE.test(path) && !path.includes('..') && !isFile(join(publicDir, path)) && isFile(file)) {
            request.url = encodeURI(`/@fs/${toUrl(file).replace(/^\//, '')}`);
          }
          next();
        });
      },
    },
    {
      name: 'engine:asset-library:build',
      apply: 'build',
      configResolved,
      generateBundle(_options, bundle) {
        const wanted = new Set<string>();
        /** `from` : dossier du fichier qui cite l'adresse, relatif à la racine du jeu. */
        const want = (url: string, from: string, onMissing: (message: string) => void) => {
          if (!/\.(glb|lightmap\.json)$/i.test(url) || /^[a-z]+:/i.test(url)) return;
          const path = decodeURIComponent(new URL(url, `http://game/${from}`).pathname.slice(1));
          if (!path.startsWith('assets/') || wanted.has(path) || isFile(join(publicDir, path))) return;
          const file = join(folder, '..', path);
          if (!isFile(file)) {
            return onMissing(`${from || 'Le code du jeu'} utilise ${url}, introuvable dans ${folder} et dans le jeu. Relance « npm run import-library », ou retire-le.`);
          }
          wanted.add(path);
          const content = readFileSync(file);
          this.emitFile({ type: 'asset', fileName: path, source: content });
          if (!path.endsWith('.json')) return;
          // Une lightmap amène son modèle et son image.
          const { model, map } = JSON.parse(content.toString('utf8')) as { model: string; map: string };
          for (const name of [model, map]) {
            const extra = new URL(name, `http://game/${path}`).pathname.slice(1);
            this.emitFile({ type: 'asset', fileName: extra, source: readFileSync(join(folder, '..', extra)) });
          }
        };
        for (const name of listFiles(publicDir).filter((path) => path.endsWith('.json'))) {
          let data: unknown;
          try {
            data = JSON.parse(readFileSync(join(publicDir, name), 'utf8'));
          } catch {
            continue; // Ce n'est pas à cet outil de juger un fichier du jeu.
          }
          // Un modèle absent rendrait le niveau injouable.
          for (const text of strings(data)) want(text, name, (message) => this.error(message));
        }
        for (const output of Object.values(bundle)) {
          if (output.type !== 'chunk') continue;
          for (const [, url] of output.code.matchAll(/["'`](\.?\/?assets\/[^"'`\s]+?\.(?:glb|lightmap\.json))["'`]/g)) {
            // Dans du code, l'adresse n'est peut-être qu'un exemple.
            want(url!, '', (message) => this.warn(message));
          }
        }
      },
    },
  ];
}
