import type { APIRoute } from 'astro';
import { livePublication } from '../../data/listings';

/** What is live, with public data only. The next office run reads it: see docs/office-publication.md. */
export const GET: APIRoute = () => new Response(JSON.stringify(livePublication()), {
  headers: { 'Content-Type': 'application/json' },
});
