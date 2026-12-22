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
    player: {
      speed: field.number(0, 40),
      acceleration: field.number(1, 500),
      jumpHeight: field.number(0, 20),
    },
    shock: {
      force: field.number(0, 100),
      radius: field.number(0, 40),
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
    lighting: {
      background: field.color(),
      skyColor: field.color(),
      skyIntensity: field.number(0, 20),
      sunColor: field.color(),
      sunIntensity: field.number(0, 20),
    },
    audio: { volume: field.number(0, 1) },
  },
  raw,
);
