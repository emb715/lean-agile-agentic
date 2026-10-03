// /ask/index.json -- the English Ask index, written at build time (docs/desk.md). An endpoint named with its
// own extension is emitted as that file whatever build.format says, so the desk fetches a fixed URL.
import type { APIRoute } from 'astro';
import { buildAskIndex } from '../../lib/ask-index';

export const GET: APIRoute = async () =>
  new Response(JSON.stringify(await buildAskIndex('en')), { headers: { 'content-type': 'application/json' } });
