import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { normalizePath, type Plugin } from 'vite';

/** Vite ignore une écriture survenue moins de 50 ms après la précédente. */
const SETTLE_MS = 100;

/**
 * Envoie à la page les réglages d'un jeu à chaque enregistrement, au lieu de la recharger : son
 * `config.json`, et tout `.json` de son dossier `public/` (les niveaux).
 * Le texte part tel quel : c'est le moteur qui le valide, et qui explique une erreur éventuelle.
 */
export function gameConfigReload(): Plugin {
  let configFile = '';
  let publicDir = '';
  return {
    name: 'engine:game-config',
    apply: 'serve',
    configResolved(config) {
      configFile = normalizePath(join(config.root, 'config.json'));
      publicDir = normalizePath(config.publicDir);
    },
    async hotUpdate({ file, type, read }) {
      const isLevel = file.startsWith(`${publicDir}/`) && file.endsWith('.json');
      if (this.environment.name !== 'client' || (file !== configFile && !isLevel)) return;
      if (type === 'delete') return [];
      const { hot } = this.environment;
      const send = (text: string) => {
        if (isLevel) hot.send('engine:level', { path: file.slice(publicDir.length), text });
        else hot.send('engine:config', { text });
      };
      const text = await read();
      send(text);
      // Relecture : un éditeur qui reformate à l'enregistrement écrit deux fois de suite.
      setTimeout(async () => {
        const settled = await readFile(file, 'utf8').catch(() => text);
        if (settled !== text) send(settled);
      }, SETTLE_MS);
      return [];
    },
  };
}
