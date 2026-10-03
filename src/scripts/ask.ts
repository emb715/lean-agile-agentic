// The Ask pane (docs/desk.md, "Ask pane"): search first, chat second. The index is a static JSON the build wrote;
// ranking is BM25 in the browser (src/lib/ask-core.mjs, shared with the hosted worker), so a reader with no key
// still gets the passages. Written answers come one of two ways: the reader's own Anthropic key, straight from the
// browser, or the site's hosted worker with the owner's key, rate-limited, when the build was given its address.
// The reader's key wins when both exist: it costs the owner nothing. Loaded lazily by desk-mount.ts.
import '../styles/ask.css';
import type { Desk } from './desk';
import type { DeskContext, DeskHooks } from './desk-mount';
import type { AskIndex, AskChunk, AskPillar } from '../lib/ask-index';
import { ranker, systemPrompt, FLOOR, type Ranker } from '../lib/ask-core.mjs';
import { $1, uiStrings } from './common';
import { fmt } from '../i18n/format';

export interface AskHooks extends DeskHooks { saveNote(text: string, quote?: string, anchor?: string): void }

const KEY = 'lean-agentic-ask-key';
const HKEY = 'lean-agentic-ask-history';
const EKEY = 'lean-agentic-ask-endpoint';   // a per-browser override of the hosted endpoint: the owner pointing a preview at a worker, and the gate
const HMAX = 20;
const MODEL = 'claude-sonnet-5';
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const tokens = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** An earlier question, with the answer it got when there was one: replaying it needs no key and no request. */
interface Past { q: string; t: number; a?: string }
const loadPast = (): Past[] => { try { const d = JSON.parse(localStorage.getItem(HKEY) ?? 'null'); return d?.v === 1 && Array.isArray(d.items) ? d.items : []; } catch { return []; } };
const savePast = (items: Past[]) => { try { localStorage.setItem(HKEY, JSON.stringify({ v: 1, items })); } catch { /* storage may be blocked */ } };

/** Server-sent events, by hand: blank-line separated, `data: {json}` lines; `onEvent` gets each parsed one. */
async function readSse(body: ReadableStream<Uint8Array>, onEvent: (j: Record<string, unknown>) => void) {
  const reader = body.getReader(); const dec = new TextDecoder(); let buf = '';
  for (;;) {
    const { value, done } = await reader.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    const events = buf.split('\n\n'); buf = events.pop() ?? '';
    for (const ev of events) for (const line of ev.split('\n')) {
      if (!line.startsWith('data:')) continue;
      let j; try { j = JSON.parse(line.slice(5).trim()); } catch { continue; }
      onEvent(j);
    }
  }
}

