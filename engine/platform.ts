/** Vrai dans l'application Windows (Tauri), faux dans un navigateur. */
export const isDesktopApp = (): boolean => '__TAURI_INTERNALS__' in globalThis;
