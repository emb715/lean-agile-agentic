// /es/checks.md -- every pillar's check block in one file, for "check all" (src/lib/digest.ts).
import type { APIRoute } from 'astro';
import { checksMd } from '../../lib/digest';

export const GET: APIRoute = async () => new Response(await checksMd('es'), { headers: { 'content-type': 'text/markdown; charset=utf-8' } });
