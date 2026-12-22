import { PerspectiveCamera, Vector3 } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { FixedLoop } from '../engine/core/fixed-loop.ts';
import { CameraRig, type CameraMode } from '../engine/feel/camera-rig.ts';
import { ease } from '../engine/feel/easing.ts';
import { Hitstop } from '../engine/feel/hitstop.ts';
import { ScreenShake } from '../engine/feel/screen-shake.ts';
import { Spring } from '../engine/feel/spring.ts';

const DT = 1 / 60;

describe('hitstop', () => {
  it('gèle le nombre de pas demandé, sans additionner deux gels', () => {
    const hitstop = new Hitstop();
    hitstop.trigger(50);
    hitstop.trigger(30);
    expect([1, 2, 3, 4].map(() => hitstop.step())).toEqual([true, true, true, false]);
    expect(() => hitstop.trigger(NaN)).toThrow(RangeError);
  });

  it("fige l'image sans retour en arrière puis reprend sans rattrapage", () => {
    const hitstop = new Hitstop();
    let previous = 0;
    let current = 0;
    let live = 0;
    const loop = new FixedLoop((dt) => {
      if (hitstop.step()) return;
      previous = current;
      current += dt;
      live += 1;
      if (live === 10) hitstop.trigger(50);
    });
    const shown: number[] = [];
    for (let now = 0; now < 600; now += 7) {
      const alpha = hitstop.alpha(loop.advance(now));
      shown.push(previous + (current - previous) * alpha);
    }
    for (let i = 1; i < shown.length; i += 1) {
      const delta = shown[i]! - shown[i - 1]!;
      expect(delta).toBeGreaterThanOrEqual(-1e-9);
      expect(delta).toBeLessThan(0.007 + 1 / 60 + 1e-9); // l'image, plus un pas d'avance à l'impact
    }
    expect(loop.steps - live).toBe(3);
  });
});

describe('screenShake', () => {
  it('décale la caméra pendant le rendu, puis la remet exactement en place', () => {
    const shake = new ScreenShake();
    const camera = new PerspectiveCamera();
    camera.position.set(1, 2, 3);
    shake.trigger(1, 300);
    let moved = 0;
    let last = 1;
    for (let now = 0; now <= 400; now += 16) {
      expect(shake.amplitude).toBeLessThanOrEqual(last);
      last = shake.amplitude;
      shake.during(camera, now, () => {
        moved = Math.max(moved, camera.position.distanceTo(new Vector3(1, 2, 3)));
      });
      expect(camera.position.toArray()).toEqual([1, 2, 3]);
      expect(camera.quaternion.toArray()).toEqual([0, 0, 0, 1]);
    }
    expect(moved).toBeGreaterThan(0.02);
    expect(shake.amplitude).toBe(0);
  });
});

describe('easing et ressort', () => {
  it.each(Object.entries(ease))('%s part de 0, finit à 1 et ignore le hors-limites', (_name, curve) => {
    for (const [t, expected] of [[-1, 0], [0, 0], [1, 1], [2, 1]] as const) expect(curve(t)).toBeCloseTo(expected, 6);
  });

  it('rejoint sa cible, sans dépassement si amorti, et reste stable avec une raideur extrême', () => {
    const spring = new Spring();
    let highest = 0;
    for (let i = 0; i < 120; i += 1) highest = Math.max(highest, spring.step(1, 3, 1, DT));
    expect(spring.value).toBeCloseTo(1, 3);
    expect(highest).toBeLessThanOrEqual(1.0001);
    const stiff = new Spring();
    for (let i = 0; i < 60; i += 1) expect(Math.abs(stiff.step(1, 500, 0.2, DT))).toBeLessThan(3);
  });
});

describe('caméras', () => {
  const setup = (mode: CameraMode, heading = 0, obstacle?: () => number | null) => {
    const camera = new PerspectiveCamera(50, 16 / 9);
    const target = { position: new Vector3(), heading };
    const rig = new CameraRig(camera, { mode, target: () => target, ...(obstacle && { obstacle }) });
    const run = (steps: number) => {
      for (let i = 0; i < steps; i += 1) rig.step(DT);
      rig.apply(1);
    };
    run(1);
    return { camera, target, rig, run };
  };

  it('se place derrière la cible, dans les trois modes', () => {
    expect(setup('tps').camera.position.z).toBeLessThan(-4);
    expect(setup('chase', Math.PI / 2).camera.position.x).toBeLessThan(-5);
    const top = setup('topdown').camera;
    expect(top.position.y).toBeGreaterThan(10);
    expect(top.position.z).toBeGreaterThan(0); // le haut de l'écran est -Z
  });

  it('change de mode à la volée sans saut', () => {
    const { camera, rig, run } = setup('tps');
    for (const mode of ['topdown', 'chase', 'tps'] as const) {
      rig.mode = mode;
      for (let i = 0; i < 90; i += 1) {
        const before = camera.position.clone();
        run(1);
        expect(camera.position.distanceTo(before)).toBeLessThan(1);
      }
    }
    expect(rig.mode).toBe('tps');
  });

  it('tourne par le plus court chemin quand le cap passe de 179° à -179°', () => {
    const { target, rig, run } = setup('chase', Math.PI - 0.02);
    target.heading = -Math.PI + 0.02;
    run(1);
    const start = rig.yaw;
    run(120);
    expect(Math.abs(rig.yaw - start)).toBeLessThan(0.1);
  });

  it('look : vers la droite tourne la vue à droite, vers le haut fait descendre la caméra', () => {
    const { camera, rig, run } = setup('tps'); // regarde vers +Z, donc la droite est -X
    const height = camera.position.y;
    rig.look(0.5, 0.2);
    run(120);
    expect(camera.getWorldDirection(new Vector3()).x).toBeLessThan(-0.3);
    expect(camera.position.y).toBeLessThan(height);
  });

  it('se rapproche devant un mur et élargit le champ en portrait', () => {
    const { camera } = setup('tps', 0, () => 2);
    expect(camera.position.distanceTo(new Vector3(0, 1.4, 0))).toBeLessThan(2);
    const portrait = setup('tps');
    portrait.camera.aspect = 390 / 844;
    portrait.run(1);
    expect(portrait.camera.fov).toBeGreaterThan(70);
  });
});
