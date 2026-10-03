// The Notes pane and everything it needs: the selection toolbar, the store, the resolver that turns a saved quote
// back into a Range, and the painter. A highlight is a QUOTE (the exact text, a few words either side, the nearest
// element id), never a DOM path: Plain and the Guide render the same prose, so one note resolves in both, and a
// content edit that breaks the quote moves it to "not found" instead of losing it. Painting goes through
// CSS.highlights so the page's DOM is never touched -- rehype output, the Guide's sheet (which moves detail content
// into a <dialog>), the flourish layer and the axe scans all behave as if this file did not exist.
import type { Desk } from './desk';
import type { DeskContext } from './desk-mount';
import { $1, uiStrings } from './common';
import { plural } from '../i18n/format';
import '../styles/annotate.css';

export interface AnnotateHooks { pillarName(id: string): string; scrollToId(id: string): void }

interface Note {
  id: string; t: number;
  locale: 'en' | 'es'; view: 'plain' | 'guide'; // where it was made: display only, resolution tries every view
  anchor: string; pillar: string | null;
  exact: string; prefix: string; suffix: string; // whitespace-normalised; prefix/suffix up to CTX chars each side
  note?: string;                                 // absent for a bare highlight
}
type Fields = Pick<Note, 'anchor' | 'pillar' | 'exact' | 'prefix' | 'suffix'>;

const KEY = 'lean-agentic-notes';
const CTX = 32;
const norm = (s: string) => s.replace(/\s+/g, ' ');
const clip = (s: string) => (s.length > 160 ? `${s.slice(0, 159)}…` : s);
const uuid = () => crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const load = (): Note[] => { try { const d = JSON.parse(localStorage.getItem(KEY) ?? 'null'); return d?.v === 1 && Array.isArray(d.items) ? d.items : []; } catch { return []; } };
const save = (items: Note[]) => { try { localStorage.setItem(KEY, JSON.stringify({ v: 1, items })); } catch { /* storage may be blocked */ } };

// ---------------------------------------------------------------- TEXT
/** The text of `root` with every run of whitespace collapsed to one space, and for each kept character the raw
 *  offset it came from. Capture and resolution both read through this, so a quote taken from Plain's indented
 *  markup matches the Guide's, whatever the source did between the words. Nothing is cached across calls: the
 *  sheet moves nodes and details reveal them, so a map is only true for the pass that built it. */
interface TMap { text: string; raw: number[]; nodes: { n: Text; s: number }[]; len: number }
function textMap(root: Node): TMap {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, (n) => (/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(n.parentElement?.tagName ?? '') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
  const out: string[] = []; const raw: number[] = []; const nodes: TMap['nodes'] = []; let g = 0; let sp = true;
  for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) {
    nodes.push({ n, s: g }); const d = n.data;
    for (let i = 0; i < d.length; i++) {
      const ws = /\s/.test(d[i]);
      if (ws && sp) continue;
      out.push(ws ? ' ' : d[i]); raw.push(g + i); sp = ws;
    }
    g += d.length;
  }
  return { text: out.join(''), raw, nodes, len: g };
}
/** Index in m.text of the first kept character at or after raw offset r. */
const normIdx = (m: TMap, r: number) => { let lo = 0, hi = m.raw.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (m.raw[mid] < r) lo = mid + 1; else hi = mid; } return lo; };
/** The text node holding raw offset r: the last one starting at or before it. */
const nodeAt = (m: TMap, r: number) => { let lo = 0, hi = m.nodes.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (m.nodes[mid].s <= r) lo = mid; else hi = mid - 1; } return m.nodes[lo]; };
/** Raw offset of a DOM point: direct inside a text node; between elements it is where the next text starts. */
function rawAt(m: TMap, c: Node, o: number) {
  if (c.nodeType === Node.TEXT_NODE) { const e = m.nodes.find((x) => x.n === c); return e ? e.s + o : -1; }
  const p = document.createRange(); p.setStart(c, o); p.collapse(true);
  return m.nodes.find((x) => p.comparePoint(x.n, 0) >= 0)?.s ?? m.len;
}
function toRange(m: TMap, a: number, b: number): Range | null {
  if (b <= a || b > m.raw.length) return null;
  const rs = m.raw[a], re = m.raw[b - 1] + 1; const s = nodeAt(m, rs), e = nodeAt(m, re - 1);
  const r = document.createRange(); r.setStart(s.n, rs - s.s); r.setEnd(e.n, re - e.s); return r;
}
/** Characters two context strings share, counted from the quote outwards (the end of a prefix, the start of a suffix). */
const overlap = (a: string, b: string, fromEnd: boolean) => { let k = 0; const n = Math.min(a.length, b.length); while (k < n && (fromEnd ? a[a.length - 1 - k] === b[b.length - 1 - k] : a[k] === b[k])) k++; return k; };

