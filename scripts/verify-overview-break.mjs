// Proves the Overview hero equation's build-time guard: `break` on the last equation item splits the result
// into its two painted lines, and the renderer (src/renderers/overview/OverviewPage.astro) throws rather than
// paint a split that drifts from the sentence. This lives here and not in e2e.mjs because the behaviour under
// test IS the build failing: e2e drives a built site, so a case that never produces HTML is invisible to it.
//
// Every case runs against a throwaway copy of the project (scripts/project-copy.mjs), so the real
// content/data/overview.yaml is never written to and an aborted run cannot leave the repo mutated.
//
// Each case is one `astro build`, which makes this the most expensive gate in the repo by a wide margin. It is
// split rather than forked: `--shard k/n` runs every n-th case, and e2e.mjs registers one task per shard so the
// ONE scheduler there balances them against the browser lanes. This script never forks -- a script that
// parallelizes internally while sitting inside a lane the pool budgets as one process is two schedulers
// fighting over one machine. Shards are safe to overlap because each takes its own copy, and each copy has its
// own Astro/Vite cache (see project-copy.mjs); sharing one cache is what used to make parallel builds race.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as yaml from 'js-yaml';
import * as cheerio from 'cheerio';
import { projectCopy, ROOT, ASTRO_BIN } from './project-copy.mjs';

const run = promisify(execFile);
const SRC_YAML = path.join(ROOT, 'content/data/overview.yaml');
const base = yaml.load(fs.readFileSync(SRC_YAML, 'utf8'));
const K = base.hero.equation.at(-1).k;                       // 'Speed the team can see'
const BREAK = base.hero.equation.at(-1).break;               // 'Speed the team'

const fails = [];
const ok = (cond, msg) => { if (!cond) fails.push(msg); };

