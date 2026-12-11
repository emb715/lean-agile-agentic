// /es/pillars/<id>.md -- one pillar for agents: rule, goal, value card, check block, pains, sources (src/lib/digest.ts).
import type { APIRoute, GetStaticPaths } from 'astro';
import { pillarMds } from '../../../lib/digest';

export const getStaticPaths = (async () => [...(await pillarMds('es'))].map(([id, body]) => ({ params: { id }, props: { body } }))) satisfies GetStaticPaths;
export const GET: APIRoute = ({ props }) => new Response(props.body as string, { headers: { 'content-type': 'text/markdown; charset=utf-8' } });
