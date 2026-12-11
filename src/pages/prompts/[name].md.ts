// /prompts/<name>.md -- the agent prompts in content/prompts/, served as written so an agent can fetch them.
import fs from 'node:fs';
import path from 'node:path';
import type { APIRoute, GetStaticPaths } from 'astro';
import { PROMPTS } from '../../lib/digest';

export const getStaticPaths = (() => PROMPTS.map((name) => ({ params: { name } }))) satisfies GetStaticPaths;
export const GET: APIRoute = ({ params }) =>
  new Response(fs.readFileSync(path.join(process.cwd(), 'content/prompts', `${params.name}.md`), 'utf8'), { headers: { 'content-type': 'text/markdown; charset=utf-8' } });
