import { applyStyles, FONT } from './styles.ts';

/** Bandeau de développement : un fichier de réglages refusé, et pourquoi. Une liste vide le retire. */
export function showProblems(file: string, problems: readonly string[]): void {
  document.querySelector(`[data-engine-config-error="${file}"]`)?.remove();
  if (problems.length === 0) return;
  const box = document.createElement('div');
  box.dataset.engineConfigError = file;
  box.setAttribute('role', 'alert');
  box.textContent = `${file} ignoré, dernières valeurs valides conservées\n${problems.join('\n')}`;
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
