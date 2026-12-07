// AWS Lambda entry (function URL, Node 20+, payload format 2.0). Set CLIENT_ID, CLIENT_SECRET and DASHBOARD_ORIGIN as
// environment variables (the secret from Secrets Manager or SSM at deploy time). Leave the function URL's own CORS
// setting off: core.mjs sends the CORS headers, for the dashboard's origin only. The logic is in core.mjs.
import { handleRequest } from './core.mjs';

export const handler = async (event) => {
  const headers = event.headers || {}; // function URLs lower-case the header names
  const body = event.isBase64Encoded && event.body ? Buffer.from(event.body, 'base64').toString('utf8') : event.body || '';
  const out = await handleRequest({
    method: event.requestContext && event.requestContext.http ? event.requestContext.http.method : '',
    origin: headers.origin,
    contentType: headers['content-type'],
    body,
  }, process.env);
  return { statusCode: out.status, headers: out.headers, body: out.body };
};
