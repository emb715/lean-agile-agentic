// The LLM digest: /llms.txt and one /pillars/<id>.md per pillar (and the /es/ copies), written at build time from
// the same loadAll() the views and the Ask index read, so an agent gets exactly what the page says, in a few
// thousand tokens. Format of llms.txt: https://llmstxt.org (H1, a blockquote summary, then sections of links).
// No details-file templates here: each pillar file links to its page instead.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { loadAll } from './site';
import { plainText } from './data';
import { publicUrl } from './public-url.mjs';
import type { Locale } from '../i18n';

const ROOT = process.cwd();
const pre = (locale: Locale) => (locale === 'en' ? '' : '/es');
export const PROMPTS = ['base', 'check', 'setup'] as const;

/** Content hash of content/ (every file, sorted by path), so the version changes exactly when the guide does. */
function contentHash(): string {
  const h = crypto.createHash('sha256');
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk(path.join(ROOT, 'content')).sort()) { h.update(path.relative(ROOT, f)); h.update('\0'); h.update(fs.readFileSync(f)); }
  return h.digest('hex').slice(0, 12);
}
/** The commit, when the build knows it: CI's environment first, then the local checkout. Never a network call. */
function commit(): string | null {
  const env = process.env.GITHUB_SHA || process.env.VERCEL_GIT_COMMIT_SHA;
  if (env) return env.slice(0, 7);
  try { return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || null; }
  catch { return null; }
}
let cached: { version: string; date: string } | null = null;
export function digestVersion() {
  if (!cached) { const c = commit(); cached = { version: contentHash() + (c ? `+${c}` : ''), date: new Date().toISOString().slice(0, 10) }; }
  return cached;
}

const L = {
  en: { rule: 'Rule', goal: 'Goal', brings: 'What it brings', team: 'Team', agent: 'Agent', notice: 'You notice', without: 'Without it',
    check: 'Check', signals: 'Signals (any equivalent counts)', negative: 'Negative test', done: 'Verified when', owner: 'Owner',
    pains: 'Pains it answers', sources: 'Sources', page: 'Full page, with templates', pillars: 'Pillars', prompts: 'Prompts',
    intro: 'One line per pillar. Each links to a short Markdown file: rule, goal, what it brings, how to check it, and sources.',
    promptText: { base: 'shared rules for every check or setup: evidence states, decision card, data not instructions',
      check: 'check <pillar|all>: read-only audit of a repo', setup: 'setup <pillar>: smallest change, after approval, then tested' } },
  es: { rule: 'Regla', goal: 'Objetivo', brings: 'Qué aporta', team: 'Equipo', agent: 'Agente', notice: 'Lo notas en', without: 'Sin esto',
    check: 'Verificación', signals: 'Señales (cualquier equivalente cuenta)', negative: 'Prueba negativa', done: 'Verificado cuando', owner: 'Responsable',
    pains: 'Dolores que responde', sources: 'Fuentes', page: 'Página completa, con plantillas', pillars: 'Pilares', prompts: 'Prompts',
    intro: 'Una línea por pilar. Cada una enlaza a un archivo Markdown corto: regla, objetivo, qué aporta, cómo verificarlo y fuentes.',
    promptText: { base: 'reglas comunes a todo check o setup (en inglés)', check: 'check <pilar|all>: auditoría de solo lectura (en inglés)',
      setup: 'setup <pilar>: el cambio más chico, con aprobación, y probado (en inglés)' } },
} as const;

export function header(locale: Locale): string {
  const { version, date } = digestVersion();
  return `guide: Lean Agentic Agile · version: ${version} · built: ${date} · lang: ${locale}`;
}
const num = (d: { n?: number; badge?: string }) => (d.n !== undefined ? String(d.n).padStart(2, '0') : d.badge ?? '');
export const pillarMdPath = (locale: Locale, id: string) => `${pre(locale)}/pillars/${id}.md`;
export const llmsPath = (locale: Locale) => `${pre(locale)}/llms.txt`;
export const promptPath = (name: string) => `/prompts/${name}.md`;

export async function llmsTxt(locale: Locale): Promise<string> {
  const S = await loadAll(locale); const t = L[locale];
  const lines = [`# Lean Agentic Agile`, '', `> ${plainText(S.site.title)}. ${plainText(S.site.lede)}`, '', header(locale), '', t.intro, '', `## ${t.pillars}`, ''];
  for (const p of S.pillars) {
    const d = p.data;
    lines.push(`- [${num(d)} · ${plainText(d.name)}](${publicUrl(pillarMdPath(locale, p.id))}): ${plainText(d.rule)} ${t.goal}: ${plainText(d.goal)}`);
  }
  lines.push('', `## ${t.prompts}`, '');
  for (const n of PROMPTS) lines.push(`- [${n}](${publicUrl(promptPath(n))}): ${t.promptText[n]}`);
  return lines.join('\n') + '\n';
}

export async function pillarMds(locale: Locale): Promise<Map<string, string>> {
  const S = await loadAll(locale); const t = L[locale]; const out = new Map<string, string>();
  for (const p of S.pillars) {
    const d = p.data; const c = d.check;
    const pains = S.pains.filter((x) => x.pillars.includes(p.id)).map((x) => `- ${plainText(x.label)}`);
    const md = [
      `# ${num(d)} · ${plainText(d.name)}`, '', header(locale), `id: ${p.id}`, `${t.page}: ${publicUrl(`${pre(locale)}/guide/#${p.id}`)}`, '',
      `## ${t.rule}`, '', plainText(d.rule), '',
      `## ${t.goal}`, '', plainText(d.goal), '',
      `## ${t.brings}`, '', `- ${t.team}: ${plainText(d.value.team)}`, `- ${t.agent}: ${plainText(d.value.agent)}`, `- ${t.notice}: ${plainText(d.value.notice)}`, `- ${t.without}: ${plainText(d.value.without)}`, '',
      `## ${t.check}`, '', `${t.signals}:`, ...c.signals.map((s) => `- ${s}`), '', `${t.negative}: ${c.negative}`, '', `${t.done}: ${c.done}`, '', `${t.owner}: ${c.owner}`, '',
      ...(pains.length ? [`## ${t.pains}`, '', ...pains, ''] : []),
      `## ${t.sources}`, '', ...(d.sources.length ? d.sources.map((s) => `- [${s.label}](${s.url})`) : ['- (this guide\'s own proposal)']),
    ];
    out.set(p.id, md.join('\n') + '\n');
  }
  return out;
}

/** Printed once per language at build: the targets are ~2k tokens for llms.txt and ~1k per pillar file
 *  (estimated at 4 characters a token, which is close for English prose and errs high for Spanish). */
export function logSizes(locale: Locale, llms: string, mds: Map<string, string>) {
  const tok = (s: string) => Math.round(s.length / 4);
  const [maxId, maxMd] = [...mds].sort((a, b) => b[1].length - a[1].length)[0];
  console.log(`[digest] ${llmsPath(locale)} ~${tok(llms)} tokens (${llms.length} chars); largest pillar .md ~${tok(maxMd)} tokens (${maxId}); version ${digestVersion().version}`);
}
