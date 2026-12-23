import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { assetLibrary } from './tools/asset-library-plugin.ts';
import { gameConfigReload } from './tools/config-plugin.ts';
import { devPage } from './tools/dev-page-plugin.ts';
import { pwaServiceWorker } from './tools/pwa-plugin.ts';

const fromRoot = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// Chaque jeu est une application autonome : GAME=<dossier dans games/>.
const game = process.env.GAME ?? 'sandbox-demo';
if (!existsSync(fromRoot(`./games/${game}/index.html`))) {
  throw new Error(`Jeu introuvable : games/${game}/index.html`);
}

export default defineConfig({
  root: fromRoot(`./games/${game}`),
  // Chemins relatifs : le build fonctionne aussi bien à la racine que dans un sous-dossier.
  base: './',
  cacheDir: fromRoot('./node_modules/.vite'),
  resolve: {
    // Correspondance exacte : `@engine/quoi-que-ce-soit` ne se résout pas.
    alias: [{ find: /^@engine$/, replacement: fromRoot('./engine/index.ts') }],
  },
  optimizeDeps: {
    // Déclarés d'avance : une découverte tardive rechargerait la page en pleine capture.
    include: [
      'three',
      'three/webgpu',
      'three/tsl',
      'three/addons/controls/OrbitControls.js',
      'three/addons/controls/TransformControls.js',
      'three/addons/lights/SunLight.js',
      'three/addons/lights/SunLightNode.js',
      'three/addons/loaders/GLTFLoader.js',
      'three/addons/loaders/HDRLoader.js',
      'three/addons/objects/SkyMesh.js',
      'three/addons/tsl/display/BloomNode.js',
      'three/addons/tsl/display/GTAONode.js',
      'three/addons/tsl/display/SSRNode.js',
      'three/addons/tsl/display/TRAANode.js',
      'three/addons/utils/SkeletonUtils.js',
      '@dimforge/rapier3d-compat',
    ],
  },
  server: { fs: { allow: [fromRoot('.')] } },
  build: {
    outDir: fromRoot(`./dist/${game}`),
    emptyOutDir: true,
    target: 'es2022',
    // Three.js WebGPU pèse près de 1 Mo minifié, et Rapier 4,3 Mo (WASM intégré, chargé à part).
    chunkSizeWarningLimit: 4500,
  },
  plugins: [
    gameConfigReload(),
    pwaServiceWorker(),
    devPage('/studio.html', fromRoot('./studio')),
    devPage('/editor.html', fromRoot('./editor')),
    // `npm run verify` met une bibliothèque d'exemple à la place de assets/.
    assetLibrary(process.env.ASSET_LIBRARY ?? fromRoot('./assets')),
  ],
  test: { root: fromRoot('.'), include: ['tests/**/*.test.ts'] },
});
