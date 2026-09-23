// Step 2: turn translated skeletons (.i18n-work/out/) into content/es/ files. Code blocks are restored byte for byte
// from the English, the English hash is recorded, and the structural check runs. Refuses a file whose placeholders don't match.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as yaml from 'js-yaml';
import { ROOT } from './i18n-lib.mjs';

const WORK = path.join(ROOT, '.i18n-work');
const dirOf = { pillar: 'pillars', detail: 'details', page: 'pages' };
let n = 0; const problems = [];
const outDir = path.join(WORK, 'out');
if (!fs.existsSync(outDir)) { console.error('no .i18n-work/out/: run i18n-skeleton first'); process.exit(1); }
for (const f of fs.readdirSync(outDir).filter((x) => x.endsWith('.mdx')).sort()) {
  const [name, kind] = f.replace(/\.mdx$/, '').split('.');
  const metaFile = path.join(WORK, 'code', `${name}.${kind}.json`);
  if (!fs.existsSync(metaFile)) { problems.push(`${f}: no matching skeleton`); continue; }
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  const raw = fs.readFileSync(path.join(outDir, f), 'utf8');
  const m = /^---\n([\s\S]*?)\n?---\n?([\s\S]*)$/.exec(raw);
  const fm = (m && m[1].trim() ? yaml.load(m[1]) : null) ?? {}; let body = m ? m[2] : raw;
  const found = [...body.matchAll(/@@CODE_(\d+)@@/g)].map((x) => Number(x[1]));
  if (JSON.stringify(found) !== JSON.stringify(meta.codes.map((_, i) => i + 1))) { problems.push(`${f}: placeholders ${JSON.stringify(found)} do not match the ${meta.codes.length} code blocks`); continue; }
  body = body.replace(/@@CODE_(\d+)@@/g, (_, i) => meta.codes[Number(i) - 1]);
  const head = yaml.dump({ id: meta.id, sourceHash: meta.hash, ...fm }, { lineWidth: -1 });
  fs.mkdirSync(path.join(ROOT, 'content/es', dirOf[kind]), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'content/es', dirOf[kind], `${name}.mdx`), `---\n${head}---\n${body.replace(/^\n/, '')}`); n++;
}
console.log(`assembled ${n} file(s) into content/es/`); problems.forEach((p) => console.log(' ✗ ' + p));
try { execFileSync(process.execPath, [path.join(ROOT, 'scripts/verify-i18n.mjs')], { stdio: 'inherit' }); } catch { process.exitCode = 1; }
if (problems.length) process.exitCode = 1;
