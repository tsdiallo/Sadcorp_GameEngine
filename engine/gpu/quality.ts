export type QualityTier = 'low' | 'medium' | 'high';

export interface QualitySettings {
  readonly tier: QualityTier;
  /** Plafond du device pixel ratio : principal levier de coût GPU sur mobile. */
  readonly maxPixelRatio: number;
  readonly antialias: boolean;
  /** Côté de la shadow map en pixels ; 0 désactive les ombres. */
  readonly shadowMapSize: number;
  /** Portée des ombres du soleil depuis la caméra, en mètres. */
  readonly shadowDistance: number;
  /** Bords d'ombre adoucis. */
  readonly softShadows: boolean;
  /** Chaîne de post-traitement : anticrénelage temporel, halo, netteté, étalonnage. Sinon, rendu direct. */
  readonly postProcess: boolean;
  /** Échantillons de l'occlusion ambiante, calculée en demi-résolution ; 0 la désactive. */
  readonly occlusionSamples: number;
  /** Pas de recherche des ombres de contact ; 0 les désactive. */
  readonly contactShadowSteps: number;
  /** Échantillons du flou de mouvement ; 0 le désactive. */
  readonly motionBlurSamples: number;
  /** Reflets de la scène elle-même sur les surfaces lisses, en plus de ceux du ciel. */
  readonly screenReflections: boolean;
  /** Plafond du nombre de plantes affichées à la fois. */
  readonly vegetationInstances: number;
  /** Portée des plantes et de leurs niveaux de détail, par rapport au palier `high`. */
  readonly vegetationDistance: number;
}

/** Ce que le navigateur accepte de dire du GPU et de l'appareil. */
export interface GpuProfile {
  readonly vendor: string;
  readonly architecture: string;
  /** Rendu logiciel (pas de GPU matériel). */
  readonly isFallback: boolean;
  readonly isMobile: boolean;
  readonly maxTextureSize: number;
  /** RAM approximative en Go ; absente sur Safari et Firefox. */
  readonly deviceMemoryGb?: number | undefined;
}

export const QUALITY_PRESETS: Readonly<Record<QualityTier, QualitySettings>> = {
  low: {
    tier: 'low',
    maxPixelRatio: 1,
    antialias: false,
    shadowMapSize: 1024,
    shadowDistance: 45,
    softShadows: false,
    postProcess: false,
    occlusionSamples: 0,
    contactShadowSteps: 0,
    motionBlurSamples: 0,
    screenReflections: false,
    vegetationInstances: 2000,
    vegetationDistance: 0.6,
  },
  medium: {
    tier: 'medium',
    maxPixelRatio: 1.5,
    antialias: true,
    shadowMapSize: 2048,
    shadowDistance: 80,
    softShadows: true,
    postProcess: true,
    occlusionSamples: 8,
    contactShadowSteps: 6,
    motionBlurSamples: 6,
    screenReflections: false,
    vegetationInstances: 6000,
    vegetationDistance: 0.8,
  },
  high: {
    tier: 'high',
    maxPixelRatio: 2,
    antialias: true,
    shadowMapSize: 4096,
    shadowDistance: 140,
    softShadows: true,
    postProcess: true,
    occlusionSamples: 16,
    contactShadowSteps: 12,
    motionBlurSamples: 10,
    screenReflections: true,
    vegetationInstances: 14000,
    vegetationDistance: 1,
  },
};

export function isQualityTier(value: unknown): value is QualityTier {
  return value === 'low' || value === 'medium' || value === 'high';
}

/**
 * Choix heuristique : WebGPU n'expose aucune mesure de puissance, seulement une
 * famille de GPU, parfois vide. En cas de doute on retient `medium`.
 */
export function selectQualityTier(gpu: GpuProfile): QualityTier {
  if (gpu.isFallback) return 'low';

  if (gpu.isMobile) {
    const enoughMemory = (gpu.deviceMemoryGb ?? 4) >= 4;
    return enoughMemory && gpu.maxTextureSize >= 8192 ? 'medium' : 'low';
  }

  const architecture = gpu.architecture.toLowerCase();
  switch (gpu.vendor.toLowerCase()) {
    case 'nvidia':
      return /kepler|maxwell/.test(architecture) ? 'medium' : 'high';
    case 'amd':
      return architecture.startsWith('gcn') ? 'medium' : 'high';
    case 'apple':
      return 'high';
    case 'intel':
      if (/hpg|12hp/.test(architecture)) return 'high'; // Arc (carte dédiée)
      return /gen-[789]$/.test(architecture) ? 'low' : 'medium';
    default:
      return 'medium';
  }
}
