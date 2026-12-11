// End-to-end smoke test against the built site (dist/). Drives the locally installed Chrome (no browser download).
// Fails on: any console error/warning, page error, failed or 4xx/5xx request, a broken interaction, an unresolved
// #anchor, horizontal scroll at phone width, or a serious/critical axe violation, on BOTH views.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import * as yaml from 'js-yaml';

const DIST = path.resolve(import.meta.dirname, '../dist');

// ---------------------------------------------------------------- lanes
// The suite is a set of named tasks grouped into domains -- one domain per view, plus `verify` for the sibling
// scripts. With no argument this file is the ORCHESTRATOR: it snapshots dist/ once, then re-runs itself as one
// child process per task, LANES at a time, buffers each child's output and flushes it in registration order.
// With `--lane <id>` it IS a lane: its own HTTP server on its own free port, its own browser, one task.
// `--domain <name>` or `--task <id>` orchestrates a subset -- the fast loop when you are iterating on one view.
// `--group <id>` orchestrates one of the GROUPS below, which is how CI spreads this pool over several runners.
// Lanes share nothing but the read-only dist/ snapshot, so a lane's navigation, storage and console cannot
// reach another's. Splitting is a partition of the work, never a reduction of it: every task any invocation
// skips is a task some other lane runs, and the default run still runs all of them.
const ARG = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : (process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? null); };
const LANE = ARG('lane'), WANT_DOMAIN = ARG('domain'), WANT_TASK = ARG('task'), WANT_GROUP = ARG('group');
// A browser lane is worth more than one core -- it costs a renderer plus a browser process -- so when every
// task here drove a browser, a lane count equal to the core count thrashed: measured on a 10-core machine,
// 4 lanes 84.5s, 5 lanes 79.2s, 6 lanes 66.6s, 7 lanes 71.8s, 8 lanes 77.3s, a knee at 0.6 of the cores.
// That knee moved. Eight of the tasks now run no browser at all (the verify gates and `types`), which are
// cheap to overlap, and the suite became throughput-bound rather than tail-bound once the verify lane was
// split. Re-measured on the same 10-core machine: 6 lanes 94.6s, 8 lanes 75.8s, 10 lanes 72.1s, 12 lanes 72.9s.
// Flat from 10, so the knee is now ~1.0 of the cores. One knob: `--lanes N` or E2E_LANES, for a machine whose
// knee is somewhere else. Re-measure this whenever the browser/non-browser mix changes again.
// An EMPTY E2E_LANES is "unset", not "zero": CI passes it through from an optional workflow input, which is '' by default.
const LANES = Math.max(1, Number(ARG('lanes') ?? (process.env.E2E_LANES || undefined) ?? Math.max(2, os.availableParallelism())));

// `cost` is this task's measured sequential time in ms. It is a scheduling hint and nothing else: the pool
// starts the slowest tasks first so the tail does not decide the wall-clock. Being stale costs a few seconds.
// `first` opts a task OUT of that ordering and starts it before everything else. It is for a task that is cheap
// but high-signal: slowest-first would schedule it last, which is the worst place for an answer you want early.
const tasks = [];
const task = (id, domain, cost, fn, { web = true, first = false } = {}) => tasks.push({ id, domain, cost, fn, web, first });

const failures = []; let checks = 0;
const ok = (cond, msg) => { checks++; if (!cond) failures.push(msg); };
// .png is in here for the tour screenshots: without it they were served as application/octet-stream and only
// decoded because Chrome sniffs content, so "the five slides show a loaded screenshot" passed for the wrong reason.
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8' };
let base, browser, server, SERVE_ROOT, ownRoot = false;

// serve from a private snapshot, not the live dist/ directory: a concurrent `astro build` (another `pnpm validate`
// run, a rebuild kicked off mid-suite) overwrites dist/ file-by-file while this server would otherwise still be
// reading from it, so the browser can get a torn mix of old and new HTML/JS -- that shows up as a page that never
// settles (an element whose surrounding markup keeps changing shape) rather than a clean pass or a clean failure.
// Snapshotting once at startup makes this run immune to that race. The orchestrator takes the one snapshot and
// hands it down through E2E_SERVE_ROOT, so N lanes copy dist/ once between them, not once each, and no lane
// deletes a directory its siblings are still serving.
async function setup(web) {
  if (!web) return;
  SERVE_ROOT = process.env.E2E_SERVE_ROOT ?? fs.mkdtempSync(path.join(os.tmpdir(), 'lean-agentic-e2e-'));
  ownRoot = !process.env.E2E_SERVE_ROOT;
  if (ownRoot) fs.cpSync(DIST, SERVE_ROOT, { recursive: true });
  server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let f = path.join(SERVE_ROOT, p); if (f.endsWith('/')) f = path.join(f, 'index.html');
    if (!f.startsWith(SERVE_ROOT) || !fs.existsSync(f)) { res.writeHead(404); res.end('nope'); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
  });
  await new Promise((r) => server.listen(0, r));   // port 0: the OS hands each lane a free port of its own
  base = `http://localhost:${server.address().port}`;
  browser = await chromium.launch({ channel: 'chrome', headless: true });
}
async function teardown() {
  if (browser) await browser.close();
  if (server) server.close();
  if (ownRoot) fs.rmSync(SERVE_ROOT, { recursive: true, force: true });
}

// `until`: what the navigation waits for. networkidle is the default and the right one for a page that is one
// document. The Overview is six (five live iframes, lazy), and on it networkidle is a RACE in the browser's own
// accounting: measured on the built site under a 6x CPU throttle, the same navigation reached idle in 1.3s on one
// run and never in 60s on the next, with no request in flight and no network event for 40s. The Pages runner
// (2 cores, 2 lanes) lost that race on three deploys running; a 10-core Mac never did. So EVERY open of the
// Overview says `until: 'load'`, and the checks that need the frames wait for the frames (see the slider step
// in the overview task). An open of it that forgets is a flake waiting for a slow day: the phone-width open
// forgot, and lost the race the first time the runner was asked for three lanes.
async function open(view, { reduced = false, width = 1280, height = 900, scheme = 'light', until = 'networkidle' } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, reducedMotion: reduced ? 'reduce' : 'no-preference', colorScheme: scheme });
  const page = await ctx.newPage();
  const log = [];
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) log.push(`console.${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => log.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => log.push(`requestfailed: ${r.url()}`));
  page.on('response', (r) => { if (r.status() >= 400) log.push(`http ${r.status()}: ${r.url()}`); });
  // 60s, not Playwright's 30s: the Overview is six pages in one (five live iframes), and on the Pages runner (2 shared
  // cores, 2 lanes of Chrome, one static server) networkidle on it took longer than 30s once and failed the deploy.
  // A real hang still fails, a minute later; a slow runner no longer does. What this does not change is the budget
  // that matters locally: a page that needs the extra time here is a page to look at.
  await page.goto(`${base}/${view}/`, { waitUntil: until, timeout: 60000 });
  return { ctx, page, log, close: () => ctx.close() };
}
// Sideways scroll at phone width, measured once the page has settled (fonts loaded, two frames drawn), so a slow runner
// does not catch a look mid-swap. Returns the overflow in px and, when there is some, the widest offenders to name in the failure.
const sideways = (page) => page.evaluate(async () => {
  await document.fonts.ready; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const W = document.documentElement.clientWidth, over = document.documentElement.scrollWidth - innerWidth;
  if (over <= 1) return { over, who: '' };
  const clipped = (e) => { for (let x = e.parentElement; x; x = x.parentElement) if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(x).overflowX)) return true; return false; };
  const who = [...document.querySelectorAll('body *')].map((e) => [e, e.getBoundingClientRect()]).filter(([e, b]) => b.width && b.right > W + 0.5 && !clipped(e))
    .sort((a, b) => b[1].right - a[1].right).slice(0, 3)
    .map(([e, b]) => `${e.tagName.toLowerCase()}${e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/).join('.') : ''} +${Math.round(b.right - W)}px "${(e.textContent || '').trim().slice(0, 30)}"`).join('; ');
  return { over, who };
});
// wait until the (smooth) scroll has stopped moving, then report where it ended
const settle = async (page) => { let last = -1, same = 0; for (let i = 0; i < 80 && same < 4; i++) { await page.waitForTimeout(100); const y = await page.evaluate(() => scrollY); same = y === last ? same + 1 : 0; last = y; } return last; };
const instant = (page) => page.addStyleTag({ content: 'html{scroll-behavior:auto!important}' });
// click, but fail fast with a clear message if the target never becomes visible/enabled/stable, instead of
// riding Playwright's own 30s actionability wait into a slow, opaque failure (or a hang if that wait is ever
// widened) -- used for the story view's toggle clicks that gate an expensive axe scan
// The two drawings in the trunk detail, which both reading views render from the same components.
// What is checked is that the controls move the NUMBERS, not just the picture: a rail of dots that
// changed while the readout did not would be a drawing that lies, and that is the only failure that
// matters here. The gate output is checked word for word -- it is flag-expiry.sh's own, in both languages.
const drawings = async (page, view) => {
  await page.locator('#trunk').evaluate((el) => el.querySelectorAll('details').forEach((x) => { x.open = true; }));
  const d = page.locator('#trunk [data-drift]');
  await d.locator('[data-drift-day]').fill('14');
  await d.locator('[data-drift-day]').dispatchEvent('input');
  const merged = await d.locator('[data-lane="long"] [data-lane-stat]').textContent();
  const behind = await d.locator('[data-row="cost"] [data-cell="long"] [data-behind]').textContent();
  ok(merged.includes('14') && behind === '0', `${view}: the long branch merges on day 14, nothing behind it (${merged}, ${behind})`);
  await d.locator('[data-drift-day]').fill('9');
  await d.locator('[data-drift-day]').dispatchEvent('input');
  const nine = await d.locator('[data-row="cost"] [data-cell="long"] [data-behind]').textContent();
  const nineTrunk = await d.locator('[data-row="cost"] [data-cell="trunk"] [data-behind]').textContent();
  ok(Number(nine) > 0 && nineTrunk === '0', `${view}: mid-fortnight the long branch is behind and trunk is not (${nine} vs ${nineTrunk})`);
  // the release lane is cut on day 10, so it exists on day 12 and not on day 9 -- the variant costs
  // nothing until there is something to freeze
  await d.locator('[data-drift-mode="branch"]').click();
  ok(await d.locator('[data-lane="trunk"] [data-rail="release"] i.tag').count() === 0, `${view}: before the cut there is no release lane`);
  await d.locator('[data-drift-day]').fill('12');
  await d.locator('[data-drift-day]').dispatchEvent('input');
  ok(await d.locator('[data-lane="trunk"].with-release [data-rail="release"] i.tag').count() === 1,
    `${view}: after the cut the release-branch variant draws a release lane with the tag on it`);
  const f = page.locator('#trunk [data-flags]');
  ok((await f.locator('[data-flag-out]').textContent()).trim().endsWith('exit 0'), `${view}: the flag gate passes while every flag is in date`);
  await f.locator('[data-flag-jump]').click();
  const out = await f.locator('[data-flag-out]').textContent();
  ok(out.includes('newCheckoutFlow') && out.includes('paymentsV2Rollout') && !out.includes('killPaymentsV2') && out.trim().endsWith('exit 1'),
    `${view}: a month on, the gate names the two expired flags and not the kill switch (${JSON.stringify(out)})`);
};

const clickFast = async (locator, msg, timeout = 8000) => {
  try { await locator.click({ timeout }); return true; }
  catch (e) { ok(false, `${msg} (${e.message.split('\n')[0]})`); return false; }
};

// ---------------------------------------------------------------- PLAIN
task('plain', 'plain', 7630, async () => {
  const { page, log, close } = await open('plain'); await instant(page);
  ok(await page.locator('article.pillar').count() === 27, 'plain: 27 pillars');
  { const nums = await page.locator('article.pillar .pillar-head .num').allTextContents(); ok(nums.length === 27 && nums.every((n, i) => n === String(i + 1).padStart(2, '0')), `plain: pillar numerals run 01 to 27 in order (${nums.slice(17, 21)})`); }
  { const x = await page.evaluate(() => ['[data-switch]', '[data-theme-set]', '[data-lang]'].map((q) => document.querySelector(q).getBoundingClientRect().left)); ok(x[0] < x[1] && x[1] < x[2], `plain: header controls run view, theme, language (same order in both views) ${x.map(Math.round)}`); }
  ok(await page.locator('[data-nav]').count() === 33, 'plain: rail has 4 orientation + 27 pillar + 2 adoption links');
  // routes
  await page.click('[data-route="pillar"]'); ok(await page.locator('[data-panel="pillar"]').isVisible(), 'plain: browse route opens');
  await page.click('[data-route="time"]'); ok(await page.locator('[data-panel="time"]').isVisible(), 'plain: time route opens');
  await page.click('[data-route="pain"]'); ok(await page.locator('[data-panel="pain"]').isVisible(), 'plain: pain route opens');
  // pain ranking
  await page.check('[data-pain="broken"]');
  ok(await page.locator('[data-picks] li').count() > 0 && (await page.locator('[data-pick-summary]').textContent()).includes('3 pains'), 'plain: ranking updates for 3 pains');
  await page.uncheck('[data-pain="ignore"]'); await page.uncheck('[data-pain="zero"]'); await page.uncheck('[data-pain="broken"]');
  ok((await page.locator('[data-pick-summary]').textContent()).startsWith('Nothing ticked') && await page.locator('[data-picks] li').count() === 0, 'plain: empty selection message');
  // peek + trail
  await page.locator('#gates .why-note ~ *, #gates .body').first().scrollIntoViewIfNeeded();
  await page.locator('#gates .body a[href="#hooks"], #gates details.detail a[href="#hooks"]').first().evaluate((a) => { a.closest('details')?.setAttribute('open', ''); });
  await page.locator('#gates a[href="#hooks"]').first().click();
  ok(await page.locator('[data-peek]').isVisible() && (await page.locator('[data-pk-name]').textContent()) === 'Hooks, Not Rules', 'plain: link opens peek');
  await page.keyboard.press('Escape'); ok(!(await page.locator('[data-peek]').isVisible()), 'plain: Esc closes peek');
  await page.locator('#gates a[href="#hooks"]').first().click(); await page.click('[data-peek-go]');
  ok(await page.locator('[data-trailbox]').isVisible() && (await page.locator('[data-trailbox] .l').first().textContent()).startsWith('back to'), 'plain: trail appears after jump');
  const yHooks = await settle(page); await page.locator('[data-trailbox] button').first().click();
  const yBack = await settle(page);
  ok(yBack < yHooks - 200, `plain: trail returns the reader (${yHooks} -> ${yBack})`);
  // tour
  await page.click('[data-route="time"]'); await page.click('[data-tour-start="skim"]');
  ok(await page.locator('[data-tourbox]').isVisible() && (await page.locator('[data-tour-count]').textContent()) === 'stop 1 / 5', 'plain: tour starts');
  await page.click('[data-tour-next]'); ok((await page.locator('[data-tour-count]').textContent()) === 'stop 2 / 5', 'plain: tour advances');
  await page.click('[data-tour-exit]'); ok(!(await page.locator('[data-tourbox]').isVisible()), 'plain: tour exits');
  // walkthrough
  const w = page.locator('#hooks [data-walk]'); await w.locator('[data-walk-next]').click();
  ok((await w.locator('[data-walk-count]').textContent()) === 'Step 4 of 5', 'plain: hook walkthrough steps');
  // the trunk drawings: the drift timeline moves the fortnight, the flag clock moves the date
  await drawings(page, 'plain');
  // toggle all + copy
  await page.click('[data-toggle-all]');
  ok(await page.locator('details[data-fold]:not([open])').count() === 0, 'plain: expand all opens every fold');
  await page.click('[data-toggle-all]'); ok(await page.locator('details[data-fold][open]').count() === 0, 'plain: collapse all');
  // scorecard persistence
  const done0 = Number(await page.locator('[data-score-done]').textContent());
  await page.locator('[data-item="onboard"]').check(); ok(Number(await page.locator('[data-score-done]').textContent()) === done0 + 1, 'plain: scorecard counts a tick');
  await page.reload({ waitUntil: 'networkidle' });
  ok(await page.locator('[data-item="onboard"]').isChecked(), 'plain: scorecard tick survives reload');
  await page.click('[data-score-reset]'); ok(Number(await page.locator('[data-score-done]').textContent()) === 0, 'plain: scorecard clears');
  // goals: one per pillar, all different, and the peek shows the goal
  const goals = await page.locator('article .goal').allTextContents();
  ok(goals.length === 27 && new Set(goals).size === 27 && goals.every((g) => g.length > 30), `plain: 27 distinct goals (got ${goals.length})`);
  // value cards: the trunk pillar carries one, four labelled lines; a pillar without one renders nothing, not an empty box
  { const v = page.locator('#trunk .value dd'); ok(await v.count() === 4 && (await v.allTextContents()).every((t) => t.length > 20), `plain: trunk shows its value card, four lines`); }
  ok(await page.locator('article .value').count() === 27, `plain: every pillar shows its value card`);
  ok(await page.locator('article details.case').count() === 27 && await page.locator('#trunk details.case tbody tr').count() >= 2, `plain: every pillar carries a worked case, folded`);
  // long code is clamped until "Show all", and the outline lists its sections
  const perm = page.locator('#permissions');
  await perm.locator('details.detail, details.fold').first().evaluate((d) => { d.open = true; });
  ok(await perm.locator('figure.code[data-long]').count() > 0 && await perm.locator('figure.code[data-long] .more').first().isVisible(), `plain: long code is clamped with a Show all button`);
  await perm.locator('figure.code[data-long] .more').first().click();
  ok(await perm.locator('figure.code[data-long][data-open]').count() === 1, `plain: Show all opens the full code`);
  ok(await perm.locator('nav.outline a').count() >= 6, `plain: permissions detail has an outline of its sections and templates`);
  // amended content is present
  ok((await page.locator('#trunk').textContent()).includes('Flag hygiene'), `plain: trunk has flag hygiene`);
  ok((await page.locator('#sessions figure.code .fn').allTextContents()).some((t) => t.includes('save-handoff.sh')), `plain: sessions defines save-handoff.sh`);
  ok((await page.locator('#where').textContent()).includes('Three questions about any piece of code'), `plain: where has the three questions`);
  ok((await page.locator('#gates figure.code .fn').allTextContents()).some((t) => t.includes('validate.sh')), `plain: gates still ships validate.sh`);
  // big changes (note 17): trunk owns the size section and gate; tracker, skills and bots each carry their part and point to it
  ok((await page.locator('#trunk').textContent()).includes('Size of a change') && (await page.locator('#trunk figure.code .fn').allTextContents()).some((t) => t.includes('pr-size.sh')), `plain: trunk has the size section and its gate`);
  ok((await page.locator('#tracker').textContent()).includes('reviewer as well as the context window') && (await page.locator('#skills').textContent()).includes('pr-size.sh') && (await page.locator('#bots').textContent()).includes('Size comes first'), `plain: tracker, skills and bots each carry their part of the size story`);
  const trunkHrefs = await page.locator('#trunk a').evaluateAll((as) => as.map((a) => a.href));
  ok(['google.github.io/eng-practices/review/developer/small-cls', 'code-review-cisco-case-study.pdf', 'faros.ai/blog/ai-software-engineering', 'codecraftdiary.com/2026/04/29/'].every((u) => trunkHrefs.some((h) => h.includes(u))), `plain: trunk cites the four size sources`);
  ok(await page.locator('[data-item="sizegate"]').count() === 1, `plain: the scorecard has the size gate item`);
  ok(await page.getByText('Reviews get rubber-stamped').count() === 0 && await page.locator('[data-pain="bigprs"]').count() === 0, `plain: the Guide-only pain is not shown`);
  // plain is straightforward: no handwriting anywhere, no hand-drawn shapes, and a light/dark switch that is remembered
  const hand = await page.evaluate(() => ({ fonts: [...document.querySelectorAll('body *')].filter((e) => /caveat/i.test(getComputedStyle(e).fontFamily)).length, squiggles: document.querySelectorAll('.squiggle').length, tilted: [...document.querySelectorAll('.num, .why-note .l, .start .pencil, .peek .top span')].filter((e) => getComputedStyle(e).transform !== 'none').length }));
  ok(hand.fonts === 0 && hand.squiggles === 0 && hand.tilted === 0, `plain: no handwriting font, squiggle or tilt (${JSON.stringify(hand)})`);
  await page.click('[data-theme-set="dark"]');
  const bgDark = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.click('[data-theme-set="light"]');
  const bgLight = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  ok(bgDark !== bgLight && (await page.locator('[data-theme-set="light"]').getAttribute('aria-pressed')) === 'true' && (await page.evaluate(() => document.documentElement.dataset.theme)) === 'light', `plain: the light/dark switch changes the page (${bgLight} / ${bgDark})`);
  await page.click('[data-theme-set="dark"]'); await page.reload({ waitUntil: 'networkidle' });
  ok((await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark' && (await page.locator('[data-theme-set="dark"]').getAttribute('aria-pressed')) === 'true', 'plain: the chosen theme survives reload');
  await page.click('[data-theme-set="light"]');
  // pillar category (tierLabel) renders BARE on the pillar-head badge: no "category:" wrapper and no reverted
  // "Tier n ·" prefix (that prefix belongs only to the real tier-band heading, e.g. "Tier 0" + "Groundwork" from
  // site.yaml, which lives in .tier-head and is untouched by this check). It must not overflow the badge.
  {
    const oldWrapper = /category:/i;
    const oldPrefix = /Tier\s+\d+\s*·/i;
    const bare = (s) => s.trim().length > 0 && !oldWrapper.test(s) && !oldPrefix.test(s);
    const badges = await page.locator('article.pillar .tierbadge').allTextContents();
    ok(badges.length === 27 && badges.every(bare), `plain: all 27 pillar-head badges render bare, with no "category:" wrapper and no reverted "Tier n ·" prefix (${badges.filter((b) => !bare(b)).slice(0, 3)})`);
    ok(badges.includes('Enforcement'), `plain: the pillar-head badge shows the bare category label (got ${JSON.stringify(badges.slice(0, 3))})`);
    const badgeOver = await page.locator('#gates .tierbadge').evaluate((e) => e.scrollWidth - e.clientWidth);
    ok(badgeOver <= 1, `plain: the pillar-head badge does not overflow (${badgeOver}px)`);
    // the real tier-band heading (site.yaml tiers, a different concept from the pillar's own category) is untouched
    const band = await page.locator('#tier0 .tier-head').evaluate((e) => ({ t: e.querySelector('.eyebrow').textContent.trim(), h: e.querySelector('h2').textContent.trim() }));
    ok(band.t === 'Tier 0' && band.h.length > 0 && !oldWrapper.test(band.h), `plain: the real tier-band heading still reads "Tier 0" + its band title and is not affected by the category fix (${JSON.stringify(band)})`);
  }
  // anchors
  const broken = await page.evaluate(() => [...new Set([...document.querySelectorAll('a[href^="#"]')].map((a) => a.getAttribute('href').slice(1)).filter((h) => h && !document.getElementById(h)))]);
  ok(broken.length === 0, `plain: unresolved anchors ${broken}`);
  // view switch keeps the hash
  await page.goto(`${base}/plain/#gates`, { waitUntil: 'networkidle' });
  ok((await page.locator('[data-switch="guide"]').getAttribute('href')).endsWith('/guide/#gates'), 'plain: switch keeps #pillar');
  log.forEach((l) => failures.push(`plain: ${l}`)); await close();
});

