// /es/prompts/<name>.md -- the agent prompts in content/prompts/, with this build's URLs and version filled in.
import type { APIRoute, GetStaticPaths } from 'astro';
import { PROMPTS, promptMd, type PromptName } from '../../../lib/digest';

export const getStaticPaths = (() => PROMPTS.map((name) => ({ params: { name } }))) satisfies GetStaticPaths;
export const GET: APIRoute = ({ params }) =>
  new Response(promptMd('es', params.name as PromptName), { headers: { 'content-type': 'text/markdown; charset=utf-8' } });
