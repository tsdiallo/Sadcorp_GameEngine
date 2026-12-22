import { MeshBasicMaterial, MeshStandardMaterial, Group, Mesh, Texture } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { updateObject } from '../editor/items.ts';
import { EMPTY_LEVEL, LevelError, parseLevel } from '../engine/level/format.ts';
import { applyLightmap, parseLightmap } from '../engine/lighting/lightmap.ts';
import { loadAsset } from '../engine/assets/load-asset.ts';

const LIGHTMAP = { version: 1, model: 'stand.baked.glb', map: 'stand.lightmap.webp', channel: 1, range: 0.8, light: 'midi', heading: 0 };

describe('parseLightmap', () => {
  it('accepte le fichier écrit par bake_cycles.py', () => {
    expect(parseLightmap(LIGHTMAP)).toEqual(LIGHTMAP);
  });

  it.each([
    [{ version: 2 }, 'version'],
    [{ range: 0 }, 'range'],
    [{ channel: 0 }, 'channel'],
    [{ map: '../secret.png' }, 'map'],
    [{ model: 'https://ailleurs/modele.glb' }, 'model'],
  ])('refuse %j en nommant le champ', (change, name) => {
    expect(() => parseLightmap({ ...LIGHTMAP, ...change })).toThrow(`champs invalides : ${name}`);
  });

  it('refuse un contenu qui n\'est pas un objet', () => {
    expect(() => parseLightmap(null)).toThrow('champs invalides');
  });
});

describe('applyLightmap', () => {
  it('garde les réglages du matériau et laisse intact un matériau sans éclairage', () => {
    const paint = new MeshStandardMaterial({ name: 'Peinture', color: '#d92f08', roughness: 0.6 });
    const sign = new MeshBasicMaterial({ name: 'Enseigne' });
    const root = new Group();
    const [wall, door, panel] = [new Mesh(undefined, paint), new Mesh(undefined, paint), new Mesh(undefined, sign)];
    root.add(wall, door, panel);
    const map = new Texture();
    applyLightmap(root, map, { channel: 1, range: 0.8 });

    const baked = wall.material as unknown as MeshStandardMaterial & { isNodeMaterial: boolean; lightMapNode: unknown };
    expect(baked.isNodeMaterial).toBe(true);
    expect(baked).toMatchObject({ name: 'Peinture', roughness: 0.6, lightMap: map });
    expect(baked.color.equals(paint.color)).toBe(true);
    expect(baked.lightMapNode).not.toBeNull();
    expect(door.material).toBe(baked);
    expect(panel.material).toBe(sign);
  });
});

describe('repli sur l\'éclairage dynamique', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('charge le modèle d\'origine si la lightmap manque', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const requested: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      requested.push(url);
      return new Response(null, { status: 404 });
    });
    await expect(loadAsset('/stand.glb', { lightmap: '/stand.lightmap.json' })).rejects.toThrow('Asset introuvable : /stand.glb');
    expect(requested).toEqual(['/stand.lightmap.json', '/stand.glb']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('fichier introuvable'));
    warn.mockRestore();
  });
});

describe('lightmap dans level.json', () => {
  const stand = { id: 'stand', asset: './assets/stand.glb', lightmap: './assets/stand.lightmap.json', position: [0, 0, 0] };

  it('est acceptée pour un décor fixe, refusée pour un objet mobile', () => {
    expect(parseLevel({ ...EMPTY_LEVEL, objects: [stand] }).objects[0]).toEqual(stand);
    expect(() => parseLevel({ ...EMPTY_LEVEL, objects: [{ ...stand, mass: 10 }] })).toThrow(LevelError);
    expect(() => parseLevel({ ...EMPTY_LEVEL, objects: [{ ...stand, lightmap: './assets/stand.json' }] })).toThrow(LevelError);
  });

  it('survit à l\'éditeur, sauf si l\'objet devient mobile', () => {
    const level = parseLevel({ ...EMPTY_LEVEL, objects: [stand] });
    expect(updateObject(level, 'stand', { position: [1, 0, 0] }).objects[0]).toHaveProperty('lightmap', stand.lightmap);
    const moving = updateObject(level, 'stand', { mass: 10 });
    expect(moving.objects[0]).not.toHaveProperty('lightmap');
    expect(() => parseLevel(moving)).not.toThrow();
  });
});
