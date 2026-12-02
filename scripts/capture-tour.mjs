// Captures the real screenshots the Overview's #how slider shows: the Guide opening on its doors, the
// pain door with two pains ticked, the guided tour running, the Story mid-change, and the Plain view as
// the dense reference. The two door shots are framed the way the Overview's hero CTAs land — "choose
// your own way in" and the four doors at the top, the opened panel under them — so the slide shows the
// reader both what they picked and what else was there.
// Light theme, 1200x800, written to public/tour/ (committed).
// Usage: node scripts/capture-tour.mjs [--keep] — --keep reuses an existing dist/ build instead of rebuilding.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'public/tour');
fs.mkdirSync(OUT, { recursive: true });
let dist = path.join(ROOT, 'dist');
let keep = process.argv.includes('--keep');
if (keep && !fs.existsSync(path.join(dist, 'index.html'))) {
  console.error('--keep: dist/ has no build; rebuilding anyway');
  keep = false;
}
if (keep) {
  const age = Math.round((Date.now() - fs.statSync(dist).mtimeMs) / 60000);
  console.log(`--keep: using the existing dist/ (built ${age} min ago)`);
} else {
  execFileSync(process.execPath, [path.join(ROOT, 'node_modules/astro/bin/astro.mjs'), 'build'], { cwd: ROOT, stdio: 'inherit' });
}
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = path.join(dist, p); if (f.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(dist) || !fs.existsSync(f)) { res.writeHead(404); res.end('nope'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}`;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  // fonts loaded, two frames drawn, no entrance animations waiting: the shot is the settled page
  const settle = (page) => page.evaluate(async () => {
    await document.fonts.ready; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  // wait until the page's own smooth scroll has stopped, so a slow machine never catches a shot mid-flight
  const scrollSettled = async (page) => {
    let last = -1, same = 0;
    for (let i = 0; i < 40 && same < 3; i++) { await page.waitForTimeout(100); const y = await page.evaluate(() => scrollY); same = y === last ? same + 1 : 0; last = y; }
  };

  // 'guide' or 'guide#panel-pain': the hash forms open a door and land on it the way the Overview's hero
  // CTAs do, so the shot is the state a reader arrives in rather than one driven from outside.
  const url = (view) => { const [p, h] = view.split('#'); return `${base}/${p}/${h ? `#${h}` : ''}`; };

  async function shot(name, view, drive) {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 }, colorScheme: 'light', reducedMotion: 'reduce' });
    // the light theme, stored before the first paint the way the control stores it. Clicking the control
    // instead would scroll its corner of the header into view and undo the landing the page just made.
    await ctx.addInitScript(() => { try { localStorage.setItem('lean-agentic-theme', 'light'); } catch { /* storage may be blocked */ } });
    const page = await ctx.newPage();
    await page.goto(url(view), { waitUntil: 'networkidle' });
    await drive(page);
    await settle(page); await scrollSettled(page);
    const file = path.join(OUT, `${name}.png`);
    await page.screenshot({ path: file });
    await ctx.close();
    console.log(`  ${name}.png  ${Math.round(fs.statSync(file).size / 1024)} KB`);
  }

  const dropMap = (page) => page.evaluate(() => document.querySelector('[data-map]')?.remove()); // the 1/27 you-are-here box contradicts nothing here, but overlaps type; gone from the frame

  await shot('doors', 'guide', async () => { /* the guide as it opens: title, lede, the four doors */ });
  // the two door shots keep the landing the deep link gives them: "choose your own way in" and the four
  // doors at the top of the frame, with the panel the reader opened under them. Framing on the panel
  // alone showed the answer with no sight of the question.
  await shot('pains', 'guide#panel-pain', async (page) => {
    await page.check('[data-pain="broken"]');
    await page.check('[data-pain="bigprs"]');
    await dropMap(page);
    await scrollSettled(page); // the spreads re-flow as the filter narrows them
  });
  await shot('tour', 'guide#panel-guided', async (page) => {
    await dropMap(page);
    await scrollSettled(page); // the tour starts on arrival and the marker box settles
  });
  await shot('story', 'story', async (page) => {
    await page.click('[data-mode="full"]');
    await page.evaluate(() => document.querySelector('#zone-deliver').scrollIntoView({ block: 'start' }));
    await dropMap(page);
    await scrollSettled(page); // the strip catches up with the zone you are in
  });
  await shot('plain', 'plain', async () => { /* the dense reference, as it opens */ });

  console.log('tour shots refreshed in public/tour/');
} finally {
  await browser.close(); server.close();
}