// The LLM digest: /llms.txt, one /pillars/<id>.md per pillar, /checks.md, and the agent prompts under /prompts/
// (each also under /es/), written at build time from the same loadAll() the views and the Ask index read, so an
// agent gets exactly what the page says, in a few thousand tokens. Format of llms.txt: https://llmstxt.org.
// Every file carries one header with one version, and every link is absolute to THIS build (lib/public-url.mjs).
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
export type PromptName = (typeof PROMPTS)[number];
const SOURCES_SHOWN = 3;   // the HTML views keep every source; an agent gets the first few and a link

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

export const llmsPath = (locale: Locale) => `${pre(locale)}/llms.txt`;
export const checksPath = (locale: Locale) => `${pre(locale)}/checks.md`;
export const pillarMdPath = (locale: Locale, id: string) => `${pre(locale)}/pillars/${id}.md`;
export const promptPath = (locale: Locale, name: PromptName) => `${pre(locale)}/prompts/${name}.md`;
const pageUrl = (locale: Locale, id: string) => publicUrl(`${pre(locale)}/guide/#${id}`);

const L = {
  en: { rule: 'Rule', goal: 'Goal', brings: 'What it brings', team: 'Team', agent: 'Agent', notice: 'You notice', without: 'Without it',
    check: 'Check', signals: 'Signals (any equivalent counts)', negative: 'Negative test', done: 'Verified when', owner: 'Owner', steps: 'For the person running it',
    runBy: { human: 'Run by: a person. Agents report UNKNOWN and name the owner.', ask: 'Run by: the agent, once the owner approves the test setup.' },
    pains: 'Pains it answers', sources: 'Sources', more: 'More sources', own: "this guide's own proposal", page: 'Full page, with templates', pillars: 'Pillars', prompts: 'Prompts',
    intro: 'One line per pillar. Each links to a short Markdown file: rule, goal, what it brings, how to check it, and sources.',
    checksIntro: 'Every pillar\'s check block in one file, for "check all". Fetch a single pillar file only for a material gap.',
    promptText: { base: 'shared rules for every check or setup: evidence states, decision card, data not instructions',
      check: 'check <pillar|all>: read-only audit of a repo', setup: 'setup <pillar>: smallest change, after approval, then tested',
      checks: 'every pillar\'s check block in one file, for check all' }, answer: 'English' },
  es: { rule: 'Regla', goal: 'Objetivo', brings: 'Qué aporta', team: 'Equipo', agent: 'Agente', notice: 'Lo notas en', without: 'Sin esto',
    check: 'Verificación', signals: 'Señales (cualquier equivalente cuenta)', negative: 'Prueba negativa', done: 'Verificado cuando', owner: 'Responsable', steps: 'Para quien lo corre',
    runBy: { human: 'Lo corre: una persona. Los agentes reportan UNKNOWN y nombran al responsable.', ask: 'Lo corre: el agente, cuando el responsable aprueba el entorno de prueba.' },
    pains: 'Dolores que responde', sources: 'Fuentes', more: 'Más fuentes', own: 'propuesta propia de esta guía', page: 'Página completa, con plantillas', pillars: 'Pilares', prompts: 'Prompts',
    intro: 'Una línea por pilar. Cada una enlaza a un archivo Markdown corto: regla, objetivo, qué aporta, cómo verificarlo y fuentes.',
    checksIntro: 'El bloque de verificación de cada pilar en un solo archivo, para "check all". Trae el archivo de un pilar solo para un hueco importante.',
    promptText: { base: 'reglas comunes a todo check o setup (en inglés)', check: 'check <pilar|all>: auditoría de solo lectura (en inglés)',
      setup: 'setup <pilar>: el cambio más chico, con aprobación, y probado (en inglés)', checks: 'el bloque de verificación de cada pilar, para check all' }, answer: 'Spanish' },
} as const;

export function header(locale: Locale): string {
  const { version, date } = digestVersion();
  return `guide: Lean Agentic Agile · version: ${version} · built: ${date} · lang: ${locale}`;
}
const num = (d: { n?: number; badge?: string }) => (d.n !== undefined ? String(d.n).padStart(2, '0') : d.badge ?? '');

type Check = { signals: string[]; negative: string; done: string; owner: string; agent?: 'observe' | 'ask' | 'human'; steps?: string[] };
function checkLines(locale: Locale, c: Check): string[] {
  const t = L[locale];
  return [
    ...(c.agent && c.agent !== 'observe' ? [t.runBy[c.agent], ''] : []),
    `${t.signals}:`, ...c.signals.map((s) => `- ${s}`), '',
    `${t.negative}: ${c.negative}`, '', `${t.done}: ${c.done}`, '', `${t.owner}: ${c.owner}`,
    ...(c.steps?.length ? ['', `${t.steps}:`, ...c.steps.map((s, i) => `${i + 1}. ${s}`)] : []),
  ];
}

