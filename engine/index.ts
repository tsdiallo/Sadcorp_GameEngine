/**
 * API publique du moteur : le seul module qu'un jeu a le droit d'importer.
 * Règle vérifiée par `npm run check:boundaries`.
 */
export { loadAsset } from './assets/load-asset.ts';
export type { LoadAssetOptions } from './assets/load-asset.ts';
export { readCatalog } from './assets/catalog.ts';
export type { CatalogAsset } from './assets/catalog.ts';
export type { AssetLod, AssetOptions, GameAsset } from './assets/build-asset.ts';
export type { Collider, ColliderKind, Point3 } from './assets/collider.ts';
export { loadHdri } from './assets/load-hdri.ts';
export type { Hdri } from './assets/load-hdri.ts';
export { AssetError } from './assets/glb.ts';
export type { AssetErrorCode } from './assets/glb.ts';
export { createConfig } from './config/config.ts';
export type { Config } from './config/config.ts';
export { ConfigError, field, parseConfig } from './config/schema.ts';
export type { Infer, Schema } from './config/schema.ts';
export type { ClipRecorder, ClipRecorderOptions } from './capture/clip-recorder.ts';
export type { AutoplayCue, AutoplayOptions, AutoplaySummary } from './core/autoplay.ts';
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
  TerrainOptions,
} from './physics/physics.ts';
export { VEHICLE_TUNING } from './physics/vehicle.ts';
export type {
  Vehicle,
  VehicleControls,
  VehicleOptions,
  VehicleTuning,
  VehicleWheel,
} from './physics/vehicle.ts';
export { EMPTY_LEVEL, formatLevel, LEVEL_VERSION, LevelError, parseLevel } from './level/format.ts';
export type { CapturedLight } from './lighting/capture-light.ts';
export type { LightmapData } from './lighting/lightmap.ts';
export type { LevelData, LevelObjectData, LevelPathData, LevelTriggerData, Vec2, Vec3, VegetationZoneData } from './level/format.ts';
export { lightingSettings, terrainSettings } from './level/level.ts';
export type { Level, LevelObject, LevelSpawn, TriggerEvent } from './level/level.ts';
export { readLevel, watchLevel } from './level/load-level.ts';
export type { LoadLevelOptions } from './level/load-level.ts';
export { LIGHTING_PRESETS, TERRAIN_PRESETS } from './level/presets.ts';
export type { LightingPreset, TerrainPreset } from './level/presets.ts';
export { createNoise, createRandom } from './world/random.ts';
export type { Noise } from './world/random.ts';
export { createTerrainGeometry, splitTerrain } from './world/terrain/geometry.ts';
export type { TerrainShape } from './world/terrain/geometry.ts';
export type { GroundSample, TerrainPath } from './world/terrain/heightmap.ts';
export { createPath } from './world/terrain/path.ts';
export type { Path, PathOptions, PathPoint } from './world/terrain/path.ts';
export { TERRAIN_DEFAULTS } from './world/terrain/terrain.ts';
export type { Terrain, TerrainSettings } from './world/terrain/terrain.ts';
export type { Clearing, Habitat } from './world/vegetation/placement.ts';
export { createSteppePlants } from './world/vegetation/plants.ts';
export type { PlantSpecies } from './world/vegetation/plants.ts';
export { VEGETATION_DEFAULTS } from './world/vegetation/vegetation.ts';
export type { Vegetation, VegetationOptions, VegetationSettings, VegetationZone } from './world/vegetation/vegetation.ts';
export { ATMOSPHERE_LOW_SUN } from './render/atmosphere.ts';
export type { Atmosphere, AtmosphereSettings } from './render/atmosphere.ts';
export { POST_PROCESS_DEFAULTS } from './render/post-process.ts';
export type { PostProcess, PostProcessSettings, ToneMappingName } from './render/post-process.ts';
export { keepScreenData } from './render/screen-data.ts';
export { applySurfaces, createSurfaceMaterial } from './render/surface-material.ts';
export type { SurfaceOptions } from './render/surface-material.ts';
export type { SurfaceKind } from './render/surface-maps.ts';
export { Puffs } from './render/puffs.ts';
export type { Puff, PuffsOptions } from './render/puffs.ts';
/** Souris et poignées d'édition, pour les outils. Un jeu qui ne les importe pas ne les embarque pas. */
export { OrbitControls } from 'three/addons/controls/OrbitControls.js';
export { TransformControls } from 'three/addons/controls/TransformControls.js';
export { createAssetGallery } from './ui/asset-gallery.ts';
export { registerServiceWorker } from './pwa/register.ts';

/** Three.js (build WebGPU), réexporté pour que tous les jeux partagent la version du moteur. */
export * as THREE from 'three/webgpu';
/** Langage de shaders de Three.js, pour les matériaux propres à un jeu. */
export * as TSL from 'three/tsl';
