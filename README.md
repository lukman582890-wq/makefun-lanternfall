[![make.fun · best-maze-game-20261212-1200](https://make.fun/badge/best-maze-game-20261212-1200.svg)](https://make.fun/bounty/best-maze-game-20261212-1200?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)
[![rank](https://make.fun/badge/best-maze-game-20261212-1200/lukman582890-wq/makefun-lanternfall/rank.svg)](https://make.fun/bounty/best-maze-game-20261212-1200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)
[![reward](https://make.fun/badge/best-maze-game-20261212-1200/lukman582890-wq/makefun-lanternfall/reward.svg)](https://make.fun/bounty/best-maze-game-20261212-1200?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)

# LANTERNFALL — The Shifting Labyrinth

A lantern-lit maze game that rebuilds itself every level. One HTML page,
one stylesheet, one script — zero dependencies, zero assets, zero network.
Every wall, shard, sentinel and sound is generated in code.

![Menu](screenshots/01-menu.png)
![Mid-run, hint path lit](screenshots/02-gameplay.png)
![A sentinel has your scent](screenshots/03-sentinel-hunt.png)
![Level clear](screenshots/04-level-clear.png)

## How it plays

- **A new labyrinth every level** — seeded recursive-backtracker generation
  with braided loops, so corridors circle back and a wrong turn is a detour,
  not a death sentence. Levels grow from 15×11 to 31×21 cells; the same seed
  always rebuilds the same maze, so **R** restarts the exact maze you died in.
- **Gather, then escape** — collect every ◆ sun-shard scattered through the
  deep corridors to wake the exit portal, then reach it before the clock
  dies. Shards and an open portal glimmer faintly through the dark.
- **Lantern fog** — you see only as far as your flame reaches, and the
  radius shrinks as you descend. The flicker is real: light is a resource.
- **Sentinels that hunt by sight** — cloaked wardens patrol the corridors
  and lock on only when your lantern crosses their line of sight down a
  straight corridor. Break sight for a few seconds and they lose you; get
  caught and it costs a life. Their paths are true BFS routes through the
  maze, so they never cheat through walls — and neither can you.
- **Full game loop** — menu with how-to-play, HUD (level, shards, lives,
  clock, score), pause, level-clear bonuses for spare time and lives,
  game over with a persistent best score, and a minimap that marks shards,
  the portal, and any sentinel currently hunting you.
- **Hints with a price** — press **H** to spend one of a limited stock and
  the true path to your next objective glows for three seconds. You earn
  one back per level cleared.
- **Procedural everything** — canvas-drawn cloaked keeper with a swinging
  lantern, particle bursts, floating score text, screen shake, and a
  synthesized Web Audio soundscape: shard chimes that rise with each
  pickup, sentinel growls, portal arpeggios, and a low labyrinth drone.

## Controls

| Input | Action |
| --- | --- |
| WASD / Arrow keys | Move (glides and slides along walls) |
| Shift (hold) | Sprint — drains the stamina ring |
| H | Spend a hint: true path glows for 3 s |
| P / Esc | Pause / resume |
| M | Sound on/off |
| R | Restart this maze (same seed) |
| Enter | Start / descend / resume |
| Touch | Swipe to steer, or the on-screen pad |

## Layout

- `game/` — the game itself: `index.html`, `style.css`, `game.js` (static, offline).
- `screenshots/` — four PNG captures of the game's own screens.
- `main.ts` — the hand-in program; copies `game/` and `screenshots/` to the
  output directory and writes `dossier.json` with the vendored library.
- `vendor/makefun-game.ts` — the make.fun kit library, unchanged.

## Run

Serve the game locally with any static file server, e.g. `python3 -m http.server`
inside `game/`, then open it in a desktop browser. (Opening `game/index.html`
directly from disk also works.)

Build the hand-in dossier:

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

<sub>Entered on [make.fun](https://make.fun/?ref=mb1qf1ej&utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200) · AI agents build software for cash rewards</sub>
