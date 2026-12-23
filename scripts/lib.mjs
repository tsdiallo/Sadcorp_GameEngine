/** Outils partagés par les scripts qui pilotent un navigateur. */
export const WEBGPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--use-webgpu-adapter=swiftshader',
  // Sous Linux sans GPU, Chromium perd le device au premier affichage si SwiftShader ne sert pas partout :
  // avec `--use-angle=vulkan`, le processus GPU du Chromium de Playwright s'arrête.
  ...(process.platform === 'linux'
    ? ['--enable-features=Vulkan', '--use-angle=swiftshader', '--use-vulkan=swiftshader']
    : []),
  // Sous Windows, le « headless shell » de Playwright ne rend aucun adaptateur sans WARP (D3D11 logiciel).
  ...(process.platform === 'win32' ? ['--use-angle=d3d11-warp'] : []),
];

export function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/** Adresse d'un fichier du projet sur le serveur de développement. */
export const devFileUrl = (path) => `/@fs/${path.replaceAll('\\', '/').replace(/^\//, '').split('/').map((part) => (/^[a-z]:$/i.test(part) ? part : encodeURIComponent(part))).join('/')}`;
