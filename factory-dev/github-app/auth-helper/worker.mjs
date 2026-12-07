// Cloudflare Worker entry. Set CLIENT_ID and DASHBOARD_ORIGIN as variables and CLIENT_SECRET as a secret
// (wrangler secret put CLIENT_SECRET). The logic is in core.mjs.
import { handleRequest } from './core.mjs';

export default {
  async fetch(request, env) {
    const body = request.method === 'POST' ? await request.text() : '';
    const out = await handleRequest({
      method: request.method,
      origin: request.headers.get('origin'),
      contentType: request.headers.get('content-type'),
      body,
    }, env);
    return new Response(out.status === 204 ? null : out.body, { status: out.status, headers: out.headers });
  },
};
