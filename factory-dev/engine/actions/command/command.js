'use strict';
// Runs one /factory comment (CONTRACTS.md section 40). Reads everything from environment variables; the comment body
// is data here and nothing else: it is parsed by grammar.js, never evaluated, never passed to a shell or a model.
//
// Env: COMMAND_MODE (parse | run), COMMENT_BODY, ACTOR, THREAD_NUMBER, IS_PULL_REQUEST (true|false), STOP_VALUE,
//      API_TOKEN (the factory identity's token), VARIABLES_TOKEN and NEEDS_OK (identity result for verbs that need more
//      than the built-in token), GITHUB_REPOSITORY, GITHUB_API_URL, GITHUB_OUTPUT.
const fs = require('fs');
const g = require('./grammar');

const MARKER = '<!-- factory:command -->';

function makeApi({ token, base, repo, fetchFn }) {
  return async function request(method, path, body, useToken) {
    const res = await fetchFn(`${base}/repos/${repo}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${useToken || token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'lumen-factory-command', ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = res.status === 204 ? null : await res.json(); } catch (e) { data = null; } // slop-guard: allow swallowed-exceptions
    return { status: res.status, ok: res.ok, data };
  };
}

function lookups(request) {
  return {
    async issue(n) {
      const r = await request('GET', `/issues/${n}`);
      if (!r.ok || !r.data) return null;
      return { state: r.data.state, isPullRequest: Boolean(r.data.pull_request), labels: (r.data.labels || []).map((l) => (typeof l === 'string' ? l : l && l.name)).filter(Boolean) };
    },
    async pull(n) {
      const r = await request('GET', `/pulls/${n}`);
      if (!r.ok || !r.data) return null;
      return { state: r.data.state, headRef: r.data.head && r.data.head.ref, sameRepo: Boolean(r.data.head && r.data.head.repo && r.data.base && r.data.base.repo && r.data.head.repo.full_name === r.data.base.repo.full_name) };
    },
  };
}

// Returns {outputs, reply, failed}. `request` is makeApi(...); nothing else touches the network.
async function run(env, request) {
  const cmd = g.parse(env.COMMENT_BODY);
  if (cmd.kind === 'none') return { outputs: { valid: 'false', needs: '' }, reply: '' };
  const outputs = { valid: cmd.kind === 'ok' ? 'true' : 'false', needs: cmd.kind === 'ok' ? cmd.needs : '' };
  if (env.COMMAND_MODE === 'parse') return { outputs, reply: '' };
  if (cmd.kind === 'invalid') return { outputs, reply: `${cmd.reason} ${g.HELP}` };

  const ctx = { actor: env.ACTOR, number: Number(env.THREAD_NUMBER), isPullRequest: env.IS_PULL_REQUEST === 'true', stop: env.STOP_VALUE || '' };
  if (cmd.needs && env.NEEDS_OK !== 'true') {
    return { outputs, failed: true, reply: `\`/factory ${cmd.verb}\` writes a repository variable, which the built-in token cannot do. Set \`FACTORY_IDENTITY\` to \`client-app\` or \`client-token\`, or ${cmd.verb === 'stop' ? 'set' : 'delete'} the variable \`FACTORY_STOP\` by hand in the repository's Settings, Secrets and variables, Actions, Variables. The run log has the exact message.` };
  }
  const result = await g.plan(cmd, ctx, lookups(request));
  if (!result.ok) return { outputs, reply: result.reply };

  if (result.dispatch) {
    const repoInfo = await request('GET', '');
    const ref = repoInfo.ok && repoInfo.data && repoInfo.data.default_branch;
    if (!ref) return { outputs, failed: true, reply: 'Could not read the default branch, so nothing was started.' };
    const r = await request('POST', `/actions/workflows/${result.dispatch.workflow}/dispatches`, { ref, inputs: result.dispatch.inputs });
    if (!r.ok) return { outputs, failed: true, reply: `GitHub did not start \`${result.dispatch.workflow}\` (HTTP ${r.status}). Check that the workflow exists in this repository and takes these inputs.` };
    return { outputs, reply: result.reply };
  }
  const name = g.STOP_VARIABLE;
  const token = env.VARIABLES_TOKEN || env.API_TOKEN;
  let r;
  if (result.variable.op === 'set') {
    r = await request('PATCH', `/actions/variables/${name}`, { name, value: result.variable.value }, token);
    if (r.status === 404) r = await request('POST', '/actions/variables', { name, value: result.variable.value }, token);
  } else {
    r = await request('DELETE', `/actions/variables/${name}`, null, token);
    if (r.status === 404) return { outputs, reply: 'The line was not stopped (`FACTORY_STOP` is not set).' };
  }
  if (!r.ok) return { outputs, failed: true, reply: `GitHub refused to change \`${name}\` (HTTP ${r.status}). The identity's token needs Variables: read and write.` };
  return { outputs, reply: result.reply };
}

async function main(env = process.env, fetchFn = globalThis.fetch) {
  const repo = env.GITHUB_REPOSITORY;
  const request = makeApi({ token: env.API_TOKEN, base: env.GITHUB_API_URL || 'https://api.github.com', repo, fetchFn });
  const { outputs, reply, failed } = await run(env, request);
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, Object.entries(outputs).map(([k, v]) => `${k}=${v}\n`).join(''));
  if (reply && env.COMMAND_MODE === 'run') {
    const r = await request('POST', `/issues/${Number(env.THREAD_NUMBER)}/comments`, { body: `${MARKER}\n${reply}` });
    if (!r.ok) console.log(`::warning::Could not post the reply (HTTP ${r.status}).`);
  }
  if (failed) {
    console.log(`::error::${reply.replace(/[\r\n]+/g, ' ')}`);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch((e) => { console.log(`::error::${e.message}`); process.exit(1); });
}

module.exports = { MARKER, makeApi, lookups, run, main };
