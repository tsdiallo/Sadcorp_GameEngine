import { showProblems } from '../ui/problems.ts';
import { ConfigError, parseConfig, type Infer, type Schema } from './schema.ts';

/** Réglages d'un jeu. `current` change en direct pendant le développement. */
export interface Config<T> {
  readonly current: T;
  /** Appelle `apply` tout de suite, puis à chaque modification. Retourne le désabonnement. */
  watch(apply: (value: T) => void): () => void;
}

/**
 * Valide le `config.json` d'un jeu. En développement (`npm run dev`), chaque enregistrement du
 * fichier est appliqué sans recharger la page ; une erreur laisse les dernières valeurs valides.
 */
export function createConfig<S extends Schema>(schema: S, raw: unknown): Config<Infer<S>> {
  let current = parseConfig(schema, raw);
  const listeners = new Set<(value: Infer<S>) => void>();

  // Bloc supprimé du build de production. L'événement vient de tools/config-plugin.ts.
  if (import.meta.hot) {
    import.meta.hot.on('engine:config', ({ text }: { text: string }) => {
      try {
        current = parseConfig(schema, JSON.parse(text));
      } catch (error) {
        const problems = error instanceof ConfigError ? error.problems : [`JSON illisible : ${(error as Error).message}`];
        console.warn(`config.json ignoré : ${problems.join(' ; ')}`);
        showProblems('config.json', problems);
        return;
      }
      showProblems('config.json', []);
      for (const listener of listeners) listener(current);
    });
  }

  return {
    get current() {
      return current;
    },
    watch(apply) {
      listeners.add(apply);
      apply(current);
      return () => listeners.delete(apply);
    },
  };
}