// ---------------------------------------------------------------- GUIDE
task('guide', 'guide', 15114, async () => {
  const { page, log, close } = await open('guide'); await instant(page);
  ok(await page.locator('article.spread').count() === 27, 'guide: 27 spreads');
  { const nums = await page.locator('article.spread .gnum').allTextContents(); ok(nums.length === 27 && nums.every((n, i) => n === String(i + 1).padStart(2, '0')), `guide: pillar numerals run 01 to 27 in order (${nums.slice(17, 21)})`); }
  { const x = await page.evaluate(() => ['[data-switch]', '[data-theme-set]', '[data-lang]'].map((q) => document.querySelector(q).getBoundingClientRect().left)); ok(x[0] < x[1] && x[1] < x[2], `guide: header controls run view, theme, language (same order in both views) ${x.map(Math.round)}`); }
  ok(await page.locator('.band').count() === 4, 'guide: 4 tier bands');
  // a tier break is a real section break: big title, and room before it that is larger than the gap between two pillars
  const bandGeo = await page.evaluate(() => {
    const b = document.querySelectorAll('.band')[1], prev = b.previousElementSibling, sp = document.querySelectorAll('.spread');
    return { title: parseFloat(getComputedStyle(b.querySelector('.bt')).fontSize), before: b.getBoundingClientRect().top - prev.getBoundingClientRect().bottom, between: parseFloat(getComputedStyle(sp[1]).paddingTop) };
  });
  ok(bandGeo.title >= 32 && bandGeo.before > bandGeo.between * 1.5, `guide: tier band is prominent (title ${bandGeo.title}px, ${Math.round(bandGeo.before)}px before it vs ${Math.round(bandGeo.between)}px between pillars)`);
  // a pencil pointer must sit directly on the fold it names, not in the margin beside the sources
  const ptrs = await page.evaluate(() => [...document.querySelectorAll('.ptr')].map((p) => {
    const f = p.parentElement.querySelector('details.fold'), a = p.getBoundingClientRect(), b = f.getBoundingClientRect();
    return { id: p.closest('article').id, inMargin: !!p.closest('.margin'), gap: b.top - a.bottom, text: p.textContent.trim() };
  }));
  // one per spread, not a hardcoded 12: every pillar now carries a `guide.pointer`, and verify-content is what
  // keeps that true, so the count here follows the spreads on the page rather than a number that goes stale
  const spreadCount = await page.locator('article.spread').count();
  ok(ptrs.length === spreadCount && ptrs.every((p) => !p.inMargin && p.gap >= 0 && p.gap < 24 && !/below|foot|above/i.test(p.text)), `guide: ${ptrs.length} of ${spreadCount} spreads have a pointer, and each sits on its fold naming what is in it, not a direction (${ptrs.filter((p) => p.inMargin || p.gap < 0 || p.gap >= 24 || /below|foot|above/i.test(p.text)).map((p) => p.id)})`);
  // theme; the hand-drawn notes are always on, with no switch for them
  ok(await page.locator('[data-flourish-set]').count() === 0 && await page.evaluate(() => document.documentElement.dataset.flourish) === 'on', 'guide: notes are always on and there is no switch');
  ok(await page.evaluate(() => getComputedStyle(document.querySelector('.mk')).backgroundImage.includes('gradient') && getComputedStyle(document.querySelector('.gnum')).transform !== 'none'), 'guide: the marker highlight and the hand-drawn numerals are drawn');
  await page.click('[data-theme-set="dark"]'); ok(await page.evaluate(() => document.documentElement.dataset.theme) === 'dark', 'guide: dark theme');
  await page.reload({ waitUntil: 'networkidle' });
  ok(await page.evaluate(() => document.documentElement.dataset.theme + '/' + document.documentElement.dataset.flourish) === 'dark/on', 'guide: the theme survives reload and notes stay on');
  await page.click('[data-theme-set="light"]');
  // doors + filter
  await page.click('[data-door="pain"]'); await page.check('[data-pain="broken"]');
  ok(await page.evaluate(() => [...document.querySelectorAll('[data-spread]')].filter((e) => !e.hidden).map((e) => e.id).join(',')) === 'gates,hooks,ci,testint', 'guide: pain filter narrows spreads');
  await page.click('[data-clear-pains]'); ok(await page.locator('[data-spread]:not([hidden])').count() === 27, 'guide: filter clears');
  await page.check('[data-pain="bigprs"]');
  ok(await page.evaluate(() => [...document.querySelectorAll('[data-spread]')].filter((e) => !e.hidden).map((e) => e.id).join(',')) === 'trunk,skills,bots,tracker', 'guide: the big-PR pain narrows to trunk, skills, bots and tracker');
  await page.click('[data-clear-pains]');
  // who's asking. The chips narrow the QUESTION LIST; only a ticked question narrows the page, and that
  // invariant is the whole safety of the feature -- a role must never be able to hide a pillar from a reader.
  await page.click('[data-role="product"]');
  ok(await page.locator('.pain:not([hidden])').count() === 6 && (await page.locator('[data-who]').textContent()).startsWith('product owner'), 'guide: a role narrows the questions to the six that reader asks, and names who that is');
  ok(await page.locator('[data-spread]:not([hidden])').count() === 27, 'guide: picking a role hides no pillar — only a ticked question does');
  await page.check('[data-pain="scope"]');
  ok(await page.evaluate(() => [...document.querySelectorAll('[data-spread]')].filter((e) => !e.hidden).map((e) => e.id).join(',')) === 'trunk,tracker', 'guide: a question asked in product voice narrows the spine');
  await page.click('[data-role="lead"]');
  ok(!(await page.locator('[data-pain="scope"]').isChecked()) && await page.locator('[data-spread]:not([hidden])').count() === 27, 'guide: switching role unticks a question it hides, so no filter stays in force out of sight');
  await page.evaluate(() => { location.hash = '#who-safe'; }); await page.waitForTimeout(150);
  ok(await page.locator('[data-dpanel="pain"]').isVisible() && await page.locator('[data-role="safe"]').getAttribute('aria-pressed') === 'true' && await page.locator('.pain:not([hidden])').count() === 3, 'guide: #who-safe is a shareable way in, opening the door with that reader already picked');
  await page.click('[data-role=""]');
  ok(await page.locator('.pain:not([hidden])').count() === 20 && await page.locator('[data-who]').isHidden(), 'guide: everyone is one click away, with every question showing');
  await page.click('[data-door="browse"]');
  ok(await page.locator('.theme').count() === 5 && await page.locator('[data-card]').count() === 27, 'guide: browse door groups all 27 pillars under 5 themes');
  await page.locator('[data-card="graph"]').click();
  ok(await page.locator('[data-peekbox]').isVisible() && (await page.locator('[data-pk-name]').textContent()).startsWith('Code Graph'), 'guide: card opens peek');
  await page.keyboard.press('Escape'); ok(!(await page.locator('[data-peekbox]').isVisible()), 'guide: Esc closes peek');
  // link peek beside the sentence, jump, bookmark, back
  const link = page.locator('#devcontainer .gbody a[href="#permissions"]').first(); await link.scrollIntoViewIfNeeded(); const y0 = await settle(page);
  await link.click();
  ok(await page.locator('[data-peekbox]').isVisible(), 'guide: in-text link opens peek');
  await page.click('[data-peek-go]');
  const yThere = await settle(page);
  ok(await page.locator('[data-bm]').isVisible() && (await page.locator('[data-bm-label]').textContent()) === 'back to Devcontainer', 'guide: bookmark appears');
  await page.click('[data-bm]');
  const yBack = await settle(page);
  ok(Math.abs(yBack - y0) < 80 && yThere < y0 - 200, `guide: bookmark returns the reader (${y0} -> ${yThere} -> ${yBack})`);
  ok(!(await page.locator('[data-bm]').isVisible()), 'guide: bookmark clears after return');
  // ---- the reading sheet
  const dlg = page.locator('[data-sheet-dialog]');
  await page.locator('#gates').scrollIntoViewIfNeeded(); await settle(page);
  await page.locator('#gates .fold > summary').click();
  ok(await dlg.isVisible(), 'guide: the detail opens in the reading sheet');
  const sw = (await dlg.boundingBox()).width; ok(sw >= 900, `guide: sheet is wide (${sw}px at 1280)`);
  const cw = await dlg.locator('.fold-body').evaluate((e) => e.getBoundingClientRect().width); ok(cw >= 800, `guide: detail content is ${Math.round(cw)}px wide (was 671 inline)`);
  ok((await page.evaluate(() => location.hash)) === '#gates/detail', 'guide: the sheet has a deep link');
  ok(await dlg.locator('nav.outline').isVisible() && await page.locator('#gates details.fold > .fold-body').count() === 0, 'guide: chips show, and the detail moved into the sheet (one copy)');
  ok(await dlg.locator('figure.code').first().isVisible(), 'guide: a template is visible with no extra click');
  await dlg.locator('nav.outline a[data-kind="template"]').nth(1).click();
  ok((await page.evaluate(() => location.hash)).startsWith('#gates-code-2'), 'guide: a chip jumps to its template and updates the link');
  await dlg.locator('[data-sheet-next]').click();
  ok((await dlg.locator('[data-sheet-name]').textContent()) === 'Commit Conventions', 'guide: next opens the next pillar\'s detail');
  await dlg.locator('[data-sheet-prev]').click();
  ok((await dlg.locator('[data-sheet-name]').textContent()) === 'Validation Gates', 'guide: prev goes back');
  await page.keyboard.press('Escape');
  ok(await page.waitForFunction(() => !document.querySelector('[data-sheet-dialog]').open && document.querySelectorAll('#gates details.fold > .fold-body').length === 1, null, { timeout: 4000 }).then(() => true, () => false), 'guide: Esc closes and the content returns to the page');
  ok(await page.evaluate(() => !!document.activeElement?.closest('#gates summary')), 'guide: focus returns to the button that opened it');
  ok(!(await page.evaluate(() => location.hash)).includes('/detail'), 'guide: closing clears the deep link');
  await page.locator('#gates .fold > summary').click(); await page.goBack();
  ok(!(await dlg.isVisible()), 'guide: the browser Back button closes the sheet');
  await page.locator('#gates .fold > summary').click(); await dlg.locator('a[href="#hooks"]').first().click();
  ok(!(await dlg.isVisible()) && await page.locator('[data-bm]').isVisible() && (await page.locator('[data-bm-label]').textContent()) === 'back to Validation Gates', 'guide: a link to another pillar closes the sheet and leaves a bookmark');
  await page.click('[data-bm]'); await settle(page);
  await page.goto(`${base}/guide/#permissions/detail`, { waitUntil: 'networkidle' });   // same page, hash only: exercised via hashchange
  await dlg.waitFor({ timeout: 4000 }).catch(() => {});
  ok(await dlg.isVisible() && (await dlg.locator('[data-sheet-name]').textContent()) === 'Permissions & Blast Radius', 'guide: #pillar/detail opens the sheet on load');
  // following another detail link while the sheet is open switches to it, and leaves the URL the browser set (regression: a stale close event once shut it)
  await page.goto(`${base}/guide/#gates-code-2`, { waitUntil: 'networkidle' }); await page.waitForTimeout(250);
  ok(await dlg.isVisible() && (await dlg.locator('[data-sheet-name]').textContent()) === 'Validation Gates' && (await page.evaluate(() => location.hash)) === '#gates-code-2', 'guide: a hash link followed while the sheet is open switches to that detail');
  await page.reload({ waitUntil: 'networkidle' });
  ok(await dlg.isVisible() && (await dlg.locator('[data-sheet-name]').textContent()) === 'Validation Gates', 'guide: a deep link to an anchor inside a detail opens the sheet there');
  await page.keyboard.press('Escape');
  // map
  ok(await page.locator('[data-map]').isVisible(), 'guide: you-are-here map shows once scrolled');
  await page.locator('[data-map-closed]').click(); ok(await page.locator('[data-map-open]').isVisible(), 'guide: map opens');
  await page.locator('[data-map-groups] button').nth(4).click(); await page.waitForTimeout(800);
  // tour
  await page.click('[data-door="guided"]'); await page.click('[data-tour-start]');
  ok((await page.locator('[data-tour-count]').textContent()) === 'stop 1 / 27', 'guide: tour starts over 27');
  await page.click('[data-tour-next]'); ok((await page.locator('[data-tour-count]').textContent()) === 'stop 2 / 27', 'guide: tour advances');
  await page.click('[data-tour-exit]');
  // copy button + walkthrough exist in the folded detail
  ok(await page.locator('#hooks [data-walk]').count() === 1, 'guide: hook walkthrough present');
  await drawings(page, 'guide');
  ok(await page.locator('#gates figure.code .copy').count() >= 3, 'guide: code folds have copy buttons');
  await page.evaluate(() => document.querySelectorAll('details[data-fold]').forEach((d) => { d.open = true; }));
  // goals: one per pillar, all different, and the peek shows the goal
  const goals = await page.locator('article .goal').allTextContents();
  ok(goals.length === 27 && new Set(goals).size === 27 && goals.every((g) => g.length > 30), `guide: 27 distinct goals (got ${goals.length})`);
  // value cards: the trunk pillar carries one, four labelled lines; a pillar without one renders nothing, not an empty box
  { const v = page.locator('#trunk .value dd'); ok(await v.count() === 4 && (await v.allTextContents()).every((t) => t.length > 20), `guide: trunk shows its value card, four lines`); }
  ok(await page.locator('article .value').count() === 27, `guide: every pillar shows its value card`);
  ok(await page.locator('article details.case').count() === 27 && await page.locator('#trunk details.case tbody tr').count() >= 2, `guide: every pillar carries a worked case, folded`);
  // long code is clamped until "Show all", and the outline lists its sections
  const perm = page.locator('#permissions');
  await perm.locator('details.detail, details.fold').first().evaluate((d) => { d.open = true; });
  ok(await perm.locator('figure.code[data-long]').count() > 0 && await perm.locator('figure.code[data-long] .more').first().isVisible(), `guide: long code is clamped with a Show all button`);
  await perm.locator('figure.code[data-long] .more').first().click();
  ok(await perm.locator('figure.code[data-long][data-open]').count() === 1, `guide: Show all opens the full code`);
  ok(await perm.locator('nav.outline a').count() >= 6, `guide: permissions detail has an outline of its sections and templates`);
  // amended content is present
  ok((await page.locator('#trunk').textContent()).includes('Flag hygiene'), `guide: trunk has flag hygiene`);
  ok((await page.locator('#sessions figure.code .fn').allTextContents()).some((t) => t.includes('save-handoff.sh')), `guide: sessions defines save-handoff.sh`);
  ok((await page.locator('#where').textContent()).includes('Three questions about any piece of code'), `guide: where has the three questions`);
  ok((await page.locator('#gates figure.code .fn').allTextContents()).some((t) => t.includes('validate.sh')), `guide: gates still ships validate.sh`);
  // big changes (note 17): trunk owns the size section and gate; tracker, skills and bots each carry their part and point to it
  ok((await page.locator('#trunk').textContent()).includes('Size of a change') && (await page.locator('#trunk figure.code .fn').allTextContents()).some((t) => t.includes('pr-size.sh')), `guide: trunk has the size section and its gate`);
  ok((await page.locator('#tracker').textContent()).includes('reviewer as well as the context window') && (await page.locator('#skills').textContent()).includes('pr-size.sh') && (await page.locator('#bots').textContent()).includes('Size comes first'), `guide: tracker, skills and bots each carry their part of the size story`);
  const trunkHrefs = await page.locator('#trunk a').evaluateAll((as) => as.map((a) => a.href));
  ok(['google.github.io/eng-practices/review/developer/small-cls', 'code-review-cisco-case-study.pdf', 'faros.ai/blog/ai-software-engineering', 'codecraftdiary.com/2026/04/29/'].every((u) => trunkHrefs.some((h) => h.includes(u))), `guide: trunk cites the four size sources`);
  ok(await page.locator('[data-item="sizegate"]').count() === 1, `guide: the scorecard has the size gate item`);
  // pillar category (tierLabel) renders BARE: no "category:" wrapper and no "Tier n ·" prefix (that prefix belongs
  // only to the real tier-band heading, e.g. "Tier 0" + "Groundwork" from guide.yaml, which lives in .band .bh and
  // is untouched by this check). It must not overflow its cards.
  {
    const oldWrapper = /category:/i;
    const oldPrefix = /Tier\s+\d+\s*·/i;
    const bare = (s) => s.trim().length > 0 && !oldWrapper.test(s) && !oldPrefix.test(s);
    const kicks = await page.locator('.spread .kick .t').allTextContents();
    ok(kicks.length === 27 && kicks.every(bare), `guide: all 27 pillar categories render bare, with no "category:" wrapper and no reverted "Tier n ·" prefix (${kicks.filter((k) => !bare(k)).slice(0, 3)})`);
    ok(kicks.includes('Enforcement'), `guide: the spread kicker shows the bare category label (got ${JSON.stringify(kicks.slice(0, 3))})`);
    const kickOver = await page.locator('#gates .kick .t').evaluate((e) => e.scrollWidth - e.clientWidth);
    ok(kickOver <= 1, `guide: the pillar category does not overflow its heading (${kickOver}px)`);
    await page.click('[data-door="browse"]');
    const cards = await page.locator('[data-card] .t').allTextContents();
    ok(cards.length === 27 && cards.every(bare), `guide: all 27 browse cards show the bare category label, not "category:" or the "Tier n ·" prefix (${cards.filter((c) => !bare(c)).slice(0, 3)})`);
    const cardOver = await page.locator('[data-card="gates"] .t').evaluate((e) => e.scrollWidth - e.clientWidth);
    ok(cardOver <= 1, `guide: the browse card category does not overflow the card (${cardOver}px)`);
    await page.locator('[data-card="gates"]').click();
    const pkTier = await page.locator('[data-pk-tier]').textContent();
    ok(pkTier.trim() === 'Enforcement', `guide: the peek card shows the bare category label (${pkTier})`);
    const pkOver = await page.locator('[data-pk-tier]').evaluate((e) => e.scrollWidth - e.clientWidth);
    ok(pkOver <= 1, `guide: the peek card category does not overflow (${pkOver}px)`);
    await page.keyboard.press('Escape');
    await page.locator('#gates .fold > summary').click();
    await page.locator('[data-sheet-dialog]').waitFor();
    const sheetTier = await page.locator('[data-sheet-tier]').textContent();
    ok(sheetTier.trim() === 'Enforcement', `guide: the reading sheet shows the bare category label (${sheetTier})`);
    const sheetOver = await page.locator('[data-sheet-tier]').evaluate((e) => e.scrollWidth - e.clientWidth);
    ok(sheetOver <= 1, `guide: the reading sheet category does not overflow (${sheetOver}px)`);
    await page.keyboard.press('Escape'); await page.waitForTimeout(300);
    await page.locator('#gates').scrollIntoViewIfNeeded(); await settle(page);
    await page.locator('[data-map-closed]').click();
    const mapTier = await page.locator('[data-map-tier]').textContent();
    ok(mapTier.trim() === 'Enforcement', `guide: the you-are-here map shows the bare category label (${mapTier})`);
    const mapOver = await page.locator('[data-map-tier]').evaluate((e) => e.scrollWidth - e.clientWidth);
    ok(mapOver <= 1, `guide: the map card category does not overflow (${mapOver}px)`);
    await page.locator('[data-map-open] [data-map-toggle]').click();
    // the real tier-band heading (guide.yaml bands, a different concept from the pillar's own category) is untouched
    const band = await page.locator('.band[data-band="0"] .bh').evaluate((e) => ({ t: e.querySelector('.t').textContent.trim(), bt: e.querySelector('.bt').textContent.trim() }));
    ok(band.t === 'Tier 0' && band.bt.length > 0 && !oldWrapper.test(band.bt), `guide: the real tier-band heading still reads "Tier 0" + its band title and is not affected by the category fix (${JSON.stringify(band)})`);
  }
  // anchors
  const broken = await page.evaluate(() => [...new Set([...document.querySelectorAll('a[href^="#"]')].map((a) => a.getAttribute('href').slice(1)).filter((h) => h && !document.getElementById(h)))]);
  ok(broken.length === 0, `guide: unresolved anchors ${broken}`);
  log.forEach((l) => failures.push(`guide: ${l}`)); await close();
});

