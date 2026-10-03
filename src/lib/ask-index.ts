// The Ask index: the method's text cut into passages a browser can rank (see docs/desk.md, "Ask index").
// Built once per language by the two static endpoints under src/pages/**/ask/index.json.ts, from the same
// loadAll() the renderers read, so what the reader searches is what the page shows. Pillar frontmatter, pillar
// body and detail body each become chunks; a detail chunk anchors to the id rehype gives its heading
// (src/plugins/rehype.mjs), so a hit can scroll to the very section it was found in.
import GithubSlugger, { slug } from 'github-slugger';
import { loadAll } from './site';
import { plainText } from './data';
import { viewHref, type Locale } from '../i18n';

export interface AskPillar { id: string; num: string; name: string; rule: string; goal: string; href: string; sources: { label: string; url: string }[] }
export interface AskChunk { id: string; pillar: string; anchor: string; section: string; text: string }
export interface AskIndex { locale: Locale; built: string; pillars: AskPillar[]; chunks: AskChunk[] }

/** Chunk size, in words. Below MIN a passage carries too little to rank on; above MAX it dilutes the match and
 *  costs the chat its context; AIM is where packing stops adding paragraphs, so a long section becomes several
 *  passages of a readable size rather than one at the ceiling. MIN and MAX are targets, not guarantees: a
 *  section that is small on its own stays small rather than being merged under a neighbour's anchor, which
 *  would send the reader to the wrong heading. */
const MIN = 40, AIM = 200, MAX = 400;
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

// ---------------------------------------------------------------- MDX -> plain paragraphs
/** A paragraph of plain text; `heading` marks a `##`/`###` line (its label, already plain) rather than prose. */
interface Para { text: string; heading?: string }

/** Turn an MDX body into plain-text paragraphs. Fenced code survives as `title` + the code itself, because a
 *  reader searching for `--bail` or `pre-push` should land on the template that has it; everything else is
 *  reduced to the words the page shows. Headings are kept apart so the detail splitter can anchor on them. */
