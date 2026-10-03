// The source-only gates, run before anything is built. These read content/ (and, for the fallback cases,
// src/lib/data.ts) and never look at dist/, so nothing about them needs a build, a server or a browser. They
// used to ride along in e2e's `verify` lane, where a 0.3s answer arrived behind a 4s build and ~90s of browser
// work -- a stale translation stamp is knowable before the first file is compiled, and waiting 90s to be told so
// is the whole of the cost. Here they are the first thing `pnpm validate` runs.
//
// They are independent (different files, no shared state, no build), so they run at the same time and ALL
// report: a chain that stops at the first failing STEP should still tell you everything that step already knows,
// or you fix one source problem only to be handed its sibling on the next 90s run.
import path from 'node:path';
import { spawn } from 'node:child_process';

// Order here is report order, not run order. Everything in this list must be source-only: a gate that needs
// dist/ belongs in e2e.mjs, which serves a snapshot of it.
const GATES = ['verify-i18n', 'verify-story', 'verify-content', 'verify-worker'];

const run = (gate) => new Promise((resolve) => {
  const child = spawn(process.execPath, [path.join(import.meta.dirname, `${gate}.mjs`)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';                                              // buffered whole: two interleaved gates are unreadable
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  // no exit code of its own means the gate died before it could report: treat a crash as a failure, never a pass
  child.on('close', (code) => resolve({ gate, code, out: out.trimEnd(), crashed: code === null }));
});

const T0 = Date.now();
const results = await Promise.all(GATES.map(run));
for (const r of results) {
  console.log(r.out ? r.out.split('\n').map((l) => '  ' + l).join('\n') : `  ${r.gate}: said nothing`);
  if (r.crashed || (r.code !== 0 && !r.out)) console.log(`  ✗ ${r.gate}: exited ${r.code} without reporting`);
}
const failed = results.filter((r) => r.code !== 0);
console.log(`\npreflight: ${GATES.length} source gates, ${failed.length} failed  [${((Date.now() - T0) / 1000).toFixed(1)}s]`);
if (failed.length) console.log(`${failed.map((r) => r.gate).join(', ')} -- nothing has been built yet, so fix the source above and run again`);
process.exit(failed.length ? 1 : 0);