// ---------------------------------------------------------------- reduced motion, phone width, accessibility
for (const view of ['plain', 'guide']) task(`${view}-a11y`, view, view === 'guide' ? 13700 : 8050, async () => {
  const rm = await open(view, { reduced: true });
  ok(await rm.page.evaluate(() => document.querySelectorAll('[data-staged]').length === 0 && [...document.querySelectorAll('[data-spread]')].every((e) => getComputedStyle(e).opacity === '1')), `${view}: reduced motion shows everything immediately`);
  rm.log.forEach((l) => failures.push(`${view} (reduced motion): ${l}`)); await rm.close();

  const ph = await open(view, { width: 375, height: 800 });
  ok(await ph.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${view}: no horizontal page scroll at 375px (scrollWidth ${await ph.page.evaluate(() => document.documentElement.scrollWidth)})`);
  if (view === 'guide') {
    await ph.page.locator('#gates .fold > summary').click();
    const fit = await ph.page.evaluate(() => { const d = document.querySelector('[data-sheet-dialog]'); const b = d.querySelector('[data-sheet-body]'); return { dw: d.getBoundingClientRect().width, over: b.scrollWidth - b.clientWidth, page: document.documentElement.scrollWidth - innerWidth }; });
    ok(fit.dw === 375 && fit.over <= 1 && fit.page <= 1, `guide: the sheet fills a 375px phone with no sideways scroll (${JSON.stringify(fit)})`);
  }
  ph.log.forEach((l) => failures.push(`${view} (phone): ${l}`)); await ph.close();

  for (const scheme of ['light', 'dark']) {
    const a = await open(view, { scheme });
    await a.page.click(`[data-theme-set="${scheme}"]`);
    await a.page.evaluate(() => document.querySelectorAll('details[data-fold]').forEach((d) => { d.open = true; }));
    const res = await new AxeBuilder({ page: a.page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    const bad = res.violations.filter((v) => ['serious', 'critical'].includes(v.impact));
    ok(bad.length === 0, `${view} ${scheme}: axe ${bad.map((v) => `${v.id}(${v.nodes.length}): ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')}`).join('; ')}`);
    if (view === 'guide') {   // and again with the reading sheet open on the longest detail
      const b = await open(view, { scheme });
      await b.page.click(`[data-theme-set="${scheme}"]`);
      await b.page.locator('#permissions .fold > summary').click(); await b.page.locator('[data-sheet-dialog]').waitFor(); await b.page.waitForTimeout(450); // let the slide-in finish: axe reads opacity mid-animation
      const r2 = await new AxeBuilder({ page: b.page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      const bad2 = r2.violations.filter((v) => ['serious', 'critical'].includes(v.impact));
      ok(bad2.length === 0, `guide ${scheme}, sheet open: axe ${bad2.map((v) => `${v.id}(${v.nodes.length}): ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')}`).join('; ')}`);
      await b.close();
    }
    await a.close();
  }
});

// ---------------------------------------------------------------- STORY
// A third view: one change from idea to production. Self-contained (a pillar opens in the story's own reader, nothing navigates
// away), short and full, a random illustrative team, a strip that follows you, a ledger that grows, one chapter per pillar.
for (const loc of ['', 'es/']) task(loc ? 'story-es' : 'story-en', 'story', 26900, async () => {
  const tag = loc ? 'es story' : 'story'; const path = `/${loc}story/`;
  const { page, log, close } = await open(`${loc}story`); await instant(page);
  ok(await page.locator('.zone').count() === 5 && await page.locator('.chapter').count() === 12, `${tag}: 5 zones and 12 chapters`);
  ok(await page.locator('.untr').count() === 0 && await page.locator('main [lang="en"]').count() === 0, `${tag}: the story's own prose is in the page language, with no untranslated tag`);
  const ids = await page.locator('.chapter .open[data-pillar]').evaluateAll((a) => a.map((x) => x.dataset.pillar));
  ok(ids.length === 27 && new Set(ids).size === 27, `${tag}: all 27 pillars are the subject of exactly one chapter (${ids.length})`);
  ok(await page.evaluate(() => [...document.querySelector('nav.seg').children].map((e) => e.hasAttribute('data-nav-plays') ? 'plays' : e.getAttribute('data-switch') ?? 'story').join(',')) === 'overview,method,guide,story,plain,plays', `${tag}: view switch is Overview, Method, Guide, Story, Plain, then Plays`);
  { const x = await page.evaluate(() => ['[data-switch]', '[data-theme-set]', '[data-lang]'].map((q) => document.querySelector(q).getBoundingClientRect().left)); ok(x[0] < x[1] && x[1] < x[2], `${tag}: header controls run view, theme, language (${x.map(Math.round)})`); }
  // full is the default (with the chapters showing); short hides them; the choice survives a reload; night is the default look
  ok(await page.locator('.chapter').first().isVisible() && await page.locator('.chips').first().isHidden(), `${tag}: full is the default and shows the chapters`);
  ok(await page.evaluate(() => document.documentElement.dataset.look) === 'night', `${tag}: night is the default look`);
  await page.click('[data-mode="short"]');
  ok(await page.locator('.chapter').first().isHidden() && await page.locator('.chips').first().isVisible(), `${tag}: short shows each zone's pillars and hides the chapters`);
  await page.reload({ waitUntil: 'networkidle' }); await instant(page);
  ok((await page.locator('[data-mode="short"]').getAttribute('aria-pressed')) === 'true' && await page.locator('.chapter').first().isHidden(), `${tag}: the length choice survives reload`);
  await page.click('[data-mode="full"]');
  // a random illustrative team, changeable, applied everywhere
  const team0 = await page.locator('[data-team]').first().textContent();
  let changed = false; for (let i = 0; i < 12 && !changed; i++) { await page.click('[data-cast-next]'); changed = (await page.locator('[data-team]').first().textContent()) !== team0; }
  const all = await page.evaluate(() => [...new Set([...document.querySelectorAll('[data-team]:not([data-cap])')].map((e) => e.textContent))]);
  ok(changed && all.length === 1, `${tag}: "another team" changes the team everywhere (${team0} -> ${all})`);
  ok(!/\{(team|Team|agent)\}/.test((await page.locator('.scene, .brief').allTextContents()).join(' ')), `${tag}: no placeholder is left in the story`);
  // the strip follows you and the ledger grows
  await page.evaluate(() => document.querySelector('#zone-deliver').scrollIntoView({ block: 'start' })); await page.waitForTimeout(200);
  const cur = await page.locator('[data-zone-link][aria-current="step"]').getAttribute('data-zone-link');
  ok(cur === '2', `${tag}: the strip highlights the zone you are in (${cur})`);
  const mid = await page.locator('.ledger li[data-on]').count();
  await page.evaluate(() => document.querySelector('#end').scrollIntoView({ block: 'center' })); await page.waitForTimeout(200);
  const end = await page.locator('.ledger li[data-on]').count(); const total = await page.locator('.ledger li').count();
  ok(mid > 0 && mid < total && end === total && total === ids.length, `${tag}: the ledger lights as you read (${mid} -> ${end} of ${total})`);
  // SELF-CONTAINED: no pillar link leaves the page, and reading one happens in the reader
  const away = await page.locator('main a[data-pillar], .ledger a, .scorecard a, .score a').evaluateAll((as) => as.filter((a) => !a.getAttribute('href').startsWith('#')).map((a) => a.getAttribute('href')));
  ok(away.length === 0, `${tag}: no pillar link leaves the story (${away.slice(0, 2)})`);
  const dlg = page.locator('[data-reader]');
  await page.evaluate(() => document.querySelector('#chapter-green').scrollIntoView({ block: 'center' })); await page.waitForTimeout(150);
  await page.locator('#chapter-green .open[data-pillar="gates"]').click(); await dlg.waitFor(); await page.waitForTimeout(300);
  ok(await dlg.isVisible() && new URL(page.url()).pathname === path && new URL(page.url()).hash === '#gates', `${tag}: a pillar opens in the reader and the page does not navigate (${page.url()})`);
  const gname = (await dlg.locator('[data-r-name]').textContent()).trim();
  ok(gname.length > 3 && await dlg.locator('.pv-rule').isVisible() && await dlg.locator('.pv-goal').isVisible() && await dlg.locator('figure.code').count() > 0 && await dlg.locator('nav.outline a').count() >= 3, `${tag}: the reader holds the whole pillar: goal, rule, body, templates and outline (${gname})`);
  ok(await dlg.locator('.r-body').evaluate((e) => e.getBoundingClientRect().width) >= 800 && (await dlg.locator('[data-r-from]').textContent()).includes('06'), `${tag}: the reader is wide, and says which chapter the pillar belongs to`);
  ok(await page.locator('.appendix [data-pv="gates"]').count() === 0 && await dlg.locator('[data-pv="gates"]').count() === 1, `${tag}: one copy of the pillar: it moved into the reader`);
  await dlg.locator('a[href="#hooks"]').first().click(); await page.waitForTimeout(200);
  ok(new URL(page.url()).hash === '#hooks' && (await dlg.locator('[data-r-name]').textContent()).trim() !== gname && new URL(page.url()).pathname === path, `${tag}: a link inside a pillar opens the other pillar in the same reader`);
  const n1 = (await dlg.locator('[data-r-name]').textContent()).trim();
  await dlg.locator('[data-r-next]').click(); await page.waitForTimeout(150);
  ok((await dlg.locator('[data-r-name]').textContent()).trim() !== n1, `${tag}: next moves to the following pillar in story order`);
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  ok(!(await dlg.isVisible()) && new URL(page.url()).hash === '' && await page.locator('.appendix [data-pv]').count() === 27, `${tag}: Esc closes the reader, the pillars return to the page, the address is clean (${page.url()})`);
  ok(await page.evaluate(() => document.activeElement?.closest('.open, .chips, .ledger, .also') !== null), `${tag}: focus returns to where the reader was opened`);
  await page.locator('#chapter-green .open[data-pillar="gates"]').click(); await dlg.waitFor(); await page.goBack(); await page.waitForTimeout(300);
  ok(!(await dlg.isVisible()) && new URL(page.url()).pathname === path, `${tag}: the Back button closes the reader and stays in the story`);
  await page.goto(`${base}${path}#permissions`, { waitUntil: 'networkidle' });
  ok(await page.locator('[data-reader]').isVisible() && (await page.locator('[data-r-name]').textContent()).trim().length > 3 && new URL(page.url()).pathname === path, `${tag}: a #pillar address opens the reader on load`);
  await page.keyboard.press('Escape');
  // the scorecard works inside the story, and its links open the reader
  const done0 = Number(await page.locator('[data-score-done]').textContent());
  await page.locator('[data-item="onboard"]').check(); ok(Number(await page.locator('[data-score-done]').textContent()) === done0 + 1, `${tag}: the scorecard is in the story and counts a tick`);
  await page.locator('.score-grp label a').first().click(); await page.waitForTimeout(250);
  ok(await page.locator('[data-reader]').isVisible() && new URL(page.url()).pathname === path, `${tag}: a scorecard link opens the pillar in the reader`);
  {
    // pillar category (tierLabel) renders BARE on both locales: no "category:"/"categoría:" wrapper and no
    // reverted "Tier n ·"/"Nivel n ·" prefix. Every pillar here already passed this suite's translation-
    // completeness check (the "es {view}" section elsewhere in this suite asserts flagged.length === 0, i.e. no pillar carries the
    // English fallback tag): a translation regression fails loudly there first, so a fallback pillar is never
    // silently skipped by the checks below -- they always run and judge whatever text actually renders.
    await page.keyboard.press('Escape'); await page.waitForTimeout(200);
    const oldWrapper = /category:|categoría:/i;
    const oldPrefix = /(Tier|Nivel)\s+\d+\s*·/i;
    const bare = (s) => s.trim().length > 0 && !oldWrapper.test(s) && !oldPrefix.test(s);
    const want = loc ? 'Cumplimiento' : 'Enforcement';
    const metas = await page.locator('.chapter .meta span:not(.go)').allTextContents();
    ok(metas.length === 27 && metas.every(bare), `${tag}: all 27 chapter stops show the bare category label, not "category:"/"categoría:" or the "Tier n ·"/"Nivel n ·" prefix (${metas.filter((m) => !bare(m)).slice(0, 3)})`);
    ok(metas.includes(want), `${tag}: a chapter stop shows the bare category label (got ${JSON.stringify(metas.slice(0, 3))})`);
    const metaOver = await page.locator('.chapter .meta span:not(.go)').first().evaluate((e) => e.scrollWidth - e.clientWidth);
    ok(metaOver <= 1, `${tag}: the chapter stop category does not overflow (${metaOver}px)`);
    await page.evaluate(() => document.querySelector('#chapter-green').scrollIntoView({ block: 'center' })); await page.waitForTimeout(150);
    await page.locator('#chapter-green .open[data-pillar="gates"]').click(); await dlg.waitFor(); await page.waitForTimeout(300);
    const rTier = await dlg.locator('[data-r-tier]').textContent();
    ok(!oldWrapper.test(rTier) && !oldPrefix.test(rTier) && rTier.includes(want), `${tag}: the reader shows the bare category label, not "category:"/"categoría:" or the "Tier n ·"/"Nivel n ·" prefix (${rTier})`);
    const rOver = await dlg.locator('[data-r-tier]').evaluate((e) => e.scrollWidth - e.clientWidth);
    ok(rOver <= 1, `${tag}: the reader category does not overflow the sheet (${rOver}px)`);
    await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  }
  log.forEach((l) => failures.push(`${tag}: ${l}`)); await close();
  // without JavaScript the pillars are an appendix, and every #pillar link lands on one
  { const ctx = await browser.newContext({ javaScriptEnabled: false }); const np = await ctx.newPage(); await np.goto(`${base}${path}`);
    const r = await np.evaluate(() => ({ pv: document.querySelectorAll('.appendix .pv').length, vis: getComputedStyle(document.querySelector('.appendix')).display !== 'none', dead: [...document.querySelectorAll('a[data-pillar], .ledger a')].filter((a) => !document.getElementById(a.getAttribute('href').slice(1))).length, chapters: [...document.querySelectorAll('.chapter')].every((c) => getComputedStyle(c).display !== 'none') }));
    ok(r.pv === 27 && r.vis && r.dead === 0 && r.chapters, `${tag}: without JavaScript every chapter shows and every pillar link lands on its appendix entry (${JSON.stringify(r)})`); await ctx.close(); }
  const ph = await open(`${loc}story`, { width: 375, height: 800 }); await ph.page.click('[data-mode="full"]');
  { const sw = await sideways(ph.page); ok(sw.over <= 1, `${tag}: no sideways scroll at 375px (${sw.over}px${sw.who ? ': ' + sw.who : ''})`); }
  await ph.page.locator('#chapter-green .open[data-pillar="gates"]').click(); await ph.page.locator('[data-reader]').waitFor(); await ph.page.waitForTimeout(300);
  ok((await ph.page.locator('[data-reader]').evaluate((e) => e.getBoundingClientRect().width)) === 375 && await ph.page.evaluate(() => { const b = document.querySelector('[data-r-body]'); return b.scrollWidth - b.clientWidth <= 1; }), `${tag}: the reader fills a 375px phone with no sideways scroll`);
  ph.log.forEach((l) => failures.push(`${tag} (phone): ${l}`)); await ph.close();
  for (const scheme of ['light', 'dark']) for (const mode of ['short', 'full']) {
    const a = await open(`${loc}story`, { scheme });
    let clickable = await clickFast(a.page.locator(`[data-theme-set="${scheme}"]`), `${tag} ${scheme} ${mode}: the ${scheme} theme toggle never became clickable`);
    clickable = clickable && await clickFast(a.page.locator(`[data-mode="${mode}"]`), `${tag} ${scheme} ${mode}: the ${mode} mode toggle never became clickable`);
    if (!clickable) { await a.close(); continue; }
    const res = await new AxeBuilder({ page: a.page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    const bad2 = res.violations.filter((v) => ['serious', 'critical'].includes(v.impact));
    ok(bad2.length === 0, `${tag} ${scheme} ${mode}: axe ${bad2.map((v) => `${v.id}(${v.nodes.length}): ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')}`).join('; ')}`);
    if (mode === 'full') {   // and again with the reader open on the longest pillar
      await a.page.evaluate(() => { location.hash = '#permissions'; }); await a.page.locator('[data-reader]').waitFor(); await a.page.waitForTimeout(450);
      const r2 = await new AxeBuilder({ page: a.page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      const bad3 = r2.violations.filter((v) => ['serious', 'critical'].includes(v.impact));
      ok(bad3.length === 0, `${tag} ${scheme}, reader open: axe ${bad3.map((v) => `${v.id}(${v.nodes.length}): ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')}`).join('; ')}`);
    }
    await a.close();
  }
  // the alternative looks: each must pass axe in light and dark, remember the choice, and fit a phone
  for (const look of ['newspaper', 'comic', 'night']) {
    for (const scheme of ['light', 'dark']) {
      const a = await open(`${loc}story`, { scheme });
      let lookClickable = await clickFast(a.page.locator(`[data-theme-set="${scheme}"]`), `${tag} look ${look} ${scheme}: the ${scheme} theme toggle never became clickable`);
      lookClickable = lookClickable && await clickFast(a.page.locator('[data-mode="full"]'), `${tag} look ${look} ${scheme}: the full mode toggle never became clickable`);
      lookClickable = lookClickable && await clickFast(a.page.locator(`[data-look-set="${look}"]`), `${tag} look ${look} ${scheme}: the ${look} look toggle never became clickable`);
      if (!lookClickable) { await a.close(); continue; }
      ok(await a.page.evaluate(() => document.documentElement.dataset.look) === look, `${tag}: look ${look} applies`);
      const res = await new AxeBuilder({ page: a.page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      const bad4 = res.violations.filter((v) => ['serious', 'critical'].includes(v.impact));
      ok(bad4.length === 0, `${tag} look ${look} ${scheme}: axe ${bad4.map((v) => `${v.id}(${v.nodes.length}): ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')}`).join('; ')}`);
      if (scheme === 'light') { await a.page.reload(); ok(await a.page.evaluate(() => document.documentElement.dataset.look) === look, `${tag}: look ${look} survives a reload`); }
      a.log.forEach((l) => failures.push(`${tag} look ${look}: ${l}`)); await a.close();
    }
    const ph = await open(`${loc}story`, { width: 375, height: 800 });
    let phClickable = await clickFast(ph.page.locator('[data-mode="full"]'), `${tag} look ${look}: the full mode toggle never became clickable on phone`);
    phClickable = phClickable && await clickFast(ph.page.locator(`[data-look-set="${look}"]`), `${tag} look ${look}: the ${look} look toggle never became clickable on phone`);
    if (phClickable) { const sw = await sideways(ph.page); ok(sw.over <= 1, `${tag} look ${look}: no sideways scroll at 375px (${sw.over}px${sw.who ? ': ' + sw.who : ''})`); }
    await ph.close();
  }
});
// Each look has an address of its own, and swapping a look in the page rewrites the address to match. A look route must
// arrive already wearing its look -- before any script runs -- or a shared link flashes the wrong one.
for (const loc of ['', 'es/']) task(loc ? 'story-looks-es' : 'story-looks-en', 'story', 7400, async () => {
  const tag = loc ? 'es story' : 'story';
  for (const [route, look] of [['story/newspaper', 'newspaper'], ['story/comic', 'comic']]) {
    const { page, log, close } = await open(`${loc}${route}`); await instant(page);
    ok(await page.evaluate(() => document.documentElement.dataset.look) === look, `${tag}: /${loc}${route}/ is the ${look} look`);
    ok(await page.locator(`[data-look-set="${look}"][aria-pressed="true"]`).count() === 1, `${tag}: /${loc}${route}/ shows ${look} as the chosen look`);
    ok(await page.locator('.chapter').count() === 12, `${tag}: /${loc}${route}/ is the whole story, all 12 chapters`);
    ok(new URL(page.url()).pathname === `/${loc}${route}/`, `${tag}: /${loc}${route}/ keeps its address (${page.url()})`);
    log.forEach((l) => failures.push(`${tag} ${route}: ${l}`)); await close();
  }
  // short, in the comic look, is the strip: the panels stay, the prose and the safeguard rows go
  { const { page, close } = await open(`${loc}story/comic`); await instant(page);
    await page.click('[data-mode="short"]');
    const s = await page.evaluate(() => { const vis = (e) => getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0;
      const n = (q) => [...document.querySelectorAll(q)].filter(vis).length;
      return { panels: n('.chapter .cp'), scenes: n('.chapter .scene'), rows: n('.chapter .rows'), chips: n('.chips') }; });
    ok(s.panels === 12 && s.scenes === 0 && s.rows === 0, `${tag}: short in the comic look keeps all 12 panels and drops the prose (${JSON.stringify(s)})`);
    await page.click('[data-mode="full"]');
    ok(await page.locator('.chapter .scene').first().isVisible(), `${tag}: full brings the prose back`);
    await close(); }
  // the same choice on a phone, where there are no panels to show, is the pillars as chips -- as in every other look
  { const ph = await open(`${loc}story/comic`, { width: 375, height: 800 }); await instant(ph.page);
    await ph.page.click('[data-mode="short"]');
    ok(await ph.page.locator('.chapter').first().isHidden() && await ph.page.locator('.chips').first().isVisible(), `${tag}: short on a phone is the chips, with no panels`);
    await ph.close(); }
  // swapping the look in the page moves the address to that look's route, so what is seen is what can be shared
  const { page, close } = await open(`${loc}story`); await instant(page);
  await page.click('[data-look-set="comic"]');
  ok(new URL(page.url()).pathname === `/${loc}story/comic/`, `${tag}: choosing the comic look rewrites the address (${page.url()})`);
  await page.click('[data-look-set="night"]');
  ok(new URL(page.url()).pathname === `/${loc}story/`, `${tag}: choosing the night desk returns to the story's own address (${page.url()})`);
  await close();
});

// The comic cut: the twelve chapters as drawings. The drawings are decoration, so everything they say is also real text,
// and nothing in them is announced to a screen reader.
for (const loc of ['', 'es/']) task(loc ? 'story-panels-es' : 'story-panels-en', 'story', 9200, async () => {
  const tag = loc ? 'es panels' : 'panels';
  for (const scheme of ['light', 'dark']) {
    const { page, log, close } = await open(`${loc}story/panels`, { scheme }); await instant(page);
    ok(await page.locator('.strip figure').count() === 13, `${tag} ${scheme}: a cover and twelve chapter panels`);
    ok(await page.locator('.cp[aria-hidden="true"]').count() === 13, `${tag} ${scheme}: every drawing is hidden from assistive technology`);
    ok(await page.locator('.strip figcaption .say').count() === 12, `${tag} ${scheme}: every panel's line is also written out as text`);
    ok(await page.locator('.untr').count() === 0 && await page.locator('main [lang="en"]').count() === 0, `${tag} ${scheme}: the captions are in the page language`);
    ok(!/\{(team|Team|agent)\}/.test((await page.locator('.strip').textContent())), `${tag} ${scheme}: no placeholder is left in the captions`);
    ok((await page.locator(`a[href="/${loc}story/"]`).count()) >= 1, `${tag} ${scheme}: there is a way back into the story`);
    ok((await page.locator('[data-play-label]').textContent()).trim().length > 0 && (await page.locator('[data-speed-out]').textContent()).includes('s'), `${tag} ${scheme}: the play control and the pace are in the page language`);
    const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    const bad = res.violations.filter((v) => ['serious', 'critical'].includes(v.impact));
    ok(bad.length === 0, `${tag} ${scheme}: axe ${bad.map((v) => `${v.id}(${v.nodes.length}): ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')}`).join('; ')}`);
    log.forEach((l) => failures.push(`${tag} ${scheme}: ${l}`)); await close();
  }
  const ph = await open(`${loc}story/panels`, { width: 375, height: 800 });
  const sw = await sideways(ph.page);
  ok(sw.over <= 1, `${tag}: no sideways scroll at 375px (${sw.over}px${sw.who ? ': ' + sw.who : ''})`);
  await ph.close();

  // panels arrive as the reader reaches them -- and a reader who does not want motion is handed the whole strip at once
  { const { page, close } = await open(`${loc}story/panels`);
    const seen = (i) => page.evaluate((i) => { const f = document.querySelectorAll('.strip figure')[i]; return { on: f.classList.contains('in'), opacity: Number(getComputedStyle(f.querySelector('.cp')).opacity) }; }, i);
    // The fade-in is the state to wait for, and the wait IS the check: a 4s wait whose timeout was swallowed, followed
    // by an instant read, failed on the slower runners in the Pages pool (Milan, Ice Lake) three times in six runs
    // while the faster ones (Genoa) never did. 15s is a budget a real regression still fails within.
    const settled = (i) => page.waitForFunction((i) => Number(getComputedStyle(document.querySelectorAll('.strip figure')[i].querySelector('.cp')).opacity) === 1, i, { timeout: 15000 }).then(() => true, () => false);
    ok(await page.evaluate(() => document.querySelector('.strip').hasAttribute('data-anim')), `${tag}: the strip is animated`);
    ok(await settled(0), `${tag}: the first panel is there without scrolling (opacity ${(await seen(0)).opacity} after 15s)`);
    ok((await seen(8)).opacity === 0, `${tag}: a panel further down waits to be reached`);
    await page.evaluate(() => document.querySelectorAll('.strip figure')[8].scrollIntoView());
    ok(await settled(8), `${tag}: reaching a panel brings it in (opacity ${(await seen(8)).opacity} after 15s)`);
    await close(); }
  { const { page, close } = await open(`${loc}story/panels`, { reduced: true });
    const r = await page.evaluate(() => ({ anim: document.querySelector('.strip').hasAttribute('data-anim'), faded: [...document.querySelectorAll('.strip .cp')].filter((e) => Number(getComputedStyle(e).opacity) < 1).length }));
    ok(!r.anim && r.faded === 0, `${tag}: with reduced motion every panel is drawn from the first paint (${JSON.stringify(r)})`);
    await close(); }
});

// The comic plays itself: one panel at a time, at a pace the reader sets, with the way out never out of reach. The
// paces here are the ladder's own ends and a slow setting, so the task never waits on a clock it could have set itself.
task('story-play', 'story', 23000, async () => {
  const { page, log, close } = await open('story/panels');
  const q = (sel, prop = 'textContent') => page.evaluate(([s, p]) => document.querySelector(s)?.[p] ?? null, [sel, prop]);
  const ctl = () => page.evaluate(() => { const e = document.querySelector('[data-ctl]'); return { shown: !e.hidden, width: Math.round(e.getBoundingClientRect().width) }; });
  const centred = () => page.evaluate(() => { const fs = [...document.querySelectorAll('.strip figure')]; let best = -1, d = Infinity;
    fs.forEach((f, i) => { const r = f.getBoundingClientRect(); const y = Math.abs(r.top + r.height / 2 - innerHeight / 2); if (y < d) { d = y; best = i; } }); return best; });
  const pace = (i) => page.evaluate((i) => { const s = document.querySelector('[data-speed]'); s.value = String(i); s.dispatchEvent(new Event('input')); }, i);
  const faded = (i, v) => page.waitForFunction(([i, v]) => Number(getComputedStyle(document.querySelectorAll('.strip figure')[i].querySelector('.cp')).opacity) === v, [i, v], { timeout: 6000 }).then(() => true, () => false);
  const left = async () => Number((await q('[data-count]')).replace(/[^\d.]/g, ''));

  // the pace dial runs the whole ladder, and the page remembers where it was left
  ok((await ctl()).shown === false, 'play: the floating controls stay out of the way until the comic is playing');
  await pace(0); ok(/\b2s\b/.test(await q('[data-speed-out]')), `play: the dial's fast end is 2s a panel (${await q('[data-speed-out]')})`);
  await pace(16); ok(/\b64s\b/.test(await q('[data-speed-out]')), `play: the dial's slow end is 64s a panel (${await q('[data-speed-out]')})`);
  ok(Number(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--cp-t'))) <= 1.5, 'play: a panel held for a minute does not get beats to match');
  await page.reload({ waitUntil: 'networkidle' });
  ok(/\b64s\b/.test(await q('[data-speed-out]')), 'play: the chosen pace survives a reload');

  // pressing play restarts the panel in front of the reader rather than resuming a timer
  await pace(0);
  await page.click('[data-play]');
  ok((await ctl()).shown === true && (await q('[data-play-label]')) !== null, 'play: the controls follow the comic once it is playing');
  ok(await page.locator('[data-play][aria-pressed="true"]').count() >= 1, 'play: the button reads as pressed while playing');
  ok(await faded(0, 0), 'play: the panel in front of the reader is wound back to its first beat');
  ok(await faded(0, 1), 'play: and is then drawn again');

  // it moves on by itself, and Next cuts the wait short
  ok(await page.waitForFunction(() => { const fs = [...document.querySelectorAll('.strip figure')]; let best = -1, d = Infinity;
    fs.forEach((f, i) => { const r = f.getBoundingClientRect(); const y = Math.abs(r.top + r.height / 2 - innerHeight / 2); if (y < d) { d = y; best = i; } }); return best >= 1; }, null, { timeout: 8000 }).then(() => true, () => false),
    'play: it moves to the next panel on its own');
  const before = await centred();
  await page.click('[data-next]');
  await page.waitForTimeout(1200);
  ok(await centred() > before, `play: Next moves on without waiting (${before} -> ${await centred()})`);
  ok((await ctl()).shown === true, 'play: Next does not stop the comic');

  // the count runs down, and the cluster does not resize while it does
  await pace(12);                                     // 32s a panel: long enough to watch the count without racing it
  await page.click('[data-next]');
  // Wait for the NEW panel's count, not for any digits: the old panel (2s pace) still shows its last tenths for a
  // moment after the click, and a slow machine reads those as t0 -- then the fresh 32s count reads as "running up".
  // CI failed exactly this way, 0.6 -> 31.6, on the Pages runner where a 10-core Mac never did. A first wait for
  // "> 10" was not enough: on the slowest runners the old timer's last write landed AFTER the new count had shown
  // (0.6 -> 31.5 again), so the wait is for two consecutive reads that are both the new count and not rising --
  // a state the stale write cannot satisfy -- and the decrease is waited for too, not sampled on a clock.
  const fresh = await page.waitForFunction(() => { const v = Number((document.querySelector('[data-count]')?.textContent ?? '').replace(/[^\d.]/g, '')); const p = window.__e2ePrev; window.__e2ePrev = v; return v > 10 && p > 10 && v <= p; }, null, { timeout: 15000, polling: 200 }).then(() => true, () => false);
  const t0 = await left(); const w = new Set([(await ctl()).width]);
  for (let i = 0; i < 6; i++) { await page.waitForTimeout(170); w.add((await ctl()).width); }
  const fell = fresh && await page.waitForFunction((t0) => Number((document.querySelector('[data-count]')?.textContent ?? '').replace(/[^\d.]/g, '')) < t0, t0, { timeout: 5000 }).then(() => true, () => false);
  const t1 = await left();
  ok(fell, `play: the count runs down (${fresh ? `${t0} -> ${t1}` : `the new panel's count never settled above 10 in 15s (reads ${t0}, ${t1})`})`);
  ok(w.size === 1, `play: the controls keep one width while the count changes (${[...w].join(', ')})`);

  // a tab the reader has left is not a tab they are reading
  const held = await left(); const stayed = await centred();
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(1800);
  const away = await left();
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: false, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  ok(away === held, `play: the count stops while the page is left (${held} -> ${away})`);
  ok(await centred() === stayed, 'play: and the comic is still on the panel it was');

  // the reader taking the wheel back ends it, wherever the button happens to be
  await page.mouse.wheel(0, 180);
  await page.waitForTimeout(400);
  ok((await ctl()).shown === false, 'play: a scroll hands control back and stops the comic');
  ok(await page.locator('[data-play][aria-pressed="false"]').count() >= 1, 'play: the button reads as unpressed again');
  log.forEach((l) => failures.push(`play: ${l}`)); await close();

  // with no appetite for motion the comic still plays, it just does not animate its way there
  const r = await open('story/panels', { reduced: true });
  await r.page.click('[data-play]');
  await r.page.waitForTimeout(900);
  ok(await r.page.evaluate(() => !document.querySelector('[data-ctl]').hidden), 'play: reduced motion still gets a comic it can play');
  ok(await r.page.evaluate(() => [...document.querySelectorAll('.strip .cp')].every((e) => Number(getComputedStyle(e).opacity) === 1)), 'play: and nothing is ever hidden from it');
  await r.close();
});

// Each team is drawn in its own colours. The palettes are content (panels.yaml); this is only about the wiring.
task('story-cast', 'story', 9000, async () => {
  const { page, log, close } = await open('story/panels');
  const casts = await page.evaluate(() => JSON.parse(document.getElementById('site-data').textContent).casts);
  const cast = await page.evaluate(() => JSON.parse(document.getElementById('site-data').textContent).cast);
  ok(casts.length === cast.length, `cast: one palette per team (${casts.length} for ${cast.length})`);
  const now = () => page.evaluate(() => ({
    agent: document.querySelector('[data-agent]')?.textContent ?? '',
    bot: getComputedStyle(document.documentElement).getPropertyValue('--cp-bot').trim(),
    one: getComputedStyle(document.documentElement).getPropertyValue('--cp-one').trim(),
    drawn: getComputedStyle(document.querySelector('#panel-issue .cp-stage')).getPropertyValue('--cp-bot').trim(),
  }));
  // the next team is picked at random, so this walks several of them rather than expecting a cycle; that the six
  // palettes differ from each other is a fact about panels.yaml, and verify-story is where that is checked
  const seen = new Set();
  for (let i = 0; i < cast.length; i++) {
    const s = await now();
    const want = casts[cast.findIndex((c) => c.agent === s.agent)];
    ok(Boolean(want) && s.bot === want.bot && s.one === want.one, `cast: ${s.agent} is drawn in ${s.agent}'s colours (${s.bot} vs ${want?.bot})`);
    ok(s.drawn === s.bot, `cast: the panels read the same colours the page sets (${s.drawn})`);
    seen.add(s.bot);
    await page.click('[data-cast-next]');
    await page.waitForTimeout(120);
  }
  ok(seen.size >= 3, `cast: asking for another team repaints the comic (${seen.size} different teams in ${cast.length} asks)`);
  // a palette other than the one the page ships with must be just as safe to look at
  const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const bad = res.violations.filter((v) => ['serious', 'critical'].includes(v.impact));
  ok(bad.length === 0, `cast: axe on a repainted comic ${bad.map((v) => `${v.id}(${v.nodes.length})`).join('; ')}`);
  log.forEach((l) => failures.push(`cast: ${l}`)); await close();
});

task('story-links', 'story', 3200, async () => { // the other two views point at it, and all three switches read Plain, Guide, Story
  for (const view of ['plain', 'guide']) {
    const { page, close } = await open(view);
    ok(await page.evaluate(() => [...document.querySelector('nav[aria-label="Reading view"]').children].map((e) => e.hasAttribute('data-nav-plays') ? 'plays' : e.getAttribute('data-switch') ?? e.textContent.trim().toLowerCase()).join(',')) === 'overview,method,guide,story,plain,plays', `${view}: view switch is Overview, Method, Guide, Story, Plain, then Plays`);
    ok((await page.locator(view === 'guide' ? 'a.door[href="/story/"]' : 'a.route[href="/story/"]').count()) === 1, `${view}: has a way into the story`);
    await close();
  }
});

// ---------------------------------------------------------------- SPANISH
// Every pillar is translated (a pillar without a translation falls back to English and is tagged; see verify-i18n). Both views, no console errors.
for (const view of ['plain', 'guide']) task(`${view}-es`, view, 11220, async () => {
  const sel = view === 'plain' ? 'article.pillar' : 'article.spread';
  const { page, log, close } = await open(`es/${view}`); await instant(page);
  ok(await page.evaluate(() => document.documentElement.lang) === 'es', `es ${view}: <html lang="es">`);
  ok(await page.locator(sel).count() === 27, `es ${view}: all 27 pillars are there`);
  const state = await page.evaluate((s) => Object.fromEntries([...document.querySelectorAll(s)].map((a) => [a.id, { lang: a.getAttribute('lang'), tag: !!a.querySelector('.untr'), h: a.querySelector('h2,h3').textContent }])), sel);
  const flagged = Object.keys(state).filter((id) => state[id].lang !== null || state[id].tag);
  ok(flagged.length === 0, `es ${view}: every pillar is translated, none carries the English tag (${flagged})`);
  ok(/Compuertas/.test(state.gates.h) && state.gates.h !== state.steering.h, `es ${view}: pillar titles are Spanish (${state.gates.h})`);
  // chrome is Spanish, and the language switch keeps the reader's place
  ok((await page.locator('.skip').textContent()).startsWith('Saltar'), `es ${view}: skip link is Spanish`);
  await page.goto(`${base}/es/${view}/#gates`, { waitUntil: 'networkidle' });
  const back = await page.locator('[data-lang="en"]').getAttribute('href');
  ok(back === `/${view}/#gates`, `es ${view}: the language switch returns to English at the same place (${back})`);
  const en = await open(view); ok((await en.page.locator('[data-lang="es"]').getAttribute('href')) === `/es/${view}/`, `${view}: English page links to the Spanish one`); await en.close();
  // the detail: code untouched, labels Spanish
  if (view === 'plain') {
    ok((await page.locator('#gates details.detail > summary').textContent()).startsWith('Plantillas y referencia'), 'es plain: detail summary is Spanish');
    await page.click('[data-route="pain"]'); await page.check('[data-pain="broken"]');
    ok(/problemas elegidos/.test(await page.locator('[data-pick-summary]').textContent()), 'es plain: ranking summary is Spanish');
    await page.click('[data-route="time"]'); await page.click('[data-tour-start="skim"]');
    ok(/^parada 1 \/ \d+$/.test(await page.locator('[data-tour-count]').textContent()), 'es plain: tour counter is Spanish');
    await page.click('[data-tour-exit]');
  } else {
    await page.locator('#gates .fold > summary').click();
    const dlg = page.locator('[data-sheet-dialog]'); await dlg.waitFor();
    ok((await dlg.locator('[data-sheet-close]').textContent()) === 'Cerrar · esc' && (await dlg.locator('[data-sheet-tier]').textContent()).trim() === 'Cumplimiento', 'es guide: the reading sheet is Spanish');
    ok((await dlg.locator('figure.code .copy').first().textContent()) === 'Copiar', 'es guide: code cards say Copiar');
    await page.keyboard.press('Escape');
  }
  await page.waitForFunction(() => document.querySelectorAll('#gates details.fold > .fold-body').length === 1 || !document.querySelector('#gates details.fold'), null, { timeout: 4000 }); // the sheet hands its content back to the page
  const code = await page.evaluate(() => [...document.querySelectorAll('#gates figure.code pre')].map((p) => p.textContent).join('\n'));
  ok(/gate steering/.test(code), `es ${view}: code stays exactly as in English (validate.sh present)`);
  // pillar category (tierLabel) renders BARE on the Spanish routes too, in Spanish: no "categoría:"/"category:"
  // wrapper and no reverted "Nivel n ·"/"Tier n ·" prefix (that prefix belongs only to the real tier-band
  // heading, e.g. "Nivel 0" + "Cimientos" from site.yaml/guide.yaml, untouched by this check). Every pillar on
  // this page already passed the translation-completeness check above (flagged.length === 0): a pillar that ever
  // fell back to English tierLabel would fail that check first and loudly, so this assertion is never skipped for
  // fallback pillars -- it always runs and judges whatever text actually renders, bare or not.
  {
    const oldWrapper = /category:|categoría:/i;
    const oldPrefix = /(Tier|Nivel)\s+\d+\s*·/i;
    const bare = (s) => s.trim().length > 0 && !oldWrapper.test(s) && !oldPrefix.test(s);
    if (view === 'plain') {
      await page.click('[data-route="pillar"]');
      const badges = await page.locator('article.pillar .tierbadge').allTextContents();
      ok(badges.length === 27 && badges.every(bare), `es plain: all 27 pillar-head badges render bare, with no "categoría:" wrapper and no reverted "Nivel n ·" prefix (${badges.filter((b) => !bare(b)).slice(0, 3)})`);
      ok(badges.includes('Cumplimiento'), `es plain: the pillar-head badge shows the bare Spanish category label (got ${JSON.stringify(badges.slice(0, 3))})`);
      const badgeOver = await page.locator('#gates .tierbadge').evaluate((e) => e.scrollWidth - e.clientWidth);
      ok(badgeOver <= 1, `es plain: the pillar-head badge does not overflow (${badgeOver}px)`);
      const band = await page.locator('#tier0 .tier-head').evaluate((e) => ({ t: e.querySelector('.eyebrow').textContent.trim(), h: e.querySelector('h2').textContent.trim() }));
      ok(band.t === 'Nivel 0' && band.h.length > 0 && !oldWrapper.test(band.h), `es plain: the real tier-band heading still reads "Nivel 0" + its band title and is not affected by the category fix (${JSON.stringify(band)})`);
    } else {
      const kicks = await page.locator('.spread .kick .t').allTextContents();
      ok(kicks.length === 27 && kicks.every(bare), `es guide: all 27 pillar categories render bare, with no "categoría:" wrapper and no reverted "Nivel n ·" prefix (${kicks.filter((k) => !bare(k)).slice(0, 3)})`);
      ok(kicks.includes('Cumplimiento'), `es guide: the spread kicker shows the bare Spanish category label (got ${JSON.stringify(kicks.slice(0, 3))})`);
      const kickOver = await page.locator('#gates .kick .t').evaluate((e) => e.scrollWidth - e.clientWidth);
      ok(kickOver <= 1, `es guide: the pillar category does not overflow its heading (${kickOver}px)`);
      await page.click('[data-door="browse"]');
      const cards = await page.locator('[data-card] .t').allTextContents();
      ok(cards.length === 27 && cards.every(bare), `es guide: all 27 browse cards show the bare Spanish category label, not "categoría:" or the "Nivel n ·" prefix (${cards.filter((c) => !bare(c)).slice(0, 3)})`);
      const cardOver = await page.locator('[data-card="gates"] .t').evaluate((e) => e.scrollWidth - e.clientWidth);
      ok(cardOver <= 1, `es guide: the browse card category does not overflow the card (${cardOver}px)`);
      await page.locator('[data-card="gates"]').click();
      const pkTier = await page.locator('[data-pk-tier]').textContent();
      ok(bare(pkTier) && pkTier.trim() === 'Cumplimiento', `es guide: the peek card shows the bare Spanish category label (${pkTier})`);
      const pkOver = await page.locator('[data-pk-tier]').evaluate((e) => e.scrollWidth - e.clientWidth);
      ok(pkOver <= 1, `es guide: the peek card category does not overflow (${pkOver}px)`);
      await page.keyboard.press('Escape');
      await page.locator('#gates .fold > summary').click();
      await page.locator('[data-sheet-dialog]').waitFor();
      const sheetTier = await page.locator('[data-sheet-tier]').textContent();
      ok(bare(sheetTier) && sheetTier.trim() === 'Cumplimiento', `es guide: the reading sheet shows the bare Spanish category label (${sheetTier})`);
      const sheetOver = await page.locator('[data-sheet-tier]').evaluate((e) => e.scrollWidth - e.clientWidth);
      ok(sheetOver <= 1, `es guide: the reading sheet category does not overflow (${sheetOver}px)`);
      await page.keyboard.press('Escape'); await page.waitForTimeout(300);
      await page.locator('#gates').scrollIntoViewIfNeeded(); await settle(page);
      await page.locator('[data-map-closed]').click();
      const mapTier = await page.locator('[data-map-tier]').textContent();
      ok(bare(mapTier) && mapTier.trim() === 'Cumplimiento', `es guide: the you-are-here map shows the bare Spanish category label (${mapTier})`);
      const mapOver = await page.locator('[data-map-tier]').evaluate((e) => e.scrollWidth - e.clientWidth);
      ok(mapOver <= 1, `es guide: the map card category does not overflow (${mapOver}px)`);
      await page.locator('[data-map-open] [data-map-toggle]').click();
      const band = await page.locator('.band[data-band="0"] .bh').evaluate((e) => ({ t: e.querySelector('.t').textContent.trim(), bt: e.querySelector('.bt').textContent.trim() }));
      ok(band.t === 'Nivel 0' && band.bt.length > 0 && !oldWrapper.test(band.bt), `es guide: the real tier-band heading still reads "Nivel 0" + its band title and is not affected by the category fix (${JSON.stringify(band)})`);
    }
  }
  log.forEach((l) => failures.push(`es ${view}: ${l}`)); await close();
  // phone width + accessibility, light and dark
  const ph = await open(`es/${view}`, { width: 375, height: 800 });
  { const sw = await sideways(ph.page); ok(sw.over <= 1, `es ${view}: no sideways scroll at 375px (${sw.over}px${sw.who ? ': ' + sw.who : ''})`); }
  ph.log.forEach((l) => failures.push(`es ${view} (phone): ${l}`)); await ph.close();
  for (const scheme of ['light', 'dark']) {
    const a = await open(`es/${view}`, { scheme }); await a.page.click(`[data-theme-set="${scheme}"]`);
    await a.page.evaluate(() => document.querySelectorAll('details[data-fold]').forEach((d) => { d.open = true; }));
    const res = await new AxeBuilder({ page: a.page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    const bad = res.violations.filter((v) => ['serious', 'critical'].includes(v.impact));
    ok(bad.length === 0, `es ${view} ${scheme}: axe ${bad.map((v) => `${v.id}(${v.nodes.length}): ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')}`).join('; ')}`);
    await a.close();
  }
});

// ---------------------------------------------------------------- DESK (notes + ask, both reading views, both languages)
// One task per view rather than one per language: the shell, the selection toolbar
// and the Ask pane are the same code on both routes, and what differs per language (the rule text, the ui
// strings, the index URL) is read from the page, not hard-coded, so one pass can hold both.
// The selection is built by hand (a Range over a slice of one text node, then `mouseup`) and not by dragging
// the mouse: the Guide's rule is split into several text nodes by its <code> and marker spans, and a drag would
// land on different characters each run as fonts settle. The slice is 30 chars of the first text node that has
// that many, trimmed of leading space, so `exact` is a plain substring and the stored note is deterministic.
const RULE = { plain: 'article#gates .rule-line', guide: 'article#gates p.lead', sheet: 'dialog[open] [data-sheet-body]' };   // the rule's own element in each view; the open sheet's adopted detail
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const selectRule = (page, view) => page.evaluate((q) => {
  const root = document.querySelector(q); if (!root) return null;
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const a = n.data.search(/\S/); if (a < 0 || n.data.length - a < 30) continue;
    const r = document.createRange(); r.setStart(n, a); r.setEnd(n, a + 30);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    return n.data.slice(a, a + 30);
  }
  return null;
}, RULE[view]);
// the painted count, or null where the Highlight API is missing (the list still works there; the paint cannot)
const painted = (page) => page.evaluate(() => ('highlights' in CSS ? (CSS.highlights.get('lean-agentic-mark')?.size ?? 0) : null));
const axeBad = async (page) => (await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze()).violations.filter((v) => ['serious', 'critical'].includes(v.impact));
const axeMsg = (bad) => bad.map((v) => `${v.id}(${v.nodes.length}): ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')}`).join('; ');

for (const view of ['plain', 'guide']) task(`desk-${view}`, 'desk', 9000, async () => {
  for (const loc of ['', 'es/']) {
    const tag = `${loc ? 'es ' : ''}desk ${view}`; const locale = loc ? 'es' : 'en';
    const { page, log, close } = await open(`${loc}${view}`); await instant(page);
    const ui = await page.evaluate(() => JSON.parse(document.getElementById('site-data').textContent).ui);
    const desk = page.locator('[data-desk]'), opener = page.locator('[data-desk-open]').first();
    const items = () => page.locator('[data-ann-item]').count();
    // closed until asked for: the page is complete without it, and the opener says so
    ok(await desk.isHidden() && await opener.isVisible() && (await opener.getAttribute('aria-expanded')) === 'false', `${tag}: the desk starts closed and the opener says so`);
    await opener.click();
    ok(await desk.isVisible() && (await opener.getAttribute('aria-expanded')) === 'true', `${tag}: the opener shows the desk`);
    ok((await page.locator('[data-desk-tab="notes"]').getAttribute('aria-selected')) === 'true' && await page.locator('[data-ann-empty]').isVisible(), `${tag}: Notes is the first tab, and says what to do when there is nothing yet`);
    // ---- highlight: select inside the rule, the toolbar appears, Highlight stores and paints one
    await page.locator('article#gates').scrollIntoViewIfNeeded(); await settle(page);
    const picked1 = await selectRule(page, view);
    ok(picked1 !== null && await page.locator('[data-ann-bar]').waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false), `${tag}: selecting text in the rule shows the toolbar ("${picked1}")`);
    ok(await page.locator('[data-ann="mark"]').count() === 1 && await page.locator('[data-ann="note"]').count() === 1 && await page.locator('[data-ann="ask"]').count() === 1, `${tag}: the toolbar offers highlight, note and ask`);
    if (await clickFast(page.locator('[data-ann="mark"]'), `${tag}: the highlight button never became clickable`)) await page.locator('[data-ann-item]').first().waitFor({ timeout: 3000 }).catch(() => {});
    ok(await items() === 1 && (await page.locator('[data-desk-count]').allTextContents()).every((t) => t.trim() === '1'), `${tag}: one highlight is listed and the badge counts it`);
    { const n = await painted(page); if (n === null) ok(true, `${tag}: skipped: no Highlight API`); else ok(n === 1, `${tag}: the highlight is painted once (${n})`); }
    // ---- it survives a reload: stored as schema v1, painted again before the desk is opened, and "Go to it" lands on the pillar
    await page.reload({ waitUntil: 'networkidle' }); await instant(page);
    const stored = await page.evaluate(() => { try { return JSON.parse(localStorage.getItem('lean-agentic-notes')); } catch { return null; } });
    const it = stored?.items?.[0];
    ok(stored?.v === 1 && stored.items.length === 1 && it.anchor === 'gates' && it.pillar === 'gates' && it.locale === locale && it.view === view && it.exact === picked1.replace(/\s+/g, ' ').trim() && typeof it.prefix === 'string' && typeof it.suffix === 'string' && typeof it.id === 'string' && typeof it.t === 'number', `${tag}: the note is kept as schema v1, anchored to the pillar, with the selected text (${JSON.stringify(stored)?.slice(0, 160)})`);
    ok(await page.waitForFunction(() => !('highlights' in CSS) || CSS.highlights.get('lean-agentic-mark')?.size === 1, null, { timeout: 2000 }).then(() => true, () => false), `${tag}: the highlight is painted again on load, before the desk is opened`);
    await page.evaluate(() => scrollTo(0, 0)); await opener.click();
    ok(await items() === 1, `${tag}: the list survives the reload`);
    if (await clickFast(page.locator('[data-ann-go]').first(), `${tag}: "Go to it" never became clickable`)) await settle(page);
    { const top = await page.locator('article#gates').evaluate((e) => Math.round(e.getBoundingClientRect().top)); ok(top >= 0 && top <= 200, `${tag}: "Go to it" lands on the pillar (top ${top}px)`); }
    // ---- a quote the page no longer has is kept, and listed as not found rather than dropped
    await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('lean-agentic-notes')); s.items[0].exact = 'zzz not in page zzz'; localStorage.setItem('lean-agentic-notes', JSON.stringify(s)); });
    await page.reload({ waitUntil: 'networkidle' }); await instant(page); await opener.click();
    ok(await page.locator('[data-ann-unanchored] [data-ann-item]').count() === 1 && await items() === 1, `${tag}: a changed quote moves to "not found on this page" and is not lost`);
    { const n = await painted(page); if (n !== null) ok(n === 0, `${tag}: nothing is painted for a quote the page no longer has (${n})`); }
    // ---- export: a Markdown file, named, with a heading per pillar and the quote as a blockquote
    const dl = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.click('[data-ann-export]')]).then(([d]) => d, () => null);
    const md = dl ? fs.readFileSync(await dl.path(), 'utf8') : '';
    ok(dl !== null && dl.suggestedFilename() === 'lean-agentic-notes.md' && md.includes('## ') && /^> /m.test(md), `${tag}: export downloads lean-agentic-notes.md with a heading and a blockquote (${dl ? dl.suggestedFilename() : 'no download'}: ${JSON.stringify(md.slice(0, 80))})`);
    // ---- a note: select, Note, write in the toolbar's own composer, Save; the words are listed
    await page.locator('article#gates').scrollIntoViewIfNeeded(); await settle(page);
    const picked2 = await selectRule(page, view);
    ok(picked2 !== null && await page.locator('[data-ann-bar]').waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false), `${tag}: selecting again shows the toolbar again`);
    const bar = page.locator('[data-ann-bar]'), pane = page.locator('[data-desk-pane="notes"]');
    if (await clickFast(page.locator('[data-ann="note"]'), `${tag}: the note button never became clickable`)) {
      await bar.locator('textarea').first().waitFor({ timeout: 3000 }).catch(() => {});
      await bar.locator('textarea').first().fill('remember this');
      await clickFast(bar.getByRole('button', { name: ui.annSave, exact: true }), `${tag}: the "${ui.annSave}" button never became clickable`);
    }
    ok(await page.locator('[data-ann-item]', { hasText: 'remember this' }).count() === 1 && await items() === 2, `${tag}: the note is saved with its words and listed beside the highlight (${await items()} items)`);
    // ---- a note with no selection, from the pane: filed under the pillar the reader is at (Gates is in view)
    if (await clickFast(pane.locator('[data-ann-new]'), `${tag}: "New note" never became clickable`)) {
      await pane.locator('textarea').first().waitFor({ timeout: 3000 }).catch(() => {});
      await pane.locator('textarea').first().fill('a thought of my own');
      await clickFast(pane.getByRole('button', { name: ui.annSave, exact: true }), `${tag}: the pane's "${ui.annSave}" button never became clickable`);
    }
    { const own = await page.evaluate(() => JSON.parse(localStorage.getItem('lean-agentic-notes')).items.find((n) => n.note === 'a thought of my own'));
      ok(!!own && own.exact === '' && own.pillar === 'gates' && await items() === 3, `${tag}: a note written from the pane is kept with no quote, under the pillar in view (${JSON.stringify(own)?.slice(0, 120)})`); }
    // ---- clear all asks first, then empties the list
    page.once('dialog', (d) => d.accept());
    await page.click('[data-ann-clear]');
    ok(await page.locator('[data-ann-empty]').waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false) && await items() === 0, `${tag}: "Clear all" empties the list and brings the empty state back`);
    // ---- Ask: the tab fetches this language's static index once, ranks in the browser, links hits to anchors
    const indexRes = page.waitForResponse((r) => r.url().endsWith('/ask/index.json'), { timeout: 15000 }).then((r) => r, () => null);
    await page.click('[data-desk-tab="ask"]');
    const res = await indexRes;
    ok(res !== null && res.status() === 200 && res.url().endsWith(`/${loc}ask/index.json`), `${tag}: opening Ask fetches this language's index with a 200 (${res ? `${res.status()} ${res.url()}` : 'no request'})`);
    const idx = res ? await res.json().catch(() => null) : null;
    ok(idx?.locale === locale && idx.pillars?.length === 27 && idx.chunks?.length >= 100 && idx.chunks.every((c) => ['id', 'pillar', 'anchor', 'text'].every((k) => typeof c[k] === 'string' && c[k].length > 0)), `${tag}: the index holds 27 pillars and 100+ chunks, each with id, pillar, anchor and text (${idx ? `${idx.pillars?.length} pillars, ${idx.chunks?.length} chunks` : 'no json'})`);
    ok((await page.locator('[data-ask-mode]').textContent()).trim() === ui.askSearchOnly, `${tag}: with no key the pane says it is search only`);
    await page.locator('[data-ask-q]').fill('validate');
    await page.locator('[data-ask-form]').evaluate((f) => f.requestSubmit());   // input or textarea, Enter would mean different things
    await page.locator('[data-ask-hit]').first().waitFor({ timeout: 8000 }).catch(() => {});
    const hrefs = await page.locator('a[data-ask-go]').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
    ok(await page.locator('[data-ask-hit]').count() >= 1 && hrefs.some((h) => h === '#gates' || h.startsWith('#gates-')), `${tag}: "validate" finds passages, one of them in the Gates pillar (${hrefs.slice(0, 4)})`);
    ok(await page.locator('[data-ask-sources] a[href^="http"]').count() >= 1, `${tag}: the sources behind the pillars found are listed as links`);
    // the question is kept: once asked it is listed, survives a reload, and clicking it asks again
    // the history is the pane's empty state: out of the way while an answer is up, back when "New question" clears it
    ok(await page.locator('[data-ask-history]').isHidden(), `${tag}: the history steps aside while the passages are up`);
    await page.click('[data-ask-clear]');
    ok(await page.locator('[data-ask-history]').isVisible() && await page.locator('[data-ask-hist]').count() === 1 && (await page.locator('[data-ask-hist]').textContent()) === 'validate', `${tag}: "New question" shows the history with the question in it`);
    await page.click('[data-ask-hist]');
    ok(await page.locator('[data-ask-hit]').first().waitFor({ timeout: 8000 }).then(() => true, () => false) && await page.locator('[data-ask-history]').isHidden(), `${tag}: an earlier question asks again and the history steps aside again`);
    // ---- the hosted answer. The page is told a worker's address through the per-browser override the owner uses to
    // point a preview at a staging worker; the worker itself is played by a route, so what is proved here is the
    // browser's half of the protocol (worker/index.mjs's half is scripts/verify-worker.mjs): the mode line, the
    // posted body, hits re-rendered from the worker's ids, text streamed into a turn with its citation linked, the
    // answer joining the history, and the two refusals (429, under-the-floor) landing as a status line, not a turn.
    const gates = idx.chunks.find((c) => c.pillar === 'gates');
    let hosted = 'answer'; const posted = [];
    await page.route('https://ask.test/ask', (route) => {
      const req = route.request();
      const H = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'POST, OPTIONS' };
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: H });
      posted.push(JSON.parse(req.postData() ?? '{}'));
      if (hosted === '429') return route.fulfill({ status: 429, headers: H, contentType: 'application/json', body: '{"error":"a few questions a minute, please"}' });
      const ev = (o) => `data: ${JSON.stringify(o)}\n\n`;
      const body = hosted === 'none' ? ev({ type: 'hits', ids: [gates.id] }) + ev({ type: 'none' })
        : ev({ type: 'hits', ids: [gates.id] }) + ev({ type: 'text', text: 'From the method: run ' }) + ev({ type: 'text', text: `validate [${gates.id}].` }) + ev({ type: 'done' });
      return route.fulfill({ status: 200, headers: H, contentType: 'text/event-stream', body });
    });
    await page.evaluate(() => localStorage.setItem('lean-agentic-ask-endpoint', 'https://ask.test/ask'));
    await page.reload({ waitUntil: 'networkidle' }); await instant(page); await opener.click(); await page.click('[data-desk-tab="ask"]');
    await page.waitForFunction(() => document.querySelector('[data-ask-status]')?.hidden === true, null, { timeout: 15000 }).catch(() => {});
    ok((await page.locator('[data-ask-mode]').textContent()).trim() === ui.askHosted, `${tag}: with a worker and no key the pane says answers are hosted`);
    // a QUESTION, not the one word: "validate" alone scores 2.3 against a floor of 5, so the browser (rightly) says
    // no answer and never calls the worker -- the first run of this gate proved the floor that way
    const QH = 'what is the one validate command';
    await page.locator('[data-ask-q]').fill(QH); await page.locator('[data-ask-form]').evaluate((f) => f.requestSubmit());
    const aiTurn = page.locator('[data-ask-msgs] .ask-msg.ai');
    const streamed = await aiTurn.locator('a.ask-cite').first().waitFor({ timeout: 8000 }).then(() => true, () => false);
    ok(streamed, `${tag}: the worker's text streams into Claude's turn and its citation becomes a link (status: "${(await page.locator('[data-ask-status]').textContent()).trim()}")`);
    ok(posted.length === 1 && posted[0].q === QH && posted[0].locale === locale, `${tag}: the worker gets the question and the page's language, nothing else (${JSON.stringify(posted[0])})`);
    if (streamed) ok((await aiTurn.textContent()).includes('From the method: run validate') && (await aiTurn.locator('a.ask-cite').getAttribute('href')) === `#${gates.anchor}`, `${tag}: the citation points at the worker's hit (${await aiTurn.locator('a.ask-cite').getAttribute('href')})`);
    ok(await page.locator('[data-ask-hit]').count() === 1 && (await page.locator('[data-ask-hit]').getAttribute('data-ask-hit')) === gates.id, `${tag}: the passages shown are the worker's, re-rendered from its ids`);
    ok(await page.locator('[data-ask-msgs] .ask-foot .dbtn').count() === 1, `${tag}: a hosted answer can be saved as a note like any other`);
    await page.click('[data-ask-clear]');
    ok(await page.locator('[data-ask-hist][data-answered]').count() >= 1, `${tag}: the hosted answer is kept with its question`);
    hosted = '429'; await page.locator('[data-ask-q]').fill(QH); await page.locator('[data-ask-form]').evaluate((f) => f.requestSubmit());
    ok(await page.locator('[data-ask-status]').waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false) && (await page.locator('[data-ask-status]').textContent()).trim() === ui.askLimited && await aiTurn.count() === 0, `${tag}: a 429 is one status line, no turn, and the passages stay`);
    hosted = 'none'; await page.click('[data-ask-clear]'); await page.locator('[data-ask-q]').fill(QH); await page.locator('[data-ask-form]').evaluate((f) => f.requestSubmit());
    ok(await page.waitForFunction((s) => document.querySelector('[data-ask-status]')?.textContent.trim() === s, ui.askNoAnswer, { timeout: 5000 }).then(() => true, () => false) && await aiTurn.count() === 0, `${tag}: "none" from the worker is the no-answer line, no turn`);
    await page.evaluate(() => localStorage.removeItem('lean-agentic-ask-endpoint')); await page.unroute('https://ask.test/ask');
    // the 429 above was asked for, and Chrome logs a refused fetch as an error: those lines are the test's own, not the page's
    for (let i = log.length - 1; i >= 0; i--) if (log[i].includes('ask.test') || log[i].includes('status of 429')) log.splice(i, 1);
    { const h = await page.evaluate(() => { try { return JSON.parse(localStorage.getItem('lean-agentic-ask-history')); } catch { return null; } }); ok(h?.v === 1 && h.items?.some((i) => i.q === 'validate'), `${tag}: the history is stored (${JSON.stringify(h)?.slice(0, 80)})`); }
    // a hit is a jump: scrolled from the top so the move is the link's, not left over from the note above
    await page.evaluate(() => scrollTo(0, 0));
    if (await clickFast(page.locator('a[data-ask-go]').first(), `${tag}: the first hit's link never became clickable`)) await settle(page);
    { const y = await page.evaluate(() => scrollY); ok(y > 100, `${tag}: a hit's link takes the reader to the passage (scrollY ${y})`); }
    // ---- the bridge: "Ask about this" on a selection opens Ask with the quote already in the box
    if (await desk.isHidden()) await opener.click();
    await page.locator('article#gates').scrollIntoViewIfNeeded(); await settle(page);
    const picked3 = await selectRule(page, view);
    ok(picked3 !== null && await page.locator('[data-ann-bar]').waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false), `${tag}: selecting shows the toolbar for the ask bridge`);
    await clickFast(page.locator('[data-ann="ask"]'), `${tag}: "Ask about this" never became clickable`);
    const seeded = await page.locator('[data-ask-q]').inputValue();
    ok((await page.locator('[data-desk-tab="ask"]').getAttribute('aria-selected')) === 'true' && seeded.trim().length > 0, `${tag}: "Ask about this" opens Ask with the quote in the box ("${seeded.slice(0, 40)}")`);
    // ---- the Guide's reading sheet: a modal dialog that adopts the detail; a selection in there gets the toolbar
    // inside the dialog, Highlight stores it under the sheet's pillar, and it stays painted once the detail goes home
    if (view === 'guide') {
      const before = await items();
      if (await desk.isVisible()) await page.click('[data-desk-close]');   // the panel would cover the summary at this width
      await page.evaluate(() => scrollTo(0, 0));
      await page.locator('#gates .fold > summary').click();
      const dlg = page.locator('[data-sheet-dialog]');
      ok(await dlg.isVisible(), `${tag}: the Gates detail opens in the sheet`);
      const pickedS = await selectRule(page, 'sheet');
      ok(pickedS !== null && await page.locator('dialog[open] [data-ann-bar]').waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false), `${tag}: selecting inside the sheet shows the toolbar inside the dialog ("${pickedS}")`);
      await clickFast(page.locator('dialog[open] [data-ann="mark"]'), `${tag}: the sheet's highlight button never became clickable`);
      { const s = await page.evaluate(() => JSON.parse(localStorage.getItem('lean-agentic-notes')).items.at(-1)); ok(s?.pillar === 'gates' && typeof s.anchor === 'string' && s.anchor.startsWith('gates'), `${tag}: a highlight made in the sheet is filed under Gates (${s?.anchor})`); }
      { const n = await painted(page); if (n !== null) ok(n >= 1, `${tag}: it is painted inside the sheet (${n})`); }
      await dlg.locator('[data-sheet-close]').click(); await page.waitForTimeout(300);
      ok(await dlg.isHidden() && await page.locator('[data-ann-item]').count() === before + 1, `${tag}: the sheet closes and the note stays listed`);
      { const n = await painted(page); if (n !== null) ok(n >= 1, `${tag}: still painted once the detail is back in the page (${n})`); }
    }
    // ---- axe with the desk open, on each pane
    if (await desk.isHidden()) await opener.click(); await page.click('[data-desk-tab="ask"]');
    { const bad = await axeBad(page); ok(bad.length === 0, `${tag}, Ask open: axe ${axeMsg(bad)}`); }
    await page.click('[data-desk-tab="notes"]');
    { const bad = await axeBad(page); ok(bad.length === 0, `${tag}, Notes open: axe ${axeMsg(bad)}`); }
    log.forEach((l) => failures.push(`${tag}: ${l}`)); await close();
    // ---- a phone: the desk is a bottom sheet, and opening it adds no sideways scroll
    const ph = await open(`${loc}${view}`, { width: 375, height: 800 });
    if (await clickFast(ph.page.locator('[data-desk-open]').first(), `${tag} (phone): the opener never became clickable`)) {
      await ph.page.locator('[data-desk]').waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
      const sw = await sideways(ph.page); ok(sw.over <= 1, `${tag} (phone): no sideways scroll at 375px with the desk open (${sw.over}px${sw.who ? ': ' + sw.who : ''})`);
      const w = (await ph.page.locator('[data-desk]').boundingBox())?.width ?? Infinity; ok(w <= 375, `${tag} (phone): the desk fits the phone (${Math.round(w)}px)`);
    }
    ph.log.forEach((l) => failures.push(`${tag} (phone): ${l}`)); await ph.close();
  }
});

// ---------------------------------------------------------------- METHOD (the one-page overview, both languages)
task('method', 'method', 21709, async () => {
  const guideIds = await (async () => { const { page, close } = await open('guide'); const ids = await page.evaluate(() => [...document.querySelectorAll('[id]')].map((e) => e.id)); await close(); return new Set(ids); })();
  for (const view of ['method', 'es/method']) {
    const { page, log, close } = await open(view);
    ok(await page.locator('main section.m-sec').count() === 8, `${view}: eight sections`);
    ok(await page.locator('.m-flow > li').count() === 8 && await page.locator('.m-homes .home').count() === 3, `${view}: the flow has eight steps and there are three homes`);
    const jumps = await page.locator('.m-jump a').evaluateAll((as) => as.map((a) => a.getAttribute('href').slice(1)).filter((id) => !document.getElementById(id)));
    ok(jumps.length === 0, `${view}: every jump link resolves (${jumps})`);
    const pills = await page.locator('a.pill').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
    const bad = pills.filter((h) => !guideIds.has(h.split('#')[1]) || !h.includes('/guide/'));
    ok(pills.length > 40 && bad.length === 0, `${view}: every pillar chip opens its pillar in the Guide (${pills.length} chips, bad: ${bad.slice(0, 3)})`);
    ok(await page.locator('.m-princ li').count() === 11 && await page.locator('.m-tiers li').count() === 4, `${view}: eleven principles and four tiers`);
    await page.click('[data-theme-set="dark"]'); ok(await page.evaluate(() => document.documentElement.dataset.theme) === 'dark', `${view}: theme switch works`);
    log.forEach((l) => failures.push(`${view}: ${l}`)); await close();
    const ph = await open(view, { width: 375, height: 800 });
    { const sw = await sideways(ph.page); ok(sw.over <= 1, `${view}: no sideways scroll at 375px (${sw.over}px${sw.who ? ': ' + sw.who : ''})`); }
    ph.log.forEach((l) => failures.push(`${view} (phone): ${l}`)); await ph.close();
    for (const scheme of ['light', 'dark']) {
      const a = await open(view, { scheme }); await a.page.click(`[data-theme-set="${scheme}"]`);
      const res = await new AxeBuilder({ page: a.page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      const v = res.violations.filter((x) => ['serious', 'critical'].includes(x.impact));
      ok(v.length === 0, `${view} ${scheme}: axe ${v.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')}`).join('; ')}`);
      await a.close();
    }
  }
  for (const v of ['plain', 'guide', 'story', 'es/plain']) {
    const { page, close } = await open(v);
    const h = await page.locator('[data-switch="method"]').getAttribute('href');
    ok(h.endsWith('/method/') && h.startsWith(v.startsWith('es/') ? '/es/' : '/method'), `${v}: the view switch opens the method page with no #pillar (${h})`);
    await close();
  }
  { const { page, close } = await open('method');
    ok(await page.evaluate(() => [...document.querySelector('nav[aria-label="Reading view"]').children].map((e) => e.hasAttribute('data-nav-plays') ? 'plays' : e.getAttribute('data-switch') ?? 'method').join(',')) === 'overview,method,guide,story,plain,plays', 'method: view switch is Overview, Method, Guide, Story, Plain, then Plays');
    ok((await page.locator('html').getAttribute('lang')) === 'en' && await page.locator('.m-untr').count() === 0, 'method: no untranslated tag in English');
    await close(); }
  { const { page, close } = await open('es/method');
    ok(await page.locator('.m-untr').count() === 0 && (await page.locator('main').getAttribute('lang')) === null && (await page.locator('h1').textContent()).startsWith('Lean Agile, con'), 'es/method: the page is translated, with no untranslated tag');
    await close(); }
  // a chip takes the reader to the Guide, where a box in the top-left corner brings them back to the same place
  for (const loc of ['', 'es/']) {
    const { page, log, close } = await open(`${loc}method`); await instant(page);
    await page.evaluate(() => document.getElementById('flow').scrollIntoView()); await page.waitForTimeout(150);
    const y0 = await page.evaluate(() => scrollY);
    await Promise.all([page.waitForURL(/\/guide\/#tracker$/), page.locator('#flow a.pill[href$="#tracker"]').first().click()]);
    await page.waitForLoadState('networkidle');
    const back = page.locator('[data-back-method]');
    ok(await back.isVisible(), `${loc}guide: the back-to-method box shows after a chip`);
    const box = await back.boundingBox(); ok(box.x < 40 && box.y < 40, `${loc}guide: the box sits in the top-left corner (${Math.round(box.x)},${Math.round(box.y)})`);
    await page.reload({ waitUntil: 'networkidle' }); ok(await back.isVisible(), `${loc}guide: the box survives a reload`);
    await Promise.all([page.waitForURL(/\/method\/$/), back.click()]); await page.waitForLoadState('load'); await page.waitForTimeout(200);
    const y1 = await page.evaluate(() => scrollY);
    ok(Math.abs(y1 - y0) <= 4, `${loc}method: the box returns the reader to the same place (${y0} -> ${y1})`);
    await page.goto(`${base}/${loc}guide/`, { waitUntil: 'networkidle' });
    ok(await page.locator('[data-back-method]').isHidden(), `${loc}guide: no box once the trip is over`);
    log.forEach((l) => failures.push(`${loc}method trip: ${l}`)); await close();
  }
  { const { page, close } = await open('guide'); ok(await page.locator('[data-back-method]').isHidden(), 'guide: no back box when the reader did not come from Method'); await close(); }
  { const top = async (v, sel) => { const { page, close } = await open(v); const y = await page.evaluate((q) => Math.round(document.querySelector(q).getBoundingClientRect().top), sel); await close(); return y; };
    const g = await top('guide', '.g-top'), pl = await top('plain', '.topbar');
    ok(Math.abs(g - pl) <= 2, `guide: the header bar sits as close to the top as in Plain (${g} vs ${pl})`); }
  // The root opens the Overview, full stop. It used to honour a remembered view, which read as a courtesy
  // and was not: every switcher link and every CTA on the Overview wrote that memory, so a reader who
  // followed one link from the front door never saw the front door again. The stale key is set here on
  // purpose -- a reader who used the site before this changed still has one in their browser, and it must
  // not be able to reach past this. The language memory is a different thing and still decides the prefix.
  { const ctx = await browser.newContext(); const page = await ctx.newPage();
    await page.goto(`${base}/`); await page.waitForURL(/\/overview\/$/); ok(true, 'root: opens Overview');
    await page.evaluate(() => localStorage.setItem('lean-agentic-view', 'plain')); await page.goto(`${base}/`); await page.waitForURL(/\/overview\/$/); ok(true, 'root: a view remembered from before this changed does not win');
    await page.evaluate(() => localStorage.setItem('lean-agentic-lang', 'es')); await page.goto(`${base}/`); await page.waitForURL(/\/es\/overview\/$/); ok(true, 'root: the remembered language still decides which Overview');
    await page.evaluate(() => { localStorage.removeItem('lean-agentic-view'); localStorage.removeItem('lean-agentic-lang'); }); await page.goto(`${base}/es/`); await page.waitForURL(/\/es\/overview\/$/); ok(true, 'es root: opens the Spanish Overview');
    await ctx.close(); }
});

// ---------------------------------------------------------------- OVERVIEW (the front door, both languages)
// A play: one argument across several pillars. Complete without script (every lookup shows); with it, a step bar
// narrows to one step and "show all" restores the four. Its chips and chain open real pillars, and every pillar
// a play names links back to it.
// One task per play, so they run in parallel. Each play has the same shape (four lookups, a four-link chain), so the
// same checks hold for all of them; the ids come from the data file, so a new play is covered without editing this.
const PLAYS = yaml.load(fs.readFileSync(path.resolve(import.meta.dirname, '../content/data/plays.yaml'), 'utf8')).plays;
for (const P of PLAYS) task(`plays:${P.id}`, 'method', 9000, async () => {
  const guideIds = await (async () => { const { page, close } = await open('guide'); const ids = await page.evaluate(() => [...document.querySelectorAll('[id]')].map((e) => e.id)); await close(); return new Set(ids); })();
  for (const view of [`plays/${P.id}`, `es/plays/${P.id}`]) {
    const { page, log, close } = await open(view);
    ok(await page.locator('[data-row]').count() === 4 && await page.locator('[data-row]:visible').count() === 1, `${view}: four lookups, one shown at a time`);
    await page.click('[data-step="3"]'); ok(await page.locator('[data-row="3"]').isVisible() && !(await page.locator('[data-row="0"]').isVisible()), `${view}: a step button shows that step only`);
    await page.click('[data-step-all]'); ok(await page.locator('[data-row]:visible').count() === 4, `${view}: show all puts the four back`);
    const trunk = await page.locator('[data-row="3"] .p-after .cells i.on').count(), long = await page.locator('[data-row="3"] .p-before .cells i.on').count();
    ok(trunk === 4 && long === 0, `${view}: by the last lookup the trunk lane has the whole chain and the long-lived lane none (${trunk}, ${long})`);
    const links = await page.locator('a.pill, .p-chain a.box').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
    const bad = links.filter((h) => !h.includes('/guide/') || !guideIds.has(h.split('#')[1]));
    ok(links.length === 12 && bad.length === 0, `${view}: every chip and chain box opens its pillar in the Guide (${links.length}, bad: ${bad})`);
    // presenter mode: one section per screen, notes shown, arrows step, the last slide stops, Esc returns to the page
    ok(!(await page.locator('.p-speaker').first().isVisible()), `${view}: speaker notes stay hidden while reading`);
    await page.click('[data-present]');
    ok(await page.locator('[data-slide]:visible').count() === 1 && !(await page.locator('[data-slide="hero"] .p-speaker').isVisible()) && !(await page.locator('.m-top').isVisible()), `${view}: Present shows the first slide alone, notes off by default`);
    await page.click('[data-deck-notes]'); ok(await page.locator('[data-slide="hero"] .p-speaker').isVisible(), `${view}: notes turn on`);
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
    ok(await page.locator('[data-slide="test"]').isVisible() && await page.locator('[data-deck-next]').isDisabled(), `${view}: the arrow keys step to the last slide and stop there`);
    await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft');
    await page.click('[data-step="1"]'); ok(await page.locator('[data-row="1"]').isVisible(), `${view}: the lookups still step inside the slide`);
    await page.click('[data-deck-notes]'); ok(!(await page.locator('[data-slide="question"] .p-speaker').isVisible()), `${view}: notes turn off again`);
    await page.keyboard.press('Escape');
    ok(await page.locator('[data-slide]:visible').count() === 5 && !(await page.locator('[data-deckbar]').isVisible()) && await page.locator('.m-top').isVisible(), `${view}: Esc returns to the whole page`);
    await page.click('[data-step-all]');
    await page.click('[data-theme-set="dark"]'); ok(await page.evaluate(() => document.documentElement.dataset.theme) === 'dark', `${view}: theme switch works`);
    log.forEach((l) => failures.push(`${view}: ${l}`)); await close();
    const nojs = await browser.newContext({ javaScriptEnabled: false }); const np = await nojs.newPage(); await np.goto(`${base}/${view}/`);
    ok(await np.locator('[data-row]:visible').count() === 4 && !(await np.locator('[data-step-bar]').isVisible()) && !(await np.locator('[data-present]').isVisible()), `${view}: without script every lookup shows, and neither the step bar nor Present appears`);
    await nojs.close();
    const ph = await open(view, { width: 375, height: 800 });
    { const sw = await sideways(ph.page); ok(sw.over <= 1, `${view}: no sideways scroll at 375px (${sw.over}px${sw.who ? ': ' + sw.who : ''})`); }
    ph.log.forEach((l) => failures.push(`${view} (phone): ${l}`)); await ph.close();
    for (const scheme of ['light', 'dark']) {
      const a = await open(view, { scheme }); await a.page.click(`[data-theme-set="${scheme}"]`); await a.page.click('[data-step-all]');
      const res = await new AxeBuilder({ page: a.page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      const v = res.violations.filter((x) => ['serious', 'critical'].includes(x.impact));
      ok(v.length === 0, `${view} ${scheme}: axe ${v.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')}`).join('; ')}`);
      await a.close();
    }
  }
});
// The list of plays: one card per play, in data order, each opening its play; the chips open the Guide; every
// play and every pillar with a play links back to the list. Complete without script, no sideways scroll, axe clean.
task('plays:index', 'method', 6000, async () => {
  for (const [view, pre] of [['plays', ''], ['es/plays', '/es']]) {
    const { page, log, close } = await open(view);
    const cards = await page.locator('[data-play-card]').evaluateAll((cs) => cs.map((c) => [c.dataset.playCard, c.querySelector('h2 a').getAttribute('href')]));
    ok(cards.map((c) => c[0]).join() === PLAYS.map((P) => P.id).join() && cards.every(([id, h]) => h === `${pre}/plays/${id}/`), `${view}: one card per play, each opening it (${cards})`);
    ok(await page.locator('[data-play-card] a.pill').count() === PLAYS.reduce((n, P) => n + P.pillars.length, 0), `${view}: every card shows its pillars`);
    ok((await page.locator('[data-lang]').getAttribute('href')) === (pre ? '/plays/' : '/es/plays/'), `${view}: the language switch stays on the list`);
    ok(await page.locator('nav.seg [aria-current="page"]').textContent() === (pre ? 'Jugadas' : 'Plays'), `${view}: Plays is the current entry in the top menu`);
    await page.locator('[data-play-card] h2 a').first().click(); await page.waitForURL(`**${pre}/plays/${PLAYS[0].id}/`);
    ok(await page.locator('a.p-back[data-plays-all]').getAttribute('href') === `${pre}/plays/`, `${view}: a play links back to the list`);
    log.forEach((l) => failures.push(`${view}: ${l}`)); await close();
    const ph = await open(view, { width: 375, height: 800 });
    { const sw = await sideways(ph.page); ok(sw.over <= 1, `${view}: no sideways scroll at 375px (${sw.over}px${sw.who ? ': ' + sw.who : ''})`); }
    ph.log.forEach((l) => failures.push(`${view} (phone): ${l}`)); await ph.close();
    for (const scheme of ['light', 'dark']) {
      const a = await open(view, { scheme }); await a.page.click(`[data-theme-set="${scheme}"]`);
      const res = await new AxeBuilder({ page: a.page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      const v = res.violations.filter((x) => ['serious', 'critical'].includes(x.impact));
      ok(v.length === 0, `${view} ${scheme}: axe ${v.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')}`).join('; ')}`);
      await a.close();
    }
  }
  for (const [view, pre] of [['guide', ''], ['plain', ''], ['es/guide', '/es']]) {
    const { page, close } = await open(view);
    const all = await page.locator('#trunk [data-plays-all]').getAttribute('href');
    const named = new Set(PLAYS.flatMap((P) => P.pillars));
    const unnamed = fs.readdirSync(path.resolve(import.meta.dirname, '../content/pillars')).map((f) => f.replace(/^\d+-|\.mdx$/g, '')).filter((id) => !named.has(id));
    const stray = unnamed.length ? await page.locator(unnamed.map((id) => `#${id} [data-plays-all]`).join(', ')).count() : 0;
    ok(all === `${pre}/plays/` && stray === 0, `${view}: a pillar with a play also links to the list, one without shows nothing (${all}, stray ${stray} in ${unnamed})`);
    await close();
  }
});
// Each pillar links to exactly the plays that name it, in every view; a pillar no play names shows none.
task('plays:links', 'method', 3000, async () => {
  const named = new Map(); for (const P of PLAYS) for (const id of P.pillars) named.set(id, [...(named.get(id) ?? []), P.id]);
  for (const [view, pre] of [['guide', ''], ['plain', ''], ['es/guide', '/es']]) {
    const { page, close } = await open(view);
    const ALL = fs.readdirSync(path.resolve(import.meta.dirname, '../content/pillars')).map((f) => f.replace(/^\d+-|\.mdx$/g, ''));
    for (const id of ALL) {
      const want = (named.get(id) ?? []).map((p) => `${pre}/plays/${p}/`);
      const have = await page.locator(`#${id} [data-play-link]`).evaluateAll((as) => as.map((a) => a.getAttribute('href')));
      ok(have.length === want.length && want.every((w) => have.some((h) => h.endsWith(w))), `${view}: #${id} links to exactly its plays (want ${want}, have ${have})`);
    }
    await close();
  }
});

// The LLM digest (src/lib/digest.ts) and the agent prompts. Served over HTTP like the site, so a 404 or a wrong
// type shows up here; checked against the pillars on disk, so a pillar added without its digest entry fails.
task('digest', 'method', 4000, async () => {
  const ALL = fs.readdirSync(path.resolve(import.meta.dirname, '../content/pillars')).map((f) => f.replace(/^\d+-|\.mdx$/g, ''));
  const get = async (u) => { const r = await fetch(base + u); return { status: r.status, type: r.headers.get('content-type') ?? '', text: await r.text() }; };
  const versionOf = (t) => /^guide: .*· version: (\S+) ·/m.exec(t)?.[1];
  // One build, one version: the digest, every pillar file, the checks file and every prompt, in both languages.
  // A file from another build would let an agent mix two versions of the guide without noticing.
  const versions = new Map();
  const seen = (u, t) => versions.set(u, versionOf(t));
  for (const pre of ['', '/es']) {
    const llms = await get(`${pre}/llms.txt`);
    ok(llms.status === 200 && llms.type.startsWith('text/plain'), `${pre}/llms.txt is served as text (status ${llms.status}, ${llms.type})`);
    seen(`${pre}/llms.txt`, llms.text);
    for (const id of ALL) {
      const n = llms.text.split('\n').filter((l) => l.startsWith('- [') && l.includes(`${pre}/pillars/${id}.md)`)).length;
      ok(n === 1, `${pre}/llms.txt lists ${id} exactly once (found ${n})`);
      const md = await get(`${pre}/pillars/${id}.md`);
      ok(md.status === 200, `${pre}/pillars/${id}.md is served (status ${md.status})`);
      seen(`${pre}/pillars/${id}.md`, md.text);
      ok(/\n## (Check|Verificación)\n/.test(md.text) && /(Negative test|Prueba negativa): /.test(md.text), `${pre}/pillars/${id}.md has its check block`);
      const srcs = md.text.split(/\n## (?:Sources|Fuentes)\n/)[1]?.trim().split('\n') ?? [];
      ok(srcs.filter((l) => l.startsWith('- [')).length <= 3, `${pre}/pillars/${id}.md lists at most 3 sources`);
    }
    const checks = await get(`${pre}/checks.md`);
    ok(checks.status === 200, `${pre}/checks.md is served`); seen(`${pre}/checks.md`, checks.text);
    for (const id of ALL) ok(checks.text.includes(` · ${id} · `), `${pre}/checks.md has ${id}`);
    ok(/(Run by: a person|Lo corre: una persona)/.test(checks.text) && /\n1\. (How does it work|¿Cómo funciona)\?/.test(checks.text), `${pre}/checks.md marks the person-run check and carries its steps`);
    for (const n of ['base', 'check', 'setup']) {
      const r = await get(`${pre}/prompts/${n}.md`);
      ok(r.status === 200 && r.text.startsWith('# ') && !r.text.includes('{{'), `${pre}/prompts/${n}.md is served, every placeholder filled`);
      seen(`${pre}/prompts/${n}.md`, r.text);
    }
  }
  const vs = new Set(versions.values());
  ok(vs.size === 1 && !vs.has(undefined), `every digest file carries one version (found ${[...vs]} across ${versions.size} files)`);
  // The copy text works pasted alone: rules, task, pillar, all absolute. A bare "base.md" or "llms.txt" in it
  // would send an agent looking for a file it was never given.
  const bare = (c) => c.replace(/https?:\/\/\S+/g, '').match(/\b[\w-]+\.(?:md|txt)\b/g) ?? [];
  for (const [view, pre] of [['guide', ''], ['plain', ''], ['es/guide', '/es'], ['es/plain', '/es']]) {
    const { page, close } = await open(view);
    const codes = await page.locator('[data-agent-check] code').allTextContents();
    ok(codes.length === ALL.length, `${view}: one agent check per pillar (found ${codes.length})`);
    ok(codes.every((c) => c.includes(`${pre}/llms.txt`) && c.includes(`${pre}/prompts/base.md`) && /\npillar: [\w-]+\n\S+\/pillars\/[\w-]+\.md$/.test(c)), `${view}: every agent check holds the base rules' links and ends with its pillar and file`);
    const rel = codes.flatMap(bare);
    ok(rel.length === 0, `${view}: the agent check text has no relative file reference (${[...new Set(rel)].slice(0, 5)})`);
    ok(codes.every((c) => versionOf(c) === [...vs][0]), `${view}: the agent check carries the same version as the digest`);
    await close();
  }
  for (const view of ['story', 'es/story']) {
    const { page, close } = await open(view);
    ok(await page.locator('[data-agent-check]').count() === 0, `${view}: no agent check in the Story`);
    await close();
  }
});

task('overview', 'overview', 30328, async () => {
  const guideIds = await (async () => { const { page, close } = await open('guide'); const ids = await page.evaluate(() => [...document.querySelectorAll('[id]')].map((e) => e.id)); await close(); return new Set(ids); })();
  // the authored result and its authored split, read from the source the renderer reads: the painted lines below
  // are checked against this, not against each other. The ES page has no Spanish body, so both locales render
  // these same English strings (the h1-for-h1 fallback check further down is the same fact).
  // The result row, per locale. It used to be read from the English yaml only and compared against both pages,
  // which was correct exactly while the Spanish Overview had no overlay and fell back to English copy. It has
  // one now, so each page is checked against the split its OWN language authored.
  const sumOf = (locale) => {
    const rel = locale === 'en' ? 'content/data/overview.yaml' : `content/${locale}/data/overview.yaml`;
    const f = path.resolve(import.meta.dirname, '..', rel);
    const own = fs.existsSync(f) ? (yaml.load(fs.readFileSync(f, 'utf8')).hero?.equation?.at(-1) ?? {}) : {};
    const base = yaml.load(fs.readFileSync(path.resolve(import.meta.dirname, '../content/data/overview.yaml'), 'utf8')).hero.equation.at(-1);
    return { ...base, ...own };            // an overlay may translate some keys and fall back for the rest
  };
  // the slider: five real screenshots that load, each with an alt, a caption and a CTA into that entry point.
  // Stepping through every snap target (with settle time) puts each lazy image inside Chrome's load margin.
  const h1s = {};
  for (const view of ['overview', 'es/overview']) {
    const { page, log, close } = await open(view, { reduced: true, until: 'load' }); await instant(page);
    const pre = view.startsWith('es/') ? '/es' : '';
    const SUM = sumOf(view.startsWith('es/') ? 'es' : 'en');
    h1s[view] = (await page.locator('main h1').textContent()).trim();
    const secs = await page.locator('main > section.ov-sec').evaluateAll((ss) => ss.map((s) => s.id));
    ok(secs.join() === 'what,how,seats,deeper,gains', `${view}: five sections in the reading order (${secs.join()})`);
    ok((await page.locator('main h1').count()) === 1 && h1s[view].length > 10, `${view}: the hero holds one h1`);
    // ONE assertion over every link on the page, instead of one per group (hero CTAs, slide CTAs, go-deeper):
    // a per-group check can only verify the links that exist, and the omission this contract fails on is always
    // the link that does not. href in the view set <=> data-switch, and the attribute names the view it opens.
    // It cannot rot as sections are added, and common.ts ends a method trip on exactly this attribute.
    // The lookup is keyed on the href's PATH, not the whole string: the law is "path in the view set <=>
    // data-switch", and a fragment is not part of a view's identity. The hero CTAs deep-link into the
    // Guide's doors (/guide/#panel-pain), and a whole-href key reported every one of them as a mismatch.
    // a.pill is the one family that must NOT carry the attribute even though its path is a view's: a chip
    // opens a pillar inside the Guide and STARTS a method trip, while common.ts ends a trip on any
    // [data-switch] click, so a chip that carried one would end the trip it just started. Its own href
    // contract is the assertion further down. Every other link on the page is held to the law.
    // A LOOK IS A SUB-PATH OF ITS VIEW, not a second view: /story/comic/ is the Story worn as a comic, so
    // the specimen chip that opens it names `story`, and a lookup keyed on whole view paths alone reported
    // it as a link that must carry no attribute at all. The resolver drops one trailing segment when the
    // path is not itself a view's, which makes the law look-aware without widening the view set it reads.
    const viewMap = Object.fromEntries(['method', 'plain', 'guide', 'story'].map((v) => [`${pre}/${v}/`, v]));
    const mismatched = await page.evaluate((map) => {
      const want = (h) => { const p = h.split('#')[0]; return map[p] ?? map[p.replace(/[^/]+\/$/, '')] ?? null; };
      return [...document.querySelectorAll('a[href]')]
        .map((a) => ({ href: a.getAttribute('href'), got: a.getAttribute('data-switch'), want: a.classList.contains('pill') ? null : want(a.getAttribute('href')) }))
        .filter((x) => x.got !== x.want)
        .map((x) => `${x.href} carries data-switch=${x.got ?? '(none)'}, expected ${x.want ?? '(none)'}`);
    }, viewMap);
    ok(mismatched.length === 0, `${view}: every cross-view link names its view in data-switch, no chip carries one, and no other link does either (${mismatched.slice(0, 3).join('; ')})`);
    const eq = await page.locator('#what ol.ov-eq > li').evaluateAll((ls) => ({ n: ls.length, sum: ls.map((l) => l.classList.contains('is-sum')).join() }));
    ok(eq.n === 3 && eq.sum === 'false,false,true', `${view}: the equation is two addends and a sum, the sum last in the markup (${JSON.stringify(eq)})`);
    // the result paints as two lines and must be heard as one sentence. Asked of the accessibility tree by
    // role and name, not read off the attribute that happens to supply the name today.
    const sumText = (await page.locator('#what .ov-eq .is-sum .k').textContent()).replace(/\s+/g, ' ').trim();
    ok(sumText.length > 10 && await page.getByRole('img', { name: sumText, exact: true }).count() === 1, `${view}: the result is one mark whose name is the unsplit sentence ("${sumText}")`);
    // the split itself: the first painted line is exactly `break` from the yaml and the lines rejoin into `k`
    // character for character (nothing dropped, nothing invented), while the name stays the unsplit sentence.
    // The check above compares the name to the painted text, so it holds whether or not the split happened;
    // this one fails if the result stops painting as two lines or the split drifts from the authored one.
    // The build-time half -- every `break` that must make the build throw instead of paint a drifted split --
    // is scripts/verify-overview-break.mjs: a build that dies never produces HTML for this suite to read.
    const lines = await page.locator('#what .ov-eq .is-sum .k > span').evaluateAll((ss) => ss.map((s) => s.textContent));
    const name = await page.locator('#what .ov-eq .is-sum .k').getAttribute('aria-label');
    ok(lines.length === 2 && lines[0] === SUM.break && lines.join('') === SUM.k && name === SUM.k,
      `${view}: the result paints the authored split and is named with the whole sentence (lines ${JSON.stringify(lines)}, name "${name}", yaml break "${SUM.break}")`);
    // the two CTAs land on the Guide AND on a real id inside it. Both used to resolve to the bare
    // /guide/, which is also what a fragment that resolves to nothing would look like from out here: the
    // same guarantee a.pill already has (every chip's fragment is an id on the Guide page), extended to
    // the CTAs, on both locales -- the panel ids are the EN door ids, which the ES overlay does not re-key.
    // The row is tiered now: five links, of which the first two are the ways in and the three behind them
    // are specimens of the other views. The door contract is the TIER-ONE pair's alone — a specimen opens
    // a view, not a door inside the Guide — so the slice is what the law is asserted over, while the count
    // still holds the whole row and fails if a chip goes missing.
    const ctas = await page.locator('.ov-cta a').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
    // Tier one is read off the markup, not counted: `as` in the yaml is what puts an entry on line one and
    // draws it, so the suite asks the row which links those are rather than re-deriving a slice index that
    // the content can change under it. Of the three, the two that carry a fragment have to land on a real
    // door; the third (Open the guide) opens the view's own top, which is the whole point of it.
    const way = await page.locator('.ov-cta-lead a').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
    const ctaBad = way.filter((h) => h.split('#')[0] !== `${pre}/guide/` || (h.includes('#') && !guideIds.has(h.split('#')[1])));
    ok(ctas.length === 6 && way.length === 3 && ctaBad.length === 0, `${view}: the hero row is six links, three of them ways into the Guide, each on a real door or the view's own top (${ctas.join(', ')}; bad: ${ctaBad.join(', ')})`);
    ok(await page.locator('section#gains').count() === 1 && await page.locator('#gains ul.ov-gains > li').count() === 5, `${view}: the gains section holds five rows`);
    // NOTHING on this page is fetched up front any more. The eager hint used to sit on slide 1, as the first
    // image a scroll reached; slides 1 and 2 are live frames now, so the first IMAGE is slide 3 -- two slides
    // off to the right, inside a horizontal scroller nobody has reached -- and eager on it would fetch a
    // screenshot for a mat that is not on screen. The live frames are whole pages and are lazy for a larger
    // version of the same reason. And nothing carries a priority hint: the LCP element is the result's own
    // text (measured -- see the loading-priority block near the end of this file), so anything that outranks
    // it in the queue outranks the font and CSS that text is waiting on.
    const eager = await page.locator('img[loading="eager"], iframe[loading="eager"]').evaluateAll((is) => is.map((i) => {
      const li = i.closest('.sl');
      return li ? `sl#${[...li.parentElement.children].indexOf(li) + 1}` : (i.closest('figure')?.className || i.className || i.getAttribute('src'));
    }));
    const hinted = await page.locator('img[fetchpriority]').evaluateAll((is) => is.map((i) => `${i.getAttribute('src')}:${i.getAttribute('fetchpriority')}`));
    ok(eager.length === 0, `${view}: nothing in the carousel is fetched before a scroll reaches it (${JSON.stringify(eager)})`);
    ok(hinted.length === 0, `${view}: no image front-runs the result text with a priority hint (${JSON.stringify(hinted)})`);
    const seats = await page.locator('.ov-seat li').allTextContents();
    ok(seats.length === 4 && seats.every((s) => s.trim().length > 12), `${view}: the seat strip names four seats, one phrase each (${seats.map((s) => s.trim().slice(0, 12))})`);
    const pills = await page.locator('a.pill').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
    const bad = pills.filter((h) => !guideIds.has(h.split('#')[1]) || !h.includes('/guide/'));
    ok(pills.length > 0 && bad.length === 0, `${view}: every chip opens its pillar in the Guide (${pills.length} chips, bad: ${bad.slice(0, 3)})`);
    const chipRows = await page.locator('#gains .ov-gains > li').evaluateAll((ls) => ls.map((l) => l.querySelectorAll('a.pill').length));
    ok(chipRows.length === 5 && chipRows.every((n) => n > 0), `${view}: every gains row carries the chips the check above resolves (${chipRows.join(',')})`);
    // the slider: five real screenshots that load, each with an alt, a caption and a CTA into that entry point.
    // Stepping through every snap target (with settle time) puts each lazy image inside Chrome's load margin.
    // The assertions below measure shape, not strings -- an alt and a caption of some length, a CTA naming a
    // real view -- so the same pass holds for both languages now that the Spanish page has its own copy.
    // (The five screenshots themselves are captured from the English pages; scripts/capture-tour.mjs takes no
    // locale, so the Spanish page shows English screens with Spanish captions around them.)
    await page.evaluate(() => document.getElementById('how').scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(300);
    for (const f of [0.25, 0.5, 0.75, 1]) { await page.locator('.sl-track').evaluate((t, x) => { t.scrollLeft = (t.scrollWidth - t.clientWidth) * x; }, f); await page.waitForTimeout(350); }
    // the frames are a state to wait for, not a clock: every live slide has a complete document before it is read.
    // (The page opened on `load`, not networkidle -- see open() -- so this is where the frames are waited for.)
    ok(await page.waitForFunction(() => { const fs = [...document.querySelectorAll('#how .sl-frame')]; return fs.length === 5 && fs.every((f) => { try { return f.contentDocument?.readyState === 'complete' && f.contentDocument.body.children.length > 0; } catch { return false; } }); }, null, { timeout: 45000 }).then(() => true, () => false),
      `${view}: the five live frames all reach a complete document once scrolled into reach`);
    // A slide shows its view one of two ways now: a captured PNG, or the view itself in an iframe. The shape
    // the caption and CTA have to hold is the same either way, and so is "the picture arrived" -- for a live
    // slide that means a frame with a document in it, with a real description beside it, since an aria-hidden
    // iframe contributes no accessible name of its own.
    const slides = await page.locator('#how .sl').evaluateAll((ls) => ls.map((l) => {
      const i = l.querySelector('img'), f = l.querySelector('iframe');
      return {
        live: !!f,
        loaded: f ? !!f.contentDocument && f.contentDocument.body.children.length > 0 : !!i && i.complete && i.naturalWidth > 0,
        alt: (f ? (l.querySelector('.vh')?.textContent ?? '') : (i?.getAttribute('alt') ?? '')).length,
        rawCap: l.querySelector('.cap')?.textContent ?? '', cta: l.querySelector('figcaption a')?.getAttribute('data-switch') ?? '',
      };
    }));
    ok(slides.length === 5 && slides.every((s) => s.loaded && s.alt > 20 && s.rawCap.length > 20 && !/\*\*/.test(s.rawCap) && ['guide', 'story', 'plain'].includes(s.cta)), `${view}: the five slides show a loaded screenshot or a live view, a description, an inline-markdown caption and a CTA (${JSON.stringify(slides.map((s) => [s.live ? 'live' : 'png', s.loaded, s.alt, s.rawCap.slice(0, 20)]))})`);
    // The live frames are a picture, not a place to work: pointer events off (a live document inside the drag
    // track would swallow the gesture), and their own document inert, which is what keeps a reader tabbing the
    // carousel out of the embedded Guide's header, doors and twenty-seven pillars.
    const live = await page.locator('#how .sl-frame').evaluateAll((fs) => fs.map((f) => ({
      pe: getComputedStyle(f).pointerEvents, inert: (() => { try { return f.contentDocument.documentElement.inert; } catch { return 'unreachable'; } })(),
      theme: (() => { try { return f.contentDocument.documentElement.dataset.theme; } catch { return 'unreachable'; } })(),
      z: Number(f.parentElement.style.getPropertyValue('--sl-z')), lazy: f.getAttribute('loading'),
      page: document.documentElement.dataset.theme,
    })));
    // The frame wears what the page wears. This asserted `light` whatever the page was wearing, and the
    // reason it gave was the three captured-light PNGs beside them -- there are none left (the contract
    // below asserts the carousel fetches no screenshot at all), so five light windows in five dark mats is
    // the mismatch now. Read as a pair, not against a literal: the theme is the reader's, so the only
    // interesting thing is whether the frame agrees with the page it is sitting in.
    ok(live.length === 5 && live.every((f) => f.pe === 'none' && f.inert === true && f.lazy === 'lazy' && f.theme === f.page && f.z > 0.2 && f.z < 1), `${view}: every slide is a sealed picture -- no pointer events, inert document, lazy, the page's own theme, scaled to the mat (${JSON.stringify(live)})`);
    // The frame's address is never written to: a #hash in the src, or a replaceState from the embedder,
    // makes the browser reveal the subframe in every ancestor -- measured, a 995px smooth scroll into the
    // carousel on load. The two slides that show an opened door press the door instead, which is what a
    // reader does. This asserts both halves: the doors are open, and the reader is still at the top.
    const doors = await page.locator('#how .sl-frame').evaluateAll((fs) => fs.map((f) => { try { const d = f.contentDocument, box = d.querySelector('[data-tourbox]'); return `${f.contentWindow.location.hash}|${[...d.querySelectorAll('[data-door][aria-pressed="true"]')].map((b) => b.dataset.door).join(',')}|${box && !box.hidden ? d.querySelector('[data-tour-count]').textContent.trim() : ''}`; } catch { return 'unreachable'; } }));
    ok(doors.filter((d) => d.includes('|pain|') || d.includes('|guided|')).length === 2 && doors.every((d) => d.startsWith('|')), `${view}: the two door slides are open, and no frame wrote a fragment into its address (${JSON.stringify(doors)})`);
    // The guided door is a door onto something that has to be RUNNING to be seen: an opened panel with no
    // tour under way is a picture of the button, not of what the button does. One slide, and only that one.
    const running = doors.filter((d) => d.split('|')[2]);
    ok(running.length === 1 && doors.find((d) => d.includes('|guided|')).split('|')[2].length > 0, `${view}: the tour slide shows the tour running, with its marker counting a stop (${JSON.stringify(doors.map((d) => d.split('|')[2]))})`);
    { const a = await page.locator('.sl-track').getAttribute('aria-label'), p = await page.locator('[data-slide-prev]').getAttribute('aria-label'), n = await page.locator('[data-slide-next]').getAttribute('aria-label');
      ok([a, p, n].every((x) => x && x.trim().length > 0), `${view}: the slider track and arrows carry real labels (${a}/${p}/${n})`); };
    const track = page.locator('.sl-track');
    ok(await page.locator('[data-slide-next]').isDisabled(), `${view}: the next arrow ends disabled, nothing after slide five`);
    await track.evaluate((t) => { t.scrollLeft = 0; });
    await page.waitForTimeout(150);
    ok(await page.locator('[data-slide-prev]').isDisabled(), `${view}: the previous arrow starts disabled`);
    const x0 = await track.evaluate((t) => t.scrollLeft);
    await page.click('[data-slide-next]'); await page.waitForTimeout(150);
    const x1 = await track.evaluate((t) => t.scrollLeft);
    ok(x1 > x0 + 50, `${view}: the next arrow pages the slider (${Math.round(x0)} -> ${Math.round(x1)})`);
    ok(!(await page.locator('[data-slide-next]').isDisabled()), `${view}: the next arrow stays enabled mid-track`);
    await page.click('[data-slide-prev]'); await page.waitForTimeout(150);
    ok(Math.abs((await track.evaluate((t) => t.scrollLeft)) - x0) < 5, `${view}: the previous arrow pages back`);
    // an element that becomes disabled while focused loses focus right then, so a keyboard reader paging to
    // either end was dropped on <body>. The arrow hands focus back to the track; nothing covered that.
    const focused = () => page.evaluate(() => `${document.activeElement?.tagName.toLowerCase()}.${document.activeElement?.className}`);
    for (let i = 0; i < 8 && !(await page.locator('[data-slide-next]').isDisabled()); i++) { await page.click('[data-slide-next]'); await page.waitForTimeout(200); }
    { const f = await focused(); ok(/sl-track/.test(f), `${view}: paging to the end hands focus to the track, not <body> (${f})`); }
    for (let i = 0; i < 8 && !(await page.locator('[data-slide-prev]').isDisabled()); i++) { await page.click('[data-slide-prev]'); await page.waitForTimeout(200); }
    { const f = await focused(); ok(/sl-track/.test(f), `${view}: paging back to the start hands focus to the track, not <body> (${f})`); }
    // THE DRAG SETTLE. Releasing used to be the whole animation: the script put `x mandatory` back and the
    // browser corrected to the nearest target in one frame, so every release read as a snag -- and a flick
    // that crossed three quarters of a slide still jumped BACK, because nearest-target knows nothing about
    // the speed the reader let go at. These three cover the rule that replaced it. Not asserted: the exact
    // landing slide of a flick. The projection is velocity-based and Playwright's own move timing is the
    // velocity here, so pinning it to one slide would be gating on the test runner's scheduler.
    {
      await track.evaluate((t) => { t.scrollLeft = 0; }); await page.waitForTimeout(250);
      const box = await track.boundingBox(), y = box.y + box.height / 2;
      const step = await track.evaluate((t) => t.children[1].offsetLeft - t.firstElementChild.offsetLeft);
      const at = () => track.evaluate((t) => Math.round(t.scrollLeft));
      const drag = async (fromX, dx, steps, wait) => {
        await page.mouse.move(fromX, y); await page.mouse.down();
        for (let i = 1; i <= steps; i++) { await page.mouse.move(fromX + (dx * i) / steps, y); await page.waitForTimeout(wait); }
        await page.mouse.up(); await page.waitForTimeout(900);
      };
      await drag(box.x + box.width * 0.7, -step * 0.15, 12, 40); // slow and short: a placement, under both thresholds
      ok(await at() === 0, `${view}: a short slow drag settles back where it started (${await at()})`);
      await drag(box.x + box.width * 0.7, -320, 8, 8); // fast: a throw
      const after = await at();
      ok(after >= step, `${view}: a flick commits forward instead of springing back (${after} >= ${step})`);
      const settled = await track.evaluate((t) => [getComputedStyle(t).scrollSnapType, t.hasAttribute('data-drag'), Math.round(t.scrollLeft)]);
      ok(settled[0] === 'x mandatory' && settled[1] === false, `${view}: snap is back on once the track stops, so the arrows and native scroll still work (${settled.join(', ')})`);
      await track.evaluate((t) => { t.scrollLeft = 0; }); await page.waitForTimeout(200);
    }
    const deeper = await page.locator('#deeper .links a:not([data-plays-all])').evaluateAll((as) => as.map((a) => ({ href: a.getAttribute('href'), sw: a.getAttribute('data-switch') ?? '' })));
    ok(deeper.length === 4 && deeper.every((l) => l.sw && new RegExp(`^(${view.startsWith('es') ? '/es' : ''}/(method|plain|guide|story)/)$`).test(l.href)), `${view}: the go-deeper links all land on a view (${deeper.map((l) => `${l.sw}:${l.href}`).join(', ')})`);
    ok(deeper.some((l) => l.sw === 'method'), `${view}: one go-deeper link switches to the Method view`);
    ok((await page.locator('#deeper .links a[data-plays-all]').getAttribute('href')) === `${view.startsWith('es') ? '/es' : ''}/plays/`, `${view}: go-deeper also offers the list of plays`);
    // the swipe pair (--ov-swipe-ink on --ov-swipe-bg) dresses the result and the active sticker, and the
    // sticker's is 12px type, so it answers to 4.5:1. Measured as painted, in both themes.
    const swipe = () => page.evaluate(() => {
      const s = getComputedStyle(document.querySelector('nav.seg span[aria-current="page"]'));
      const lum = (c) => { const v = c.match(/[\d.]+/g).slice(0, 3).map((x) => Number(x) / 255).map((x) => x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
      const a = lum(s.color), b = lum(s.backgroundColor);
      return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100;
    });
    { const c = await swipe(); ok(c >= 4.5, `${view} light: the swipe pair carries its own text (${c}:1)`); }
    await page.click('[data-theme-set="dark"]'); ok(await page.evaluate(() => document.documentElement.dataset.theme) === 'dark', `${view}: theme switch works`);
    { const c = await swipe(); ok(c >= 4.5, `${view} dark: the swipe pair carries its own text (${c}:1)`); }
    // AND the five windows follow it. The frames above were loaded while the page was light, and seal() runs
    // on load only, so without the observer in OverviewPage they would hold light until a reload -- which is
    // the whole of what this line covers, and the reason it is here rather than folded into the pair check
    // above (that one reads a page that has never been toggled). A state to wait for, not a clock: the
    // observer fires in a microtask after the attribute is written, and nothing says when Playwright looks.
    // Both halves of what a theme is in there: the attribute the view's CSS reads, AND the pressed state of
    // the view's own light/dark pair. The frame's initTheme marks those buttons once, at load, and has no
    // way to know the theme later moved -- which drew a Guide painted for the night with PAPER still lit.
    ok(await page.waitForFunction(() => [...document.querySelectorAll('#how .sl-frame')].every((f) => { try { const d = f.contentDocument; return d.documentElement.dataset.theme === 'dark' && [...d.querySelectorAll('[data-theme-set]')].every((b) => b.getAttribute('aria-pressed') === String(b.dataset.themeSet === 'dark')); } catch { return false; } }), null, { timeout: 5000 }).then(() => true, () => false),
      `${view}: switching the page to dark switches the five live slides with it, controls and all`);
    log.forEach((l) => failures.push(`${view}: ${l}`)); await close();
    // `load`, like every other open of this view: networkidle is a race here (see open()). Measured under 3 lanes
    // on the Pages runner, this open was the one that lost it. Nothing below reads the frames.
    const ph = await open(view, { width: 375, height: 800, until: 'load' });
    { const sw = await sideways(ph.page); ok(sw.over <= 1, `${view}: no sideways scroll at 375px (${sw.over}px${sw.who ? ': ' + sw.who : ''})`); }
    { const h = await ph.page.locator('.sl figcaption a').evaluateAll((as) => as.map((a) => Math.round(a.getBoundingClientRect().height * 10) / 10));
      ok(h.length === 5 && h.every((x) => x >= 24), `${view}: the five slide CTAs clear a 24px target at 375px (${h.join(', ')})`); }
    ph.log.forEach((l) => failures.push(`${view} (phone): ${l}`)); await ph.close();
    for (const scheme of ['light', 'dark']) {
      const a = await open(view, { scheme, until: 'load' }); await a.page.click(`[data-theme-set="${scheme}"]`);
      const res = await new AxeBuilder({ page: a.page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      const v = res.violations.filter((x) => ['serious', 'critical'].includes(x.impact));
      ok(v.length === 0, `${view} ${scheme}: axe ${v.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')}`).join('; ')}`);
      await a.close();
    }
  }
  { const { page, close } = await open('overview', { until: 'load' });
    ok((await page.locator('main h1').count()) === 1 && (await page.locator('main h1').textContent()).trim().length > 10 && await page.locator('.ov-untr').count() === 0, 'overview: the h1 is present and no untranslated tag in English');
    ok((await page.locator('[data-lang="es"]').getAttribute('href')) === '/es/overview/', 'overview: the language switch links to the Spanish page');
    await close(); }
  { const { page, close } = await open('es/overview', { until: 'load' });
    // The Spanish Overview is translated (content/es/data/overview.yaml), so the honest-fallback machinery must
    // be OFF: no "not translated" tag, and no lang="en" override on main. This asserted the opposite while the
    // overlay did not exist -- the tag was correct then, and is a lie now. The mechanism itself is still live
    // and still gated: `overview:` above checks the English page never shows the tag either.
    ok(await page.locator('main .ov-untr').count() === 0 && (await page.locator('main').getAttribute('lang')) === null, 'es/overview: the copy is translated, so there is no untranslated tag and no English-fallback lang on main');
    ok((await page.locator('html').getAttribute('lang')) === 'es' && (await page.locator('nav.seg span[aria-current="page"]').textContent()).trim() === 'Resumen', 'es/overview: the chrome is Spanish and the reading-view segment reads Resumen');
    ok((await page.locator('[data-lang="en"]').getAttribute('href')) === '/overview/', 'es/overview: the language switch returns to English');
    await close(); }
  // The two pages are now two languages, so the h1s must DIFFER. This asserted they were identical, which was
  // the right check while the Spanish page had no overlay and rendered English copy key for key; keeping it
  // would mean a Spanish front door could silently revert to English and still pass. Comparing the strings
  // rather than matching a phrase from either one is still the point: it cannot rot on a reword.
  ok(h1s['es/overview'] !== h1s.overview && h1s['es/overview'].length > 10 && h1s.overview.length > 10, `es/overview: the hero is Spanish, not the English fallback, h1 for h1 ("${h1s['es/overview']}" vs "${h1s.overview}")`);
  // without JavaScript the page stays complete: every slide renders and is reachable by scrolling, the
  // JS-only arrows stay hidden, and every on-page anchor resolves
  { const ctx = await browser.newContext({ javaScriptEnabled: false }); const np = await ctx.newPage(); await np.goto(`${base}/overview/`);
    const r = await np.evaluate(() => ({
      slides: document.querySelectorAll('.sl').length,
      laid: [...document.querySelectorAll('.sl')].every((s) => s.getBoundingClientRect().width > 0),
      arrows: [...document.querySelectorAll('.sl-btn')].every((b) => b.hidden),
      // the theme pair must be GONE from the accessibility tree, not merely invisible: hiding only the two
      // buttons left their role=group behind as an empty named group for a screen reader to announce
      themeGroup: (() => { const g = document.querySelector('.seg[role="group"]'); return g ? getComputedStyle(g).display : 'absent'; })(),
      scrollable: (() => { const t = document.querySelector('.sl-track'); return t.scrollWidth > t.clientWidth; })(),
      broken: [...document.querySelectorAll('a[href^="#"]')].filter((a) => !document.getElementById(a.getAttribute('href').slice(1))).length,
    }));
    ok(r.slides === 5 && r.laid && r.arrows && r.scrollable && r.broken === 0, `overview (no JS): the five slides render and scroll natively, arrows hidden, anchors resolve (${JSON.stringify(r)})`);
    ok(r.themeGroup === 'none', `overview (no JS): the theme group is out of the accessibility tree, not just invisible (display=${r.themeGroup})`); await ctx.close(); }
  // a chip takes the reader to the Guide, but the back-to-method box must not: this trip began on Overview, not Method
  { const { page, log, close } = await open('overview', { until: 'load' });
    await Promise.all([page.waitForURL(/\/guide\/#tracker$/), page.locator('a.pill[href$="#tracker"]').first().click()]);
    await page.waitForLoadState('networkidle'); await page.waitForTimeout(250);
    ok(new URL(page.url()).pathname === '/guide/' && new URL(page.url()).hash === '#tracker', `overview trip: the chip landed on the pillar in the Guide (${page.url()})`);
    ok((await page.locator('[data-back-method]').count()) === 1 && await page.locator('[data-back-method]').isHidden(), 'overview trip: the back-to-method box stays hidden after a chip from Overview');
    log.forEach((l) => failures.push('overview trip: ' + l)); await close(); }
  // What a [data-switch] click is FOR: common.ts ends a method trip on it, and the check above cannot see that
  // -- no trip is ever written on Overview (initMethodReturn runs on Method only), so the box there is hidden
  // either way. This drives the trip that exists: Method -> chip -> Guide (box showing) -> switch to Overview
  // -> switch back to Guide. The stored trip must be gone the moment the reader leaves by a view link, and the
  // box must not come back. Drop [data-switch] from that selector in common.ts and both of these fail.
  for (const loc of ['', 'es/']) {
    const { page, log, close } = await open(`${loc}method`); await instant(page);
    await Promise.all([page.waitForURL(/\/guide\/#tracker$/), page.locator('#flow a.pill[href$="#tracker"]').first().click()]);
    await page.waitForLoadState('networkidle');
    const trip = () => page.evaluate(() => sessionStorage.getItem('lean-agentic-method-return'));
    ok(await page.locator('[data-back-method]').isVisible() && (await trip()) !== null, `${loc}switch trip: the box shows and the trip is stored before the switch (precondition)`);
    await Promise.all([page.waitForURL(new RegExp(`/${loc}overview/$`)), page.locator('.g-top [data-switch="overview"]').click()]);
    { const t = await trip(); ok(t === null, `${loc}overview: leaving the Guide by a data-switch link cleared the stored trip (got ${t})`); }
    await Promise.all([page.waitForURL(new RegExp(`/${loc}guide/$`)), page.locator('.ov-top [data-switch="guide"]').click()]);
    await page.waitForLoadState('networkidle');
    ok(await page.locator('[data-back-method]').isHidden(), `${loc}guide: the back box stays down on a trip that was ended by a data-switch click`);
    log.forEach((l) => failures.push(`${loc}switch trip: ${l}`)); await close();
  }
  // The carousel's loading cost. COVERED: the page pays for NOTHING in it before the reader scrolls -- the
  // three screenshots lazy with no priority hint, the two live frames lazy too -- and the first screen's PNG
  // traffic is empty, where it used to be one doors.png.
  // WHY NO HINT: it is not an LCP candidate. The taped hero print this contract used to describe laid out at
  // 901px in a 900px fold (1280x900) and at 1019px at 375x800, and the LCP entry was the result's own text
  // span; the carousel now holds that slot, so the measurement transfers. fetchpriority="high" would bid
  // against the font and CSS the real LCP element is waiting on, to fetch something nobody has scrolled to.
  // eager is still right -- it is the first image a scroll reaches -- but first in the queue is not.
  // NOT COVERED: that the result text wins the first paint. Asserting "the result text is the LCP element"
  // would freeze a layout accident as a contract. Hence the proxies below, named for what they are.
  for (const view of ['overview', 'es/overview']) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const shots = [];
    page.on('response', (r) => { if (r.url().endsWith('.png')) shots.push(`${r.url().split('/').pop()}:${r.status()}`); });
    await page.goto(`${base}/${view}/`, { waitUntil: 'load' });   // the Overview never waits for networkidle: see open()
    const load = await page.evaluate(() => {
      const one = (i) => ({ loading: i.getAttribute('loading'), prio: i.getAttribute('fetchpriority') });
      return { imgs: [...document.querySelectorAll('.sl img')].map(one), frames: [...document.querySelectorAll('.sl iframe')].map(one), y: scrollY };
    });
    ok(load.imgs.length === 0, `${view}: no slide is a screenshot any more -- all five are the view itself (${JSON.stringify(load.imgs)})`);
    // The five live slides are whole pages, not pictures of pages: three copies of the Guide, the comic Story
    // and the Plain view, each with its own CSS, fonts and scripts. Lazy is not an optimisation here, it is
    // the condition on embedding them at all -- eager, the first screen would fetch five documents for five
    // mats nobody has scrolled to.
    ok(load.frames.length === 5 && load.frames.every((s) => s.loading === 'lazy'), `${view}: all five live slides are lazy -- the first screen does not pay for five more pages (${JSON.stringify(load.frames)})`);
    // AND the reader is still where they loaded: a fragment written into a subframe's address (a #hash in the
    // src, or a replaceState from the embedder) makes the browser reveal that frame in every ancestor, which
    // measured as a 995px smooth scroll into the carousel on load. The slides press their door instead.
    ok(load.y === 0, `${view}: the live slides leave the reader at the top of the page they opened (scrollY ${load.y})`);
    // NOT COVERED, deliberately: that the clipped slides are still UNfetched here. This used to assert it and
    // flaked -- Chrome's lazy-load distance scales with its own effective-connection-type estimate, so under
    // load (or on a fast link) it reaches past the track's overflow and fetches all five, and the assertion
    // failed for a reason that had nothing to do with this page. Our half of the contract is the markup, and
    // the lines above are the whole of it. Whether Chrome honours it is Chrome's business.
    // What survives of the old doors.png traffic test, re-aimed: the carousel costs no screenshot request at
    // all now, on any load, because there is no <img> left in it to make one. It used to read "doors.png
    // costs exactly one 200", which was this page's cost back when slide one was a photograph fetched up
    // front. The five PNGs are still in the repo and still captured by scripts/capture-tour.mjs; a slide that
    // goes back to being a still shows up here as traffic that this line says should not exist.
    ok(shots.length === 0, `${view}: the carousel fetches no screenshot at all (png traffic: ${JSON.stringify(shots)})`);
    await ctx.close();
  }
});

// ---------------------------------------------------------------- ANALYTICS
// Five events, and they exist to answer two questions: which way IN readers take, and whether anyone
// finishes what they started. The contract this gate holds is NOT "GA4 is configured" -- that is a property
// ID in a layout and a dashboard nobody here can see. It is that the five events still fire from the five
// places in the code that are supposed to raise them, with the ids that make them answerable, and that they
// stay silent where silence is the point. Every one of them is a one-line call next to a behaviour that has
// its own reasons to be refactored, and a call that quietly stops firing is the failure mode: the numbers do
// not go wrong, they go missing, and a dashboard reading zero looks exactly like a feature nobody uses.
// The tag itself never loads in here -- the suite serves on localhost, which is one of the two places
// Document.astro refuses to measure (see its comment; the other is inside the Overview's frames). So the
// stub below IS the test rig: track() in common.ts does nothing unless a window.gtag exists, and a stub is
// indistinguishable from the real one at the only boundary this suite can see.
task('analytics', 'overview', 9000, async () => {
  const fresh = async (view) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(() => { window.__ev = []; window.gtag = (kind, name, params) => { if (kind === 'event') window.__ev.push([name, params]); }; });
    const page = await ctx.newPage();
    await page.goto(`${base}/${view}/`, { waitUntil: 'load' });   // the Overview never waits for networkidle: see open()
    // every CTA in here navigates; the click is the measured thing, the navigation is not
    await page.evaluate(() => document.querySelectorAll('a').forEach((a) => a.addEventListener('click', (e) => e.preventDefault())));
    return { ctx, page, ev: () => page.evaluate(() => window.__ev) };
  };
  // 1. localhost is not a reader. The suite walks every page of a build dozens of times a run, and all of it
  //    would be traffic. No stub here -- this is the one check that reads the real loader's own decision.
  {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const tag = [];
    page.on('request', (r) => { if (r.url().includes('googletagmanager.com')) tag.push(r.url()); });
    await page.goto(`${base}/overview/`, { waitUntil: 'load' }); await page.waitForTimeout(500);   // see open(); the half second is for a tag that would have been requested at load
    const live = await page.evaluate(() => typeof window.gtag);
    ok(tag.length === 0 && live === 'undefined', `analytics: the tag does not load on localhost -- the suite is not a reader (requests ${tag.length}, gtag ${live})`);
    await ctx.close();
  }
  // 2. The Overview's two tiers of CTA and the header switcher. way_in and view_switch are mutually
  //    exclusive by construction (the switcher is the [data-switch] inside a <nav>); one click counted twice
  //    would make both numbers unreadable, so the shape of the result is the assertion.
  {
    const { ctx, page, ev } = await fresh('overview');
    await page.click('.ov-cta-lead a:nth-child(2)');
    await page.click('.sl figcaption a');
    await page.click('nav.seg a[data-switch="story"]');
    const e = await ev();
    const named = e.every(([, p]) => p.view === 'overview' && p.locale === 'en');
    ok(e.length === 3 && e[0][0] === 'way_in' && e[0][1].place === 'hero' && e[1][0] === 'way_in' && e[1][1].place === 'carousel' && e[2][0] === 'view_switch' && named,
      `analytics: a hero CTA and a slide CTA are ways in, the header switcher is a switch, and one click raises exactly one event (${JSON.stringify(e.map(([n, p]) => [n, p.place ?? '', p.to]))})`);
    await ctx.close();
  }
  // 3. The Guide: the tour's drop-off curve, which pillars get opened, and what gets taken away.
  {
    const { ctx, page, ev } = await fresh('guide');
    await page.click('[data-door="guided"]'); await page.click('[data-tour-start]'); await page.waitForTimeout(300);
    await page.click('[data-tour-next]'); await page.waitForTimeout(200);
    await page.click('#gates .fold > summary'); await page.waitForTimeout(400);
    // the copy buttons live inside the detail, and the detail is inside the sheet once it is open
    await page.locator('[data-sheet-dialog] [data-copy]').first().click(); await page.waitForTimeout(200);
    const e = await ev();
    const tour = e.filter(([n]) => n === 'tour_progress').map(([, p]) => `${p.stop}/${p.of}:${p.pillar}`);
    const open = e.find(([n]) => n === 'pillar_open');
    const copy = e.find(([n]) => n === 'template_copy');
    ok(tour.length === 2 && tour[0].startsWith('1/27:') && tour[1].startsWith('2/27:'), `analytics: the tour reports the stop it reached, not the button that was pressed (${JSON.stringify(tour)})`);
    ok(open && open[1].id === 'gates' && copy && copy[1].id.startsWith('gates'), `analytics: opening a pillar and copying a template both name the pillar they are about (${JSON.stringify([open, copy])})`);
    await ctx.close();
  }
  // 4. The Plain view raises the same two events from its own machinery -- and Expand all raises NONE. That
  //    guard is the reason pillar_open is bound to the summary's click and not to the details' toggle: with
  //    twenty-seven folds, one button would otherwise report twenty-seven reads nobody had.
  {
    const { ctx, page, ev } = await fresh('plain');
    await page.locator('details.detail > summary').first().click(); await page.waitForTimeout(150);
    await page.evaluate(() => document.querySelector('[data-tour-start]').click()); await page.waitForTimeout(300);
    const before = (await ev()).length;
    await page.click('[data-toggle-all]'); await page.waitForTimeout(300);
    const e = await ev();
    ok(e.filter(([n]) => n === 'pillar_open').length === 1 && e.some(([n, p]) => n === 'tour_progress' && p.tour && p.stop === 1), `analytics: the Plain view names which tour a stop belongs to, and one fold opened by hand is one read (${JSON.stringify(e.map(([n, p]) => [n, p.id ?? p.tour]))})`);
    ok(e.length === before, `analytics: Expand all is not twenty-seven reads -- it raises nothing (${e.length - before} events)`);
    await ctx.close();
  }
});

// ---------------------------------------------------------------- VERIFY (the standalone sibling gates)
// One task per gate, not one lane for all of them. They used to share a single serial lane because each builds
// a copy of the project that symlinks the real node_modules, so every copy's Astro and Vite caches resolved to
// ONE shared pair of directories and two overlapping builds raced on re-optimizing them -- an ENOENT rename
// with nothing to do with the gate under test. scripts/project-copy.mjs now gives each copy a private cache,
// which is what makes these safe to spread across lanes. verify-overview-break is split further still: it is
// 14 `astro build`s, so it runs as four shards (see its own header for why it shards rather than forks).
// At ~42s serial this was the longest lane and set the floor for the whole gate.
// verify-i18n and verify-story are NOT here: they read source only, so they are `pnpm preflight` and run before
// the build (scripts/preflight.mjs). What that buys is not the 0.3s they cost in a lane -- it is that a stale
// translation stamp now fails in under a second instead of after a build and ~90s of browser work.
// None of these needs a browser or a server; `web: false` spares each one a Chrome launch it would never use.
const gate = (id, cost, script, args = []) => task(id, 'verify', cost, async () => {
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, `${script}.mjs`), ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trimEnd();
  ok(r.status === 0, `${script}${args.length ? ` ${args.join(' ')}` : ''}: exited ${r.status}\n${out.split('\n').map((l) => '     ' + l).join('\n')}`);
}, { web: false });

const OV_SHARDS = 4;
gate('base-path', 4400, 'verify-base-path');
gate('flourish', 3000, 'verify-flourish-removable');
for (let k = 1; k <= OV_SHARDS; k++) gate(`ov-break-${k}`, 9000, 'verify-overview-break', ['--shard', `${k}/${OV_SHARDS}`]);

// ---------------------------------------------------------------- TYPES
// `astro check` -- types and the content schema. It needs no browser, no server and not even the built site, so
// it is a task here rather than a step in `pnpm validate`: in that serial chain it cost 7.5s of bare wall-clock,
// and in the pool it disappears inside a 50s lane. It is `first` because slowest-first would schedule the
// cheapest task LAST, and a type error is something you want to hear about immediately, not at the end.
// It runs in the real project root, so it uses the real Astro cache -- nothing else in the pool does, because
// every verify gate works on a copy with a cache of its own.
task('types', 'types', 7500, async () => {
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, '../node_modules/astro/bin/astro.mjs'), 'check'], { encoding: 'utf8', maxBuffer: 1 << 26 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trimEnd();
  ok(r.status === 0, `astro check: exited ${r.status}\n${out.split('\n').map((l) => '     ' + l).join('\n')}`);
}, { web: false, first: true });

// ---------------------------------------------------------------- groups
// CI runs this pool on several runners at once, one per group, and asks THIS FILE which groups exist (`--plan`
// prints the job matrix as JSON) rather than naming any task or domain in YAML. That keeps one description of
// the gate for a laptop, an agent and CI: a task added above is in the next CI run with no other edit, and a
// domain left out of a group stops every orchestrator invocation right here, before anything runs. Groups are
// domain-aligned, so a red job names the view it checks, and balanced by lane-time measured on the Pages
// runner (2026-10-03, 2 lanes: story 149s, verify 81, overview 71, desk 70, guide 58, plain 56, method 37,
// types 10). Balance is what keeps the fan-out free: billed minutes are the pool's lane-time, which is fixed,
// plus ~12s of setup per runner, plus whatever a lane spends idle while another runner still works. Three
// lanes on that runner were measured too: every task ~2x slower, 403s against 267s. Two is its knee.
// Re-balance when the costs above move; a new domain goes where the sums stay closest.
// One more measured fact, so nobody chases it again: the pool hands out mixed silicon. Six identical jobs, same
// minute: AMD EPYC 9V45 (x3) ran story-en in 49-51s; EPYC 7763, EPYC 9V74 and Xeon 8370C in 76-83s. A 1.5x
// spread between two runs of the same commit is the lottery, not a regression. CI prints the model it drew.
const GROUPS = [['story'], ['desk', 'overview'], ['verify', 'method', 'types'], ['plain', 'guide']].map((domains) => ({ id: domains.join('+'), domains }));
{
  const domains = [...new Set(tasks.map((t) => t.domain))], placed = GROUPS.flatMap((g) => g.domains);
  const missing = domains.filter((d) => !placed.includes(d)), unknown = placed.filter((d) => !domains.includes(d)), twice = placed.filter((d, i) => placed.indexOf(d) !== i);
  if (missing.length || unknown.length || twice.length) {
    console.log(`groups: every domain must sit in exactly one group -- not placed: [${missing}], no such domain: [${unknown}], placed twice: [${twice}]`);
    process.exit(1);
  }
}
if (process.argv.includes('--plan')) { console.log(JSON.stringify(GROUPS.map((g) => g.id))); process.exit(0); }

// ---------------------------------------------------------------- run
if (process.argv.includes('--list')) {
  for (const d of [...new Set(tasks.map((t) => t.domain))]) console.log(`${d.padEnd(9)} ${tasks.filter((t) => t.domain === d).map((t) => t.id).join(' ')}`);
  console.log(`\ngroups (CI, one runner each; --group <id>): ${GROUPS.map((g) => g.id).join('  ')}`);
  process.exit(0);
}
const group = WANT_GROUP ? GROUPS.find((g) => g.id === WANT_GROUP) : null;
if (WANT_GROUP && !group) { console.log(`no group "${WANT_GROUP}" -- try --list`); process.exit(1); }

if (LANE) {
  // one task, in this process. A lane that throws is a failure, not a silent zero-check pass.
  const t = tasks.find((x) => x.id === LANE);
  if (!t) { console.log(`unknown lane "${LANE}" -- try --list`); process.exit(1); }
  await setup(t.web);
  try { await t.fn(); } catch (e) { failures.push(`${t.id}: the lane itself threw -- ${e.stack || e.message}`); }
  await teardown();
  failures.forEach((f) => console.log(' ✗ ' + f));
  console.log(`__E2E_LANE ${t.id} ${checks} ${failures.length}`);
  process.exit(failures.length ? 1 : 0);
}

const picked = tasks.filter((t) => (!group || group.domains.includes(t.domain)) && (!WANT_DOMAIN || t.domain === WANT_DOMAIN) && (!WANT_TASK || t.id === WANT_TASK));
if (!picked.length) { console.log(`nothing matches ${WANT_DOMAIN ? `--domain ${WANT_DOMAIN}` : WANT_TASK ? `--task ${WANT_TASK}` : `--group ${WANT_GROUP}`} -- try --list`); process.exit(1); }

// the one snapshot, built before any lane starts and read-only to all of them
if (!fs.existsSync(DIST)) { console.log('no dist/ to test -- run `pnpm build` first'); process.exit(1); }
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lean-agentic-e2e-'));
fs.cpSync(DIST, root, { recursive: true });
const T0 = Date.now();
const done = new Map();
// slowest first, so the tail cannot decide the wall-clock -- except for `first` tasks, which jump the queue
// because they are cheap and high-signal and slowest-first would otherwise run them last (see `task`).
const queue = [...picked.filter((t) => t.first), ...picked.filter((t) => !t.first).sort((a, b) => b.cost - a.cost)];
let next = 0;

// A lane's verdict is printed the moment it lands, in completion order, with its failures. Buffering every
// lane until the slowest one finished meant a failure a 12s lane already knew about was withheld for 90s --
// which was the whole complaint. The ordered summary still follows at the end, so there is a stable read too.
const verdictOf = (r) => (r.crashed ? `CRASHED (exit ${r.code})` : r.fails ? `${r.fails} FAILED` : 'ok');
const live = (t, r) => {
  console.log(`${r.fails ? '✗' : '✓'} ${t.id.padEnd(14)} ${String(r.checks).padStart(3)} checks  ${(r.ms / 1000).toFixed(1).padStart(5)}s  ${verdictOf(r)}  [${done.size}/${queue.length}, ${((Date.now() - T0) / 1000).toFixed(0)}s in]`);
  if (r.fails && r.out) console.log(r.out.split('\n').map((l) => '    ' + l).join('\n'));
};

// --bail: on the first failing lane, stop STARTING tasks. Off by default -- the default run is a gate, and a
// gate should report everything it can -- and on when you are iterating and only want the next clue.
// It deliberately does not kill the lanes already in flight. Signalling them looks tidier and is a trap:
// Playwright installs its own SIGTERM handler, so the signal closes the browser out from under a healthy test,
// which then reports "Target page, context or browser has been closed" and is counted as a FAILURE that never
// happened. (Measured: bailing on one real failure fabricated four.) SIGKILL would dodge the handler and
// orphan the Chrome processes instead. So in-flight lanes are left to finish and report honestly -- a bail
// costs at most one task's remaining time, and the saving was never there anyway: it is in the tasks not started.
const BAIL = process.argv.includes('--bail');
let bailed = false;
const runLane = (t) => new Promise((resolve) => {
  const started = Date.now();
  const child = spawn(process.execPath, [import.meta.filename, '--lane', t.id], {
    env: { ...process.env, E2E_SERVE_ROOT: root }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';                                              // buffered per lane: interleaved lanes are unreadable
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code) => {
    const m = /^__E2E_LANE \S+ (\d+) (\d+)$/m.exec(out);
    const r = {
      ms: Date.now() - started, code,
      checks: m ? Number(m[1]) : 0,
      // no marker means the lane died before it could report: count one failure so a crash can never pass
      fails: m ? Number(m[2]) : 1,
      out: out.replace(/^__E2E_LANE .*$\n?/m, '').trimEnd(),
      crashed: !m,
    };
    done.set(t.id, r);
    live(t, r);
    if (BAIL && r.fails && !bailed) { bailed = true; console.log(`\n--bail: ${t.id} failed, so nothing further will be started (${queue.length - next} tasks). Lanes already running will finish.`); }
    resolve();
  });
});
const worker = async () => { while (next < queue.length && !bailed) await runLane(queue[next++]); };
await Promise.all(Array.from({ length: Math.min(LANES, queue.length) }, worker));
fs.rmSync(root, { recursive: true, force: true });

// The lanes reported themselves as they landed, above, in completion order. This is the same run read back in
// REGISTRATION order -- a stable read that does not shuffle between runs, and the order the file is written in.
// Failing lanes get their output here only, not twice: the live pass above already printed it once.
console.log('');
let allChecks = 0, allFails = 0, notRun = 0;
for (const t of picked) {
  const r = done.get(t.id);
  if (!r) { notRun++; console.log(`  ${t.id.padEnd(14)}   not run (--bail)`); continue; }
  allChecks += r.checks; allFails += r.fails;
  console.log(`  ${t.id.padEnd(14)} ${String(r.checks).padStart(3)} checks  ${(r.ms / 1000).toFixed(1).padStart(5)}s  ${verdictOf(r)}`);
}
const lanes = Math.min(LANES, queue.length);
console.log(`\n${allChecks} checks, ${allFails} failures${notRun ? `, ${notRun} not run` : ''}  [${picked.length} tasks, ${lanes} lanes, ${((Date.now() - T0) / 1000).toFixed(1)}s]`);
// not running a task is not passing it: a bailed run exits non-zero even if nothing it did run failed
process.exit(allFails || notRun ? 1 : 0);
