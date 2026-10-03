// A throwaway copy of the project, for a gate that must build something other than the real site: a different
// --base, a deleted decoration layer, a mutated yaml. Three gates needed the same seven lines, so they share
// these instead of drifting apart.
//
// The copy SYMLINKS the real node_modules -- copying it would cost far more than the build it enables -- and
// that symlink is the reason each copy also gets a PRIVATE cache. Astro and Vite default their caches to
// node_modules/.astro and node_modules/.vite, which inside a copy resolve through the symlink to the ONE shared
// pair of directories: two copies building at the same time would write to the same cache. `env` below points
// each copy at its own (astro.config.mjs reads ASTRO_CACHE_DIR / VITE_CACHE_DIR, and leaves the default alone
// when they are unset), which is what makes it safe to run these gates in parallel lanes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const ASTRO_BIN = path.join(ROOT, 'node_modules/astro/bin/astro.mjs');

// public/ is empty in this repo, so a fresh checkout has none -- hence the existence test rather than a plain copy
const COPIED = ['content', 'src', 'public', 'astro.config.mjs', 'tsconfig.json', 'package.json'];

export const projectCopy = (label) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `lean-agentic-${label}-`));
  for (const f of COPIED) if (fs.existsSync(path.join(ROOT, f))) fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'));
  return {
    dir,
    // hand this to execFile/spawn as `env`, or the copy falls back to the shared cache and the isolation is lost
    env: { ...process.env, ASTRO_CACHE_DIR: path.join(dir, '.cache/astro'), VITE_CACHE_DIR: path.join(dir, '.cache/vite') },
    remove: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
};
