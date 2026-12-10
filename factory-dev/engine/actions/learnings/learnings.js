'use strict';
// Learnings owned by the client (TRUST-FIRST principle 5, CONTRACTS.md section 41).
// From review comments of people with write access on factory pull requests, propose rules as ONE pull request that adds lines to
// `.factory/learnings/<topic>.md`. A person approves by merging. The comment text is untrusted: no model sees it and nothing in it is
// executed. The rule is the person's own first sentence, trimmed, capped and markdown-escaped, with a link to where it came from.

const { propose } = require('../ladder/propose.js');
const { readFactoryData } = require('../ladder/ladder.js');
const { kindOfReceipt } = require('../../bundles/report/business.js');

const DIR = '.factory/learnings';
const BRANCH = 'learnings/proposed';
const MAX_RULE = 200; // characters of one rule
const MAX_NEW = 20; // rules in one proposal
const MAX_LINES = 100; // rules in one file
const SINCE_DAYS = 90;
const TOPIC = /^[a-z][a-z0-9-]{0,40}$/;
const DAY = 86400000;

// ---------- pure ----------

// Control, zero-width and bidirectional formatting characters (written as escapes so no hidden character is in this file).
const CONTROL = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\ufeff]', 'g');

// One plain sentence from a comment, or '' when there is nothing worth a rule.
function candidate(body) {
  let t = String(body || '');
  t = t.replace(/```[\s\S]*?```/g, ' ').replace(/~~~[\s\S]*?~~~/g, ' '); // code and suggestion blocks
  t = t.split('\n').filter((l) => !/^\s*>/.test(l)).join('\n'); // quoted text is somebody else's
  t = t.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]*>/g, ' ');
  t = t.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, ' ');
  t = t.replace(/[`*_~#|\\]/g, '').replace(CONTROL, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  if (/^\/factory\b/i.test(t)) return '';
  const m = /^(.+?[.!?])(\s|$)/.exec(t);
  t = (m ? m[1] : t).trim();
  if (t.length > MAX_RULE) t = `${t.slice(0, MAX_RULE - 3).trimEnd()}...`;
  return (t.match(/[A-Za-z]/g) || []).length >= 8 ? t : '';
}

// Everything that has meaning in Markdown or could ping a person or open a tag gets a backslash. No HTML entities here: the loader
// (actions/learnings/learnings.py, the trust boundary) entity-encodes `&`, `<` and `>` when the rule reaches a prompt, and doing it
// twice would show "&amp;amp;" to the agent.
function escapeMd(text) {
  return String(text).replace(/[\\`*_{}[\]<>()#+!|~&@]/g, '\\$&');
}

const SAFE_LINK = /^https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/pull\/\d+(#[A-Za-z0-9_-]+)?$/;

// items: [{repo, number, topic, kind: 'review'|'comment', id, login, type, body, url, state, association?}]. canWrite: Set of "<repo>:<login>".
// Returns [{topic, link, line}], sorted by link so a rerun gives the same proposal.
function extractRules({ items, canWrite, bots = [], serverUrl = 'https://github.com' }) {
  const out = new Map();
  for (const it of items) {
    if (!it || it.type !== 'User' || bots.includes(it.login)) continue;
    if (!canWrite.has(`${it.repo}:${it.login}`)) continue;
    if (it.kind === 'review' && !['CHANGES_REQUESTED', 'COMMENTED'].includes(it.state)) continue;
    if (!SAFE_LINK.test(it.url || '') || !String(it.url).startsWith(`${serverUrl}/`) || !TOPIC.test(it.topic || '')) continue;
    const rule = candidate(it.body);
    if (!rule || out.has(it.url)) continue;
    out.set(it.url, { topic: it.topic, link: it.url, line: `- ${escapeMd(rule)} ([source](${it.url}))` });
  }
  return [...out.values()].sort((a, b) => (a.link < b.link ? -1 : a.link > b.link ? 1 : 0));
}

const linksIn = (text) => [...String(text || '').matchAll(/\]\((https:\/\/[^)\s]+)\)/g)].map((m) => m[1]);

const header = (topic) => `# Team rules: ${topic}\n\nOne rule per line, each with a link to the review comment it came from. A rule is in force once this file is on the default branch. Edit or delete any line by pull request.\n\n`;

// Adds the rules to the file text (new file when null). Skips links already present. Respects MAX_LINES.
function addRules(existing, topic, rules) {
  let text = existing === null || existing === undefined ? header(topic) : existing;
  const have = new Set(linksIn(text));
  let count = text.split('\n').filter((l) => l.startsWith('- ')).length;
  let changed = false;
  for (const r of rules) {
    if (have.has(r.link) || count >= MAX_LINES) continue;
    if (!text.endsWith('\n')) text += '\n';
    text += `${r.line}\n`;
    have.add(r.link);
    count += 1;
    changed = true;
  }
  return { text, changed };
}

// ---------- GitHub ----------

const WRITE = new Set(['admin', 'maintain', 'write']);

async function canWriteSet(read, items, cache) {
  const set = new Set();
  for (const it of items) {
    if (!it.login || it.type !== 'User') continue;
    const key = `${it.repo}:${it.login}`;
    if (!cache.has(key)) {
      const [owner, repo] = it.repo.split('/');
      try {
        const { data } = await read.rest.repos.getCollaboratorPermissionLevel({ owner, repo, username: it.login });
        cache.set(key, WRITE.has(data.role_name) || WRITE.has(data.permission));
      } catch (e) {
        cache.set(key, false); // cannot tell: not a writer
      }
    }
    if (cache.get(key)) set.add(key);
  }
  return set;
}