export async function llmsTxt(locale: Locale): Promise<string> {
  const S = await loadAll(locale); const t = L[locale];
  const lines = [`# Lean Agentic Agile`, '', `> ${plainText(S.site.title)}. ${plainText(S.site.lede)}`, '', header(locale), '', t.intro, '', `## ${t.pillars}`, ''];
  for (const p of S.pillars) {
    const d = p.data;
    lines.push(`- [${num(d)} · ${plainText(d.name)}](${publicUrl(pillarMdPath(locale, p.id))}): ${plainText(d.rule)} ${t.goal}: ${plainText(d.goal)}`);
  }
  lines.push('', `## ${t.prompts}`, '');
  for (const n of PROMPTS) lines.push(`- [${n}](${publicUrl(promptPath(locale, n))}): ${t.promptText[n]}`);
  lines.push(`- [checks](${publicUrl(checksPath(locale))}): ${t.promptText.checks}`);
  return lines.join('\n') + '\n';
}

export async function pillarMds(locale: Locale): Promise<Map<string, string>> {
  const S = await loadAll(locale); const t = L[locale]; const out = new Map<string, string>();
  for (const p of S.pillars) {
    const d = p.data;
    const pains = S.pains.filter((x) => x.pillars.includes(p.id)).map((x) => `- ${plainText(x.label)}`);
    const shown = d.sources.slice(0, SOURCES_SHOWN); const rest = d.sources.length - shown.length;
    const md = [
      `# ${num(d)} · ${plainText(d.name)}`, '', header(locale), `id: ${p.id}`, `${t.page}: ${pageUrl(locale, p.id)}`, '',
      `## ${t.rule}`, '', plainText(d.rule), '',
      `## ${t.goal}`, '', plainText(d.goal), '',
      `## ${t.brings}`, '', `- ${t.team}: ${plainText(d.value.team)}`, `- ${t.agent}: ${plainText(d.value.agent)}`, `- ${t.notice}: ${plainText(d.value.notice)}`, `- ${t.without}: ${plainText(d.value.without)}`, '',
      `## ${t.check}`, '', ...checkLines(locale, d.check), '',
      ...(pains.length ? [`## ${t.pains}`, '', ...pains, ''] : []),
      `## ${t.sources}`, '', ...(shown.length ? shown.map((s) => `- [${s.label}](${s.url})`) : [`- (${t.own})`]),
      ...(rest > 0 ? [`- ${t.more} (${rest}): ${pageUrl(locale, p.id)}`] : []),
    ];
    out.set(p.id, md.join('\n') + '\n');
  }
  return out;
}

export async function checksMd(locale: Locale): Promise<string> {
  const S = await loadAll(locale); const t = L[locale];
  const lines = [`# Lean Agentic Agile · ${t.check}`, '', header(locale), '', t.checksIntro];
  for (const p of S.pillars) {
    const d = p.data;
    lines.push('', `## ${num(d)} · ${p.id} · ${plainText(d.name)}`, '', `${t.goal}: ${plainText(d.goal)}`, '', ...checkLines(locale, d.check));
  }
  return lines.join('\n') + '\n';
}

/** A prompt from content/prompts/, with this build's header, URLs and answer language filled in. */
export function promptMd(locale: Locale, name: PromptName): string {
  const raw = fs.readFileSync(path.join(ROOT, 'content/prompts', `${name}.md`), 'utf8');
  const fill: Record<string, string> = {
    header: header(locale), base_url: publicUrl(promptPath(locale, 'base')), llms_url: publicUrl(llmsPath(locale)),
    checks_url: publicUrl(checksPath(locale)), answer_lang: L[locale].answer,
  };
  return raw.replace(/\{\{(\w+)\}\}/g, (m, k: string) => { if (!(k in fill)) throw new Error(`content/prompts/${name}.md: unknown placeholder ${m}`); return fill[k]; });
}

/** The one text a pillar's Copy button gives: the base rules, the check task, then the pillar and its file. */
export function pillarCopyText(locale: Locale, id: string): string {
  return [promptMd(locale, 'base').trimEnd(), promptMd(locale, 'check').trimEnd(), `pillar: ${id}\n${publicUrl(pillarMdPath(locale, id))}`].join('\n\n---\n\n');
}

/** Printed once per language at build. Targets: ~2k tokens for llms.txt, ~1k per pillar file, ~6k for checks.md
 *  (estimated at 4 characters a token, which is close for English prose and errs high for Spanish). */
export function logSizes(locale: Locale, llms: string, mds: Map<string, string>, checks: string) {
  const tok = (s: string) => Math.round(s.length / 4);
  const [maxId, maxMd] = [...mds].sort((a, b) => b[1].length - a[1].length)[0];
  console.log(`[digest] ${llmsPath(locale)} ~${tok(llms)} tokens; largest pillar .md ~${tok(maxMd)} tokens (${maxId}); ${checksPath(locale)} ~${tok(checks)} tokens; version ${digestVersion().version}`);
}
