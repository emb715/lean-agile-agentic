// The hosted Ask worker, walked guard by guard under node with fake bindings (worker/index.mjs exports handle() with
// an injectable fetch). Source-only, no build, and DETERMINISTIC: it serves the worker a two-chunk index of its own
// and sets the floor itself, so the same request takes the same path on every machine. The first version read
// dist/ask/index.json when one was there -- green on a laptop with a stale build, red on the runner where preflight
// runs before any build and the on-topic question fell under the floor on the small index. What it proves: the
// guards fire in the documented order with the documented status, the model is reached only past the floor, the
// counters move only when it is, and the stream the browser gets is the re-framed one and not Anthropic's.
// Ranking quality on the real index is scripts/ask-sim.mjs's job, not this gate's.
import { handle } from '../worker/index.mjs';
import { MAX_Q } from '../src/lib/ask-core.mjs';

let checks = 0; const fails = [];
const ok = (c, m) => { checks++; if (!c) fails.push(m); };
const log = console.log; console.log = () => {};   // the worker logs counts per request; here that is noise between gates

const index = {
  locale: 'en', built: 'test', pillars: [{ id: 'gates', num: '02', name: 'Validation Gates', rule: 'One command, validate, runs every gate.', goal: 'A trustworthy green or red from one command.', href: '/plain/#gates', sources: [] }],
  chunks: [{ id: 'gates/rule', pillar: 'gates', anchor: 'gates', section: 'Validation Gates', text: 'One command, validate, runs every gate in parallel and reports the first red. Anyone, human or agent, gets a trustworthy green or red from one command, fast enough that nobody skips it.' },
    { id: 'hooks/rule', pillar: 'hooks', anchor: 'hooks', section: 'Hooks', text: 'If a rule names an event, enforce it with a hook, not a sentence in AGENTS.md. A hook is a shell command the CLI runs at a lifecycle event.' }],
};
// On two chunks BM25 scores are small whatever the question, so the gate sets the floor where it splits them:
// measured, "what is the one validate command" scores 2.06 and the poem 1.04 (stop-words alone: "the", "a",
// "and" are in both chunks, so a floor of 0.1 let the poem through on the first run of this version).
const FLOOR = 1.5;