/** What a selection becomes once saved: the quote and CTX chars of context on each side, read from the nearest
 *  element with an id above the selection's start -- the element the resolver will search first. A selection that
 *  runs past that element is read from the nearest id above both ends instead, or the quote could never be found. */
const elOf = (n: Node) => (n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement);
/** The Guide's reading sheet, when it is open: a <dialog> that ADOPTS a pillar's detail content. Text in there has
 *  no pillar article above it, so the pillar is read from the content itself: every id rehype gave a detail heading
 *  or code card starts with the pillar's id (`gates-code-2`). */
const sheetBody = () => $1('dialog[open] [data-sheet-body]');
const sheetPillar = (sb: Element) => sb.querySelector('[id]')?.id.split('-')[0] ?? null;
function capture(r: Range): Fields | null {
  const up = (n: Node) => elOf(n)?.closest<HTMLElement>('[id]') ?? null;
  let root = up(r.startContainer);
  if (!root || !root.contains(r.endContainer)) root = up(r.commonAncestorContainer);
  let anchor = root?.id ?? '', pillar = root?.closest('article[id]')?.id ?? null;
  const sb = elOf(r.commonAncestorContainer)?.closest<HTMLElement>('[data-sheet-body]') ?? null;
  if (sb && !pillar) { pillar = sheetPillar(sb); if (!root) { root = sb; anchor = pillar ?? ''; } } // in the sheet: the pillar is the sheet's
  if (!root || !anchor) return null;
  const m = textMap(root);
  const rs = rawAt(m, r.startContainer, r.startOffset), re = rawAt(m, r.endContainer, r.endOffset);
  if (rs < 0 || re < 0) return null;
  let a = normIdx(m, rs), b = normIdx(m, re);
  while (a < b && m.text[a] === ' ') a++;
  while (b > a && m.text[b - 1] === ' ') b--;
  if (a >= b) return null;
  return { anchor, pillar, exact: m.text.slice(a, b), prefix: m.text.slice(Math.max(0, a - CTX), a), suffix: m.text.slice(b, b + CTX) };
}

/** Where a note's quote is on this page, or null. Searched in the anchor element (main when that id is gone),
 *  choosing among repeats by how much of the saved context matches on either side. */
function resolve(n: Note, maps: Map<Element, TMap>): Range | null {
  if (!n.exact) return null;
  // the anchor first; then the open sheet, which holds a pillar's detail while that pillar's article does not; then the page
  const roots = [document.getElementById(n.anchor), sheetBody(), document.getElementById('main')].filter((r): r is HTMLElement => !!r);
  for (const root of roots) {
    let m = maps.get(root); if (!m) maps.set(root, (m = textMap(root)));
    let best = -1, score = -1;
    for (let i = m.text.indexOf(n.exact); i >= 0; i = m.text.indexOf(n.exact, i + 1)) {
      const end = i + n.exact.length;
      const s = overlap(m.text.slice(Math.max(0, i - CTX), i), n.prefix, true) + overlap(m.text.slice(end, end + CTX), n.suffix, false);
      if (s > score) { best = i; score = s; }
    }
    if (best >= 0) return toRange(m, best, best + n.exact.length);
  }
  return null;
}

// ---------------------------------------------------------------- PANE
const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '', attrs: Record<string, string> = {}) => {
  const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text;
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  return e;
};
const btn = (label: string, cls: string, attrs: Record<string, string>, on: () => void) => { const b = h('button', cls, label, { type: 'button', ...attrs }); b.addEventListener('click', on); return b; };

