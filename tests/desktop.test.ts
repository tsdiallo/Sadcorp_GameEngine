import { existsSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerServiceWorker } from '../engine/pwa/register.ts';
import { webGpuNotice } from '../engine/ui/notice.ts';
// @ts-expect-error Script Node sans types.
import { desktopConfig } from '../scripts/desktop.mjs';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const base = JSON.parse(read('src-tauri/tauri.conf.json'));

describe('configuration de l\'application Windows', () => {
  it('sert le build Web du jeu choisi, sans copie', () => {
    const config = desktopConfig('sandbox-demo');
    expect(config).toMatchObject({
      productName: 'Sadcorp Sandbox Demo',
      identifier: 'com.sadcorp.sandbox-demo',
      build: { frontendDist: '../dist/sandbox-demo' },
    });
    // Tauri remplace les tableaux en entier : la fenêtre doit garder tous ses réglages.
    expect(config.app.windows[0]).toMatchObject({ ...base.app.windows[0], title: 'Sadcorp Sandbox Demo', url: 'index.html' });
  });

  it.each(['absent', '../games/sandbox-demo', '', 'a b'])('refuse le jeu « %s »', (game) => {
    expect(() => desktopConfig(game)).toThrow('Jeu introuvable');
  });

  it('garde la version de package.json et ses icônes', () => {
    expect(base.version).toBe('../package.json');
    for (const icon of base.bundle.icon) expect(existsSync(new URL(`../src-tauri/${icon}`, import.meta.url))).toBe(true);
  });
});

describe('dans l\'application Windows', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('le message WebGPU parle de WebView2, pas de navigateur', () => {
    expect(webGpuNotice('no-api').hints?.join()).toContain('Chrome');
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    for (const reason of ['no-api', 'no-adapter'] as const) {
      const { message, hints } = webGpuNotice(reason);
      expect(`${message} ${hints?.join()}`).toContain('WebView2');
      expect(`${message} ${hints?.join()}`).not.toMatch(/navigateur|Chrome/);
    }
  });

  it('aucun service worker n\'est installé', () => {
    vi.stubEnv('PROD', true);
    const register = vi.fn(async () => {});
    vi.stubGlobal('navigator', { serviceWorker: { register } });
    registerServiceWorker();
    expect(register).toHaveBeenCalledOnce();
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    registerServiceWorker();
    expect(register).toHaveBeenCalledOnce();
    vi.unstubAllEnvs();
  });
});
