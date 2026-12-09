'use strict';
// Sets stage/type labels on a factory issue and keeps one status comment up to date.
// Labels show status; they never drive transitions (ARCHITECTURE.md section 5).

const fs = require('fs');
const path = require('path');

const STATUS_MARKER = '<!-- factory:status -->';
const META_PREFIX = '<!-- factory:meta ';
const META_SUFFIX = ' -->';

function buildActivity(fields) {
  return require('../record-activity/record_activity.js').buildActivityRecord(fields);
}

function loadLabels() {
  return JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'labels.json'), 'utf8'));
}

// Returns {name, color, description} for a label the factory owns, or null.
function labelSpec(name) {
  const labels = loadLabels();
  // Overlay keys are full label names (stage:blocked), so check them first.
  if (Object.prototype.hasOwnProperty.call(labels.overlay.values, name)) {
    return { name, color: labels.overlay.color, description: labels.overlay.values[name] };
  }
  for (const prefix of ['type', 'stage', 'source']) {
    if (name.startsWith(prefix + ':')) {
      const description = labels[prefix].values[name.slice(prefix.length + 1)];
      if (description === undefined) return null;
      return { name, color: labels[prefix].color, description };
    }
  }
  return null;
}

// current: array of label names on the issue. Returns {add, remove}.
function planLabels(current, stage, type) {
  const labels = loadLabels();
  if (!Object.prototype.hasOwnProperty.call(labels.stage.values, stage)) {
    throw new Error(`Unknown stage "${stage}"`);
  }
  if (type && !Object.prototype.hasOwnProperty.call(labels.type.values, type)) {
    throw new Error(`Unknown type "${type}"`);
  }
  const wanted = `stage:${stage}`;
  const add = [];
  const remove = [];
  if (!current.includes(wanted)) add.push(wanted);
  for (const name of current) {
    const isStage = name.startsWith('stage:') && !(name in labels.overlay.values);
    if (isStage && name !== wanted) remove.push(name);
  }
  if (type && !current.includes(`type:${type}`)) add.push(`type:${type}`);
  return { add, remove };
}

const NEUTRAL_COLOR = 'ededed';

// "a, b,,a" -> ['a', 'b']. Extra labels are free-form (app:*, tier:*) except type:*, stage:* and source:*, which must be factory labels.
function parseExtraLabels(text) {
  const names = [];
  for (const raw of (text || '').split(',')) {
    const name = raw.trim();
    if (!name || names.includes(name)) continue;
    if (name.length > 50 || /[\r\n]/.test(name)) throw new Error(`Invalid label name "${name}"`);
    if (/^(type|stage|source):/.test(name) && !labelSpec(name)) throw new Error(`Unknown factory label "${name}"`);
    names.push(name);
  }
  return names;
}

// current: label names on the issue. app:* and tier:* hold one value, so a new value replaces the old one.
// Returns {add, remove}.
function planExtraLabels(current, extras) {
  const add = [];
  const remove = [];
  for (const name of extras) {
    if (!current.includes(name)) add.push(name);
    const prefix = /^(app|tier):/.exec(name);
    if (!prefix) continue;
    for (const old of current) {
      if (old.startsWith(prefix[0]) && old !== name) remove.push(old);
    }
  }
  return { add, remove };
}

function renderComment({ stage, message, meta, runUrl, updated, needsHuman }) {
  const time = updated || new Date().toISOString();
  const run = runUrl ? `[run](${runUrl})` : '-';
  // "-->" inside the JSON would end the HTML comment early.
  const json = JSON.stringify(meta || {}).replace(/-->/g, '--\\u003e');
  const lines = [
    STATUS_MARKER,
    '| | |',
    '|---|---|',
    `| Stage | \`${stage}\` |`,
    ...(needsHuman ? ['| State | needs a person |'] : []),
    `| Updated | ${time} |`,
    `| Run | ${run} |`,
    '',
  ];
  if (message) lines.push(message, '');
  lines.push(`${META_PREFIX}${json}${META_SUFFIX}`);
  return lines.join('\n');
}

