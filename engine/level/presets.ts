import type { AtmosphereSettings } from '../render/atmosphere.ts';
import type { TerrainSettings } from '../world/terrain/terrain.ts';

export type TerrainPreset = 'steppe' | 'plaine' | 'collines' | 'canyon';
export type LightingPreset = 'soleil-rasant' | 'midi' | 'couvert' | 'crepuscule';

interface Named {
  readonly label: string;
}

/** Reliefs prêts à l'emploi. Les niveaux les citent par leur nom : en changer un change tous ces niveaux. */
export const TERRAIN_PRESETS: Readonly<Record<TerrainPreset, Named & { readonly settings: Omit<TerrainSettings, 'seed'> }>> = {
  steppe: {
    label: 'Steppe',
    settings: {
      size: 440, segments: 180, amplitude: 9, scale: 70, maxSlope: 34, rockSlope: 24, edgeHeight: 18,
      grassColor: '#a58a48', earthColor: '#9a6646', rockColor: '#8f7762',
    },
  },
  plaine: {
    label: 'Plaine',
    settings: {
      size: 440, segments: 180, amplitude: 2, scale: 110, maxSlope: 14, rockSlope: 24, edgeHeight: 7,
      grassColor: '#8d9048', earthColor: '#8c6a48', rockColor: '#8a7f70',
    },
  },
  collines: {
    label: 'Collines',
    settings: {
      size: 440, segments: 180, amplitude: 19, scale: 95, maxSlope: 32, rockSlope: 31, edgeHeight: 24,
      grassColor: '#7f8a42', earthColor: '#80603f', rockColor: '#85807a',
    },
  },
  canyon: {
    label: 'Canyon',
    settings: {
      size: 440, segments: 220, amplitude: 32, scale: 62, maxSlope: 54, rockSlope: 17, edgeHeight: 34,
      grassColor: '#b08850', earthColor: '#a85f3c', rockColor: '#a4603f',
    },
  },
};

/** Éclairages prêts à l'emploi. */
export const LIGHTING_PRESETS: Readonly<Record<LightingPreset, Named & { readonly settings: AtmosphereSettings }>> = {
  'soleil-rasant': {
    label: 'Soleil rasant',
    settings: {
      sunElevation: 11, sunAzimuth: 58, sunColor: '#ffa860', sunIntensity: 11, skyIntensity: 0.9,
      environmentIntensity: 1, dust: 1.8, visibility: 230, hazeHeight: 45, groundColor: '#9a6a45',
    },
  },
  midi: {
    label: 'Midi',
    settings: {
      sunElevation: 58, sunAzimuth: 35, sunColor: '#fff1dc', sunIntensity: 6.5, skyIntensity: 1,
      environmentIntensity: 0.9, dust: 0.6, visibility: 520, hazeHeight: 60, groundColor: '#8f7a5c',
    },
  },
  couvert: {
    label: 'Couvert',
    settings: {
      sunElevation: 46, sunAzimuth: 20, sunColor: '#dfe5ec', sunIntensity: 1.6, skyIntensity: 0.8,
      environmentIntensity: 1.5, dust: 0.4, visibility: 170, hazeHeight: 70, groundColor: '#77716a',
    },
  },
  crepuscule: {
    label: 'Crépuscule',
    settings: {
      sunElevation: 4, sunAzimuth: -62, sunColor: '#ff7d48', sunIntensity: 7, skyIntensity: 0.55,
      environmentIntensity: 0.8, dust: 3, visibility: 190, hazeHeight: 40, groundColor: '#7a4f45',
    },
  },
};
