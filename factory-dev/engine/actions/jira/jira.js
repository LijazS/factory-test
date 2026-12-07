'use strict';
// Jira intake (CONTRACTS.md section 32). The client's Jira Automation sends repository_dispatch `jira-issue` with
// client_payload {key, summary, description, type, app, url}. engine-jira.yml passes it here as JSON text.
// Everything in the payload is untrusted text: it is validated, length-limited and neutralised before it goes into an issue.
// validatePayload and renderIssue are pure (unit-tested); run() is the I/O shell.

const { applyStatus, trustedBodyMeta, JIRA_KEY_RE } = require('../set-status/set_status.js');
const { dispatchIntake, renderMeta } = require('../../bundles/vuln-scan/sync.js');

const JIRA_LABEL = 'source:jira';
const MAX_PAYLOAD = 100000;
const MAX_SUMMARY = 200;
const MAX_DESCRIPTION = 8000;
const MAX_URL = 500;
const APP_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// Jira issue type name (lowercase) -> factory type. Anything else is a feature (intake can still ask questions).
const TYPES = { bug: 'bug', defect: 'bug', task: 'chore', 'sub-task': 'chore', subtask: 'chore', chore: 'chore', maintenance: 'chore' };

const stripControl = (text) => String(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');

// One line of plain text.
function oneLine(text, max) {
  return stripControl(text).replace(/\s+/g, ' ').replace(/<!--|-->/g, ' ').trim().slice(0, max);
}

// Multi-line text that cannot inject structure into the issue: no hidden comments (the meta line), no headings
// (intake reads "### " sections), no @mentions that would notify people.
function safeText(text, max) {
  const cut = stripControl(text).replace(/\r\n?/g, '\n').slice(0, max);
  return cut
    .replace(/<!--|-->/g, ' ')
    .replace(/^([ \t]*)#/gm, '$1\\#')
    .replace(/@(?=[A-Za-z0-9_])/g, '@​')
    .trim();
}

// payload text -> {key, summary, description, truncated, type, app, url} or throws Error(reason).
function validatePayload(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('The Jira payload is empty.');
  if (text.length > MAX_PAYLOAD) throw new Error(`The Jira payload is larger than ${MAX_PAYLOAD} characters.`);
  let p;
  try {
    p = JSON.parse(text);
  } catch (e) {
    throw new Error('The Jira payload is not valid JSON.');
  }
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('The Jira payload must be a JSON object.');
  const str = (v) => (typeof v === 'string' ? v : '');

  const key = str(p.key).trim();
  if (!JIRA_KEY_RE.test(key)) throw new Error('The Jira payload has no valid key (expected something like ABC-123).');
  const summary = oneLine(str(p.summary), MAX_SUMMARY);
  if (!summary) throw new Error('The Jira payload has no summary.');

  const rawDescription = str(p.description);
  const description = safeText(rawDescription, MAX_DESCRIPTION);
  const app = str(p.app).trim();
  let url = '';
  try {
    const u = new URL(str(p.url).trim());
    if (u.protocol === 'https:' && str(p.url).trim().length <= MAX_URL && !/[\s<>"`]/.test(str(p.url).trim())) url = u.href;
  } catch (e) {
    url = '';
  }
  return {
    key,
    summary,
    description,
    truncated: rawDescription.length > MAX_DESCRIPTION,
    type: TYPES[str(p.type).trim().toLowerCase()] || 'feature',
    app: APP_RE.test(app) ? app : '',
    url,
  };
}

// The issue form sections intake reads (feature.yml and bug.yml), plus the Jira link and the hidden meta used to find the issue again.
function renderIssue(v) {
  const text = v.description ? `${v.description}${v.truncated ? '\n\n(The Jira description was cut here.)' : ''}` : '_No response_';
  const link = v.url ? `[${v.key}](${v.url})` : v.key;
  const sections = [['App', v.app || '_No response_']];
  if (v.type === 'bug') {
    sections.push(['What happened, and what did you expect?', text], ['Steps to reproduce', '_No response_']);
  } else {
    sections.push(['What problem are we solving, and for whom?', text], ['How will we know it works?', '_No response_']);
  }
  const lines = [`Created from Jira ${link}.`, ''];
  for (const [label, answer] of sections) lines.push(`### ${label}`, '', answer, '');
  lines.push(renderMeta({ source: 'jira', jira_key: v.key }));
  return { title: `[${v.key}] ${v.summary}`.slice(0, 250), body: lines.join('\n') };
}

// The GitHub issue made from this Jira key (any state), or null.
async function findIssue(github, repo, key) {
  const issues = await github.paginate(github.rest.issues.listForRepo, { ...repo, labels: JIRA_LABEL, state: 'all', per_page: 100 });
  const hit = issues.find((i) => !i.pull_request && trustedBodyMeta(i).jira_key === key);
  return hit ? hit.number : null;
}

// deps: {env, fetch} reach set-status (Jira comment back).
async function run({ github, repo, payload, config, intakeWorkflow, core, deps = {} }) {
  const v = validatePayload(payload);
  if (((config.policies && config.policies.mode) || 'shadow') === 'paused') {
    core.info(`Mode is paused: Jira issue ${v.key} is not taken in.`);
    return { created: false, number: null };
  }
  const existing = await findIssue(github, repo, v.key);
  if (existing) {
    core.info(`${v.key} is already #${existing}; nothing to do.`);
    return { created: false, number: existing };
  }
  const { title, body } = renderIssue(v);
  const created = await github.rest.issues.create({ ...repo, title, body });
  const number = created.data.number;
  const labels = [JIRA_LABEL, ...(v.app ? [`app:${v.app}`] : [])].join(',');
  // Sets stage:intake, type and labels, and stores jira_key in the status comment so later stage changes reach Jira.
  await applyStatus({
    github, repo, issue: number, stage: 'intake', type: v.type, message: `Received from Jira ${v.key}.`,
    meta: { jira_key: v.key, ...(v.url ? { jira_url: v.url } : {}) }, labels, runUrl: '', core, deps,
  });
  core.info(`Created #${number} for ${v.key}.`);
  const missed = await dispatchIntake({ github, repo, workflow: intakeWorkflow, numbers: [number], core });
  if (missed) throw new Error(`Could not start ${intakeWorkflow} for #${number}`);
  return { created: true, number };
}

async function main({ github, context, core, deps = {} }) {
  try {
    const env = process.env;
    await run({
      github, repo: context.repo, payload: env.JIRA_PAYLOAD, config: JSON.parse(env.CONFIG_JSON || '{}'),
      intakeWorkflow: env.INTAKE_WORKFLOW || 'factory-intake.yml', core, deps,
    });
  } catch (e) {
    core.setFailed(e.message);
  }
}

module.exports = { JIRA_LABEL, validatePayload, renderIssue, findIssue, run, main };
