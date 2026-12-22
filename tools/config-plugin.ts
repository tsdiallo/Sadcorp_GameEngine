import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { normalizePath, type Plugin } from 'vite';

/** Vite ignore une écriture survenue moins de 50 ms après la précédente. */
const SETTLE_MS = 100;

/**
 * Envoie le `config.json` du jeu à la page à chaque enregistrement, au lieu de la recharger.
 * Le texte part tel quel : c'est `createConfig` qui le valide, et qui explique une erreur éventuelle.
 */
export function gameConfigReload(): Plugin {
  let configFile = '';
  return {
    name: 'engine:game-config',
    apply: 'serve',
    configResolved(config) {
      configFile = normalizePath(join(config.root, 'config.json'));
    },
    async hotUpdate({ file, type, read }) {
      if (this.environment.name !== 'client' || file !== configFile) return;
      if (type === 'delete') return [];
      const { hot } = this.environment;
      const text = await read();
      hot.send('engine:config', { text });
      // Relecture : un éditeur qui reformate à l'enregistrement écrit deux fois de suite.
      setTimeout(async () => {
        const settled = await readFile(file, 'utf8').catch(() => text);
        if (settled !== text) hot.send('engine:config', { text: settled });
      }, SETTLE_MS);
      return [];
    },
  };
}