// --- the cases. `mutate` edits a deep clone of the real yaml; `throws` wants the build to fail with a message
// that matches it (a build that dies for an unrelated reason is not this guard working); `renders` gets the
// painted lines of the result, its accessible name and the copy's own directory, and asserts what the reader
// actually gets. No case is a recorded GAP any more: every shape that used to build and paint wrongly now
// throws by its own cause. A future gap goes back in with `gap: true` and shows up in the summary line.
const last = (o) => o.hero.equation[o.hero.equation.length - 1];
const cases = [
  // the shipped content, as the control: without this the whole file could be passing on broken builds
  { id: 'control', mutate: () => {}, renders: (r, ok) => {
      ok(r.lines.length === 2 && r.lines[0] === BREAK && r.lines.join('') === K && r.name === K,
        `control: the result paints as [${JSON.stringify(BREAK)}, rest] and is named with the unsplit sentence (${JSON.stringify(r)})`); } },
  // no break at all: one line, and the name is still the whole string (the name must not depend on the split)
  { id: 'break absent', mutate: (o) => { delete last(o).break; }, renders: (r, ok) => {
      ok(r.lines.length === 1 && r.lines[0] === K && r.name === K,
        `break absent: the result paints as one line and keeps the whole sentence as its name (${JSON.stringify(r)})`); } },
  // the two-item equation is the guard's own permitted minimum, and at that length .is-sum is :nth-child(2):
  // the torn/taped ADDEND rules must be scoped away from it, or the hero's centrepiece paints with a 3px
  // radius, a 9px offset and a tape strip laid across it. .is-sum resets padding, border, background, shadow
  // and transform, but a reset cannot undo a pseudo-element it never declares, so the CSS is the only place
  // this can be caught -- and cheerio computes no styles, so the assertion reads the stylesheet the built page
  // links. The real yaml ships three items, which is why nothing else in the gate reaches this shape.
  { id: 'equation has two items', mutate: (o) => { o.hero.equation = [o.hero.equation[0], last(o)]; }, renders: (r, ok, cwd) => {
      ok(r.lines.length === 2 && r.lines[0] === BREAK && r.lines.join('') === K && r.name === K,
        `equation has two items: one addend and the result, which still paints as its two lines (${JSON.stringify(r)})`);
      ok(addendCount(cwd) === 1, `equation has two items: the page renders one addend slip beside the sum (got ${addendCount(cwd)})`);
      // read against the MINIFIED output: the build rewrites :nth-child(1) to :first-child and :: to :, so the
      // patterns allow both spellings rather than asserting the source text and passing on a coincidence
      const css = sheets(cwd);
      const taped = /\.ov-eq li:not\(\.is-sum\):nth-child\(2\)::?before/.test(css);
      const loose = /\.ov-eq li:(?:nth-child\(|first-child)/.test(css);
      ok(taped && !loose,
        `equation has two items: the torn/taped addend rules are scoped with :not(.is-sum), so the sum cannot inherit the tape at :nth-child(2) (tape rule scoped: ${taped}, an unscoped .ov-eq li positional rule survives: ${loose})`); } },
  // --- the shapes that must not build
  { id: 'break === k', mutate: (o) => { last(o).break = K; }, throws: 'must be a leading slice of k' },
  { id: 'break longer than k', mutate: (o) => { last(o).break = `${K} and more`; }, throws: 'must be a leading slice of k' },
  { id: 'break is not a prefix', mutate: (o) => { last(o).break = 'Velocity the team'; }, throws: 'must be a leading slice of k' },
  // leading whitespace is reported as "not a leading slice" because that is what it is: ' Speed the team' is
  // not a prefix of 'Speed the team can see'. The prefix test runs first, by design, so the message fits.
  { id: 'break has leading whitespace', mutate: (o) => { last(o).break = ` ${BREAK}`; }, throws: 'must be a leading slice of k' },
  // only-whitespace remainder: the slice is a real prefix, so only the "leave real text behind" test catches it
  { id: 'remainder is whitespace only', mutate: (o) => { last(o).k = `${K}   `; last(o).break = K; }, throws: 'must be a leading slice of k' },
  { id: 'equation has one item', mutate: (o) => { o.hero.equation = o.hero.equation.slice(0, 1); }, throws: 'needs at least two items' },
  { id: 'equation is empty', mutate: (o) => { o.hero.equation = []; }, throws: 'needs at least two items' },
  // --- the four shapes that used to build and paint wrongly. They were recorded here as GAPs with the text a
  // sighted reader actually got (the accessible name stays correct in all four, which is why only the eye
  // caught them); the guard now rejects each by its own cause, and each case asserts that cause's message.
  // An empty break is the one spelling of the mistake that used to be silent: falsy, so it meant "no break".
  { id: "break: ''", mutate: (o) => { last(o).break = ''; }, throws: 'is empty' },
  { id: 'break splits mid-word', mutate: (o) => { last(o).break = 'Speed the te'; }, throws: 'must end on a word boundary' },
  { id: 'break has trailing whitespace', mutate: (o) => { last(o).break = `${BREAK} `; }, throws: 'carries leading or trailing whitespace' },
  { id: 'remainder is punctuation only', mutate: (o) => { last(o).k = `${K}.`; last(o).break = K; }, throws: 'leave real text behind' },
];

// --- `--shard k/n`: every n-th case starting at the k-th (1-based). Round-robin and not a contiguous block,
// because the cases are not equal -- the ones that must BUILD then parse the result cost more than the ones
// that must fail -- and dealing them out keeps the shards within a second of each other.
const ARG = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3)
  ?? (process.argv.indexOf(`--${n}`) > 0 ? process.argv[process.argv.indexOf(`--${n}`) + 1] : null);
const SHARD = ARG('shard');
const [NTH, OF] = SHARD ? SHARD.split('/').map(Number) : [1, 1];
if (!Number.isInteger(NTH) || !Number.isInteger(OF) || OF < 1 || NTH < 1 || NTH > OF) {
  console.log(`overview break guard: --shard must be k/n with 1 <= k <= n, got "${SHARD}"`);
  process.exit(1);
}
const label = OF > 1 ? ` [shard ${NTH}/${OF}]` : '';

