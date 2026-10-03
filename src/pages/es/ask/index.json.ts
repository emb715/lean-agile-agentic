// /es/ask/index.json -- the Spanish Ask index; see ../../ask/index.json.ts.
import type { APIRoute } from 'astro';
import { buildAskIndex } from '../../../lib/ask-index';

export const GET: APIRoute = async () =>
  new Response(JSON.stringify(await buildAskIndex('es')), { headers: { 'content-type': 'application/json' } });
