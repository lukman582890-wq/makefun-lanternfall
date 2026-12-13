// LANTERNFALL hand-in program (Node 22, standard library only).
//
// Copies this repository's game/ and screenshots/ into the output directory
// and writes dossier.json there with the vendored make.fun library, under
// the same caps the scorer applies. The grader targets /output; locally:
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
//
// Output is deterministic: same repository in, byte-identical dossier out.

import { cpSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError, type DossierCaps } from './vendor/makefun-game.ts';

const repoDir = fileURLToPath(new URL('.', import.meta.url));
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// The scorer's caps for this competition.
const CAPS: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

function copyTree(name: string): number {
  const src = join(repoDir, name);
  if (!existsSync(src)) return 0;
  cpSync(src, join(outDir, name), { recursive: true });
  let count = 0;
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name));
      else count += 1;
    }
  };
  walk(src);
  return count;
}

mkdirSync(outDir, { recursive: true });
const gameFiles = copyTree('game');
const shotFiles = copyTree('screenshots');

try {
  const dossier = buildDossier(outDir, CAPS);
  writeFileSync(join(outDir, 'dossier.json'), dossier);
  const size = statSync(join(outDir, 'dossier.json')).size;
  console.log(
    `main.ts: game/ ${gameFiles} files, screenshots/ ${shotFiles} files, ` +
    `dossier.json ${size} bytes -> ${outDir}`,
  );
} catch (err) {
  if (err instanceof DossierError) {
    console.error(`main.ts: dossier refused (${err.message}); no dossier.json written.`);
    console.error('Check the caps: text 163840 B, screenshots <=4 x 262144 B, game <=993 files / 50331648 B.');
    process.exitCode = 1;
  } else {
    throw err;
  }
}
