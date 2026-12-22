import { describe, expect, it } from 'vitest';
import { InputState } from '../engine/input/input-state.ts';

const DT = 1 / 60;
const create = () =>
  new InputState({ jump: { codes: ['Space'], pad: [0], touch: 'Saut' }, mute: { letter: 'm' }, tps: { codes: ['Digit1'] } });

/** [code, touche] par direction : haut, gauche, bas, droite. */
const LAYOUTS = {
  'ZQSD (AZERTY)': [['KeyW', 'z'], ['KeyA', 'q'], ['KeyS', 's'], ['KeyD', 'd']],
  'WASD (QWERTY)': [['KeyW', 'w'], ['KeyA', 'a'], ['KeyS', 's'], ['KeyD', 'd']],
  Flèches: [['ArrowUp', 'ArrowUp'], ['ArrowLeft', 'ArrowLeft'], ['ArrowDown', 'ArrowDown'], ['ArrowRight', 'ArrowRight']],
} as const;

describe('clavier', () => {
  it.each(Object.entries(LAYOUTS))('%s donne les quatre directions', (_name, keys) => {
    const input = create();
    const moves = keys.map(([code, key]) => {
      expect(input.keyDown(code, key)).toBe(true);
      input.step(DT);
      const { move } = input;
      input.keyUp(code);
      return [move.x, move.y];
    });
    expect(moves).toEqual([[0, 1], [-1, 0], [0, -1], [1, 0]]);
    input.step(DT);
    expect(input.move).toEqual({ x: 0, y: 0 });
  });

  it('garde la même vitesse en diagonale et avec deux touches de même sens', () => {
    const input = create();
    for (const code of ['KeyW', 'ArrowUp', 'KeyD']) input.keyDown(code, '');
    input.step(DT);
    expect(Math.hypot(input.move.x, input.move.y)).toBeCloseTo(1, 6);
    expect(input.move.x).toBeCloseTo(input.move.y, 6);
  });

  it('lit les chiffres sans Maj sur AZERTY et « M » par sa lettre', () => {
    const input = create();
    input.keyDown('Digit1', '&');
    input.keyDown('Semicolon', 'm'); // emplacement du M sur AZERTY
    input.step(DT);
    expect([input.wasPressed('tps'), input.wasPressed('mute')]).toEqual([true, true]);
    expect(input.keyDown('KeyP', 'p')).toBe(false);
  });

  it('ne perd pas un appui bref et ne le signale que pendant un pas', () => {
    const input = create();
    input.keyDown('Space', ' ');
    input.keyDown('Space', ' '); // répétition automatique
    input.keyUp('Space');
    input.step(DT);
    expect([input.wasPressed('jump'), input.isDown('jump')]).toEqual([true, false]);
    input.step(DT);
    expect(input.wasPressed('jump')).toBe(false);
  });

  it('relâche tout quand la fenêtre perd le focus', () => {
    const input = create();
    input.keyDown('KeyW', 'z');
    input.releaseAll();
    input.step(DT);
    expect(input.move).toEqual({ x: 0, y: 0 });
  });
});

describe('manette et tactile', () => {
  const pad = (axes: number[], pressed: number[] = []) => ({
    axes,
    buttons: Array.from({ length: 17 }, (_, index) => pressed.includes(index)),
  });

  it('ignore la dérive du stick et conserve la progressivité', () => {
    const input = create();
    input.setPad(pad([0.1, -0.1, 0, 0]));
    input.step(DT);
    expect(input.move).toEqual({ x: 0, y: 0 });
    input.setPad(pad([0, -0.59, 1, 0]));
    input.step(DT);
    expect(input.move.y).toBeCloseTo(0.5, 6);
    expect(input.look.x).toBeGreaterThan(0);
  });

  it('gère boutons et croix directionnelle', () => {
    const input = create();
    input.setPad(pad([0, 0, 0, 0], [0, 12]));
    input.step(DT);
    expect([input.wasPressed('jump'), input.isDown('jump'), input.move.y]).toEqual([true, true, 1]);
    input.setPad(pad([0, 0, 0, 0], [0]));
    input.step(DT);
    expect([input.wasPressed('jump'), input.isDown('jump'), input.move.y]).toEqual([false, true, 0]);
  });

  it('distribue une seule fois la rotation accumulée', () => {
    const input = create();
    input.addLook(0.1, 0);
    input.addLook(0.2, -0.1);
    input.step(DT);
    expect(input.look.x).toBeCloseTo(0.3, 6);
    input.step(DT);
    expect(input.look).toEqual({ x: 0, y: 0 });
  });
});