export function initAnnotate(desk: Desk, ctx: DeskContext, hooks: AnnotateHooks) {
  const U = uiStrings();
  const pane = desk.pane('notes');
  const canPaint = typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';
  let items = load();
  let found = new Map<string, Range>();   // note id -> its Range on this page, as of the last resolve pass
  let draft: Fields | null = null;        // a selection waiting for its note (the toolbar's "Note")
  let editing: string | null = null;      // id of the note whose text is being edited inline
  let typed = '';                         // what is in the open textarea, so a re-render mid-sentence loses nothing

  const add = (f: Fields, note?: string) => { const n: Note = { id: uuid(), t: Date.now(), locale: ctx.locale, view: ctx.view, ...f }; if (note) n.note = note; items.push(n); };
  function resolveAll() {
    const maps = new Map<Element, TMap>(); found = new Map();
    items.forEach((n) => { const r = resolve(n, maps); if (r) found.set(n.id, r); });
    if (canPaint) { // bare highlights and notes with words are two names, so the page can tell them apart
      const of = (f: (n: Note) => boolean) => new Highlight(...items.filter((n) => found.has(n.id) && f(n)).map((n) => found.get(n.id)!));
      CSS.highlights.set('lean-agentic-mark', of((n) => !n.note)); CSS.highlights.set('lean-agentic-note', of((n) => !!n.note));
    }
    render();
  }
  let timer = 0; const refresh = () => { clearTimeout(timer); timer = window.setTimeout(resolveAll, 80); };
  const commit = () => { save(items); desk.setCount(items.length); resolveAll(); };
  const focusEditor = () => $1<HTMLTextAreaElement>('textarea', pane)?.focus();

  function editor(onSave: (t: string) => void, onCancel: () => void) {
    const box = h('div', 'ann-edit'); const ta = h('textarea'); ta.value = typed; ta.rows = 3; ta.setAttribute('aria-label', U.annNotePrompt);
    ta.addEventListener('input', () => { typed = ta.value; });
    const row = h('div', 'd-row end'); row.append(btn(U.annCancel, 'dbtn quiet', {}, onCancel), btn(U.annSave, 'dbtn primary', {}, () => onSave(ta.value.trim())));
    box.append(ta, row); return box;
  }
  function item(n: Note) {
    const li = h('li', 'ann-item', '', { 'data-ann-item': '', 'data-ann-id': n.id });
    if (n.exact) li.append(h('blockquote', 'ann-q', clip(n.exact)));
    if (editing === n.id) li.append(editor((t) => { if (t) n.note = t; else delete n.note; editing = null; commit(); }, () => { editing = null; render(); }));
    else if (n.note) li.append(h('p', 'ann-n', n.note));
    const row = h('div', 'd-row');
    row.append(
      btn(U.annGo, 'dbtn quiet', { 'data-ann-go': '' }, () => go(n)),
      btn(U.annEdit, 'dbtn quiet', { 'data-ann-edit': '' }, () => { editing = n.id; typed = n.note ?? ''; draft = null; render(); focusEditor(); }),
      btn(U.annDelete, 'dbtn quiet', { 'data-ann-del': '' }, () => { items = items.filter((x) => x !== n); if (editing === n.id) editing = null; commit(); }),
    );
    li.append(row); return li;
  }
  function group(label: string, ns: Note[]) {
    const g = h('section', 'ann-group'); const ul = h('ul');
    ns.forEach((n) => ul.append(item(n)));
    g.append(h('h3', 'd-kicker', label), ul); return g;
  }
  /** The pillar the reader is at: the last article whose top has passed the upper part of the window. A note written
   *  from the pane with no selection is filed under it, so "New note" while reading Gates lands in Gates. */
  const here = () => { let best: HTMLElement | null = null; for (const a of document.querySelectorAll<HTMLElement>('main article[id]')) { if (a.getBoundingClientRect().top > innerHeight * 0.4) break; best = a; } return best; };
  const groupLabel = (n: Pick<Note, 'pillar' | 'anchor'>) => (n.pillar ? hooks.pillarName(n.pillar) : n.anchor === 'main' ? U.annGeneral : n.anchor);
  function render() {
    const out: Node[] = [];
    const head = h('div', 'ann-head'); head.append(h('span', 'd-muted', items.length ? plural(U, 'annCount', items.length) : ''),
      btn(U.annNew, 'dbtn', { 'data-ann-new': '' }, () => { const a = here(); draft = { anchor: a?.id ?? 'main', pillar: a?.id ?? null, exact: '', prefix: '', suffix: '' }; editing = null; typed = ''; render(); focusEditor(); }));
    out.push(head);
    if (draft) {
      const box = h('div', 'ann-new'); box.append(h('span', 'd-kicker', `${U.annNotePrompt} · ${groupLabel(draft)}`));
      if (draft.exact) box.append(h('blockquote', 'ann-q', clip(draft.exact)));
      const d = draft;
      box.append(editor((t) => { if (t || d.exact) add(d, t || undefined); draft = null; commit(); }, () => { draft = null; render(); }));
      out.push(box);
    }
    if (!items.length && !draft) out.push(h('p', 'd-muted', U.annEmpty, { 'data-ann-empty': '' }));
    if (items.length && !canPaint) out.push(h('p', 'd-muted', U.annUnsupported));
    // grouped by pillar; a quote this page no longer has goes to the "not found" group, a note with no quote stays with its anchor
    const groups = new Map<string, { label: string; ns: Note[] }>(); const lost: Note[] = [];
    items.forEach((n) => {
      if (n.exact && !found.has(n.id)) { lost.push(n); return; }
      const k = n.pillar ?? n.anchor; const g = groups.get(k) ?? { label: groupLabel(n), ns: [] };
      groups.set(k, g); g.ns.push(n);
    });
    groups.forEach((g) => out.push(group(g.label, g.ns)));
    if (lost.length) { const g = group(U.annUnanchored, lost); g.setAttribute('data-ann-unanchored', ''); g.children[0].after(h('p', 'd-muted', U.annUnanchoredHint)); out.push(g); }
    if (items.length) {
      const foot = h('div', 'd-foot'); const row = h('div', 'd-row');
      row.append(btn(U.annExport, 'dbtn', { 'data-ann-export': '' }, exportMd), btn(U.annClear, 'dbtn quiet', { 'data-ann-clear': '' }, () => { if (confirm(U.annClearConfirm)) { items = []; editing = null; commit(); } }));
      foot.append(row); out.push(foot);
    }
    pane.replaceChildren(...out);
  }
  function go(n: Note) {
    hooks.scrollToId(n.anchor);
    const r = found.get(n.id); if (!r) return;
    if (canPaint) { CSS.highlights.set('lean-agentic-flash', new Highlight(r)); setTimeout(() => CSS.highlights.delete('lean-agentic-flash'), 1500); }
    else { const s = getSelection(); s?.removeAllRanges(); s?.addRange(r); }
  }
  function exportMd() {
    const url = location.href.split('#')[0];
    const lines = [`# ${U.annExportTitle}`, ''];
    const groups = new Map<string, Note[]>();
    items.forEach((n) => { const k = groupLabel(n); groups.set(k, [...(groups.get(k) ?? []), n]); });
    groups.forEach((ns, name) => { lines.push(`## ${name}`, ''); ns.forEach((n) => { if (n.exact) lines.push(`> ${n.exact}`, ''); if (n.note) lines.push(n.note, ''); lines.push(`${url}#${n.anchor}`, ''); }); });
    const a = h('a'); a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/markdown' })); a.download = 'lean-agentic-notes.md';
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------------------------------------------------------------- TOOLBAR
  // Floats over a selection inside <main> or the Guide's open sheet. It acts on the selection it was shown for,
  // captured at the click, not at every selectionchange: reading the anchor's text on each drag step would cost a
  // whole-page walk per pixel. "Note" writes in the toolbar itself, not in the pane: the sheet is a modal dialog,
  // and while it is open the pane is inert, so the composer has to be wherever the selection is.
  const bar = h('div', 'ann-bar', '', { 'data-ann-bar': '' }); bar.hidden = true;
  const acts = h('div', 'ann-acts'); bar.append(acts);
  let pending: Range | null = null; let composing = false;
  const hide = () => { bar.hidden = true; pending = null; composing = false; bar.querySelector('.ann-edit')?.remove(); };
  const closeSheet = () => { const d = $1<HTMLDialogElement>('dialog[open][data-sheet-dialog]'); if (d) d.close(); };
  const act: Record<'mark' | 'note' | 'ask', () => void> = {
    mark: () => { const f = pending && capture(pending); if (!f) return; add(f); getSelection()?.removeAllRanges(); hide(); commit(); },
    note: () => {
      const f = pending && capture(pending); if (!f || composing) return;
      composing = true; typed = '';
      bar.append(editor((t) => { add(f, t || undefined); hide(); commit(); }, hide));
      getSelection()?.removeAllRanges(); $1<HTMLTextAreaElement>('textarea', bar)?.focus(); place();
    },
    // the desk is outside the sheet's dialog, so asking from the sheet closes the sheet first (its content goes back to the page)
    ask: () => { const q = pending ? norm(pending.toString()).trim() : ''; if (!q) return; hide(); closeSheet(); desk.open('ask'); desk.el.dispatchEvent(new CustomEvent('desk:ask', { detail: { quote: q } })); },
  };
  ([['mark', U.annMark], ['note', U.annNote], ['ask', U.annAsk]] as const).forEach(([k, label]) => acts.append(btn(label, '', { 'data-ann': k }, act[k])));
  // a button click must not collapse the selection it is about to use, nor move focus; the composer's textarea must take both
  bar.addEventListener('mousedown', (e) => { if ((e.target as Element).closest('.ann-acts')) e.preventDefault(); });
  document.body.append(bar);

  function liveSel(): Range | null {
    const s = getSelection(); if (!s || s.rangeCount === 0 || s.isCollapsed) return null;
    const r = s.getRangeAt(0); if (!r.toString().trim()) return null;
    const e = elOf(r.commonAncestorContainer);
    return e && e.closest('main,[data-sheet-body]') && !e.closest('[data-desk],[data-ann-bar]') ? r : null;
  }
  /** Viewport coordinates, above the selection (below when there is no room), inside the open dialog when the
   *  selection is in one: a modal dialog leaves everything outside it inert, the toolbar included. */
  function place() {
    const r = composing ? pending : liveSel(); if (!r) { hide(); return; }
    if (!composing) pending = r.cloneRange();
    const host = elOf(r.commonAncestorContainer)?.closest<HTMLElement>('dialog[open]') ?? document.body;
    if (bar.parentElement !== host) host.append(bar);
    bar.hidden = false;
    const b = r.getBoundingClientRect(); const w = bar.offsetWidth; const top = b.top - bar.offsetHeight - 8;
    bar.style.top = `${Math.max(8, top < 0 ? b.bottom + 8 : top)}px`;
    bar.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, b.left + b.width / 2 - w / 2))}px`;
  }
  let raf = 0; const sched = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; place(); }); };
  document.addEventListener('selectionchange', sched); document.addEventListener('mouseup', sched); document.addEventListener('keyup', sched);
  document.addEventListener('scroll', () => { if (!bar.hidden) sched(); }, { capture: true, passive: true }); // the page and the sheet both scroll

  // ---------------------------------------------------------------- WIRING
  // `toggle` does not bubble, so it is caught in the capture phase: one listener covers every <details> and the
  // Guide's sheet <dialog>, the two things that move text under a painted range.
  document.addEventListener('toggle', refresh, true);
  addEventListener('load', refresh);
  desk.setCount(items.length); resolveAll();

  return {
    addNote(text: string, quote?: string, anchor?: string) {
      const a = anchor ?? 'main';
      add({ anchor: a, pillar: document.getElementById(a)?.closest('article[id]')?.id ?? null, exact: norm(quote ?? '').trim(), prefix: '', suffix: '' }, text);
      commit(); desk.open('notes');
    },
    count: () => items.length,
  };
}