// Who wrote the factory's own comments and issues: the login in FACTORY_BOT_LOGIN, which the identity action exports (the App's
// `<app-slug>[bot]`, or the client token's own user), else github-actions[bot] (the built-in token). Any other bot
// or App is not trusted, so it cannot forge status meta or finding meta.
function factoryBotLogin(env = process.env) {
  return (env && env.FACTORY_BOT_LOGIN) || 'github-actions[bot]';
}

function isFactoryBot(user, env = process.env) {
  return Boolean(user) && user.login === factoryBotLogin(env);
}

// A status comment the factory wrote: the marker and a trusted author.
function isTrustedStatus(comment, env = process.env) {
  return Boolean(comment) && isFactoryBot(comment.user, env) && isStatusComment(comment.body);
}

// The text a status comment carries under its table (the message), '' when none.
function parseMessage(body) {
  return String(body || '')
    .split('\n')
    .filter((l) => !l.startsWith('|') && l !== STATUS_MARKER && !l.startsWith(META_PREFIX))
    .join('\n')
    .trim();
}

function isStatusComment(body) {
  return typeof body === 'string' && body.includes(STATUS_MARKER);
}

// Returns the stored meta object; empty object if there is none or it is not valid JSON.
function parseMeta(body) {
  if (typeof body !== 'string') return {};
  const start = body.lastIndexOf(META_PREFIX);
  if (start === -1) return {};
  const end = body.indexOf(META_SUFFIX, start);
  if (end === -1) return {};
  try {
    const value = JSON.parse(body.slice(start + META_PREFIX.length, end));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch (e) {
    return {};
  }
}

// The hidden meta of an ISSUE BODY (not the status comment). The issue author controls the body, so it is trusted only
// when the factory's own bot opened the issue (the sensors, scans, Jira intake and pen-test sync all do). issue: {body, user: {type}}.
function trustedBodyMeta(issue) {
  return issue && isFactoryBot(issue.user) ? parseMeta(issue.body) : {};
}

function parseMetaInput(text) {
  if (!text || !text.trim()) return {};
  let value;
  try {
    value = JSON.parse(text);
  } catch (e) {
    throw new Error(`meta is not valid JSON: ${e.message}`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('meta must be a JSON object');
  }
  return value;
}

// Stage in a status comment body, or ''.
function parseStage(body) {
  const hit = /\| Stage \| `([^`]+)` \|/.exec(typeof body === 'string' ? body : '');
  return hit ? hit[1] : '';
}

// ---- the status line for a run that ended needs_human (build and fix legs) ----

function lastLines(text, count) {
  return String(text || '').trim().split('\n').slice(-count).join('\n');
}

// Agent text is untrusted: no @-mentions, no fence breaking.
function plainText(text) {
  return String(text || '').replace(/@(?=\w)/g, '@​').replace(/```/g, "'''");
}

