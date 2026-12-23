import { readFile } from 'node:fs/promises';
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
