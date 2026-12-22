import { describe, expect, it } from 'vitest';
import { ConfigError, field, parseConfig } from '../engine/config/schema.ts';

const schema = {
  physics: { gravity: field.number(-100, 0) },
  camera: { mode: field.choice('tps', 'chase') },
  sun: field.color(),
  shadows: field.boolean(),
};
const valid = { physics: { gravity: -20 }, camera: { mode: 'tps' }, sun: '#FFe2b8', shadows: true };

const problems = (raw: unknown): readonly string[] => {
  try {
    parseConfig(schema, raw);
    return [];
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as ConfigError).problems;
  }
};

describe('config.json', () => {
  it('accepte une configuration valide', () => {
    expect(parseConfig(schema, valid)).toEqual(valid);
  });

  it('signale tous les problèmes, avec leur chemin', () => {
    expect(problems({ physics: { gravty: 1, gravity: 5 }, camera: { mode: 'fps' }, sun: 'red' })).toEqual([
      'physics.gravty : réglage inconnu',
      'physics.gravity : 5 est hors limites (-100 à 0)',
      'camera.mode : une de ces valeurs attendue : tps, chase',
      'sun : couleur « #rrggbb » attendue',
      'shadows : réglage manquant',
    ]);
  });

  it.each([null, [], 3])('refuse %j à la racine', (raw) => {
    expect(problems(raw)[0]).toBe('racine : groupe de réglages attendu');
  });
});
