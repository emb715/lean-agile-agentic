// The hosted Ask: a Cloudflare Worker that answers a reader's question from the method's own text with the OWNER's
// key, so a reader without a key still gets an answer. It retrieves on its own (a client-supplied passage would be a
// way to put words in the model's mouth under our key), ranks with the same code the browser runs
// (src/lib/ask-core.mjs), and streams the reply back as server-sent events the browser already knows how to read.
//
// Every request walks the guards in order, cheapest first, and the model is the LAST thing it reaches:
//   method and origin -> kill switch -> body shape and size -> per-IP rate (10/min, the binding) -> per-IP day (KV)
//   -> global day budget (KV) -> retrieval floor (no close passage, no call) -> the model, 400 tokens at most.
// Nothing about the question is logged; counts and latency are.
//
// Deploy: see docs/publishing.md. Gate: scripts/verify-worker.mjs runs this module under node with fake bindings.
import { ranker, pillarMap, passages, parseQuestion, FLOOR } from '../src/lib/ask-core.mjs';

const MAX_OUT = 400;
const DEFAULTS = { MODEL: 'claude-haiku-4-5-20251001', MAX_DAY: '500', MAX_IP_DAY: '50' };

/** @typedef {{ ANTHROPIC_API_KEY: string; SITE_ORIGIN: string; ALLOWED_ORIGINS: string; MODEL?: string; MAX_DAY?: string; MAX_IP_DAY?: string; ASK_DISABLED?: string; FLOOR?: string; RL: { limit(o: { key: string }): Promise<{ success: boolean }> }; KV: { get(k: string): Promise<string | null>; put(k: string, v: string, o?: { expirationTtl?: number }): Promise<void> } }} Env */