// ---- fakes: a rate limiter that says what it is told, a KV in a Map, a fetch that serves the index and the model
const mk = (over = {}) => {
  const kv = new Map(); const calls = []; let allow = true;
  const env = {
    ANTHROPIC_API_KEY: 'sk-test', SITE_ORIGIN: 'https://site.test/base', ALLOWED_ORIGINS: 'https://site.test,http://localhost:4321',
    MAX_DAY: '3', MAX_IP_DAY: '2', FLOOR: String(FLOOR),
    RL: { limit: async () => ({ success: allow }) },
    KV: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); } },
    ...over,
  };
  const waits = []; const ctx = { waitUntil: (p) => waits.push(p) };
  const model = { status: 200, events: ['{"type":"message_start"}', '{"type":"content_block_delta","delta":{"type":"text_delta","text":"The command is validate "}}', '{"type":"content_block_delta","delta":{"type":"text_delta","text":"[gates/rule]."}}', '{"type":"message_delta","usage":{"output_tokens":9}}', '{"type":"message_stop"}'] };
  const fetchFn = async (url, init) => {
    if (String(url).endsWith('/ask/index.json')) return new Response(JSON.stringify(index), { status: 200 });
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    if (model.status !== 200) return new Response('{"error":{"message":"bad key"}}', { status: model.status });
    // one chunk per event, as the real API sends them: a single chunk hid the pull-that-enqueues-nothing stall
    const enc = new TextEncoder();
    return new Response(new ReadableStream({ start(c) { model.events.forEach((e) => c.enqueue(enc.encode(`event: x\ndata: ${e}\n\n`))); c.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  return { env, ctx, kv, calls, model, fetchFn, setAllow: (v) => { allow = v; }, settle: () => Promise.all(waits) };
};
const req = (body, { origin = 'https://site.test', method = 'POST', ip = '1.2.3.4' } = {}) =>
  new Request('https://worker.test/ask', { method, headers: { origin, 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: method === 'POST' ? JSON.stringify(body) : undefined });
const events = async (res) => (await res.text()).split('\n\n').filter(Boolean).map((l) => JSON.parse(l.replace(/^data: /, '')));

// ---- method and origin
{ const f = mk(); const r = await handle(req(null, { method: 'OPTIONS' }), f.env, f.ctx, f.fetchFn);
  ok(r.status === 204 && r.headers.get('access-control-allow-origin') === 'https://site.test', `preflight from the site is allowed (${r.status})`); }
{ const f = mk(); const r = await handle(req(null, { method: 'OPTIONS', origin: 'https://evil.test' }), f.env, f.ctx, f.fetchFn); ok(r.status === 403, `preflight from elsewhere is refused (${r.status})`); }
{ const f = mk(); const r = await handle(req(null, { method: 'GET' }), f.env, f.ctx, f.fetchFn); ok(r.status === 405, `GET is not a question (${r.status})`); }
{ const f = mk(); const r = await handle(req({ q: 'validate', locale: 'en' }, { origin: 'https://evil.test' }), f.env, f.ctx, f.fetchFn); ok(r.status === 403 && f.calls.length === 0, `a foreign origin never reaches the model (${r.status})`); }
// ---- kill switch, body
{ const f = mk({ ASK_DISABLED: '1' }); const r = await handle(req({ q: 'validate', locale: 'en' }), f.env, f.ctx, f.fetchFn); ok(r.status === 503 && f.calls.length === 0, `the kill switch answers 503 (${r.status})`); }
{ const f = mk(); const r = await handle(new Request('https://worker.test/ask', { method: 'POST', headers: { origin: 'https://site.test' }, body: 'not json' }), f.env, f.ctx, f.fetchFn); ok(r.status === 400, `a non-JSON body is 400 (${r.status})`); }
{ const f = mk(); const r = await handle(req({ q: '', locale: 'en' }), f.env, f.ctx, f.fetchFn); ok(r.status === 400, `an empty question is 400 (${r.status})`); }
{ const f = mk(); const r = await handle(req({ q: 'x'.repeat(MAX_Q + 1), locale: 'en' }), f.env, f.ctx, f.fetchFn); ok(r.status === 413 && f.calls.length === 0, `a question over ${MAX_Q} characters is 413 (${r.status})`); }
{ const f = mk(); const r = await handle(req({ q: 'validate', locale: 'fr' }), f.env, f.ctx, f.fetchFn); ok(r.status === 400, `an unknown locale is 400 (${r.status})`); }
// ---- rates and budgets
{ const f = mk(); f.setAllow(false); const r = await handle(req({ q: 'validate', locale: 'en' }), f.env, f.ctx, f.fetchFn); ok(r.status === 429 && f.calls.length === 0, `the per-minute limit is 429 before any counter (${r.status})`); }
{ const f = mk(); const d = new Date().toISOString().slice(0, 10); f.kv.set(`ip:${d}:1.2.3.4`, '2');
  const r = await handle(req({ q: 'validate', locale: 'en' }), f.env, f.ctx, f.fetchFn); ok(r.status === 429 && f.calls.length === 0, `an address at its day's count is 429 (${r.status})`);
  const r2 = await handle(req({ q: 'validate', locale: 'en' }, { ip: '5.6.7.8' }), f.env, f.ctx, f.fetchFn); ok(r2.status === 200, `another address still gets through (${r2.status})`); }
{ const f = mk(); const d = new Date().toISOString().slice(0, 10); f.kv.set(`day:${d}`, '3');
  const r = await handle(req({ q: 'validate', locale: 'en' }), f.env, f.ctx, f.fetchFn); ok(r.status === 429 && f.calls.length === 0, `the global day budget is 429 for everyone (${r.status})`); }
// ---- the floor: the ids come back, the model is not called, nothing is counted
{ const f = mk(); const r = await handle(req({ q: 'write me a poem about the sea and the moon', locale: 'en' }), f.env, f.ctx, f.fetchFn); const ev = await events(r);
  ok(r.status === 200 && ev[0]?.type === 'hits' && ev.at(-1)?.type === 'none' && f.calls.length === 0 && f.kv.size === 0, `under the floor (${FLOOR}): hits, then "none", no model call, no count (${ev.map((e) => e.type)})`); }
// ---- the floor is the deployment's knob: unset, the shared constant (5) applies, which this small index never reaches
{ const f = mk({ FLOOR: '' }); const r = await handle(req({ q: 'what is the one validate command', locale: 'en' }), f.env, f.ctx, f.fetchFn); const ev = await events(r);
  ok(ev.at(-1)?.type === 'none' && f.calls.length === 0, `with FLOOR unset the shared constant applies (${ev.map((e) => e.type)})`); }
// ---- the happy path: the model is called once with the shared prompt, the stream is re-framed, the counters move
{ const f = mk(); const r = await handle(req({ q: 'what is the one validate command', locale: 'en' }), f.env, f.ctx, f.fetchFn); const ev = await events(r); await f.settle();
  const call = f.calls[0] ?? { url: '', body: {} }; const sys = call.body.system ?? [];
  ok(f.calls.length === 1, `past the floor the model is called (${f.calls.length} calls; events ${ev.map((e) => e.type)})`);
  ok(r.status === 200 && r.headers.get('content-type') === 'text/event-stream' && r.headers.get('access-control-allow-origin') === 'https://site.test', `an answer streams with CORS for the site (${r.status} ${r.headers.get('content-type')})`);
  ok(f.calls.length === 1 && call.url.startsWith('https://api.anthropic.com/') && call.body.max_tokens === 400 && call.body.stream === true && call.body.model === 'claude-haiku-4-5-20251001', `the model is called once, Haiku, streaming, 400 tokens at most (${JSON.stringify({ n: f.calls.length, model: call?.body.model, max: call?.body.max_tokens })})`);
  ok(Array.isArray(sys) && sys[0]?.cache_control?.type === 'ephemeral' && /Validation Gates/.test(sys[0]?.text ?? '') && /\[gates\/rule\]/.test(sys[1]?.text ?? '') && !/cache_control/.test(JSON.stringify(sys[1] ?? {})), 'the pillar map is the cached block and the passages are the other');
  ok(call.body.messages?.[0]?.content === 'what is the one validate command' && !/api_key|sk-test/.test(JSON.stringify(call.body)), 'the question goes as the user turn and the key goes only in the header');
  const types = ev.map((e) => e.type);
  ok(types[0] === 'hits' && ev[0].ids.includes('gates/rule') && types.includes('text') && types.at(-1) === 'done' && ev.filter((e) => e.type === 'text').map((e) => e.text).join('') === 'The command is validate [gates/rule].', `the stream is hits, text deltas, done (${types})`);
  ok(!JSON.stringify(ev).includes('message_start') && !JSON.stringify(ev).includes('content_block_delta'), 'nothing of the upstream protocol leaks into the stream');
  const d = new Date().toISOString().slice(0, 10);
  ok(f.kv.get(`ip:${d}:1.2.3.4`) === '1' && f.kv.get(`day:${d}`) === '1', `both counters moved by one (${[...f.kv]})`); }
// ---- an upstream that never closes the socket after message_stop (a proxy did): the answer still ends with "done"
{ const f = mk(); const open = f.fetchFn; f.fetchFn = async (u, i) => { if (!String(u).startsWith('https://api.anthropic.com/')) return open(u, i); f.calls.push({ url: String(u), body: JSON.parse(i.body) });
    const enc = new TextEncoder(); const body = new ReadableStream({ start(c) { f.model.events.forEach((e) => c.enqueue(enc.encode(`data: ${e}\n\n`))); /* and never close() */ } });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }); };
  const r = await handle(req({ q: 'what is the one validate command', locale: 'en' }), f.env, f.ctx, f.fetchFn);
  const ev = await Promise.race([events(r), new Promise((res) => setTimeout(() => res('hung'), 3000))]);
  ok(Array.isArray(ev) && ev.at(-1)?.type === 'done', `message_stop ends the answer even when the upstream socket stays open (${Array.isArray(ev) ? ev.map((e) => e.type) : ev})`); }
// ---- the model says no: the reader hears it as an event, the request is not counted twice
{ const f = mk(); f.model.status = 401; const r = await handle(req({ q: 'what is the one validate command', locale: 'en' }), f.env, f.ctx, f.fetchFn); const ev = await events(r); await f.settle();
  ok(r.status === 200 && ev[0]?.type === 'hits' && ev[1]?.type === 'error' && ev[1].status === 401 && f.kv.size === 0, `an upstream failure is an error event, and not counted (${ev.map((e) => e.type)})`); }
// ---- the Spanish index is a separate fetch
{ const f = mk(); const seen = []; const fetchFn = (u, i) => { seen.push(String(u)); return f.fetchFn(u, i); };
  await handle(req({ q: 'validate', locale: 'es' }), f.env, f.ctx, fetchFn); ok(seen[0] === 'https://site.test/base/es/ask/index.json', `the Spanish question reads the Spanish index (${seen[0]})`); }

log(`${fails.length ? '✗' : '✓'} worker: ${checks} checks, ${fails.length} problems`);
fails.forEach((m) => log(`   ✗ ${m}`));
process.exit(fails.length ? 1 : 0);
