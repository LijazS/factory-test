// Sign-in helper for the factory dashboard ("Sign in with Acme Factory").
// Runs as an AWS Lambda function URL (Node 20+). A Cloudflare Worker version is the same logic.
//
// It does exactly three things, and stores nothing:
//   POST /token    { code }           -> exchange the sign-in code for a user token
//   POST /refresh  { refresh_token }  -> renew an expired user token
//   POST /revoke   { access_token }   -> revoke a token on sign-out
//
// Environment (set by the factory-auth-helper workflow):
//   CLIENT_ID          GitHub App client ID (public)
//   CLIENT_SECRET      GitHub App client secret (secret)
//   DASHBOARD_ORIGIN   e.g. https://acme.github.io  (only this origin may call the helper)

const { CLIENT_ID, CLIENT_SECRET, DASHBOARD_ORIGIN } = process.env;

const cors = {
  "Access-Control-Allow-Origin": DASHBOARD_ORIGIN,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Vary": "Origin",
};

const reply = (status, body) => ({
  statusCode: status,
  headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
  body: JSON.stringify(body),
});

async function github(url, init) {
  const res = await fetch(url, init);
  const text = await res.text();
  try { return { status: res.status, json: JSON.parse(text || "{}") }; }
  catch { return { status: res.status, json: { error: "bad_response" } }; }
}

export const handler = async (event) => {
  const method = event.requestContext?.http?.method;
  const origin = event.headers?.origin;
  if (method === "OPTIONS") return { statusCode: 204, headers: cors };
  if (method !== "POST" || origin !== DASHBOARD_ORIGIN) return reply(403, { error: "forbidden" });

  let body;
  try { body = JSON.parse(event.body || "{}"); } catch { return reply(400, { error: "bad_json" }); }
  const path = event.rawPath;

  if (path === "/token" || path === "/refresh") {
    const params = path === "/token"
      ? { code: String(body.code || "") }
      : { grant_type: "refresh_token", refresh_token: String(body.refresh_token || "") };
    const { status, json } = await github("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, ...params }),
    });
    if (status !== 200 || json.error) return reply(401, { error: json.error || "exchange_failed" });
    // Return only what the dashboard needs.
    const { access_token, expires_in, refresh_token, refresh_token_expires_in } = json;
    return reply(200, { access_token, expires_in, refresh_token, refresh_token_expires_in });
  }

  if (path === "/revoke") {
    const basic = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64");
    const { status } = await github(`https://api.github.com/applications/${CLIENT_ID}/token`, {
      method: "DELETE",
      headers: {
        Authorization: `Basic ${basic}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ access_token: String(body.access_token || "") }),
    });
    return reply(status === 204 ? 200 : 400, { revoked: status === 204 });
  }

  return reply(404, { error: "not_found" });
};
