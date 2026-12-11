// The content contracts that span more than one file, checked against source only (no build, no browser), so
// they run in `pnpm preflight` before anything is compiled. Everything here is a rule that WAS broken and was
// found by reading, not by a gate -- which is the argument for the gate.
//
//   - every pillar carries the fields all five views render, including the `guide` block the Guide's annotation
//     layer needs (14 of 26 pillars once had none, so 14 spreads lost their marker, pointer and fold label);
//   - `guide.mark` is a literal slice of `rule` in its OWN language, or nothing gets highlighted;
//   - every pillar is sourced or labelled as the guide's own, which is the guide's tenth principle;
//   - themes and the glance table each account for every pillar exactly once;
//   - every role names questions that exist, stays short enough to be worth a chip, and bottoms out in pillars;
//     and every question is claimed by someone (the engineer voice crept in because nobody had to decide);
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
// --- what a pillar brings (`value`, rendered by components/ValueCard.astro). Every pillar has one, a card is all
// four lines, and it may not carry a number: the card restates what the pillar already argues,
// so a figure in it would be a claim with no source beside it. Digits inside `code` (a quoted `fix 2`) are examples.
const VALUE_KEYS = ['team', 'agent', 'notice', 'without'];
for (const list of [en, es]) {
  for (const { f, fm } of list) {
    ok(fm.value && typeof fm.value === 'object', `${f}: no value card; every pillar says what it brings, in both languages`);
    if (!fm.value) continue;
    for (const k of VALUE_KEYS) {
      const v = fm.value[k];
      ok(typeof v === 'string' && v.trim(), `${f}: value.${k} is missing, and a value card is all four lines or none`);
      if (typeof v === 'string') ok(!/\d/.test(v.replace(/`[^`]*`/g, '')), `${f}: value.${k} carries a number (${JSON.stringify(v)}); a value card restates the pillar, so a figure here has no source beside it`);
    }
  }
}
// --- every pillar has a worked case, in both languages; it is a table of two to four rows (the schema holds the sizes)
for (const list of [en, es]) for (const { f, fm } of list) {
  ok(fm.case?.title && Array.isArray(fm.case?.rows), `${f}: no worked case; every pillar shows one situation without it and with it`);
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

// --- who's asking: a role is a shortlist of QUESTIONS, and it only earns a chip by staying short
const roles = data('content/data/roles.yaml');
const pains = data('content/data/pains.yaml');
const painIds = pains.map((p) => p.id);
for (const r of roles) {
  for (const k of ['label', 'who']) ok(typeof r[k] === 'string' && r[k].trim(), `roles.yaml: ${r.id} has no ${k}`);
  for (const id of r.pains ?? []) ok(painIds.includes(id), `roles.yaml: ${r.id} names the question "${id}", which is not in pains.yaml`);
  const n = r.pains?.length ?? 0;
  ok(n >= 3 && n <= 6, `roles.yaml: ${r.id} lists ${n} questions, want 3-6 — fewer is not worth a chip, more is the unfiltered list wearing a label`);
  // the chip narrows questions, but the reader is here for pillars: a role that bottoms out in one or two
  // has mis-picked its questions, however well its label reads.
  const reach = new Set((r.pains ?? []).flatMap((id) => pains.find((p) => p.id === id)?.pillars ?? []));
  ok(reach.size >= 3, `roles.yaml: ${r.id} reaches only ${reach.size} pillars through its questions`);
}
// A question no role claims is still reachable (the "everyone" chip shows every one of them), but it means a
// new pain landed without anyone deciding whose question it is -- which is how the engineer voice crept back in.
for (const id of painIds) ok(roles.some((r) => (r.pains ?? []).includes(id)), `pains.yaml: "${id}" is claimed by no role in roles.yaml — decide who asks it, or say here why nobody does`);

// --- every cross-reference resolves. A driver may name a pillar or a section of the Plain view.
const PAGE_ANCHORS = ['sources', 'problem', 'start', 'principles', 'glance'];
const principles = data('content/data/principles.yaml');
for (const r of principles.rules) {
  ok(r.drivers?.length > 0, `principles.yaml: "${r.title}" names no drivers`);
  for (const d of r.drivers ?? []) {
    ok(ids.includes(d.id) || PAGE_ANCHORS.includes(d.id), `principles.yaml: "${r.title}" drives "${d.id}", which is neither a pillar nor a known section`);
  }
}

// --- plays: every pillar a play names exists, its chain is made of those pillars, and no lookup claims more
// links recovered than the chain has (the meter would overflow, and the drawing would lie)
for (const pl of data('content/data/plays.yaml').plays) {
  for (const id of pl.pillars) ok(ids.includes(id), `plays.yaml: ${pl.id} names "${id}", which is not a pillar`);
  const chain = pl.chain.links.map((c) => c.pillar);
  for (const id of chain) ok(pl.pillars.includes(id), `plays.yaml: ${pl.id}'s chain links "${id}", which the play does not list in pillars`);
  for (const s of pl.question.steps) for (const lane of ['before', 'after']) {
    const got = s[lane]?.got;
    ok(Number.isInteger(got) && got >= 0 && got <= chain.length, `plays.yaml: ${pl.id} step ${s.id} (${lane}) recovers ${got} links, want 0-${chain.length}`);
    ok(typeof s[lane]?.out === 'string' && typeof s[lane]?.says === 'string', `plays.yaml: ${pl.id} step ${s.id} (${lane}) needs out and says`);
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

// --- audit prompts ("prompt: check this repo" in a details file). A reader pastes one into their own agent, so the
// lines that keep that safe and honest are a contract, not a style: it stays read only, ends with a verdict the
// scorecard can use, says "not found" instead of guessing, and names its pillar (by its current name) and page.
// PAGE_URL is filled in at build by src/plugins/rehype.mjs. Short enough to read before pasting.
const AUDIT = ['steering', 'gates', 'commits', 'ci', 'arch'];   // the pillars that ship one; add an id when you add a prompt
const PROMPT_MAX = 12;
const byId = new Map(en.map((p) => [p.fm.id, p.fm]));
const detailsDir = path.join(ROOT, 'content/details');
let prompts = 0;
for (const f of fs.readdirSync(detailsDir).filter((x) => x.endsWith('.mdx')).sort()) {
  const id = /^(?:\d+-)?([\w-]+)\.mdx$/.exec(f)[1];
  const raw = fs.readFileSync(path.join(detailsDir, f), 'utf8');
  const blocks = [...raw.matchAll(/^```\w* title="prompt: check this repo"[^\n]*\n([\s\S]*?)\n```$/gm)].map((m) => m[1]);
  ok(blocks.length === (AUDIT.includes(id) ? 1 : 0), `details/${f}: expected ${AUDIT.includes(id) ? 'one' : 'no'} audit prompt, found ${blocks.length}`);
  for (const b of blocks) {
    prompts++;
    const lines = b.split('\n'); const fm = byId.get(id) ?? {};
    const n = String(fm.n ?? '').padStart(2, '0');
    ok(lines.length <= PROMPT_MAX, `details/${f}: the audit prompt is ${lines.length} lines; keep it to ${PROMPT_MAX} so a reader reads it before pasting`);
    ok(lines.some((l) => l.startsWith('Read only.')), `details/${f}: the audit prompt needs a "Read only." line`);
    ok(lines.includes('Write "not found" instead of guessing, and skip the steps that depend on it.'), `details/${f}: the audit prompt needs the "not found" line`);
    ok(lines.some((l) => /^\d+\. Verdict: enforced, partial or absent\./.test(l)), `details/${f}: the audit prompt needs a numbered "Verdict: enforced, partial or absent." step`);
    ok(lines.at(-1).startsWith(`Source: Lean Agentic Agile, pillar ${n} "${fm.name}": PAGE_URL.`),
      `details/${f}: the audit prompt's last line must be its source: pillar ${n} "${fm.name}" (the current name) and PAGE_URL`);
  }
}
ok(prompts === AUDIT.length, `expected ${AUDIT.length} audit prompts, found ${prompts}`);

// --- the `check` block (src/content.config.ts): how an agent checks a pillar in someone's repo. It is served in
// /pillars/<id>.md, so it must exist in both languages (a missing Spanish one would fall back to English silently),
// and its negative test must stay harmless when the control it tests is missing: never the default branch, a
// force-push or production. The lengths repeat the schema's, so this fails before a build does.
const UNSAFE = /\b(main|master|default branch|force[- ]?push(?:es|ed|ing)?|production|prod)\b|rama (?:principal|por defecto)|producci[oó]n/i;
const unsafeNegative = (s) => UNSAFE.test(s);
// prove the rule fails: if these stop matching, the gate is passing for the wrong reason
for (const bad of ['Push the broken commit to main and watch CI.', 'Force-push a fixture branch.', 'Deploy to production with the flag off.', 'Haz push a la rama principal.'])
  ok(unsafeNegative(bad), `the unsafe-negative rule no longer catches ${JSON.stringify(bad)}`);
ok(!unsafeNegative('On a disposable branch, break one check on purpose and run validate.'), 'the unsafe-negative rule flags a safe negative test');
const LIMITS = { signal: 110, negative: 170, done: 170, owner: 150 };
for (const [list, k, dir] of [[en, 1, 'pillars'], [es, 1.3, 'es/pillars']]) {
  for (const { f, fm } of list) {
    const c = fm.check; const at = `${dir}/${f}`;
    ok(c && typeof c === 'object', `${at}: no check block; every pillar says how an agent checks it, in both languages`);
    if (!c) continue;
    ok(Array.isArray(c.signals) && c.signals.length >= 1 && c.signals.length <= 5, `${at}: check.signals needs 1 to 5 entries`);
    for (const sig of c.signals ?? []) ok(typeof sig === 'string' && sig.length <= Math.round(LIMITS.signal * k), `${at}: a check signal is over ${Math.round(LIMITS.signal * k)} characters: ${JSON.stringify(sig).slice(0, 60)}`);
    for (const key of ['negative', 'done', 'owner']) ok(typeof c[key] === 'string' && c[key].length >= 20 && c[key].length <= Math.round(LIMITS[key] * k), `${at}: check.${key} must be 20 to ${Math.round(LIMITS[key] * k)} characters`);
    ok(!unsafeNegative(c.negative ?? ''), `${at}: check.negative names the default branch, a force-push or production; keep it to a fixture or a disposable repo`);
    // who runs the test; a person-run check carries what that person needs, quoted from the pillar's own detail file
    const agent = c.agent ?? (list === es ? en.find((e) => e.fm.id === fm.id)?.fm.check?.agent : undefined) ?? 'observe';
    ok(['observe', 'ask', 'human'].includes(agent), `${at}: check.agent must be observe, ask or human`);
    if (list === es) ok(c.agent === undefined, `${at}: check.agent is not text; set it in the English file only`);
    if (agent === 'human') {
      const steps = c.steps ?? [];
      ok(steps.length > 0, `${at}: a check a person runs needs steps, so they don't need the full page`);
      const detail = fs.readFileSync(path.join(ROOT, 'content', dir.replace('pillars', 'details'), f), 'utf8');
      for (const st of steps) {
        const m = /^(.+?\?) (.+)$/.exec(st);
        ok(m && detail.includes(`**${m[1]}**`) && detail.includes(m[2]), `${at}: check step ${JSON.stringify(st.slice(0, 50))} is not "Question? Answer" quoted from ${dir.replace('pillars', 'details')}/${f}`);
      }
    } else ok(c.steps === undefined, `${at}: check.steps is only for a check a person runs (agent: human)`);
  }
}

console.log(`content: ${ids.length} pillars, ${themes.length} themes, ${roles.length} roles, ${painIds.length} questions, ${principles.rules.length} principles, ${prompts} prompts, ${checks} checks, ${fails.length} problems`);
fails.slice(0, 30).forEach((f) => console.log(' ✗ ' + f));
process.exit(fails.length ? 1 : 0);
