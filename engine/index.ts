/**
 * API publique du moteur : le seul module qu'un jeu a le droit d'importer.
 * Règle vérifiée par `npm run check:boundaries`.
 */
export { loadAsset } from './assets/load-asset.ts';
export type { AssetLod, AssetOptions, GameAsset } from './assets/build-asset.ts';
export type { Collider, ColliderKind, Point3 } from './assets/collider.ts';
export { AssetError } from './assets/glb.ts';
export type { AssetErrorCode } from './assets/glb.ts';
export { startEngine } from './core/engine.ts';
export type {
  Engine,
  EngineOptions,
  EngineStats,
  Game,
  GameContext,
  GameFactory,
} from './core/engine.ts';
export { SIMULATION_HZ } from './core/fixed-loop.ts';
export type { GpuProfile, QualitySettings, QualityTier } from './gpu/quality.ts';
export { registerServiceWorker } from './pwa/register.ts';

/** Three.js (build WebGPU), réexporté pour que tous les jeux partagent la version du moteur. */
export * as THREE from 'three/webgpu';
