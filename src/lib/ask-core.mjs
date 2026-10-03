// What Ask does with a question, in one place for its two callers: the browser (src/scripts/ask.ts) and the
// hosted worker (worker/index.mjs). Both rank with this BM25 over the same index and both build this system prompt,
// so a citation the model writes server-side points at the same chunk the reader's panel shows. Plain JS with no
// imports on purpose: it runs in a browser bundle, on the Workers runtime and under node for the gate, unchanged.

/** The retrieval floor: a top score under this means nothing in the method is close enough to answer from, so the
 *  worker does not call the model (and the browser says so). Measured on scripts/ask-sim.mjs, 3 Oct 2026: on-topic
 *  questions scored 7.9 to 15.9, off-topic ones 3.3 to 3.5. */
export const FLOOR = 5;
export const TOP = 6;
export const MAX_Q = 500;

/** Lowercase, diacritics off (NFD, then drop the combining marks) so "validación" and "validacion" are one word,
 *  split on anything that is not a letter or digit so `validate.sh` yields `validate`.
 *  @param {string} s */
export const tokens = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * @typedef {{ id: string; pillar: string; anchor: string; section: string; text: string }} Chunk
 * @typedef {{ id: string; num: string; name: string; rule: string; goal: string; href: string; sources: { label: string; url: string }[] }} Pillar
 * @typedef {{ locale: 'en' | 'es'; built: string; pillars: Pillar[]; chunks: Chunk[] }} Index
 * @typedef {{ search(q: string): { chunk: Chunk; score: number }[]; terms(q: string): string[] }} Ranker
 */

/** BM25 (k1 = 1.2, b = 0.75) over chunk text. A query token of four letters or more also matches every indexed
 *  term it is a prefix of, so "valid" finds validate, validation and validate.sh; shorter tokens match exactly,
 *  because a two-letter prefix matches half the vocabulary.
 *  @param {Chunk[]} chunks @returns {Ranker} */
export function ranker(chunks) {
  const k1 = 1.2, b = 0.75;
  const docs = chunks.map((c) => tokens(c.text));
  const avg = docs.reduce((n, d) => n + d.length, 0) / (docs.length || 1);
  /** @type {Map<string, Map<number, number>>} term -> doc -> tf */
  const post = new Map();
  docs.forEach((d, i) => d.forEach((t) => { let m = post.get(t); if (!m) post.set(t, (m = new Map())); m.set(i, (m.get(i) ?? 0) + 1); }));
  const vocab = [...post.keys()];
  const expand = (/** @type {string} */ q) => q.length >= 4 ? vocab.filter((t) => t.startsWith(q)) : post.has(q) ? [q] : [];
  return {
    terms: (q) => [...new Set(tokens(q))],
    search(q) {
      /** @type {Map<number, number>} */
      const score = new Map();
      for (const t of new Set(tokens(q))) {
        // the expansion is one "term": its df is the docs any variant appears in, its tf their sum
        /** @type {Map<number, number>} */
        const tf = new Map();
        for (const v of expand(t)) for (const [d, n] of /** @type {Map<number, number>} */ (post.get(v))) tf.set(d, (tf.get(d) ?? 0) + n);
        if (!tf.size) continue;
        const idf = Math.log(1 + (docs.length - tf.size + 0.5) / (tf.size + 0.5));
        for (const [d, f] of tf) score.set(d, (score.get(d) ?? 0) + idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * docs[d].length / avg)));
      }
      return [...score].sort((a, c) => c[1] - a[1]).slice(0, TOP).map(([d, s]) => ({ chunk: chunks[d], score: s }));
    },
  };
}

/** The pillar map: the stable prefix of every prompt, the part a prompt cache holds across questions.
 *  @param {Index} index */
export const pillarMap = (index) => [
  'You answer questions about a software method for working with coding agents. The method is these pillars (number, name, rule, goal):',
  ...index.pillars.map((p) => `${p.num} ${p.name}: ${p.rule} Goal: ${p.goal}`),
].join('\n');

/** The per-question part: the passages, and the rules for using them.
 *  @param {Chunk[]} hits @param {'en' | 'es'} locale */
export const passages = (hits, locale) => [
  'Passages retrieved for this question, each tagged with its id:',
  ...hits.map((c) => `[${c.id}]\n${c.text}`),
  '',
  `Answer in ${locale === 'es' ? 'Spanish' : 'English'}. Use only the passages above; do not add knowledge from elsewhere. Cite inline with the passage id in square brackets, e.g. [${hits[0]?.id ?? 'pillar/section'}].`,
  'When the passages do not cover the question, say plainly that the method does not cover it. Keep the answer under 200 words.',
  // the panel renders text, not markdown: asterisks and hashes would show as typed
  'Write plain prose in short paragraphs: no markdown, no bold, no headings, no bullet lists.',
].join('\n');

/** The whole system prompt as one string (the browser sends it so; the worker splits map and passages to cache the map). */
export const systemPrompt = (/** @type {Index} */ index, /** @type {Chunk[]} */ hits, /** @type {'en' | 'es'} */ locale) => `${pillarMap(index)}\n\n${passages(hits, locale)}`;

/** A question as the worker accepts it, or the reason it does not. Pure, so the gate can try every shape.
 *  @param {unknown} body @returns {{ ok: true; q: string; locale: 'en' | 'es' } | { ok: false; status: number; reason: string }} */
export function parseQuestion(body) {
  if (!body || typeof body !== 'object') return { ok: false, status: 400, reason: 'json object expected' };
  const { q, locale } = /** @type {{ q?: unknown; locale?: unknown }} */ (body);
  if (typeof q !== 'string' || !q.trim()) return { ok: false, status: 400, reason: 'q: a non-empty string' };
  if (q.length > MAX_Q) return { ok: false, status: 413, reason: `q: at most ${MAX_Q} characters` };
  if (locale !== 'en' && locale !== 'es') return { ok: false, status: 400, reason: 'locale: en or es' };
  return { ok: true, q: q.trim(), locale };
}
