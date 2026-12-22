import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Plugin } from 'vite';

/**
 * Sert un outil du dossier `directory` sur `route`, quel que soit le jeu lancé.
 * Outil de développement : il n'entre jamais dans le build livré aux joueurs.
 */
export function devPage(route: `/${string}.html`, directory: string): Plugin {
  return {
    name: `engine:dev-page:${route}`,
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const { pathname } = new URL(request.url ?? '/', 'http://localhost');
        if (pathname !== route) return next();
        readFile(join(directory, 'index.html'), 'utf8')
          .then((html) => {
            const entry = `/@fs/${join(directory, 'main.ts').replaceAll('\\', '/').replace(/^\//, '')}`;
            return server.transformIndexHtml(route, html.replace('./main.ts', entry));
          })
          .then((html) => {
            response.setHeader('Content-Type', 'text/html; charset=utf-8');
            response.end(html);
          })
          .catch(next);
      });
    },
  };
}

/** Donne à l'éditeur de niveaux la liste des `.glb` du dossier `public/` du jeu lancé. */
export function assetList(): Plugin {
  return {
    name: 'engine:asset-list',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/editor-assets.json', (_request, response, next) => {
        const { publicDir } = server.config;
        readdir(publicDir, { recursive: true })
          .catch(() => []) // Un jeu sans dossier public/ n'a simplement aucun asset.
          .then((files) => {
            const assets = files.filter((file) => /\.glb$/i.test(file)).map((file) => `./${file.replaceAll('\\', '/')}`);
            response.setHeader('Content-Type', 'application/json; charset=utf-8');
            response.end(JSON.stringify(assets.sort()));
          })
          .catch(next);
      });
    },
  };
}
