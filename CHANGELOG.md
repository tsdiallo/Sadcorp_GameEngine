# Changelog

Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). No version has been released yet: everything below is on `main`.

## Unreleased

### Added

- Import of CC0 Blender libraries (`npm run import-library`), with a shared `assets/catalog.json` shown as a searchable gallery in the level editor and the asset inspector
- Windows app built with Tauri around the same web build (`npm run build:desktop`), with F11 fullscreen
- Optional light baking with Blender/Cycles (`npm run bake`), a `lightmap` field in `level.json`, and `npm run visual-diff` to measure the distance to a Cycles reference
- Versioned `level.json` format, loaded with one call, and a visual editor at `/editor.html` ([#6](https://github.com/tsdiallo/Sadcorp_GameEngine/pull/6))
- Seeded terrain, instanced vegetation, and a new rendering pipeline: HDRI lighting, cascaded shadows, ambient occlusion, reflections, temporal antialiasing, motion blur ([#5](https://github.com/tsdiallo/Sadcorp_GameEngine/pull/5))
- Rally showcase, deterministic autopilot and video clip recorder ([#4](https://github.com/tsdiallo/Sadcorp_GameEngine/pull/4))
- Rapier physics, game feel, three cameras, keyboard, gamepad and touch input, live-reloaded settings ([#3](https://github.com/tsdiallo/Sadcorp_GameEngine/pull/3))
- `.glb` loader, `check-asset` report and Chambre Noire, the asset inspector ([#2](https://github.com/tsdiallo/Sadcorp_GameEngine/pull/2))
- WebGPU engine core with a fixed 60 Hz step, installable offline as a PWA ([#1](https://github.com/tsdiallo/Sadcorp_GameEngine/pull/1))

### Fixed

- With the `midi` and `couvert` lighting, trees in the sky photo no longer turn into tall green streaks
- On phones, the speed and lap time no longer cover the camera buttons
