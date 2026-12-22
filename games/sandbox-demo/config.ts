import { createConfig, field } from '@engine';
import raw from './config.json';

const camera = {
  distance: field.number(1, 60),
  pitch: field.number(-15, 80),
  fov: field.number(20, 110),
  followHz: field.number(0.1, 20),
};

/** Réglages de `config.json`, avec leurs limites. Modifiables en direct pendant `npm run dev`. */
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
    atmosphere: {
      sunElevation: field.number(1, 90),
      sunAzimuth: field.number(-360, 360),
      sunColor: field.color(),
      sunIntensity: field.number(0, 20),
      skyIntensity: field.number(0, 10),
      environmentIntensity: field.number(0, 10),
      dust: field.number(0, 10),
      visibility: field.number(10, 5000),
      hazeHeight: field.number(1, 1000),
      groundColor: field.color(),
    },
    terrain: {
      seed: field.integer(0, 999_999),
      size: field.number(400, 1000),
      segments: field.integer(32, 400),
      amplitude: field.number(0, 40),
      scale: field.number(15, 300),
      maxSlope: field.number(5, 60),
      rockSlope: field.number(5, 60),
      edgeHeight: field.number(0, 40),
      grassColor: field.color(),
      earthColor: field.color(),
      rockColor: field.color(),
    },
    vegetation: { density: field.number(0, 1), wind: field.number(0, 3) },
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
