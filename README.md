<h1 align="center">Sadcorp GameEngine</h1>

<p align="center">
  <strong>Build beautiful 3D games that start in a browser tab.</strong><br>
  A WebGPU game engine in TypeScript, with physics, procedural worlds and a visual level editor.
</p>

<p align="center"><strong>English</strong> · <a href="README.fr.md">Français</a></p>

<p align="center">
  <a href="https://github.com/tsdiallo/Sadcorp_GameEngine/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/tsdiallo/Sadcorp_GameEngine/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/github/license/tsdiallo/Sadcorp_GameEngine?color=ffb454"></a>
  <a href="CONTRIBUTING.md"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-3fb950"></a>
  <a href="https://github.com/tsdiallo/Sadcorp_GameEngine/issues"><img alt="Open issues" src="https://img.shields.io/github/issues/tsdiallo/Sadcorp_GameEngine"></a>
  <a href="https://github.com/tsdiallo/Sadcorp_GameEngine/commits/main"><img alt="Last commit" src="https://img.shields.io/github/last-commit/tsdiallo/Sadcorp_GameEngine"></a>
  <a href="https://github.com/tsdiallo/Sadcorp_GameEngine/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/tsdiallo/Sadcorp_GameEngine?style=flat&color=ffb454"></a>
</p>
<p align="center">
  <img alt="WebGPU" src="https://img.shields.io/badge/WebGPU-005A9C?logo=webgpu&logoColor=white">
  <img alt="Three.js r188" src="https://img.shields.io/badge/Three.js-r188-black?logo=threedotjs">
  <img alt="TypeScript 7" src="https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white">
  <img alt="Vite 8" src="https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white">
  <img alt="Rapier physics" src="https://img.shields.io/badge/Physics-Rapier-orange">
  <img alt="Installable PWA" src="https://img.shields.io/badge/PWA-offline-5A0FC8?logo=pwa&logoColor=white">
  <img alt="Node 22.18 or newer" src="https://img.shields.io/badge/Node-%E2%89%A5%2022.18-5FA04E?logo=nodedotjs&logoColor=white">
</p>

<p align="center"><img src="docs/images/rally.webp" alt="A rally car speeds across a sunlit savanna and brushes past a stack of crates" width="800"></p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#your-first-game">Your first game</a> ·
  <a href="#level-editor">Level editor</a> ·
  <a href="docs/guide.md">Guide</a> ·
  <a href="#roadmap">Roadmap</a> ·
  <a href="#contributing">Contributing</a>
</p>

The hills, the road, the plants, the light and the crates above all come from one readable `level.json`. Change the seed, and you get another world. Any game loads it with one call.

## Why this engine

- **No install for your players.** A game is a link. It also installs on desktop and mobile, and then runs offline.
- **Data first.** Levels and settings are plain JSON, checked against a strict schema. A human, a script or an AI agent can edit them, and a mistake is explained field by field.
- **It feels good out of the box.** Hit-stop, screen shake, three camera presets, and keyboard, gamepad and touch input are built in.
- **Proven, not promised.** One command plays the game and the editor in a real browser and compares what they produce.

## Features

| Area | What you get |
| --- | --- |
| **Rendering** | WebGPU, HDRI lighting, cascaded shadows, ambient occlusion, contact shadows, screen-space reflections, temporal antialiasing, motion blur, bloom, filmic tone mapping |
| **Worlds** | Seeded terrain with roads carved into it, up to 14,000 plants on screen in at most 15 draw calls |
| **Physics** | Rapier (WebAssembly) at a fixed 60 Hz, vehicles with suspension, colliders deduced from your models |
| **Levels** | Versioned `level.json`, 4 terrain and 4 lighting presets, trigger zones, live reload |
| **Input** | Keyboard on any layout, gamepad, on-screen joystick and buttons |
| **Assets** | Drop in a `.glb`: size, orientation, levels of detail and collider are handled and checked |
| **Tools** | Level editor, asset inspector, contact sheets, autopilot, in-game clip recorder |
| **Quality tiers** | `low`, `medium` and `high`, picked from the GPU, plus adaptive resolution |

## Quick start

