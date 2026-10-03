// Proves the decoration layer is separable: copy the project to a temp dir, delete flourish.css and flourish.ts,
// build, and check the Guide is still complete and comes out as a standard page (notes are otherwise always on).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as cheerio from 'cheerio';
import { projectCopy, ASTRO_BIN } from './project-copy.mjs';

const copy = projectCopy('noflourish');
const tmp = copy.dir;
try {
  fs.rmSync(path.join(tmp, 'src/styles/flourish.css')); fs.rmSync(path.join(tmp, 'src/scripts/flourish.ts'));
  execFileSync(process.execPath, [ASTRO_BIN, 'build'], { cwd: tmp, env: copy.env, stdio: 'pipe' });
  const $ = cheerio.load(fs.readFileSync(path.join(tmp, 'dist/guide/index.html'), 'utf8'));
  const fails = [];
  if ($('article.spread').length !== 26) fails.push(`expected 26 spreads, got ${$('article.spread').length}`);
  if ($('[data-flourish-set]').length) fails.push('there should be no notes switch');
  if (!/setAttribute\('data-flourish','off'\)/.test($.html())) fails.push('without the layer the page should say data-flourish=off');
  const css = fs.readdirSync(path.join(tmp, 'dist/_astro')).filter((f) => f.endsWith('.css')).map((f) => fs.readFileSync(path.join(tmp, 'dist/_astro', f), 'utf8')).join('\n');
  if (/data-flourish=["']on["']/.test(css)) fails.push('flourish CSS is still in the bundle');
  console.log(fails.length ? `flourish removable: ${fails.length} problems` : 'flourish removable: ok (built without flourish.css/flourish.ts; 26 spreads, standard page without the layer)');
  fails.forEach((f) => console.log(' ✗ ' + f));
  process.exitCode = fails.length ? 1 : 0;
} catch (e) {
  console.log('flourish removable: build failed without the layer\n' + (e.stdout?.toString() || '') + (e.stderr?.toString() || e.message));
  process.exitCode = 1;
} finally { copy.remove(); }
