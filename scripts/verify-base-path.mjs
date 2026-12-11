// A GitHub project site lives at https://user.github.io/repo/, not at the domain root. Proves the site survives that:
// build a copy with --base /lean-agentic and check that every root-relative link, script, stylesheet, font and redirect
// carries the base and points at a file that exists.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as cheerio from 'cheerio';
import { projectCopy, ASTRO_BIN } from './project-copy.mjs';

const BASE = '/lean-agentic';
const copy = projectCopy('base');
const tmp = copy.dir;
const fails = []; let refs = 0;
try {
  execFileSync(process.execPath, [ASTRO_BIN, 'build', '--site', 'https://example.github.io', '--base', BASE], { cwd: tmp, env: copy.env, stdio: 'pipe' });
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
  // 21 views and looks, plus one page per play in each language (content/data/plays.yaml has ten plays), plus /prompts/.
  if (pages.length !== 42) fails.push(`expected 42 pages, found ${pages.length}`);
  if (!fs.existsSync(path.join(dist, '404.html'))) fails.push('no 404.html for GitHub Pages');
  const sw = cheerio.load(fs.readFileSync(path.join(dist, 'es/guide/index.html'), 'utf8'))('[data-lang="en"]').attr('href');
  if (sw !== `${BASE}/guide/`) fails.push(`the language switch should return to ${BASE}/guide/, got ${sw}`);
  // Text that leaves the site (the digest, the pillar and checks files, the prompts, every copyable prompt in the
  // pages) carries ABSOLUTE links, and they must follow this build's origin and base (src/lib/public-url.mjs):
  // a link to this host without the base, or to any other deploy of the guide, sends an agent to the wrong copy.
  const ORIGIN = 'https://example.github.io'; let abs = 0;
  // another deploy: a known host of this guide (local, preview, the public Pages site), or any host serving one of
  // its own pillar, prompt, checks or guide-anchor paths. Sources (adr.github.io, a vendor's llms.txt) stay external.
  const IDS = fs.readdirSync(path.join(tmp, 'content/pillars')).map((f) => f.replace(/^\d+-|\.mdx$/g, '')).join('|');
  const OTHER_DEPLOY = new RegExp(`^https?://(?:localhost[:/]|127\\.0\\.0\\.1|[\\w.-]+\\.vercel\\.app|emb715\\.github\\.io)|/(?:es/)?(?:pillars/(?:${IDS})\\.md|prompts/(?:base|check|setup)\\.md|checks\\.md|guide/#(?:${IDS}))$`);
  const checkAbs = (from, text) => {
    for (const u of text.match(/https?:\/\/[^\s)<>"'`]+/g) ?? []) {
      if (u.startsWith(ORIGIN + '/') || u === ORIGIN) { abs++; if (!u.startsWith(`${ORIGIN}${BASE}/`)) fails.push(`${from}: "${u}" ignores the base ${BASE}`); }
      else if (OTHER_DEPLOY.test(u)) fails.push(`${from}: "${u}" points at another deploy, not ${ORIGIN}${BASE}`);
    }
  };
  const outward = files.filter((x) => /\.(md|txt)$/.test(x));
  if (outward.length < 3 + 2 * 3) fails.push(`expected the digest, checks and prompt files in the build, found ${outward.length} .md/.txt files`);
  for (const f of outward) checkAbs(path.relative(dist, f), fs.readFileSync(f, 'utf8'));
  for (const f of pages) { const $ = cheerio.load(fs.readFileSync(f, 'utf8')); $('pre code').each((_, e) => checkAbs(path.relative(dist, f), $(e).text())); }
  if (!abs) fails.push(`no absolute link to ${ORIGIN}${BASE}/ found in the digest or the prompts`);
  console.log(fails.length ? `base path: ${fails.length} problems` : `base path: ok (built with --base ${BASE}; ${pages.length} pages, ${refs} root-relative references all carry the base and resolve; ${abs} absolute links in the digest and prompts follow the origin and base)`);
  fails.slice(0, 20).forEach((f) => console.log(' ✗ ' + f));
  process.exitCode = fails.length ? 1 : 0;
} catch (e) {
  console.log('base path: build failed with --base\n' + (e.stdout?.toString() || '') + (e.stderr?.toString() || e.message)); process.exitCode = 1;
} finally { copy.remove(); }
