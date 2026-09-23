// End-to-end smoke test against the built site (dist/). Drives the locally installed Chrome (no browser download).
// Fails on: any console error/warning, page error, failed or 4xx/5xx request, a broken interaction, an unresolved
// #anchor, horizontal scroll at phone width, or a serious/critical axe violation, on BOTH views.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';

const DIST = path.resolve(import.meta.dirname, '../dist');
// serve from a private snapshot, not the live dist/ directory: a concurrent `astro build` (another `pnpm validate`
// run, a rebuild kicked off mid-suite) overwrites dist/ file-by-file while this server would otherwise still be
// reading from it, so the browser can get a torn mix of old and new HTML/JS -- that shows up as a page that never
// settles (an element whose surrounding markup keeps changing shape) rather than a clean pass or a clean failure.
// Snapshotting once at startup makes this run immune to that race.
const SERVE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'lean-agentic-e2e-'));
fs.cpSync(DIST, SERVE_ROOT, { recursive: true });
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = path.join(SERVE_ROOT, p); if (f.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(SERVE_ROOT) || !fs.existsSync(f)) { res.writeHead(404); res.end('nope'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}`;

const failures = []; let checks = 0;
const ok = (cond, msg) => { checks++; if (!cond) failures.push(msg); };
const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function open(view, { reduced = false, width = 1280, height = 900, scheme = 'light' } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, reducedMotion: reduced ? 'reduce' : 'no-preference', colorScheme: scheme });
  const page = await ctx.newPage();
  const log = [];
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) log.push(`console.${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => log.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => log.push(`requestfailed: ${r.url()}`));
  page.on('response', (r) => { if (r.status() >= 400) log.push(`http ${r.status()}: ${r.url()}`); });
  await page.goto(`${base}/${view}/`, { waitUntil: 'networkidle' });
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
const clickFast = async (locator, msg, timeout = 8000) => {
  try { await locator.click({ timeout }); return true; }
  catch (e) { ok(false, `${msg} (${e.message.split('\n')[0]})`); return false; }
};

// ---------------------------------------------------------------- PLAIN
{
  const { page, log, close } = await open('plain'); await instant(page);
  ok(await page.locator('article.pillar').count() === 26, 'plain: 26 pillars');
  { const nums = await page.locator('article.pillar .pillar-head .num').allTextContents(); ok(nums.length === 26 && nums.every((n, i) => n === String(i + 1).padStart(2, '0')), `plain: pillar numerals run 01 to 26 in order (${nums.slice(17, 21)})`); }
  { const x = await page.evaluate(() => ['[data-switch]', '[data-theme-set]', '[data-lang]'].map((q) => document.querySelector(q).getBoundingClientRect().left)); ok(x[0] < x[1] && x[1] < x[2], `plain: header controls run view, theme, language (same order in both views) ${x.map(Math.round)}`); }
  ok(await page.locator('[data-nav]').count() === 32, 'plain: rail has 4 orientation + 26 pillar + 2 adoption links');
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
  ok(goals.length === 26 && new Set(goals).size === 26 && goals.every((g) => g.length > 30), `plain: 26 distinct goals (got ${goals.length})`);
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
    ok(badges.length === 26 && badges.every(bare), `plain: all 26 pillar-head badges render bare, with no "category:" wrapper and no reverted "Tier n ·" prefix (${badges.filter((b) => !bare(b)).slice(0, 3)})`);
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
}

// ---------------------------------------------------------------- GUIDE
{
  const { page, log, close } = await open('guide'); await instant(page);
  ok(await page.locator('article.spread').count() === 26, 'guide: 26 spreads');
  { const nums = await page.locator('article.spread .gnum').allTextContents(); ok(nums.length === 26 && nums.every((n, i) => n === String(i + 1).padStart(2, '0')), `guide: pillar numerals run 01 to 26 in order (${nums.slice(17, 21)})`); }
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
  ok(ptrs.length === 12 && ptrs.every((p) => !p.inMargin && p.gap >= 0 && p.gap < 24 && !/below|foot|above/i.test(p.text)), `guide: ${ptrs.length} pointers sit on their fold and name what is in it, not a direction (${ptrs.filter((p) => p.inMargin || p.gap < 0 || p.gap >= 24 || /below|foot|above/i.test(p.text)).map((p) => p.id)})`);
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
  await page.click('[data-clear-pains]'); ok(await page.locator('[data-spread]:not([hidden])').count() === 26, 'guide: filter clears');
  await page.check('[data-pain="bigprs"]');
  ok(await page.evaluate(() => [...document.querySelectorAll('[data-spread]')].filter((e) => !e.hidden).map((e) => e.id).join(',')) === 'trunk,skills,bots,tracker', 'guide: the big-PR pain narrows to trunk, skills, bots and tracker');
  await page.click('[data-clear-pains]');
  await page.click('[data-door="browse"]');
  ok(await page.locator('.theme').count() === 5 && await page.locator('[data-card]').count() === 26, 'guide: browse door groups all 26 pillars under 5 themes');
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
  ok((await page.locator('[data-tour-count]').textContent()) === 'stop 1 / 26', 'guide: tour starts over 26');
  await page.click('[data-tour-next]'); ok((await page.locator('[data-tour-count]').textContent()) === 'stop 2 / 26', 'guide: tour advances');
  await page.click('[data-tour-exit]');
  // copy button + walkthrough exist in the folded detail
  ok(await page.locator('#hooks [data-walk]').count() === 1, 'guide: hook walkthrough present');
  ok(await page.locator('#gates figure.code .copy').count() >= 3, 'guide: code folds have copy buttons');
  await page.evaluate(() => document.querySelectorAll('details[data-fold]').forEach((d) => { d.open = true; }));
  // goals: one per pillar, all different, and the peek shows the goal
  const goals = await page.locator('article .goal').allTextContents();
  ok(goals.length === 26 && new Set(goals).size === 26 && goals.every((g) => g.length > 30), `guide: 26 distinct goals (got ${goals.length})`);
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
    ok(kicks.length === 26 && kicks.every(bare), `guide: all 26 pillar categories render bare, with no "category:" wrapper and no reverted "Tier n ·" prefix (${kicks.filter((k) => !bare(k)).slice(0, 3)})`);
    ok(kicks.includes('Enforcement'), `guide: the spread kicker shows the bare category label (got ${JSON.stringify(kicks.slice(0, 3))})`);
    const kickOver = await page.locator('#gates .kick .t').evaluate((e) => e.scrollWidth - e.clientWidth);
    ok(kickOver <= 1, `guide: the pillar category does not overflow its heading (${kickOver}px)`);
    await page.click('[data-door="browse"]');
    const cards = await page.locator('[data-card] .t').allTextContents();
    ok(cards.length === 26 && cards.every(bare), `guide: all 26 browse cards show the bare category label, not "category:" or the "Tier n ·" prefix (${cards.filter((c) => !bare(c)).slice(0, 3)})`);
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
}

// ---------------------------------------------------------------- reduced motion, phone width, accessibility
for (const view of ['plain', 'guide']) {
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
}

// ---------------------------------------------------------------- STORY
// A third view: one change from idea to production. Self-contained (a pillar opens in the story's own reader, nothing navigates
// away), short and full, a random illustrative team, a strip that follows you, a ledger that grows, one chapter per pillar.
for (const loc of ['', 'es/']) {
  const tag = loc ? 'es story' : 'story'; const path = `/${loc}story/`;
  const { page, log, close } = await open(`${loc}story`); await instant(page);
  ok(await page.locator('.zone').count() === 5 && await page.locator('.chapter').count() === 12, `${tag}: 5 zones and 12 chapters`);
  ok(await page.locator('.untr').count() === 0 && await page.locator('main [lang="en"]').count() === 0, `${tag}: the story's own prose is in the page language, with no untranslated tag`);
  const ids = await page.locator('.chapter .open[data-pillar]').evaluateAll((a) => a.map((x) => x.dataset.pillar));
  ok(ids.length === 26 && new Set(ids).size === 26, `${tag}: all 26 pillars are the subject of exactly one chapter (${ids.length})`);
  ok(await page.evaluate(() => [...document.querySelector('nav.seg').children].map((e) => e.getAttribute('data-switch') ?? 'story').join(',')) === 'method,plain,guide,story', `${tag}: view switch is Method, Plain, Guide, Story`);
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
  ok(!(await dlg.isVisible()) && new URL(page.url()).hash === '' && await page.locator('.appendix [data-pv]').count() === 26, `${tag}: Esc closes the reader, the pillars return to the page, the address is clean (${page.url()})`);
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
    ok(metas.length === 26 && metas.every(bare), `${tag}: all 26 chapter stops show the bare category label, not "category:"/"categoría:" or the "Tier n ·"/"Nivel n ·" prefix (${metas.filter((m) => !bare(m)).slice(0, 3)})`);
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
    ok(r.pv === 26 && r.vis && r.dead === 0 && r.chapters, `${tag}: without JavaScript every chapter shows and every pillar link lands on its appendix entry (${JSON.stringify(r)})`); await ctx.close(); }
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
}
{ // the other two views point at it, and all three switches read Plain, Guide, Story
  for (const view of ['plain', 'guide']) {
    const { page, close } = await open(view);
    ok(await page.evaluate(() => [...document.querySelector('nav[aria-label="Reading view"]').children].map((e) => e.getAttribute('data-switch') ?? e.textContent.trim().toLowerCase()).join(',')) === 'method,plain,guide,story', `${view}: view switch is Method, Plain, Guide, Story`);
    ok((await page.locator(view === 'guide' ? 'a.door[href="/story/"]' : 'a.route[href="/story/"]').count()) === 1, `${view}: has a way into the story`);
    await close();
  }
}