// result: the validated result.json of the leg. next: what a person can do next ("comment `/factory build` on this issue").
// patch: optional {url, name} when the agent left a non-empty patch in an artifact.
// A fixed, actionable first line; the agent's own words are quoted below it, trimmed; a failed check shows a short output tail.
function needsPersonMessage({ result, next, patch }) {
  const checks = Array.isArray(result.checks) ? result.checks : [];
  const failed = checks.filter((c) => c && c.passed === false);
  const questions = Array.isArray(result.questions) ? result.questions.filter((q) => typeof q === 'string') : [];
  let reason = 'the agent stopped before it finished';
  if (failed.length) reason = `check(s) failed: ${failed.map((c) => String(c.name)).join(', ')}`;
  else if (questions.length) reason = plainText(questions[0]).replace(/\s+/g, ' ').slice(0, 200);
  const lines = [`Needs a person: ${reason}. Next: ${next || 'fix it and re-run the factory'}, or take over.`];
  const summary = plainText(result.summary).trim().slice(0, 600);
  if (summary) lines.push('', ...summary.split('\n').map((l) => `> ${l}`));
  for (const check of failed) {
    if (typeof check.detail === 'string' && check.detail.trim()) {
      lines.push('', `Last output of \`${plainText(check.name)}\`:`, '```', plainText(lastLines(check.detail, 15)), '```');
    }
  }
  if (questions.length > 1 || (questions.length === 1 && failed.length)) {
    lines.push('', ...questions.map((q) => `- ${plainText(q).replace(/\s+/g, ' ').slice(0, 300)}`));
  }
  if (patch && patch.url) {
    lines.push('', `The agent's patch is in the run's artifact \`${patch.name}\` (kept 7 days): ${patch.url}`);
  }
  return lines.join('\n');
}

// ---- Jira (CONTRACTS.md section 32) ----

const JIRA_KEY_RE = /^[A-Z][A-Z0-9_]{1,19}-[0-9]{1,9}$/;

