import { applyStyles, FONT } from '../ui/styles.ts';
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
        showProblems(problems);
        return;
      }
      showProblems([]);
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

function showProblems(problems: readonly string[]): void {
  document.querySelector('[data-engine-config-error]')?.remove();
  if (problems.length === 0) return;
  const box = document.createElement('div');
  box.dataset.engineConfigError = '';
  box.setAttribute('role', 'alert');
  box.textContent = `config.json ignoré, dernières valeurs valides conservées\n${problems.join('\n')}`;
  applyStyles(box, {
    position: 'fixed',
    zIndex: '10',
    left: '50%',
    top: 'max(48px, env(safe-area-inset-top))',
    transform: 'translateX(-50%)',
    maxWidth: 'min(36rem, 90vw)',
    padding: '10px 16px',
    borderRadius: '8px',
    background: '#5c1f1f',
    color: '#fff',
    font: FONT,
    fontSize: '14px',
    whiteSpace: 'pre-line',
    pointerEvents: 'none',
  });
  document.body.append(box);
}
