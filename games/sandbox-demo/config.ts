import { createConfig, field } from '@engine';
import raw from './config.json';

const camera = {
  distance: field.number(1, 60),
  pitch: field.number(-15, 80),
  fov: field.number(20, 110),
  followHz: field.number(0.1, 20),
};

/**
 * Ressenti du jeu : `config.json`, avec ses limites. Modifiable en direct pendant `npm run dev`.
 * Le terrain, la lumière, les plantes et les objets sont dans `public/level.json`.
 */
export const config = createConfig(
  {
    physics: { gravity: field.number(-100, 0) },
    car: {
      topSpeed: field.number(1, 80),
      acceleration: field.number(1, 40),
      braking: field.number(1, 60),
      steerAngle: field.number(5, 60),
      grip: field.number(0.1, 3),
      drift: field.number(0, 1),
      suspensionHz: field.number(0.8, 6),
    },
    impact: {
      minSpeed: field.number(0, 40),
      hitstopMs: field.number(0, 500),
      shakeIntensity: field.number(0, 1),
      shakeMs: field.number(0, 3000),
    },
    camera: {
      mode: field.choice('tps', 'topdown', 'chase'),
      sensitivity: field.number(0.1, 5),
      tps: camera,
      topdown: camera,
      chase: camera,
    },
    image: {
      exposure: field.number(0.05, 5),
      toneMapping: field.choice('aces', 'agx', 'neutral'),
      contrast: field.number(0.5, 2),
      saturation: field.number(0, 2),
      bloomStrength: field.number(0, 2),
      bloomRadius: field.number(0, 1),
      bloomThreshold: field.number(0, 20),
      ambientOcclusion: field.number(0, 1),
      contactShadows: field.number(0, 1),
      reflections: field.number(0, 1),
      motionBlur: field.number(0, 2),
      sharpness: field.number(0, 1),
      vignette: field.number(0, 1),
      grain: field.number(0, 1),
    },
    dust: { color: field.color(), opacity: field.number(0, 1) },
    audio: { volume: field.number(0, 1) },
  },
  raw,
);