You need [Node](https://nodejs.org) 22.18 or newer and a [browser with WebGPU](https://caniuse.com/webgpu).

```sh
git clone https://github.com/tsdiallo/Sadcorp_GameEngine.git
cd Sadcorp_GameEngine
npm install
npm run dev
```

Then open the address shown by Vite:

| Page | What you get |
| --- | --- |
| `/` | The rally demo |
| `/editor.html` | The level editor |
| `/studio.html` | Chambre Noire, the asset inspector |
| `/?auto=1` | A 5-second autopilot run, with its metrics |

Drive with WASD (ZQSD on AZERTY) or the arrow keys, handbrake with Space, change camera with 1, 2 and 3, record a clip with C.

## Your first game

Copy `games/sandbox-demo/` to `games/my-game/`, then replace its `main.ts`. This is a complete game: push the crate to the goal.

```ts
import { startEngine } from '@engine';

void startEngine(document.querySelector<HTMLElement>('#app')!, async (context) => {
  context.createPostProcess();
  const level = await context.loadLevel('./level.json');
  const player = level.tagged('player')[0]!.body!;
  const input = context.createInput({ actions: { jump: { codes: ['Space'], pad: [0], touch: 'Jump' } } });
  context.createCameraRig({ mode: 'tps', target: () => ({ position: player.position }) });

  level.track(player);
  level.onTrigger(({ trigger, entered }) => {
    if (trigger.id === 'goal' && entered) level.reset();
  });

  return {
    update() {
      const { x, y } = input.move;
      player.applyImpulse({ x: -x * 12, y: input.wasPressed('jump') ? 150 : 0, z: y * 12 });
    },
  };
});
```

And its world, `public/level.json`:

```json
{
  "version": 1,
  "name": "My first level",
  "terrain": { "preset": "collines", "seed": 42 },
  "vegetation": { "density": 0.8 },
  "lighting": { "preset": "midi" },
  "spawn": { "position": [0, 0, 0] },
  "objects": [{ "id": "hero", "asset": "./assets/crate.glb", "tag": "player", "position": [0, 1, 0], "mass": 25 }],
  "triggers": [{ "id": "goal", "shape": "box", "position": [0, 0, 20], "size": [8, 4, 2] }]
}
```

Run it with `GAME=my-game npm run dev` (PowerShell: `$env:GAME='my-game'; npm run dev`).

Heights are measured **above the ground**, so nothing sinks or floats when you change the terrain.

## Level editor

<p align="center"><img src="docs/images/editor.jpg" alt="The level editor: a selected crate with its move handle, the list of objects and the settings panel" width="800"></p>

Place your models with the mouse, pick a terrain and a light, then press **Tester le niveau** to play the real game in the page. **Exporter level.json** downloads the file and copies it to your clipboard. The interface is in French for now: [help us translate it](#contributing).

<p align="center"><img src="docs/images/presets.jpg" alt="Four presets on the same track: plain at noon, canyon at dusk, overcast hills, steppe in low sunlight" width="800"></p>

<p align="center"><em>One track, four presets. Only two words change in the file.</em></p>

## How it fits together

```mermaid
flowchart LR
  editor["Level editor<br/>/editor.html"] -->|exports| level[("level.json")]
  agent["You, a script or an AI agent"] -->|edits| level
  schema["level.schema.json"] -.->|validates| level
  level -->|"loadLevel()"| engine
  subgraph engine["engine/"]
    world["Terrain, plants, light"]
    physics["Rapier, 60 Hz"]
    render["WebGPU rendering"]
    input["Input, cameras, feel"]
  end
  engine -->|"@engine"| game["games/&lt;game&gt;/"]
```

| Folder | Content |
| --- | --- |
| `engine/` | The engine. It never contains code from a game |
| `games/` | One standalone app per game |
| `editor/`, `studio/` | Development tools, never shipped to players |
| `scripts/`, `tools/` | Command-line checks and Vite plugins |
| `docs/` | [The full guide](docs/guide.md), in French |

Games only import `@engine`, and the engine never imports a game. `npm run check:boundaries` enforces it.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Development server, with live reload of settings and levels |
| `npm run build` | Type check, then production build in `dist/` |
| `npm run preview` | Serve the build, to try the installed app |
| `npm test` | Unit tests |
| `npm run verify` | Everything: isolation, tests, build, then the game and the editor in a real browser (about 10 minutes without a GPU) |
| `npm run check-asset -- model.glb` | JSON report on a model |
| `npm run contact-sheet -- model.glb` | Six views of a model in one PNG |
| `npm run autoplay -- --gpu` | Measure the frame rate on your GPU |

## Roadmap

The project is young: there is no released version yet, and the API can still change. These are ideas, not promises. Pick one, or [suggest your own](https://github.com/tsdiallo/Sadcorp_GameEngine/issues/new/choose).

- [ ] Playable demo online
- [ ] Guide and editor in English
- [ ] Draw and edit the road inside the level editor
- [ ] More plant species and biomes
- [ ] A second demo game, on foot
- [ ] Frame rates measured on real phones and graphics cards

## Contributing

**You are welcome here, whatever your level.** You don't need to know WebGPU to help:

- **Try it** on your computer or phone and tell us how it runs. We have few measurements on real hardware, so every report counts.
- **Translate** the guide or the editor into English.
- **Build a small game** and tell us where you got stuck.
- **Write code**: a terrain preset is a handful of numbers, and a great first pull request.

The [contributing guide](CONTRIBUTING.md) takes you from the first clone to the pull request. English and French are both fine. Please also read our [code of conduct](CODE_OF_CONDUCT.md).

If you like the project, a star helps others find it.

<a href="https://github.com/tsdiallo/Sadcorp_GameEngine/graphs/contributors"><img alt="Contributors" src="https://contrib.rocks/image?repo=tsdiallo/Sadcorp_GameEngine"></a>

## FAQ

<details>
<summary><strong>The page says WebGPU is unavailable. What can I do?</strong></summary>

Update your browser and your graphics driver, then check [browser support](https://caniuse.com/webgpu). There is no WebGL fallback.
</details>

<details>
<summary><strong>It doesn't start on my phone through my local network.</strong></summary>

WebGPU requires HTTPS or `localhost`. An address such as `http://192.168.x.x` can't work: put the build behind HTTPS.
</details>

<details>
<summary><strong>It's slow. How do I lower the quality?</strong></summary>

Add `?quality=low` to the address, and `&debug` to see the frame rate. If your GPU was given the wrong tier, please open an issue.
</details>

<details>
<summary><strong>Can I sell a game made with it?</strong></summary>

Yes. The MIT license allows commercial use, as long as you keep the copyright notice.
</details>

## Credits

Built on [Three.js](https://threejs.org), [Rapier](https://rapier.rs) and [Vite](https://vite.dev). The `quarry_01` panorama comes from [Poly Haven](https://polyhaven.com/a/quarry_01), CC0.

## License

[MIT](LICENSE) © Thierno Sadou Diallo
