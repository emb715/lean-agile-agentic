// /llms.txt -- the guide as a short index for agents (src/lib/digest.ts). Emitted as a file, like /ask/index.json.
import type { APIRoute } from 'astro';
import { llmsTxt, pillarMds, checksMd, logSizes } from '../lib/digest';

export const GET: APIRoute = async () => {
  const body = await llmsTxt('en');
  logSizes('en', body, await pillarMds('en'), await checksMd('en'));
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
};