export function mdxToParas(body: string): Para[] {
  const out: Para[] = [];
  const lines = body.replace(/^---\n[\s\S]*?\n---\n/, '').split('\n');
  let buf: string[] = []; let fence: { title: string; code: string[] } | null = null;
  const flush = () => {
    if (!buf.length) return;
    const text = buf.map(inlinePlain).join(' ').replace(/\s+/g, ' ').trim();
    buf = []; if (text) out.push({ text });
  };
  for (const raw of lines) {
    const line = raw.replace(/\r$/, '');
    if (fence) {
      if (/^\s*```/.test(line)) {
        const code = fence.code.join('\n').trim();
        out.push({ text: [fence.title, code].filter(Boolean).join('\n') }); fence = null;
      } else fence.code.push(line);
      continue;
    }
    const open = /^\s*```\w*\s*(.*)$/.exec(line);
    if (open) { flush(); fence = { title: /title="((?:[^"\\]|\\.)*)"/.exec(open[1])?.[1]?.replace(/\\(.)/g, '$1') ?? '', code: [] }; continue; }
    const h = /^(##|###)\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) { flush(); const label = inlinePlain(h[2]).trim(); out.push({ text: label, heading: label }); continue; }
    if (!line.trim()) { flush(); continue; }
    if (/^(import|export)\s/.test(line)) continue;               // MDX module lines: nothing the page shows
    if (/^\s*<\/?[A-Z][\w.]*(?:\s[^<>]*)?\/?>\s*$/.test(line)) continue; // a line that is only a component tag
    if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) continue;              // table separator row
    buf.push(line);
  }
  flush();
  return out;
}

/** Inline markdown and JSX to the text the reader sees. Tags go, their inner text stays; table pipes become a
 *  separator so cells still read as a row; list markers and blockquote marks are dropped. */
function inlinePlain(s: string): string {
  let t = s.replace(/\{\/\*[\s\S]*?\*\/\}/g, '')                   // MDX comments
    // <Eg html={"..."} />: the example's text IS what the page shows, so it is unwrapped before its tag goes
    .replace(/<[A-Z]\w*\s+html=\{("(?:[^"\\]|\\.)*")\}\s*\/>/g, (_, j: string) => { try { return JSON.parse(j) as string; } catch { return ' '; } });
  for (let i = 0; i < 3; i++) t = t                                 // twice over: a tag nested in another's attribute
    .replace(/<\/?[A-Z][\w.]*(?:\s[^<>]*)?\/?>/g, ' ')              // component tags, keep inner text
    .replace(/<\/?[a-z][\w-]*(?:\s[^<>]*)?\/?>/g, ' ');             // the odd html tag (<br />, <span>)
  t = t.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/^\s*>\s?/, '').replace(/^\s*(?:[-*+]|\d+\.)\s+/, '')  // blockquote and list markers
    .replace(/!\[/g, '[');                                          // images: keep the alt like a link label
  if (/^\s*\|.*\|\s*$/.test(t)) t = t.trim().slice(1, -1).split('|').map((c) => c.trim()).filter(Boolean).join(' · ');
  return plainText(t).replace(/[*_]{1,2}([^*_]+)[*_]{1,2}/g, '$1');
}

// ---------------------------------------------------------------- paragraphs -> chunks
/** Pack paragraphs that share one anchor into chunks of MIN..MAX words: small ones merge forward, one that is
 *  too big alone (a long template) is cut at line breaks, and a short tail joins the chunk before it. */
export function pack(paras: string[]): string[] {
  const out: string[] = []; let cur: string[] = []; let n = 0;
  const push = () => { if (cur.length) out.push(cur.join('\n\n')); cur = []; n = 0; };
  for (const p of paras) {
    const w = words(p);
    if (w > MAX) { push(); out.push(...cutLong(p)); continue; }
    if (n >= MIN && n + w > AIM) push();
    cur.push(p); n += w;
  }
  push();
  // a stub at the end merges backwards only when the result still fits; otherwise it stands on its own
  if (out.length > 1 && words(out[out.length - 1]) < MIN && words(out[out.length - 2]) + words(out[out.length - 1]) <= MAX) {
    const tail = out.pop()!; out[out.length - 1] += '\n\n' + tail;
  }
  return out;
}
function cutLong(p: string): string[] {
  const out: string[] = []; let cur: string[] = []; let n = 0;
  for (const line of p.split(/\n|(?<=[.!?])\s+(?=[A-Z¿¡])/)) {   // code by line, prose by sentence
    const w = words(line);
    if (n && n + w > MAX) { out.push(cur.join('\n')); cur = []; n = 0; }
    cur.push(line); n += w;
  }
  if (cur.length) out.push(cur.join('\n'));
  return out;
}

/** Hand out `${pillar}/${slug}` ids, suffixing -2, -3 on a repeat, so a chunk can be cited unambiguously. */
function idMinter() {
  const seen = new Map<string, number>();
  return (pillar: string, s: string) => {
    const base = `${pillar}/${s || 'text'}`; const k = (seen.get(base) ?? 0) + 1; seen.set(base, k);
    return k === 1 ? base : `${base}-${k}`;
  };
}

/** A detail body, split by its headings the way the page is: the text before the first heading belongs to the
 *  pillar itself, each heading's text to the id rehype gives it -- a FRESH slugger per detail, like rehype,
 *  so the second "Templates" heading in one file gets `-1` exactly as it does in the DOM. */
export function detailSections(body: string, pillar: string): { anchor: string; label: string | null; paras: string[] }[] {
  const slugger = new GithubSlugger();
  const sections: { anchor: string; label: string | null; paras: string[] }[] = [{ anchor: pillar, label: null, paras: [] }];
  for (const p of mdxToParas(body)) {
    if (p.heading !== undefined) sections.push({ anchor: `${pillar}-${slugger.slug(p.heading)}`, label: p.heading, paras: [] });
    else sections[sections.length - 1].paras.push(p.text);
  }
  return sections.filter((s) => s.paras.length);
}

export async function buildAskIndex(locale: Locale): Promise<AskIndex> {
  const S = await loadAll(locale);
  const mint = idMinter();
  const pillars: AskPillar[] = []; const chunks: AskChunk[] = [];
  for (const p of S.pillars) {
    const d = p.data; const name = plainText(d.name);
    pillars.push({
      id: p.id, num: d.n !== undefined ? String(d.n).padStart(2, '0') : d.badge ?? '', name,
      rule: plainText(d.rule), goal: plainText(d.goal), href: `${viewHref(locale, 'plain')}#${p.id}`, sources: d.sources,
    });
    // the frontmatter as one passage: the rule, the goal and the why are the pillar's own words about itself
    const head = [d.rule, d.goal, d.why?.text, d.blurb].filter((s): s is string => !!s).map(plainText).join(' ');
    const rule: AskChunk = { id: mint(p.id, 'rule'), pillar: p.id, anchor: p.id, section: name, text: head };
    chunks.push(rule);
    const body = pack(mdxToParas(p.body ?? '').filter((x) => x.heading === undefined).map((x) => x.text));
    // a one-line body (four pillars) joins the rule chunk: same anchor, same section, so nothing moves
    if (body.length === 1 && words(body[0]) < MIN) rule.text += ' ' + body[0];
    else for (const text of body) chunks.push({ id: mint(p.id, 'body'), pillar: p.id, anchor: p.id, section: name, text });
    const detail = S.details.get(p.id);
    if (!detail?.body) continue;
    for (const sec of detailSections(detail.body, p.id))
      for (const text of pack(sec.paras))
        chunks.push({ id: mint(p.id, sec.label === null ? 'detail' : slug(sec.label)), pillar: p.id, anchor: sec.anchor, section: sec.label ?? name, text });
  }
  return { locale, built: new Date().toISOString(), pillars, chunks };
}