const day = () => new Date().toISOString().slice(0, 10);
const cors = (/** @type {string} */ origin) => ({ 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400', vary: 'origin' });
const json = (/** @type {number} */ status, /** @type {unknown} */ body, /** @type {Record<string, string>} */ headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const sse = (/** @type {unknown} */ ev) => `data: ${JSON.stringify(ev)}\n\n`;

// The index, once per isolate per language. A deploy of the site changes it; a worker isolate lives minutes to hours,
// so the age cap below is what bounds the staleness, not the deploy.
/** @type {Map<string, { at: number; index: import('../src/lib/ask-core.mjs').Index; rank: import('../src/lib/ask-core.mjs').Ranker; map: string }>} */
const cache = new Map();
const INDEX_TTL = 10 * 60 * 1000;
async function loadIndex(/** @type {Env} */ env, /** @type {'en' | 'es'} */ locale, /** @type {typeof fetch} */ fetchFn) {
  const hit = cache.get(locale); if (hit && Date.now() - hit.at < INDEX_TTL) return hit;
  const res = await fetchFn(`${env.SITE_ORIGIN.replace(/\/$/, '')}/${locale === 'es' ? 'es/' : ''}ask/index.json`);
  if (!res.ok) throw new Error(`index ${res.status}`);
  const index = await res.json();
  const entry = { at: Date.now(), index, rank: ranker(index.chunks), map: pillarMap(index) };
  cache.set(locale, entry); return entry;
}

/** One request, start to finish. `fetchFn` is injectable so the gate can stand in for the site and for Anthropic.
 *  @param {Request} request @param {Env} env @param {{ waitUntil(p: Promise<unknown>): void }} ctx @param {typeof fetch} [fetchFn] */
export async function handle(request, env, ctx, fetchFn = fetch) {
  const origin = request.headers.get('origin') ?? '';
  const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const okOrigin = allowed.includes(origin);
  const H = okOrigin ? cors(origin) : {};
  if (request.method === 'OPTIONS') return new Response(null, { status: okOrigin ? 204 : 403, headers: H });
  if (request.method !== 'POST') return json(405, { error: 'POST /ask' }, H);
  if (!okOrigin) return json(403, { error: 'origin not allowed' });
  if (env.ASK_DISABLED === '1') return json(503, { error: 'ask is off' }, H);

  let body; try { body = await request.json(); } catch { return json(400, { error: 'json body expected' }, H); }
  const p = parseQuestion(body); if (!p.ok) return json(p.status, { error: p.reason }, H);

  // the reader, by address; per minute through the binding, per day through a counter that expires with the day
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  const { success } = await env.RL.limit({ key: ip }); if (!success) return json(429, { error: 'a few questions a minute, please' }, H);
  const d = day(); const ipKey = `ip:${d}:${ip}`, dayKey = `day:${d}`;
  const [ipN, dayN] = await Promise.all([env.KV.get(ipKey), env.KV.get(dayKey)]);
  if (Number(ipN ?? 0) >= Number(env.MAX_IP_DAY ?? DEFAULTS.MAX_IP_DAY)) return json(429, { error: 'enough for one day' }, H);
  if (Number(dayN ?? 0) >= Number(env.MAX_DAY ?? DEFAULTS.MAX_DAY)) return json(429, { error: 'the day\'s budget is spent' }, H);

  let ix; try { ix = await loadIndex(env, p.locale, fetchFn); } catch (e) { return json(502, { error: `index: ${/** @type {Error} */ (e).message}` }, H); }
  const ranked = ix.rank.search(p.q); const hits = ranked.map((r) => r.chunk);
  const top = ranked[0]?.score ?? 0;
  const head = { 'content-type': 'text/event-stream', 'cache-control': 'no-store', ...H };
  // below the floor the model is never called: the reader gets the ids anyway, and a plain "no answer".
  // The floor is the shared constant unless the deployment sets its own (a knob, and what the gate turns).
  const floor = env.FLOOR !== undefined && env.FLOOR !== '' ? Number(env.FLOOR) : FLOOR;
  if (top < floor) return new Response(sse({ type: 'hits', ids: hits.map((c) => c.id) }) + sse({ type: 'none' }), { status: 200, headers: head });

  // the counters go up when a question reaches the model, not when it is asked: a refused one costs nothing
  const bump = async () => { await Promise.all([env.KV.put(ipKey, String(Number(ipN ?? 0) + 1), { expirationTtl: 86400 }), env.KV.put(dayKey, String(Number(dayN ?? 0) + 1), { expirationTtl: 86400 })]); };
  const t0 = Date.now();
  const upstream = await fetchFn('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: env.MODEL ?? DEFAULTS.MODEL, max_tokens: MAX_OUT, stream: true,
      // the pillar map is the same for every question, so it is the cached block; the passages change per question
      system: [{ type: 'text', text: ix.map, cache_control: { type: 'ephemeral' } }, { type: 'text', text: passages(hits, p.locale) }],
      messages: [{ role: 'user', content: p.q }],
    }),
  });
  if (!upstream.ok || !upstream.body) {
    const err = await upstream.text().catch(() => '');
    console.log(JSON.stringify({ at: 'model', status: upstream.status, ms: Date.now() - t0 }));
    return new Response(sse({ type: 'hits', ids: hits.map((c) => c.id) }) + sse({ type: 'error', status: upstream.status, message: err.slice(0, 200) }), { status: 200, headers: head });
  }
  ctx.waitUntil(bump());
  // Anthropic's stream, re-framed: only the text deltas and the usage go out, nothing else of the upstream protocol
  const reader = upstream.body.getReader(); const dec = new TextDecoder(); const enc = new TextEncoder();
  let buf = '', out = 0, ended = false;
  const stream = new ReadableStream({
    start(c) { c.enqueue(enc.encode(sse({ type: 'hits', ids: hits.map((x) => x.id) }))); },
    async pull(c) {
      // The answer ends at the protocol's own end marker, message_stop, not at the socket's close: a proxy in
      // front of Anthropic can hold the connection open after the last event. The socket closing first still
      // ends it, for a stream cut short.
      const finish = () => { if (ended) return; ended = true; console.log(JSON.stringify({ at: 'done', ms: Date.now() - t0, out, locale: p.locale, top: Math.round(top) })); c.enqueue(enc.encode(sse({ type: 'done' }))); c.close(); reader.cancel().catch(() => {}); };
      // A pull MUST enqueue or close before it returns. Per the streams spec, a pull that returns having done
      // neither is not called again while the same read is pending -- and an upstream chunk that carries only
      // message_start or message_delta enqueues nothing. Measured: the reader's panel got every word, then waited
      // forever for "done". So this loops over upstream chunks until it has something to say.
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return finish();
        buf += dec.decode(value, { stream: true });
        const events = buf.split('\n\n'); buf = events.pop() ?? '';
        let said = false;
        for (const ev of events) for (const line of ev.split('\n')) {
          if (!line.startsWith('data:')) continue;
          let j; try { j = JSON.parse(line.slice(5).trim()); } catch { continue; }
          if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') { c.enqueue(enc.encode(sse({ type: 'text', text: j.delta.text }))); said = true; }
          if (j.type === 'message_delta' && j.usage?.output_tokens) out = j.usage.output_tokens;
          if (j.type === 'error') { c.enqueue(enc.encode(sse({ type: 'error', message: j.error?.message ?? 'error' }))); said = true; }
          if (j.type === 'message_stop') return finish();
        }
        if (said) return;
      }
    },
    cancel() { reader.cancel().catch(() => {}); },
  });
  return new Response(stream, { status: 200, headers: head });
}

export default { fetch: (/** @type {Request} */ request, /** @type {Env} */ env, /** @type {{ waitUntil(p: Promise<unknown>): void }} */ ctx) => handle(request, env, ctx) };
