// A translation may change words and nothing else. This fails when a translated file:
//   - was made from an older English version (sourceHash), or has no English counterpart;
//   - changed the code, the links, the headings, tables, lists or components of the English;
//   - names an unknown key or id in a data overlay, or breaks a rule the renderers rely on (guide.mark inside rule, pointers name contents).
import fs from 'node:fs';
import * as yaml from 'js-yaml';
import path from 'node:path';
import { translations, hashOf, splitMdx, structure, quotes, ROOT } from './i18n-lib.mjs';

const fails = []; let checks = 0;
const eq = (label, a, b) => { checks++; if (JSON.stringify(a) !== JSON.stringify(b)) fails.push(`${label}\n     english   : ${JSON.stringify(a).slice(0, 140)}\n     translated: ${JSON.stringify(b).slice(0, 140)}`); };
const ok = (cond, msg) => { checks++; if (!cond) fails.push(msg); };

// English quotations (6+ words) that are examples, not quotations from a source, and so ARE translated. Everything else stays verbatim.
const exFile = path.join(ROOT, 'content/es/quote-exceptions.yaml');
const EXC = new Set(fs.existsSync(exFile) ? (yaml.load(fs.readFileSync(exFile, 'utf8')) ?? []) : []);
const files = translations('es');
for (const t of files) {
  const rel = t.rel;
  if (!fs.existsSync(t.en)) { fails.push(`${rel}: no English counterpart at ${t.en}`); continue; }
  const enRaw = fs.readFileSync(t.en, 'utf8'); const raw = fs.readFileSync(t.file, 'utf8');
  if (t.kind !== 'data') {
    const en = splitMdx(enRaw); const es = splitMdx(raw);
    ok(es.fm.sourceHash === hashOf(enRaw), `${rel}: made from an older English version (English changed). Review it, then run pnpm i18n:stamp`);
    eq(`${rel}: id`, en.fm.id, es.fm.id);
    const a = structure(en.body), b = structure(es.body);
    for (const k of ['codes', 'tags', 'links', 'headings', 'listItems', 'tableRows']) eq(`${rel}: ${k}`, a[k], b[k]);
    for (const q of quotes(en.body)) if (!EXC.has(q)) ok(es.body.includes(q), `${rel}: quotation from a source must stay in the original: "${q.slice(0, 70)}…"`);
    if (t.kind === 'pillars') {
      const g = es.fm.guide ?? {};
      if (g.mark) ok(es.fm.rule.includes(g.mark), `${rel}: guide.mark "${g.mark}" is not inside the translated rule, so nothing is highlighted`);
      if (g.pointer) ok(!/\b(abajo|arriba|al pie|below|above)\b/i.test(g.pointer), `${rel}: guide.pointer should say what is inside, not a direction ("${g.pointer}")`);
      ok(Boolean(es.fm.name && es.fm.short && es.fm.blurb && es.fm.rule && es.fm.goal), `${rel}: missing name, short, blurb, rule or goal`);
      for (const k of ['why', 'detailLabel', 'value', 'case']) ok((en.fm[k] === undefined) === (es.fm[k] === undefined), `${rel}: ${k} present in only one language`);
    }
  } else {
    const en = yaml.load(enRaw); const es = yaml.load(raw);
    const stamped = /^(?:#\s*)?sourceHash:\s*'?(\w+)/m.exec(raw)?.[1];
    ok(stamped === hashOf(enRaw), `${rel}: ${stamped ? 'made from an older English version (English changed). Review it, then run pnpm i18n:stamp' : 'has no sourceHash. Run pnpm i18n:stamp'}`);
    // every key and every id must exist in the English file (a typo would silently fall back to English)
    const walk = (base, over, p) => {
      if (over === null || over === undefined) return;
      if (Array.isArray(base)) {
        if (!Array.isArray(over)) { fails.push(`${rel}: ${p} should be a list`); return; }
        const byId = base.length > 0 && typeof base[0] === 'object' && base[0] && 'id' in base[0];
        if (!byId) ok(over.length <= base.length, `${rel}: ${p} has more items than English`);
        over.forEach((o, i) => { const b = byId ? base.find((x) => x.id === o?.id) : base[i]; if (b === undefined) fails.push(`${rel}: ${p}[${i}] ${byId ? `id ${o?.id}` : ''} is not in English`); else walk(b, o, `${p}[${i}]`); });
      } else if (typeof base === 'object' && base) {
        for (const k of Object.keys(over)) { if (k === 'sourceHash') continue; if (!(k in base)) fails.push(`${rel}: ${p}.${k} is not in English`); else walk(base[k], over[k], `${p}.${k}`); }
      } else ok(typeof over === typeof base, `${rel}: ${p} changes type`);
    };
    walk(en, es, '$');
  }
}
// The fallback the site relies on when English gains something that is not translated yet.
const { mergeLocale } = await import('../src/lib/data.ts');
eq('merge: a missing field falls back to English', mergeLocale({ a: 'x', b: 'y' }, { a: 'z' }), { a: 'z', b: 'y' });
eq('merge: lists of objects with an id merge by id', mergeLocale([{ id: 1, t: 'a' }, { id: 2, t: 'b' }], [{ id: 2, t: 'B' }]), [{ id: 1, t: 'a' }, { id: 2, t: 'B' }]);
eq('merge: other lists merge by position', mergeLocale([{ t: 'a' }, { t: 'b' }], [{ t: 'A' }]), [{ t: 'A' }, { t: 'b' }]);
eq('merge: a key English lacks is ignored', mergeLocale({ a: 1 }, { a: 2, zz: 3 }), { a: 2 });
eq('merge: nothing translated is English', mergeLocale({ a: [1, 2] }, undefined), { a: [1, 2] });
// coverage: reported, not enforced (an English-only pillar is allowed, and shows the "not translated" tag)
const enPillars = fs.readdirSync(path.join(ROOT, 'content/pillars')).filter((f) => f.endsWith('.mdx'));
const done = new Set(files.filter((t) => t.kind === 'pillars').map((t) => path.basename(t.file)));
const missing = enPillars.filter((f) => !done.has(f));
console.log(`i18n coverage: ${done.size}/${enPillars.length} pillars translated${missing.length ? ` (English only: ${missing.map((f) => f.replace(/\.mdx$/, '')).join(', ')})` : ''}`);
console.log(`i18n: ${files.length} translated files, ${checks} checks, ${fails.length} problems`);
fails.slice(0, 30).forEach((f) => console.log(' ✗ ' + f));
process.exit(fails.length ? 1 : 0);