async function collectItems({ read, repos, receipts, now, serverUrl }) {
  const kinds = new Map(receipts.filter((r) => r && r.repo && Number.isInteger(r.pr)).map((r) => [`${r.repo}#${r.pr}`, kindOfReceipt(r)]));
  const since = new Date(now - SINCE_DAYS * DAY).toISOString();
  const items = [];
  for (const full of repos) {
    const [owner, name] = full.split('/');
    const { data: prs } = await read.rest.pulls.list({ owner, repo: name, state: 'all', sort: 'updated', direction: 'desc', per_page: 100 });
    for (const p of prs.filter((x) => x.updated_at >= since && String((x.head && x.head.ref) || '').startsWith('factory/'))) {
      const topic = TOPIC.test(kinds.get(`${full}#${p.number}`) || '') ? kinds.get(`${full}#${p.number}`) : 'general';
      const base = { repo: full, number: p.number, topic };
      const { data: reviews } = await read.rest.pulls.listReviews({ owner, repo: name, pull_number: p.number, per_page: 100 });
      for (const r of reviews) items.push({ ...base, kind: 'review', id: r.id, login: r.user && r.user.login, type: r.user && r.user.type, body: r.body, url: r.html_url, state: r.state });
      const { data: comments } = await read.rest.pulls.listReviewComments({ owner, repo: name, pull_number: p.number, per_page: 100 });
      for (const c of comments) items.push({ ...base, kind: 'comment', id: c.id, login: c.user && c.user.login, type: c.user && c.user.type, body: c.body, url: c.html_url, state: 'COMMENTED' });
    }
  }
  return items.filter((i) => !serverUrl || String(i.url || '').startsWith(`${serverUrl}/`));
}

async function readDir(github, repo, base) {
  let res;
  try {
    res = await github.rest.repos.getContent({ ...repo, path: DIR, ref: base });
  } catch (e) {
    if (e.status === 404) return {};
    throw e;
  }
  const out = {};
  for (const f of Array.isArray(res.data) ? res.data : []) {
    if (f.type !== 'file' || !/^[a-z][a-z0-9-]*\.md$/.test(f.name)) continue;
    const file = await github.rest.repos.getContent({ ...repo, path: f.path, ref: base });
    out[f.name.replace(/\.md$/, '')] = Buffer.from(file.data.content, 'base64').toString('utf8');
  }
  return out;
}

async function rejectedLinks(github, repo) {
  const { data } = await github.rest.pulls.list({ ...repo, state: 'closed', head: `${repo.owner}:${BRANCH}`, per_page: 30 });
  return new Set(data.filter((p) => !p.merged_at).flatMap((p) => linksIn(p.body)));
}

async function run({ github, read, repo, config, repos, core, serverUrl, now = Date.now(), bots = ['github-actions[bot]'] }) {
  if (((config.policies && config.policies.mode) || 'shadow') === 'paused') { core.info('Mode is paused: no learnings proposed.'); return null; }
  const data = await readFactoryData(read, repo, now, { months: 1 });
  const items = await collectItems({ read, repos, receipts: data.receipts, now, serverUrl });
  const canWrite = await canWriteSet(read, items, new Map());
  let rules = extractRules({ items, canWrite, bots: [...bots, process.env.FACTORY_BOT_LOGIN || ''], serverUrl });
  const base = (await github.rest.repos.get({ ...repo })).data.default_branch;
  const existing = await readDir(github, repo, base);
  const known = new Set([...Object.values(existing).flatMap(linksIn), ...(await rejectedLinks(github, repo))]);
  rules = rules.filter((r) => !known.has(r.link)).slice(0, MAX_NEW);
  if (!rules.length) { core.info('No new learnings to propose.'); return null; }
  const files = [];
  const added = [];
  for (const topic of [...new Set(rules.map((r) => r.topic))].sort()) {
    const mine = rules.filter((r) => r.topic === topic);
    const { text, changed } = addRules(existing[topic] === undefined ? null : existing[topic], topic, mine);
    if (changed) { files.push({ path: `${DIR}/${topic}.md`, content: text }); added.push(...mine); }
  }
  if (!files.length) return null;
  const body = [
    'Proposed team rules, taken word for word (first sentence, trimmed, escaped) from review comments of people with write access on factory pull requests. Nothing here was written or rewritten by a model.',
    '', 'Merging adds them to `.factory/learnings/`; from the next run the agents that write code or specs see them as "Team rules (from .factory/learnings, approved by people)". Edit or delete any line before merging. Closing this pull request rejects these rules; they are not proposed again.',
    '', ...added.map((r) => `${r.line}  \n  (file: \`${r.topic}.md\`)`),
  ].join('\n');
  const res = await propose({ github, repo, base, branch: BRANCH, files, title: 'Learnings: proposed team rules from review comments', body, message: 'learnings: propose team rules from review comments' });
  core.info(`Learnings: ${added.length} rule(s) proposed in #${res.number} (${res.created ? 'opened' : 'updated'}).`);
  return res;
}

async function main({ github, read, context, core, config, repos }) {
  return run({ github, read, repo: context.repo, config, repos, core, serverUrl: process.env.GITHUB_SERVER_URL || 'https://github.com' });
}

module.exports = { DIR, BRANCH, MAX_RULE, MAX_NEW, MAX_LINES, candidate, escapeMd, extractRules, addRules, linksIn, collectItems, readDir, run, main };
