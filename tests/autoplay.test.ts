import { expect, test } from 'vitest';
import { frameStats, scriptFrames } from '../engine/core/autoplay.ts';
import { InputState } from '../engine/input/input-state.ts';

const CUES = [
  { at: 0.05, hold: ['brake'] },
  { at: 0, move: { x: 0, y: 1 }, press: ['camera'] },
] as const;

test('chaque pas reçoit la séquence en cours, les appuis une seule fois', () => {
  const frame = scriptFrames<'brake' | 'camera'>(CUES);
  expect(frame(0)).toMatchObject({ move: { x: 0, y: 1 }, press: ['camera'], hold: [] });
  expect(frame(2)).toMatchObject({ move: { x: 0, y: 1 }, press: [] });
  expect(frame(3)).toMatchObject({ move: { x: 0, y: 0 }, hold: ['brake'] });
});

test('le pilote ignore le joueur, sauf les actions laissées libres, puis rend la main', () => {
  const input = new InputState<'brake' | 'camera' | 'clip'>({ brake: {}, camera: {}, clip: {} });
  const frame = scriptFrames<'brake' | 'camera' | 'clip'>(CUES, ['clip']);
  let step = 0;
  input.follow(() => (step < 4 ? frame(step++) : null));

  input.press('brake');
  input.press('clip');
  input.step(1 / 60);
  expect([input.wasPressed('brake'), input.wasPressed('clip'), input.wasPressed('camera')]).toEqual([false, true, true]);
  expect(input.move.y).toBe(1);
  for (let i = 0; i < 3; i += 1) input.step(1 / 60);
  expect(input.isDown('brake')).toBe(true);
  input.press('brake');
  input.step(1 / 60);
  expect([input.wasPressed('brake'), input.isDown('brake'), input.move.y]).toEqual([true, false, 0]);
});

test('FPS médian et images les plus lentes', () => {
  expect(frameStats([...Array<number>(18).fill(10), 50, 50])).toEqual({ medianFps: 100, lowFps: 20 });
  expect(frameStats([])).toEqual({ medianFps: 0, lowFps: 0 });
});
