// Shared by verify-i18n and i18n-stamp. A translation is a partial file under content/es/ that mirrors an English one.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as yaml from 'js-yaml';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const hashOf = (raw) => crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12);
export const LOCALES = ['es'];

/** [{ kind, locale, file (translation), en (English counterpart), rel }] for every translation file. */
export function translations(locale = 'es') {
  const out = [];
  for (const kind of ['pillars', 'details', 'pages']) {
    const dir = path.join(ROOT, 'content', locale, kind);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.mdx')).sort()) {
      out.push({ kind, locale, file: path.join(dir, f), en: path.join(ROOT, 'content', kind, f), rel: `${locale}/${kind}/${f}` });
    }
  }
  const dd = path.join(ROOT, 'content', locale, 'data');
  if (fs.existsSync(dd)) for (const f of fs.readdirSync(dd).filter((x) => x.endsWith('.yaml')).sort()) out.push({ kind: 'data', locale, file: path.join(dd, f), en: path.join(ROOT, 'content/data', f), rel: `${locale}/data/${f}` });
  return out;
}

export function splitMdx(raw) {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw);
  return { fm: yaml.load(m[1]) ?? {}, body: m[2], fmRaw: m[1] };
}

/** Everything about an MDX body that a translation must NOT change. */
export function structure(body) {
  const lines = body.split('\n'); const codes = []; const prose = []; let i = 0;
  while (i < lines.length) {
    const open = /^(`{3,})(.*)$/.exec(lines[i]);
    if (!open) { prose.push(lines[i++]); continue; }
    const fence = open[1]; const buf = []; i++;
    while (i < lines.length && lines[i] !== fence) buf.push(lines[i++]);
    codes.push(buf.join('\n')); i++;
  }
  const text = prose.join('\n');
  const tags = [...text.matchAll(/<\/?([A-Z][A-Za-z]*)/g)].map((m) => m[0]).sort();
  const links = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]).concat([...text.matchAll(/href=\\?"([^"\\]+)/g)].map((m) => m[1])).sort();
  const tableRows = prose.filter((l) => /^\s*\|/.test(l)).map((l) => l.split('|').length);
  return {
    codes, tags, links,
    headings: prose.filter((l) => /^#{2,4}\s/.test(l)).map((l) => /^#+/.exec(l)[0]),
    listItems: prose.filter((l) => /^\s*([-*]|\d+\.)\s/.test(l)).length,
    tableRows,
  };
}

/** Quotations in the prose (outside code) of 6+ words. Quotations from sources stay in the original language. */
export function quotes(body) {
  const prose = []; const lines = body.split('\n'); let i = 0;
  while (i < lines.length) {
    const open = /^(`{3,})/.exec(lines[i]);
    if (!open) { prose.push(lines[i++]); continue; }
    i++; while (i < lines.length && lines[i] !== open[1]) i++; i++;
  }
  const text = prose.filter((l) => !/=\{"/.test(l) && !/^\s*<[A-Za-z]+[^>]*="/.test(l)).join('\n'); // props are not prose
  return [...text.matchAll(/"([^"\n]+)"|\u201c([^\u201d\n]+)\u201d/g)].map((m) => m[1] ?? m[2]).filter((q) => q.trim().split(/\s+/).length >= 6);
}