// {base, auth} from JIRA_BASE_URL, JIRA_USER and JIRA_TOKEN, or null when one is missing or the URL is not https.
function jiraConfig(env) {
  const { JIRA_BASE_URL: base, JIRA_USER: user, JIRA_TOKEN: token } = env;
  if (!base || !user || !token) return null;
  let url;
  try {
    url = new URL(base);
  } catch (e) {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  return { base: url.origin + url.pathname.replace(/\/+$/, ''), auth: Buffer.from(`${user}:${token}`).toString('base64') };
}

// One comment on the Jira issue. Never throws and never logs the credentials: a failure only warns, with the HTTP status.
async function postJiraComment({ env, key, text, fetchFn = fetch, core }) {
  const cfg = jiraConfig(env);
  if (!cfg) return false;
  if (!JIRA_KEY_RE.test(String(key))) {
    core.warning('Jira comment skipped: the stored Jira key is not valid.');
    return false;
  }
  try {
    const res = await fetchFn(`${cfg.base}/rest/api/2/issue/${key}/comment`, {
      method: 'POST',
      headers: { Authorization: `Basic ${cfg.auth}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ body: text }),
    });
    if (!res.ok) {
      core.warning(`Jira comment on ${key} failed (HTTP ${res.status}).`);
      return false;
    }
    return true;
  } catch (e) {
    core.warning(`Jira comment on ${key} failed (network error).`);
    return false;
  }
}

async function ensureLabel(github, repo, name, neutral) {
  try {
    await github.rest.issues.getLabel({ ...repo, name });
  } catch (e) {
    if (e.status !== 404) throw e;
    const spec = labelSpec(name);
    if (!spec && !neutral) throw new Error(`Label "${name}" is not a factory label`);
    const { color, description } = spec || { color: NEUTRAL_COLOR, description: '' };
    await github.rest.issues.createLabel({ ...repo, name, color, description });
  }
}

// Applies one status update: labels, then the single status comment. Used by main (the action) and by reconcile.
// args: {github, repo, issue, stage, type, message, meta (object), labels (string), runUrl, core, activity (false when the caller records its own line)}
// When JIRA_* is in the environment and the item's meta has jira_key, one Jira comment per stage change.
// deps: {env, fetch} for tests.
async function applyStatus({ github, repo, issue, stage, type, message, meta: newMeta, labels, runUrl, core, activity = true, deps = {} }) {
  const issueData = await github.rest.issues.get({ ...repo, issue_number: issue });
  const current = issueData.data.labels.map((l) => (typeof l === 'string' ? l : l.name));
  const base = planLabels(current, stage, type);
  const extraNames = parseExtraLabels(labels);
  const extra = planExtraLabels(current, extraNames);
  const plan = {
    add: [...new Set([...base.add, ...extra.add])],
    remove: [...new Set([...base.remove, ...extra.remove])],
  };
  // needs-human is cleared by any status update that doesn't ask for it again.
  if (current.includes('stage:needs-human') && !extraNames.includes('stage:needs-human')) {
    plan.remove.push('stage:needs-human');
  }

  for (const name of plan.add) await ensureLabel(github, repo, name, extra.add.includes(name));
  if (plan.add.length) await github.rest.issues.addLabels({ ...repo, issue_number: issue, labels: plan.add });
  for (const name of plan.remove) {
    try {
      await github.rest.issues.removeLabel({ ...repo, issue_number: issue, name });
    } catch (e) {
      if (e.status !== 404) throw e;
    }
  }

  const comments = await github.paginate(github.rest.issues.listComments, {
    ...repo,
    issue_number: issue,
    per_page: 100,
  });
  // Only trust status comments written by a bot (the factory App or github-actions); a person could paste the marker.
  const existing = comments.find((c) => isTrustedStatus(c));
  const merged = { ...(existing ? parseMeta(existing.body) : {}), ...(newMeta || {}) };
  const previous = existing ? parseStage(existing.body) : '';
  const body = renderComment({ stage, message, meta: merged, runUrl, needsHuman: extraNames.includes('stage:needs-human') });

  if (existing) {
    await github.rest.issues.updateComment({ ...repo, comment_id: existing.id, body });
  } else {
    await github.rest.issues.createComment({ ...repo, issue_number: issue, body });
  }
  core.info(`Issue #${issue}: stage ${stage}${type ? `, type ${type}` : ''}`);

  // One activity line per stage change (CONTRACTS.md section 14), so every lane is covered here. Best effort: a failure only warns.
  if (activity && previous !== stage) {
    const env = deps.env || process.env;
    const record = deps.recordActivity || (github.rest.git ? require('../record-activity/record_activity.js').record : null);
    if (record) {
      try {
        await record({
          github,
          repo,
          activity: buildActivity({ ts: new Date().toISOString(), issue, event: 'stage-changed', stageFrom: previous, stageTo: stage, actor: env.GITHUB_ACTOR || 'factory', runUrl, detail: message ? String(message).split('\n')[0].slice(0, 200) : '' }),
        });
      } catch (e) {
        (core.warning || core.info).call(core, `Activity for #${issue} was not recorded: ${e.message}`);
      }
    }
  }

  if (merged.jira_key && previous !== stage) {
    const env = deps.env || process.env;
    const server = env.GITHUB_SERVER_URL || 'https://github.com';
    const text = `Lumen Factory: this item is now in stage "${stage}". ${server}/${repo.owner}/${repo.repo}/issues/${issue}`;
    await postJiraComment({ env, key: merged.jira_key, text, fetchFn: deps.fetch, core });
  }
}

async function main({ github, context, core }) {
  try {
    const { ISSUE, STAGE, TYPE, MESSAGE, META, LABELS } = process.env;
    if (!/^[1-9][0-9]*$/.test(ISSUE || '')) throw new Error(`issue must be a positive integer, got "${ISSUE}"`);
    const repo = context.repo;
    await applyStatus({
      github,
      repo,
      issue: Number(ISSUE),
      stage: STAGE,
      type: TYPE,
      message: MESSAGE,
      meta: parseMetaInput(META),
      labels: LABELS,
      runUrl: `${context.serverUrl}/${repo.owner}/${repo.repo}/actions/runs/${context.runId}`,
      core,
    });
  } catch (e) {
    core.setFailed(e.message);
  }
}

module.exports = { JIRA_KEY_RE, factoryBotLogin, isFactoryBot, isTrustedStatus, parseMessage, parseStage, jiraConfig, postJiraComment, loadLabels, labelSpec, planLabels, parseExtraLabels, planExtraLabels, renderComment, needsPersonMessage, parseMeta, trustedBodyMeta, isStatusComment, applyStatus, main };
