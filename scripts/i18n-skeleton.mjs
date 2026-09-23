// Step 1 of translating pillars: write skeletons for translators into .i18n-work/in/.
//   node scripts/i18n-skeleton.mjs steering gates          (pillar ids)
//   node scripts/i18n-skeleton.mjs --tier 1                (every pillar of a tier)
//   node scripts/i18n-skeleton.mjs --page problem
//   node scripts/i18n-skeleton.mjs --detail rollout        (a detail that has no pillar of its own)
// A skeleton is the English file with its translatable frontmatter fields and every code block replaced by a
// placeholder (@@CODE_n@@), so a translator (human or model) cannot alter the code. i18n-assemble.mjs puts it back.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, hashOf, splitMdx } from './i18n-lib.mjs';
import * as yaml from 'js-yaml';

const WORK = path.join(ROOT, '.i18n-work');
const args = process.argv.slice(2);
const list = (dir) => fs.readdirSync(path.join(ROOT, 'content', dir)).filter((f) => f.endsWith('.mdx'));
const idOf = (dir, f) => splitMdx(fs.readFileSync(path.join(ROOT, 'content', dir, f), 'utf8')).fm;
let pillars = [], pages = [], loose = [];
if (args[0] === '--tier') pillars = list('pillars').filter((f) => idOf('pillars', f).tier === Number(args[1]));
else if (args[0] === '--page') pages = list('pages').filter((f) => idOf('pages', f).id === args[1]);
else if (args[0] === '--detail') loose = list('details').filter((f) => idOf('details', f).id === args[1]);
else pillars = list('pillars').filter((f) => args.includes(idOf('pillars', f).id));
if (!pillars.length && !pages.length && !loose.length) { console.error('nothing matched: pass pillar ids, --tier N or --page id'); process.exit(1); }

const KEEP = { pillar: ['tierLabel', 'name', 'short', 'blurb', 'rule', 'goal', 'why', 'detailLabel', 'guide'], detail: ['label'], page: ['eyebrow', 'title', 'callout'] };
fs.mkdirSync(path.join(WORK, 'in'), { recursive: true }); fs.mkdirSync(path.join(WORK, 'out'), { recursive: true }); fs.mkdirSync(path.join(WORK, 'code'), { recursive: true });

function skeleton(dir, f, kind) {
  const raw = fs.readFileSync(path.join(ROOT, 'content', dir, f), 'utf8'); const { fm, body } = splitMdx(raw);
  const codes = []; const lines = body.split('\n'); const out = []; let i = 0;
  while (i < lines.length) {
    const open = /^(`{3,})(.*)$/.exec(lines[i]);
    if (!open) { out.push(lines[i++]); continue; }
    out.push(lines[i]); const fence = open[1]; const buf = []; i++;
    while (i < lines.length && lines[i] !== fence) buf.push(lines[i++]);
    codes.push(buf.join('\n')); out.push(`@@CODE_${codes.length}@@`); out.push(lines[i] ?? fence); i++;
  }
  const keep = Object.fromEntries(KEEP[kind].filter((k) => fm[k] !== undefined).map((k) => [k, fm[k]]));
  const name = path.basename(f, '.mdx');
  fs.writeFileSync(path.join(WORK, 'in', `${name}.${kind}.mdx`), `---\n${Object.keys(keep).length ? yaml.dump(keep, { lineWidth: -1 }) : ''}---\n${out.join('\n')}`);
  fs.writeFileSync(path.join(WORK, 'code', `${name}.${kind}.json`), JSON.stringify({ codes, id: fm.id, hash: hashOf(raw) }));
  return `${name}.${kind}.mdx`;
}
const made = [];
for (const f of pillars) { made.push(skeleton('pillars', f, 'pillar')); if (fs.existsSync(path.join(ROOT, 'content/details', f))) made.push(skeleton('details', f, 'detail')); }
for (const f of pages) made.push(skeleton('pages', f, 'page'));
for (const f of loose) made.push(skeleton('details', f, 'detail'));
console.log(`${made.length} skeleton(s) in .i18n-work/in/:\n  ${made.join('\n  ')}\nTranslate them into .i18n-work/out/ (same names; brief in docs/i18n.md), then run: node scripts/i18n-assemble.mjs`);
