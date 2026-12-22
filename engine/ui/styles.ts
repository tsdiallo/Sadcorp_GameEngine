export const FONT = '14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif';

export function applyStyles(element: HTMLElement, styles: Partial<CSSStyleDeclaration>): void {
  Object.assign(element.style, styles);
}
