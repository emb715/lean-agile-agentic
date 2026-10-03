// The Story view retells the pillars; it must never add to them. Checks content/data/story.yaml (source only, before the build):
//   every pillar is the subject of exactly one chapter; every id exists; zones and lenses are known; the prose contains no
//   digits (no invented numbers) and only the placeholders {team} {Team} {agent}; the cast is well formed.
import fs from 'node:fs';
import path from 'node:path';
import * as yaml from 'js-yaml';

const ROOT = path.resolve(import.meta.dirname, '..');
const story = yaml.load(fs.readFileSync(path.join(ROOT, 'content/data/story.yaml'), 'utf8'));
const ids = fs.readdirSync(path.join(ROOT, 'content/pillars')).filter((f) => f.endsWith('.mdx')).map((f) => /^id: (\S+)/m.exec(fs.readFileSync(path.join(ROOT, 'content/pillars', f), 'utf8'))[1]);
const fails = []; let checks = 0;
const ok = (c, m) => { checks++; if (!c) fails.push(m); };

const zones = new Set(story.zones.map((z) => z.id)); const lenses = new Set(story.intro.lenses.map((l) => l.id));
const seen = {};
story.chapters.forEach((c) => {
  ok(zones.has(c.zone), `${c.id}: unknown zone ${c.zone}`);
  ok(lenses.has(c.lens), `${c.id}: unknown lens ${c.lens}`);
  ok(c.pillars?.length > 0, `${c.id}: no pillars`);
  [...(c.pillars ?? []), ...(c.also ?? [])].forEach((p) => ok(ids.includes(p), `${c.id}: unknown pillar ${p}`));
  (c.pillars ?? []).forEach((p) => { seen[p] = (seen[p] ?? 0) + 1; });
});
ids.forEach((p) => ok(seen[p] === 1, `pillar ${p} is the subject of ${seen[p] ?? 0} chapters (must be exactly 1)`));
// chapters run zone by zone, in the order the zones are declared
const order = story.chapters.map((c) => story.zones.findIndex((z) => z.id === c.zone));
ok(order.every((z, i) => i === 0 || z >= order[i - 1]), 'chapters must follow the zone order');
story.zones.forEach((z) => ok(story.chapters.some((c) => c.zone === z.id), `zone ${z.id} has no chapters`));
// no invented numbers, and only known placeholders, in every piece of story prose
const prose = [...story.chapters.map((c) => [c.id, c.scene]), ...story.zones.map((z) => [z.id, z.brief]), ['lede', story.intro.lede]];
prose.forEach(([id, t]) => {
  ok(!/\d/.test(t), `${id}: prose contains a digit (the story may not introduce numbers): "${t.slice(0, 60)}…"`);
  ok((t.match(/\{[^}]*\}/g) ?? []).every((p) => ['{team}', '{Team}', '{agent}'].includes(p)), `${id}: unknown placeholder`);
});
// the Spanish overlay (if present) follows the same prose rules, and never adds a chapter, zone or cast member of its own
const esFile = path.join(ROOT, 'content/es/data/story.yaml');
if (fs.existsSync(esFile)) {
  const es = yaml.load(fs.readFileSync(esFile, 'utf8'));
  const esProse = [...(es.chapters ?? []).map((c) => [`es ${c.id}`, c.scene]), ...(es.zones ?? []).map((z) => [`es ${z.id}`, z.brief]), ['es lede', es.intro?.lede]].filter(([, t]) => t);
  esProse.forEach(([id, t]) => {
    ok(!/\d/.test(t), `${id}: prose contains a digit (the story may not introduce numbers): "${t.slice(0, 60)}…"`);
    ok((t.match(/\{[^}]*\}/g) ?? []).every((p) => ['{team}', '{Team}', '{agent}'].includes(p)), `${id}: unknown placeholder`);
    ok(!/\b(de|a) \{team\}/i.test(t), `${id}: "de {team}" / "a {team}" would read "de el equipo"; rephrase`);
  });
  ok((es.cast ?? []).length === story.cast.length && es.cast.every((c, i) => c.agent === story.cast[i].agent && /^el equipo [A-Z]\w+$/.test(c.team)), 'es cast: same agents in the same order, teams like "el equipo Kestrel"');
}
ok(story.cast.length >= 2 && story.cast.every((c) => /^the [A-Z]\w+ team$/.test(c.team) && /^[A-Z]\w+$/.test(c.agent)), 'cast entries must look like { team: the Kestrel team, agent: Pip }');

// The comic cut draws the same twelve chapters. A panel may retell its chapter and may name the files and commands the
// chapter's pillars name, but it may not wander off: one panel per chapter, in the same order, under the same ids. Panel
// captions and bubbles are exempt from the no-digits rule -- a drawn screen shows an issue number, a month, a tier.
const panels = yaml.load(fs.readFileSync(path.join(ROOT, 'content/data/panels.yaml'), 'utf8'));
const chapterIds = story.chapters.map((c) => c.id);
ok(panels.casts?.length === story.cast.length, `panels.yaml needs one palette per cast member (${panels.casts?.length ?? 0} for ${story.cast.length})`);
(panels.casts ?? []).forEach((p, i) => ok(['bot', 'one', 'two', 'three'].every((k) => typeof p[k] === 'string' && p[k].length > 0), `palette ${i} (${story.cast[i]?.agent}): needs bot, one, two and three`));
// two teams that look the same are one team drawn twice: the point of the palettes is telling them apart
['bot', 'one', 'two', 'three'].forEach((k) => {
  const seen = (panels.casts ?? []).map((p) => p[k]);
  ok(new Set(seen).size === seen.length, `palette colour ${k} is used by more than one team (${seen.join(', ')})`);
});
const panelIds = panels.chapters.map((p) => p.id);
ok(JSON.stringify(panelIds) === JSON.stringify(chapterIds), `panels.yaml must draw every chapter, in the story's order (got ${panelIds.join(', ')})`);
panels.chapters.forEach((p) => {
  ok(typeof p.caption === 'string' && p.caption.length > 0, `panel ${p.id}: no caption`);
  [[p.caption], p.bubbles ?? []].flat().forEach((t) => ok((t.match(/\{[^}]*\}/g) ?? []).every((x) => ['{team}', '{Team}', '{agent}'].includes(x)), `panel ${p.id}: unknown placeholder in "${t.slice(0, 40)}…"`));
});
const esPanels = path.join(ROOT, 'content/es/data/panels.yaml');
if (fs.existsSync(esPanels)) {
  const es = yaml.load(fs.readFileSync(esPanels, 'utf8'));
  (es.chapters ?? []).forEach((p) => {
    ok(chapterIds.includes(p.id), `es panel ${p.id}: not a chapter`);
    [[p.caption], p.bubbles ?? []].flat().filter(Boolean).forEach((t) => ok(!/\b(de|a) \{team\}/i.test(t), `es panel ${p.id}: "de {team}" would read "de el equipo"; rephrase`));
  });
}
console.log(`story: ${story.chapters.length} chapters, ${story.zones.length} zones, ${ids.length} pillars, ${panels.chapters.length} panels, ${checks} checks, ${fails.length} problems`);
fails.slice(0, 20).forEach((f) => console.log(' ✗ ' + f));
process.exit(fails.length ? 1 : 0);