// ---------------------------------------------------------------- SPANISH
// Every pillar is translated (a pillar without a translation falls back to English and is tagged; see verify-i18n). Both views, no console errors.
for (const view of ['plain', 'guide']) {
  const sel = view === 'plain' ? 'article.pillar' : 'article.spread';
  const { page, log, close } = await open(`es/${view}`); await instant(page);
  ok(await page.evaluate(() => document.documentElement.lang) === 'es', `es ${view}: <html lang="es">`);
  ok(await page.locator(sel).count() === 26, `es ${view}: all 26 pillars are there`);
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
      ok(badges.length === 26 && badges.every(bare), `es plain: all 26 pillar-head badges render bare, with no "categoría:" wrapper and no reverted "Nivel n ·" prefix (${badges.filter((b) => !bare(b)).slice(0, 3)})`);
      ok(badges.includes('Cumplimiento'), `es plain: the pillar-head badge shows the bare Spanish category label (got ${JSON.stringify(badges.slice(0, 3))})`);
      const badgeOver = await page.locator('#gates .tierbadge').evaluate((e) => e.scrollWidth - e.clientWidth);
      ok(badgeOver <= 1, `es plain: the pillar-head badge does not overflow (${badgeOver}px)`);
      const band = await page.locator('#tier0 .tier-head').evaluate((e) => ({ t: e.querySelector('.eyebrow').textContent.trim(), h: e.querySelector('h2').textContent.trim() }));
      ok(band.t === 'Nivel 0' && band.h.length > 0 && !oldWrapper.test(band.h), `es plain: the real tier-band heading still reads "Nivel 0" + its band title and is not affected by the category fix (${JSON.stringify(band)})`);
    } else {
      const kicks = await page.locator('.spread .kick .t').allTextContents();
      ok(kicks.length === 26 && kicks.every(bare), `es guide: all 26 pillar categories render bare, with no "categoría:" wrapper and no reverted "Nivel n ·" prefix (${kicks.filter((k) => !bare(k)).slice(0, 3)})`);
      ok(kicks.includes('Cumplimiento'), `es guide: the spread kicker shows the bare Spanish category label (got ${JSON.stringify(kicks.slice(0, 3))})`);
      const kickOver = await page.locator('#gates .kick .t').evaluate((e) => e.scrollWidth - e.clientWidth);
      ok(kickOver <= 1, `es guide: the pillar category does not overflow its heading (${kickOver}px)`);
      await page.click('[data-door="browse"]');
      const cards = await page.locator('[data-card] .t').allTextContents();
      ok(cards.length === 26 && cards.every(bare), `es guide: all 26 browse cards show the bare Spanish category label, not "categoría:" or the "Nivel n ·" prefix (${cards.filter((c) => !bare(c)).slice(0, 3)})`);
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
}

