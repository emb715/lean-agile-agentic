// After reviewing a translation against its (changed) English source, record which English version it now matches.
import fs from 'node:fs';
import { translations, hashOf } from './i18n-lib.mjs';

let n = 0;
for (const t of translations('es')) {
  const h = hashOf(fs.readFileSync(t.en, 'utf8'));
  const raw = fs.readFileSync(t.file, 'utf8');
  // MDX and mapping overlays carry `sourceHash: '…'`, quoted: a hash like 710410175e63 is otherwise read as a number.
  // A list overlay carries it as a leading `# sourceHash: …` comment
  const next = /^(#\s*)?sourceHash:.*$/m.test(raw) ? raw.replace(/^(#\s*)?sourceHash:.*$/m, (_, c) => c ? `${c}sourceHash: ${h}` : `sourceHash: '${h}'`)
    : t.kind === 'data' ? `# sourceHash: ${h}\n${raw}` : raw;
  if (next !== raw) { fs.writeFileSync(t.file, next); n++; }
}
console.log(`i18n stamp: ${n} file(s) updated`);
