// A GitHub project site lives at https://user.github.io/repo/, not at the domain root. Proves the site survives that:
// build a copy with --base /lean-agentic and check that every root-relative link, script, stylesheet, font and redirect
// carries the base and points at a file that exists.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as cheerio from 'cheerio';

const ROOT = path.resolve(import.meta.dirname, '..');
const BASE = '/lean-agentic';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lean-agentic-base-'));
const fails = []; let refs = 0;
try {
  for (const f of ['content', 'src', 'public', 'astro.config.mjs', 'tsconfig.json', 'package.json']) if (fs.existsSync(path.join(ROOT, f))) fs.cpSync(path.join(ROOT, f), path.join(tmp, f), { recursive: true });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(tmp, 'node_modules'));
  execFileSync(process.execPath, [path.join(ROOT, 'node_modules/astro/bin/astro.mjs'), 'build', '--site', 'https://example.github.io', '--base', BASE], { cwd: tmp, stdio: 'pipe' });
  const dist = path.join(tmp, 'dist');
  const exists = (u) => { const p = path.join(dist, decodeURIComponent(u.slice(BASE.length)).split(/[?#]/)[0]); return fs.existsSync(p) && (fs.statSync(p).isFile() || fs.existsSync(path.join(p, 'index.html'))); };
  const check = (from, u) => {
    if (!u || !u.startsWith('/') || u.startsWith('//')) return;          // external, relative or fragment-only
    refs++;
    if (u !== BASE && !u.startsWith(BASE + '/')) fails.push(`${from}: "${u}" ignores the base ${BASE}`);
    else if (!exists(u)) fails.push(`${from}: "${u}" points at nothing in the build`);
  };
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const files = walk(dist); const pages = files.filter((f) => f.endsWith('.html'));
  for (const f of pages) {
    const rel = path.relative(dist, f); const $ = cheerio.load(fs.readFileSync(f, 'utf8'));
    $('[href],[src]').each((_, e) => { check(rel, $(e).attr('href')); check(rel, $(e).attr('src')); });
    const refresh = $('meta[http-equiv="refresh"]').attr('content'); if (refresh) check(rel, refresh.replace(/^\d+;\s*url=/, ''));
    $('script:not([src]):not([type="application/json"])').each((_, s) => { const t = $(s).text(); if (/location\.replace/.test(t) && !t.includes(`"${BASE}"`)) fails.push(`${rel}: the redirect script does not carry the base`); });
  }
  for (const f of files.filter((x) => x.endsWith('.css'))) for (const m of fs.readFileSync(f, 'utf8').matchAll(/url\(\s*["']?([^"')]+)/g)) check(path.relative(dist, f), m[1]);
  if (pages.length !== 11) fails.push(`expected 11 pages, found ${pages.length}`);
  if (!fs.existsSync(path.join(dist, '404.html'))) fails.push('no 404.html for GitHub Pages');
  const sw = cheerio.load(fs.readFileSync(path.join(dist, 'es/guide/index.html'), 'utf8'))('[data-lang="en"]').attr('href');
  if (sw !== `${BASE}/guide/`) fails.push(`the language switch should return to ${BASE}/guide/, got ${sw}`);
  console.log(fails.length ? `base path: ${fails.length} problems` : `base path: ok (built with --base ${BASE}; ${pages.length} pages, ${refs} root-relative references all carry the base and resolve)`);
  fails.slice(0, 20).forEach((f) => console.log(' ✗ ' + f));
  process.exitCode = fails.length ? 1 : 0;
} catch (e) {
  console.log('base path: build failed with --base\n' + (e.stdout?.toString() || '') + (e.stderr?.toString() || e.message)); process.exitCode = 1;
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