// ---------------------------------------------------------------- the pane
export function initAsk(desk: Desk, ctx: DeskContext, hooks: AskHooks) {
  const U = uiStrings();
  const pane = desk.pane('ask');
  pane.innerHTML = `
    <form data-ask-form class="ask-form">
      <label class="ask-q"><span class="sr-only">${esc(U.askPlaceholder)}</span>
        <input data-ask-q type="search" name="q" aria-label="${esc(U.askPlaceholder)}" placeholder="${esc(U.askPlaceholder)}" autocomplete="off" enterkeyhint="search" maxlength="500"></label>
      <div class="d-row end"><button type="button" class="dbtn quiet" data-ask-clear>${esc(U.askClear)}</button><button type="submit" class="dbtn primary">${esc(U.askSend)}</button></div>
    </form>
    <p class="d-muted" data-ask-mode></p>
    <p class="d-muted" data-ask-status hidden></p>
    <div data-ask-history class="ask-hist"></div>
    <div data-ask-msgs class="ask-msgs"></div>
    <div data-ask-results class="ask-results"></div>
    <div data-ask-sources class="ask-sources"></div>
    <details class="ask-key d-foot">
      <summary class="d-kicker">${esc(U.askKeyLabel)}</summary>
      <div class="ask-key-body">
        <input data-ask-key type="password" autocomplete="off" aria-label="${esc(U.askKeyLabel)}">
        <label class="d-row ask-remember"><input data-ask-key-remember type="checkbox"> ${esc(U.askKeyRemember)}</label>
        <div class="d-row"><button type="button" class="dbtn primary" data-ask-key-save>${esc(U.askKeySave)}</button><button type="button" class="dbtn quiet" data-ask-key-forget>${esc(U.askKeyForget)}</button></div>
        <p class="d-muted">${esc(U.askKeyHint)}</p>
      </div>
    </details>`;
  const q = $1<HTMLInputElement>('[data-ask-q]', pane)!;
  const mode = $1('[data-ask-mode]', pane)!, status = $1('[data-ask-status]', pane)!;
  const msgs = $1('[data-ask-msgs]', pane)!, results = $1('[data-ask-results]', pane)!, sources = $1('[data-ask-sources]', pane)!;
  const keyIn = $1<HTMLInputElement>('[data-ask-key]', pane)!, remember = $1<HTMLInputElement>('[data-ask-key-remember]', pane)!;
  const hist = $1('[data-ask-history]', pane)!;

  // ---- the key: session by default, local when the reader asks to be remembered; never anywhere else
  const store = (remembered: boolean) => (remembered ? localStorage : sessionStorage);
  const readKey = () => { try { return localStorage.getItem(KEY) ?? sessionStorage.getItem(KEY) ?? ''; } catch { return ''; } };
  const writeKey = (k: string, remembered: boolean) => {
    try { localStorage.removeItem(KEY); sessionStorage.removeItem(KEY); if (k) store(remembered).setItem(KEY, k); } catch { /* storage may be blocked */ }
  };
  const endpoint = (() => { try { return localStorage.getItem(EKEY) ?? ctx.askEndpoint; } catch { return ctx.askEndpoint; } })();
  const syncMode = () => { mode.textContent = readKey() ? U.askWithKey : endpoint ? U.askHosted : U.askSearchOnly; };
  try { remember.checked = !!localStorage.getItem(KEY); } catch { /* storage may be blocked */ }
  keyIn.value = readKey(); syncMode();
  $1('[data-ask-key-save]', pane)!.addEventListener('click', () => { writeKey(keyIn.value.trim(), remember.checked); syncMode(); });
  $1('[data-ask-key-forget]', pane)!.addEventListener('click', () => { writeKey('', false); keyIn.value = ''; remember.checked = false; syncMode(); });

  // ---- earlier questions: newest first, one entry per wording, the answer kept with it once there is one.
  // The list is the pane's empty state: it shows on open and after "New question", and steps aside for an answer.
  let past = loadPast();
  const remember1 = (q0: string, a?: string) => {
    const old = past.find((p) => p.q === q0);
    past = [{ q: q0, t: Date.now(), a: a ?? old?.a }, ...past.filter((p) => p.q !== q0)].slice(0, HMAX);
    savePast(past); renderPast();
  };
  function renderPast() {
    hist.replaceChildren();
    if (!past.length) return;
    const k = document.createElement('p'); k.className = 'd-kicker'; k.textContent = U.askHistory;
    const ul = document.createElement('ul'); ul.className = 'ask-past';
    past.forEach((p) => {
      const li = document.createElement('li'); const b = document.createElement('button'); b.type = 'button'; b.dataset.askHist = ''; b.textContent = p.q;
      if (p.a) b.dataset.answered = '';
      b.addEventListener('click', () => { q.value = p.q; ask(p.q, p.a); });
      li.append(b); ul.append(li);
    });
    const clear = document.createElement('button'); clear.type = 'button'; clear.className = 'dbtn quiet'; clear.dataset.askHistoryClear = ''; clear.textContent = U.askHistoryClear;
    clear.addEventListener('click', () => { past = []; savePast(past); renderPast(); });
    hist.append(k, ul, clear);
  }

  // ---- the index: fetched once, ranked in the browser
  let rank: Ranker | null = null; let index: AskIndex | null = null;
  const say = (s: string) => { status.textContent = s; status.hidden = !s; };
  say(U.askLoading);
  fetch(ctx.askIndex).then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json() as Promise<AskIndex>; })
    .then((ix) => { index = ix; rank = ranker(ix.chunks); say(''); })
    .catch(() => say(U.askOffline));

  const pillarOf = (id: string) => index?.pillars.find((p) => p.id === id);
  const chunkOf = (id: string) => index?.chunks.find((c) => c.id === id);
  const go = (a: HTMLAnchorElement, anchor: string) => { a.href = `#${anchor}`; a.dataset.askGo = ''; a.addEventListener('click', (e) => { e.preventDefault(); hooks.scrollToId(anchor); }); };

  /** The first ~220 characters of a passage, matched words wrapped in <mark>. Built from text nodes, never
   *  from markup, so a passage that quotes a tag stays a quote. */
  const snippet = (text: string, terms: string[]) => {
    const span = document.createElement('p'); span.className = 'ask-snip';
    const cut = text.replace(/\s+/g, ' ').slice(0, 220) + (text.length > 220 ? '…' : '');
    for (const part of cut.split(/(\s+)/)) {
      const w = tokens(part)[0] ?? '';
      const hit = !!w && terms.some((t) => (t.length >= 4 ? w.startsWith(t) : w === t));
      span.append(hit ? Object.assign(document.createElement('mark'), { textContent: part }) : part);
    }
    return span;
  };
  const renderSources = (el: HTMLElement, pillars: AskPillar[]) => {
    el.replaceChildren();
    const seen = new Set<string>(); const items: { label: string; url: string }[] = [];
    pillars.forEach((p) => p.sources.forEach((s) => { if (!seen.has(s.url)) { seen.add(s.url); items.push(s); } }));
    if (!items.length) return;
    const k = document.createElement('p'); k.className = 'd-kicker'; k.textContent = U.askSources;
    const ul = document.createElement('ul'); ul.className = 'ask-srcs';
    items.forEach((s) => { const li = document.createElement('li'); const a = document.createElement('a'); a.href = s.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = s.label; li.append(a); ul.append(li); });
    el.append(k, ul);
  };
  const renderHits = (hits: AskChunk[], terms: string[]) => {
    results.replaceChildren();
    if (!hits.length) { const p = document.createElement('p'); p.className = 'd-muted'; p.textContent = U.askNoHits; results.append(p); sources.replaceChildren(); return; }
    const k = document.createElement('p'); k.className = 'd-kicker'; k.textContent = U.askHits; results.append(k);
    for (const c of hits) {
      const li = document.createElement('article'); li.className = 'ask-hit'; li.dataset.askHit = c.id;
      const name = hooks.pillarName(c.pillar);
      const a = document.createElement('a'); a.className = 'ask-sec'; a.textContent = c.section; go(a, c.anchor);
      // a chunk cut from the pillar's own frontmatter carries the pillar's name as its section: one line, not two
      if (c.section !== name) { const kick = document.createElement('p'); kick.className = 'd-kicker'; kick.textContent = name; li.append(kick); }
      li.append(a, snippet(c.text, terms)); results.append(li);
    }
    renderSources(sources, [...new Set(hits.map((h) => h.pillar))].map(pillarOf).filter((p): p is AskPillar => !!p));
  };

  // ---- the answer: a turn for the reader, a turn for Claude; the reply's citations become jump links
  let ctl: AbortController | null = null;
  const turn = (who: string, cls: string) => {
    const m = document.createElement('div'); m.className = `ask-msg ${cls}`;
    const k = document.createElement('p'); k.className = 'd-kicker'; k.textContent = who;
    const body = document.createElement('div'); body.className = 'ask-body'; m.append(k, body); msgs.append(m); return body;
  };
  /** The reply as text, its `[id]` citations turned into jump links to the chunk's anchor; an id that was not in
   *  the retrieved set is a hallucinated reference and is dropped rather than linked to nowhere. */
  const renderReply = (el: HTMLElement, text: string, hits: AskChunk[]) => {
    el.replaceChildren();
    const by = new Map(hits.map((c) => [c.id, c]));
    for (const para of text.split(/\n{2,}/)) {
      const p = document.createElement('p');
      for (const part of para.split(/(\[[\w-]+\/[\w.-]+\])/)) {
        const m = /^\[([\w-]+\/[\w.-]+)\]$/.exec(part);
        if (!m) { p.append(part); continue; }
        const c = by.get(m[1]); if (!c) continue;
        const a = document.createElement('a'); a.className = 'ask-cite'; a.textContent = c.section; a.title = hooks.pillarName(c.pillar); go(a, c.anchor); p.append(a);
      }
      el.append(p);
    }
  };
  /** A finished answer: citations linked, the cited pillars' sources, the not-fetched line, save as note. Shared by
   *  a reply just streamed (either way) and one replayed from the history. */
  const finishReply = (out: HTMLElement, question: string, text: string, hits: AskChunk[]) => {
    renderReply(out, text, hits);
    const foot = document.createElement('div'); foot.className = 'ask-foot';
    renderSources(foot, [...new Set(hits.filter((c) => text.includes(`[${c.id}]`)).map((c) => c.pillar))].map(pillarOf).filter((p): p is AskPillar => !!p));
    const nf = document.createElement('p'); nf.className = 'd-muted'; nf.textContent = U.askNotFetched;
    const save = document.createElement('button'); save.type = 'button'; save.className = 'dbtn quiet'; save.textContent = U.askSaveNote;
    save.addEventListener('click', () => hooks.saveNote(text, question));
    foot.append(nf, save); out.parentElement!.append(foot);
  };
  const begin = (question: string) => {
    ctl?.abort(); ctl = new AbortController();
    turn(U.askYou, 'me').textContent = question;
    const out = turn(U.askClaude, 'ai'); out.textContent = U.askThinking; out.classList.add('thinking');
    let text = '';
    const grow = (t: string) => { text += t; out.classList.remove('thinking'); out.textContent = text; };
    const fail = (e: unknown) => { if ((e as Error).name === 'AbortError') return; out.classList.remove('thinking'); out.textContent = fmt(U.askError, { error: (e as Error).message }); };
    const end = (hits: AskChunk[]) => { finishReply(out, question, text, hits); remember1(question, text); };
    return { out, grow, fail, end, signal: ctl.signal, text: () => text };
  };

  // the reader's own key, straight to Anthropic: the whole prompt goes as one system string
  const direct = async (question: string, hits: AskChunk[], key: string) => {
    const t = begin(question);
    try {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', signal: t.signal,
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true', 'content-type': 'application/json' },
        body: JSON.stringify({ model: MODEL, max_tokens: 700, stream: true, system: systemPrompt(index!, hits, ctx.locale), messages: [{ role: 'user', content: question }] }),
      });
      if (!res.ok || !res.body) throw new Error(`${res.status} ${res.statusText}`.trim());
      await readSse(res.body, (j) => {
        if (j.type === 'content_block_delta' && (j.delta as { type?: string; text?: string })?.type === 'text_delta') t.grow(String((j.delta as { text?: string }).text ?? ''));
        if (j.type === 'error') throw new Error(String((j.error as { message?: string })?.message ?? 'error'));
      });
      t.end(hits);
    } catch (e) { t.fail(e); }
  };
  // the hosted worker: it ranks on its own and streams `hits`, `text`..., `done` (or `none` under the floor, or `error`)
  const hosted = async (question: string, hits: AskChunk[]) => {
    const t = begin(question);
    try {
      const res = await fetch(endpoint, { method: 'POST', signal: t.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ q: question, locale: ctx.locale }) });
      if (res.status === 429 || res.status === 503) { t.out.parentElement!.remove(); say(res.status === 429 ? U.askLimited : U.askOff); return; }
      if (!res.ok || !res.body) throw new Error(`${res.status} ${res.statusText}`.trim());
      let got = hits;
      await readSse(res.body, (j) => {
        // the worker ranked on its own; when its list is not the page's (a newer index, a different floor), the page shows the worker's
        if (j.type === 'hits' && Array.isArray(j.ids)) { const own = (j.ids as string[]).map(chunkOf).filter((c): c is AskChunk => !!c); if (own.length && (own.length !== hits.length || own.some((c, i) => c.id !== hits[i]?.id))) { got = own; renderHits(got, rank!.terms(question)); } }
        if (j.type === 'text') t.grow(String(j.text ?? ''));
        if (j.type === 'none') { t.out.parentElement!.remove(); say(U.askNoAnswer); }
        if (j.type === 'error') throw new Error(String(j.message ?? j.status ?? 'error'));
      });
      if (t.text()) t.end(got);
    } catch (e) { t.fail(e); }
  };

  /** One question: rank, show the passages, then replay the answer the history kept, or get a new one the way this page can. */
  function ask(question: string, stored?: string) {
    if (!question || !rank) return;
    ctl?.abort(); msgs.replaceChildren(); say(''); hist.hidden = true;   // the history is the pane's empty state: it yields the room to the answer
    const ranked = rank.search(question); const hits = ranked.map((h) => h.chunk);
    renderHits(hits, rank.terms(question));
    if (stored) { turn(U.askYou, 'me').textContent = question; finishReply(turn(U.askClaude, 'ai'), question, stored, hits); remember1(question); return; }
    remember1(question);
    const key = readKey();
    if (key && hits.length) void direct(question, hits, key);
    else if (endpoint && hits.length) { if ((ranked[0]?.score ?? 0) < FLOOR) say(U.askNoAnswer); else void hosted(question, hits); }
  }
  $1<HTMLFormElement>('[data-ask-form]', pane)!.addEventListener('submit', (e) => { e.preventDefault(); ask(q.value.trim()); });
  $1('[data-ask-clear]', pane)!.addEventListener('click', () => { ctl?.abort(); q.value = ''; results.replaceChildren(); sources.replaceChildren(); msgs.replaceChildren(); say(''); hist.hidden = false; q.focus(); });
  // "Ask about this" in the Notes pane: seed the question with the quote, let the reader finish the sentence
  desk.el.addEventListener('desk:ask', (e) => { q.value = String((e as CustomEvent<{ quote?: string }>).detail?.quote ?? '').slice(0, 500); q.focus(); });
  renderPast();
}