// --- one throwaway copy of the project, reused for every case this invocation was handed
const copies = [];
const makeCopy = () => { const c = projectCopy('ovbreak'); copies.push(c); return c; };

const build = async (copy) => {
  try { await run(process.execPath, [ASTRO_BIN, 'build'], { cwd: copy.dir, env: copy.env, maxBuffer: 1 << 24 }); return { built: true, out: '' }; }
  catch (e) { return { built: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}${e.message ?? ''}` }; }
};

const dom = (cwd) => cheerio.load(fs.readFileSync(path.join(cwd, 'dist/overview/index.html'), 'utf8'));
const painted = (cwd) => {
  const $ = dom(cwd);
  const k = $('#what .ov-eq .is-sum .k');
  return { lines: k.children('span').toArray().map((s) => $(s).text()), name: k.attr('aria-label'), role: k.attr('role') };
};
const addendCount = (cwd) => dom(cwd)('#what .ov-eq > li:not(.is-sum)').length;
// the stylesheets the built page actually links, concatenated: a selector question is a CSS question, and
// the only honest place to ask it is the CSS that shipped, not the source file it was authored in
const sheets = (cwd) => {
  const $ = dom(cwd);
  return $('link[rel="stylesheet"]').toArray()
    .map((l) => path.join(cwd, 'dist', $(l).attr('href')))
    .filter((f) => fs.existsSync(f))
    .map((f) => fs.readFileSync(f, 'utf8')).join('\n');
};

const exec1 = async (c, copy) => {
  const cwd = copy.dir;
  const data = yaml.load(fs.readFileSync(SRC_YAML, 'utf8'));
  c.mutate(data);
  fs.writeFileSync(path.join(cwd, 'content/data/overview.yaml'), yaml.dump(data));
  const r = await build(copy);
  if (c.throws) {
    ok(!r.built, `${c.id}: the build must fail -- it succeeded instead`);
    ok(!r.built && r.out.includes(c.throws), `${c.id}: the build must fail naming the guard ("${c.throws}"), got: ${r.out.replace(/\s+/g, ' ').slice(0, 220)}`);
    ok(!r.built && r.out.includes('content/data/overview.yaml'), `${c.id}: the failure must point the author at content/data/overview.yaml, got: ${r.out.replace(/\s+/g, ' ').slice(0, 220)}`);
  } else {
    ok(r.built, `${c.id}: the build must succeed, got: ${r.out.replace(/\s+/g, ' ').slice(0, 220)}`);
    if (r.built) { const p = painted(cwd); c.renders(p, ok, cwd); ok(p.role === 'img', `${c.id}: the result stays one mark (role=img), got role=${p.role}`); }
  }
};

try {
  const mine = cases.filter((_, i) => i % OF === NTH - 1);
  if (!mine.length) { console.log(`overview break guard${label}: no cases in this shard (${cases.length} in total)`); process.exit(1); }
  const copy = makeCopy();
  for (const c of mine) await exec1(c, copy);
  const gaps = mine.filter((c) => c.gap).length;
  const of = OF > 1 ? `${mine.length} of ${cases.length} cases` : `${mine.length} cases`;
  console.log(fails.length
    ? `overview break guard${label}: ${fails.length} problems (${of})`
    : `overview break guard${label}: ok (${of}: ${mine.filter((c) => c.throws).length} must not build, ${mine.length - mine.filter((c) => c.throws).length - gaps} must build, ${gaps} known gaps recorded)`);
  fails.forEach((f) => console.log(' ✗ ' + f));
  process.exitCode = fails.length ? 1 : 0;
} catch (e) {
  console.log(`overview break guard${label}: the harness itself failed\n` + (e.stack || e.message));
  process.exitCode = 1;
} finally {
  // unconditional: a case that aborts mid-build must not leave a copy (or a mutated yaml) behind
  copies.forEach((c) => c.remove());
}