// ---------------------------------------------------------------- METHOD (the one-page overview, both languages)
{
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
    ok(await page.locator('.m-princ li').count() === 10 && await page.locator('.m-tiers li').count() === 4, `${view}: ten principles and four tiers`);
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
    ok(await page.evaluate(() => [...document.querySelector('nav[aria-label="Reading view"]').children].map((e) => e.getAttribute('data-switch') ?? 'method').join(',')) === 'method,plain,guide,story', 'method: view switch is Method, Plain, Guide, Story');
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
  // the root opens Method unless the reader chose another view
  { const ctx = await browser.newContext(); const page = await ctx.newPage();
    await page.goto(`${base}/`); await page.waitForURL(/\/method\/$/); ok(true, 'root: opens Method by default');
    await page.evaluate(() => localStorage.setItem('lean-agentic-view', 'plain')); await page.goto(`${base}/`); await page.waitForURL(/\/plain\/$/); ok(true, 'root: a remembered view still wins');
    await page.evaluate(() => localStorage.setItem('lean-agentic-view', 'method')); await page.goto(`${base}/es/`); await page.waitForURL(/\/es\/method\/$/); ok(true, 'es root: opens Method');
    await ctx.close(); }
}

await browser.close(); server.close();
fs.rmSync(SERVE_ROOT, { recursive: true, force: true });
console.log(`${checks} checks, ${failures.length} failures`);
failures.slice(0, 30).forEach((f) => console.log(' ✗ ' + f));
process.exit(failures.length ? 1 : 0);
