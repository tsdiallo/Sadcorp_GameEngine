import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Plugin } from 'vite';

/**
 * Sert la Chambre Noire sur `/studio.html`, quel que soit le jeu lancé.
 * Outil de développement : elle n'entre jamais dans le build livré aux joueurs.
 */
export function studioPage(studioDir: string): Plugin {
  return {
    name: 'engine:studio-page',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const { pathname } = new URL(request.url ?? '/', 'http://localhost');
        if (pathname !== '/studio.html') return next();
        readFile(join(studioDir, 'index.html'), 'utf8')
          .then((html) => {
            const entry = `/@fs/${join(studioDir, 'main.ts').replaceAll('\\', '/').replace(/^\//, '')}`;
            return server.transformIndexHtml('/studio.html', html.replace('./main.ts', entry));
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
