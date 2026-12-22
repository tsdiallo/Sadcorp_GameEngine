/**
 * API publique du moteur : le seul module qu'un jeu a le droit d'importer.
 * Règle vérifiée par `npm run check:boundaries`.
 */
export { loadAsset } from './assets/load-asset.ts';
export type { AssetLod, AssetOptions, GameAsset } from './assets/build-asset.ts';
export type { Collider, ColliderKind, Point3 } from './assets/collider.ts';
export { AssetError } from './assets/glb.ts';
export type { AssetErrorCode } from './assets/glb.ts';
export { createConfig } from './config/config.ts';
export type { Config } from './config/config.ts';
export { ConfigError, field, parseConfig } from './config/schema.ts';
export type { Infer, Schema } from './config/schema.ts';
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
export type { AudioManager, PlayOptions, ToneOptions } from './feel/audio.ts';
export { CAMERA_PRESETS } from './feel/camera-rig.ts';
export type { CameraMode, CameraPreset, CameraRig, CameraRigOptions, CameraTarget } from './feel/camera-rig.ts';
export { ease } from './feel/easing.ts';
export type { EasingFunction } from './feel/easing.ts';
export type { Feel } from './feel/feel.ts';
export { Spring } from './feel/spring.ts';
export type { GpuProfile, QualitySettings, QualityTier } from './gpu/quality.ts';
export type { Input, InputOptions } from './input/input.ts';
export type { ActionBinding, Axis2 } from './input/input-state.ts';
export type {
  BodyOptions,
  Impact,
  Physics,
  PhysicsBody,
  PhysicsOptions,
  RayHit,
  RayOptions,
} from './physics/physics.ts';
export { registerServiceWorker } from './pwa/register.ts';

/** Three.js (build WebGPU), réexporté pour que tous les jeux partagent la version du moteur. */
export * as THREE from 'three/webgpu';
