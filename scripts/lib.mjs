/** Outils partagés par les scripts qui pilotent un navigateur. */
export const WEBGPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--use-webgpu-adapter=swiftshader',
  // Sous Linux sans GPU, Chromium perd le device au premier affichage si Vulkan n'est pas actif partout.
  ...(process.platform === 'linux'
    ? ['--enable-features=Vulkan', '--use-angle=vulkan', '--use-vulkan=swiftshader']
    : []),
];

export function assert(condition, message) {
  if (!condition) throw new Error(message);
}
