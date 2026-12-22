# Contributing

Thank you for being here! *Tu peux écrire tes issues, tes pull requests et ton code en français comme en anglais.*

Not sure where to start? Look for [`good first issue`](https://github.com/tsdiallo/Sadcorp_GameEngine/labels/good%20first%20issue), or take one of the ideas below. For a large change, [open an issue](https://github.com/tsdiallo/Sadcorp_GameEngine/issues/new/choose) first, so that nobody works for nothing.

## Good first contributions

| Idea | Where | What you need |
| --- | --- | --- |
| Tell us how the demo runs on your machine | `npm run autoplay -- --gpu`, then an issue with `artifacts/autoplay/metrics.json` | A graphics card |
| Add a terrain or lighting preset | `engine/level/presets.ts` and the matching list in `engine/level/level.schema.json` | An eye for landscapes |
| Translate the guide into English | `docs/guide.md` | French and English |
| Translate the editor into English | `editor/` | French, English, a little TypeScript |
| Make a small game | `games/` | Curiosity |

## Set up

You need Node 22.18 or newer and a browser with WebGPU.

```sh
git clone https://github.com/<you>/Sadcorp_GameEngine.git   # your fork
cd Sadcorp_GameEngine
npm install
npx playwright install chromium   # once, for npm run verify
npm run dev
```

## Make your change

1. Create a branch from `main`.
2. Make one change at a time. Two small pull requests are easier to review than one big one.
3. Check it as you go:

   ```sh
   npm run check:boundaries && npm test && npm run build   # under a minute
   npm run verify                                          # about 10 minutes, in a real browser
   ```

   Run `verify` if you touch rendering, input, physics or the editor. Its screenshots land in `artifacts/verify/`.
4. Open the pull request and show your proof: a screenshot, a clip (press C in the demo) or the command output.

The automated checks run on every pull request. If one fails and you don't see why, just ask in the pull request.

## Rules of the code

- **The engine knows no game.** `engine/` never contains code for one game, and games import only `@engine`. `npm run check:boundaries` fails otherwise.
- **The simulation is deterministic.** Game logic goes in `update`, which always runs at 60 Hz. The autopilot must end at the same place at any frame rate.
- **Settings live in data.** World settings go in `level.json`, feel settings in `config.json`. Both are validated.
- **Heights are above the ground**, distances in metres, angles in degrees.
- **Free what you create.** Anything holding GPU memory has a `dispose`.
- **Strict TypeScript, few dependencies.** Discuss a new runtime dependency in an issue first.
- **Comments say why, not what.** Existing ones are in French; yours can be in English.
- **New behaviour comes with a test.** Never disable a test to make the build pass.

## Assets

Send only files you made or that are free to redistribute (CC0, or CC BY with credit), and say where they come from. Check a model with `npm run check-asset -- model.glb`.

## Security

Found a vulnerability? Don't open an issue: follow the [security policy](SECURITY.md).

By contributing, you agree that your work is published under the project's [MIT license](LICENSE).
