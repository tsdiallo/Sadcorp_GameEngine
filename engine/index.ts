/**
 * API publique du moteur : le seul module qu'un jeu a le droit d'importer.
 * Règle vérifiée par `npm run check:boundaries`.
 */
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
