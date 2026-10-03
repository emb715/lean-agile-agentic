// The content contracts that span more than one file, checked against source only (no build, no browser), so
// they run in `pnpm preflight` before anything is compiled. Everything here is a rule that WAS broken and was
// found by reading, not by a gate -- which is the argument for the gate.
//
//   - every pillar carries the fields all five views render, including the `guide` block the Guide's annotation
//     layer needs (14 of 26 pillars once had none, so 14 spreads lost their marker, pointer and fold label);
//   - `guide.mark` is a literal slice of `rule` in its OWN language, or nothing gets highlighted;
//   - every pillar is sourced or labelled as the guide's own, which is the guide's tenth principle;
//   - themes and the glance table each account for every pillar exactly once;
//   - every principle driver and glance row names something that exists;
//   - every English data file has a Spanish overlay (the Overview had none and the Spanish front door shipped
//     in English; verify-i18n cannot see this, because it walks the overlays that EXIST).
import fs from 'node:fs';
import path from 'node:path';
import * as yaml from 'js-yaml';
import { ROOT } from './i18n-lib.mjs';

const fails = []; let checks = 0;
const ok = (cond, msg) => { checks++; if (!cond) fails.push(msg); };

const readPillars = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.mdx')).sort().map((f) => {
  const raw = fs.readFileSync(path.join(dir, f), 'utf8');
  const m = /^---\n([\s\S]*?)\n---/.exec(raw);
  return { f, fm: yaml.load(m[1]) ?? {} };
});
const data = (rel) => yaml.load(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

const en = readPillars(path.join(ROOT, 'content/pillars'));
const es = readPillars(path.join(ROOT, 'content/es/pillars'));
const ids = en.map((p) => p.fm.id);

// --- every pillar is complete, in both languages
const FIELDS = ['name', 'short', 'blurb', 'rule', 'goal', 'tierLabel'];
for (const { f, fm } of en) {
  for (const k of FIELDS) ok(typeof fm[k] === 'string' && fm[k].trim(), `${f}: ${k} is missing or empty`);
  // The Guide paints a marker phrase, a handwritten pointer at the fold and a written fold label from these.
  // Spread.astro degrades silently without them, so only a gate notices.
  ok(fm.guide && typeof fm.guide === 'object', `${f}: no guide block, so its Guide spread loses the marker, the pointer and the written fold label`);
  for (const k of ['pointer', 'mark', 'fold']) ok(fm.guide?.[k], `${f}: guide.${k} is missing`);
  ok(fm.guide?.why?.label && fm.guide?.why?.text, `${f}: guide.why needs a label and a text`);
  // principle 10, "Sourced, or dropped": a primary source, or labelled as the guide's own proposal.
  ok((fm.sources?.length ?? 0) > 0 || fm.badge, `${f}: no sources and no badge — principle 10 wants a primary source or a label saying it is the guide's own`);
}
// a mark that is not a literal slice of the rule highlights nothing; it must hold in each language separately
for (const list of [en, es]) {
  for (const { f, fm } of list) {
    if (!fm.guide?.mark || !fm.rule) continue;
    ok(fm.rule.includes(fm.guide.mark), `${f}: guide.mark ${JSON.stringify(fm.guide.mark)} is not a literal slice of this file's own rule, so nothing is highlighted`);
  }
}
ok(es.length === en.length, `content/es/pillars has ${es.length} pillars, English has ${en.length}`);

// --- the two groupings must account for every pillar exactly once
const themes = data('content/data/themes.yaml');
const themed = themes.flatMap((t) => t.pillars);
for (const id of ids) ok(themed.filter((x) => x === id).length === 1, `themes.yaml: ${id} appears ${themed.filter((x) => x === id).length} times, want exactly 1`);
for (const id of themed) ok(ids.includes(id), `themes.yaml: "${id}" is not a pillar`);

const glance = data('content/data/glance.yaml');
const rows = glance.rows.map((r) => r.id);
ok(JSON.stringify(rows) === JSON.stringify(ids), `glance.yaml must list every pillar once, in pillar order (got ${rows.length} rows)`);
// A row used to carry a `label` of its own and 16 of 26 had drifted from the pillar they name. The table now
// reads the pillar's `short`, so the field must stay gone rather than quietly come back and drift again.
for (const r of glance.rows) {
  ok(!('label' in r), `glance.yaml: row ${r.id} carries a label again — the table names rows from the pillar's own short, so a label here can only drift from it`);
  for (const k of ['lives', 'enforced', 'prevents']) ok(r[k], `glance.yaml: row ${r.id} has no ${k}`);
}

// --- every cross-reference resolves. A driver may name a pillar or a section of the Plain view.
const PAGE_ANCHORS = ['sources', 'problem', 'start', 'principles', 'glance'];
const principles = data('content/data/principles.yaml');
for (const r of principles.rules) {
  ok(r.drivers?.length > 0, `principles.yaml: "${r.title}" names no drivers`);
  for (const d of r.drivers ?? []) {
    ok(ids.includes(d.id) || PAGE_ANCHORS.includes(d.id), `principles.yaml: "${r.title}" drives "${d.id}", which is neither a pillar nor a known section`);
  }
}

// --- the Spanish site must not fall back to English for a whole file
// mergeLocale falls back key by key, so a missing overlay is invisible at runtime and at build: the page simply
// renders in English. ENGLISH_ONLY is the escape hatch, and wanting one should be a deliberate edit here.
const ENGLISH_ONLY = new Set(['sources.yaml']);     // a list of primary sources: titles and URLs stay as published
for (const f of fs.readdirSync(path.join(ROOT, 'content/data')).filter((x) => x.endsWith('.yaml')).sort()) {
  if (ENGLISH_ONLY.has(f)) continue;
  ok(fs.existsSync(path.join(ROOT, 'content/es/data', f)),
    `content/es/data/${f} is missing, so every key in it falls back to English on the Spanish site. Translate it, or add it to ENGLISH_ONLY in this script with a reason.`);
}

console.log(`content: ${ids.length} pillars, ${themes.length} themes, ${principles.rules.length} principles, ${checks} checks, ${fails.length} problems`);
fails.slice(0, 30).forEach((f) => console.log(' ✗ ' + f));
process.exit(fails.length ? 1 : 0);
