import type { GpuProfile } from './quality.ts';

export type WebGpuFailure = 'insecure-context' | 'no-api' | 'no-adapter' | 'no-device';

export type WebGpuDetection =
  | { readonly ok: true; readonly device: GPUDevice; readonly profile: GpuProfile }
  | { readonly ok: false; readonly reason: WebGpuFailure; readonly detail?: string };

/** Champs présents sur Chromium mais absents des types DOM standards. */
type ChromiumNavigator = Navigator & {
  readonly deviceMemory?: number;
  readonly userAgentData?: { readonly mobile: boolean };
};

function isMobileDevice(nav: ChromiumNavigator): boolean {
  if (nav.userAgentData) return nav.userAgentData.mobile;
  // iPadOS se présente comme un Mac : seul l'écran tactile le trahit.
  const isIpad = /Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1;
  return isIpad || /Android|iPhone|iPad|Mobile/.test(nav.userAgent);
}

/** Va jusqu'à l'obtention d'un `GPUDevice` : c'est la seule preuve que WebGPU est utilisable. */
export async function detectWebGpu(): Promise<WebGpuDetection> {
  if (!window.isSecureContext) return { ok: false, reason: 'insecure-context' };

  const nav = navigator as ChromiumNavigator;
  const gpu = nav.gpu as GPU | undefined;
  if (!gpu) return { ok: false, reason: 'no-api' };

  let adapter: GPUAdapter | null;
  try {
    adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  } catch (error) {
    return { ok: false, reason: 'no-adapter', detail: String(error) };
  }
  if (!adapter) return { ok: false, reason: 'no-adapter' };

  try {
    const device = await adapter.requestDevice({
      requiredFeatures: [...adapter.features] as GPUFeatureName[],
    });
    return {
      ok: true,
      device,
      profile: {
        vendor: adapter.info.vendor,
        architecture: adapter.info.architecture,
        isFallback: adapter.info.isFallbackAdapter,
        isMobile: isMobileDevice(nav),
        maxTextureSize: adapter.limits.maxTextureDimension2D,
        deviceMemoryGb: nav.deviceMemory,
      },
    };
  } catch (error) {
    return { ok: false, reason: 'no-device', detail: String(error) };
  }
}
