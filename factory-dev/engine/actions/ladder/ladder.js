'use strict';
// Trust ladder, measured (ADR-020, CONTRACTS.md section 40). Pure functions first (data in, decisions out), GitHub I/O at the end.
//
// A "group" is one app and one kind of work. Its level comes from factory.yml: apps[].autonomy.kinds[kind], else apps[].autonomy.mode.
// The numbers come from receipts (which changes the factory made), pull requests (merged, closed, reverted, slop-guard proof line)
// and the activity log (failed spot checks). Promotion is a pull request on factory.yml that a person merges; demotion is a pull
// request too, plus a record on factory-data that every reader applies at once (applyDemotions), so the safe direction never waits.

const { kindOfReceipt } = require('../../bundles/report/business.js');
const { propose, closeStale, fileAt } = require('./propose.js');

const DAY = 86400000;
const LEVELS = ['watch', 'propose', 'open-prs', 'pass-on-its-own'];
const TOP = LEVELS.length - 1;
const BRANCH = 'factory-data';
const PREFIX = 'ladder/';
const KIND = /^[a-z][a-z0-9-]*$/;
// Safe defaults: used when factory.yml has no `ladder.promote` for a level. A client can only change them in factory.yml.
const DEFAULT_PROMOTE = {
  propose: { min_changes: 5, min_accepted_share: 0.8, clean_days: 7 },
  'open-prs': { min_changes: 10, min_accepted_share: 0.8, clean_days: 14 },
  'pass-on-its-own': { min_changes: 50, min_accepted_share: 0.9, clean_days: 30 },
};

const time = (ts) => (ts ? Date.parse(ts) : NaN);
const levelIndex = (level) => LEVELS.indexOf(level);
const round = (n, d) => Math.round(n * 10 ** d) / 10 ** d;
const iso = (ms) => new Date(ms).toISOString();

// ---------- config ----------

function thresholdsFor(config, level) {
  const set = (config && config.ladder && config.ladder.promote && config.ladder.promote[level]) || {};
  return { ...DEFAULT_PROMOTE[level], ...set };
}

const neverPromote = (config) => new Set((config && config.ladder && config.ladder.never_promote) || []);

function levelFor(app, kind) {
  const a = (app && app.autonomy) || {};
  const own = a.kinds && a.kinds[kind];
  return LEVELS.includes(own) ? own : LEVELS.includes(a.mode) ? a.mode : 'watch';
}

const keyOf = (app, kind) => `${app}/${kind}`;

// The safe direction at once: lower the config's level for every recorded demotion (never raises). Returns a new config.
function applyDemotions(config, demotions) {
  const out = JSON.parse(JSON.stringify(config || {}));
  for (const d of Object.values(demotions && demotions.demotions ? demotions.demotions : {})) {
    const app = (out.apps || []).find((a) => a.name === d.app);
    if (!app || !KIND.test(String(d.kind)) || !LEVELS.includes(d.to)) continue;
    if (levelIndex(d.to) >= levelIndex(levelFor(app, d.kind))) continue;
    app.autonomy = app.autonomy || {};
    app.autonomy.kinds = { ...(app.autonomy.kinds || {}), [d.kind]: d.to };
  }
  return out;
}

// ---------- the numbers ----------

const PROOF_TAMPER = /slop-guard:[^\n]*test-tampering: *\d+/;

function receiptPathOf(r) {
  if (r._path) return r._path;
  const run = /\/runs\/(\d+)/.exec(String(r.run_url || ''));
  return run && r.issue ? `receipts/${r.issue}/${run[1]}.json` : null;
}

// groups: {<app>/<kind>: {app, kind, changes, merged, accepted_share, reverts, tests_flagged, spot_check_failures, consecutive_clean,
//          last_harm_at, harm: [{type, at, repo, pr}], first_change_at, list: [{repo, pr, issue, receipt, result}]}}
function computeGroups({ config, receipts, prs, activity }) {
  const appOf = new Map();
  for (const a of (config && config.apps) || []) for (const r of a.repos || []) appOf.set(r.name, a.name);
  const newest = new Map();
  for (const r of receipts || []) {
    if (!r || !r.repo || !appOf.has(r.repo) || !Number.isInteger(r.pr)) continue;
    const key = `${r.repo}#${r.pr}`;
    const have = newest.get(key);
    if (!have || time(r.created_at) >= time(have.created_at)) newest.set(key, r);
  }
  const prByKey = new Map((prs || []).map((p) => [`${p.repo}#${p.number}`, p]));
  const spot = (activity || []).filter((e) => e && e.event === 'spot-check-failed' && e.detail && typeof e.detail === 'object');
  const groups = {};
  for (const [key, r] of newest) {
    const p = prByKey.get(key);
    if (!p) continue;
    const merged = Boolean(p.merged_at);
    if (!merged && p.state !== 'closed') continue; // still open: undecided
    const app = appOf.get(r.repo);
    const kind = kindOfReceipt(r);
    if (!KIND.test(kind)) continue;
    const g = (groups[keyOf(app, kind)] = groups[keyOf(app, kind)] || { app, kind, changes: 0, merged: 0, reverts: 0, tests_flagged: 0, spot_check_failures: 0, harm: [], list: [], _decided: [] });
    const decidedAt = merged ? p.merged_at : p.closed_at || p.merged_at;
    const harm = [];
    if (merged) {
      const rev = prs.find((x) => x.repo === p.repo && x.number !== p.number && x.merged_at && x.title === `Revert "${p.title}"` && time(x.merged_at) >= time(p.merged_at));
      if (rev) harm.push({ type: 'revert', at: rev.merged_at, repo: p.repo, pr: p.number });
      if (PROOF_TAMPER.test(p.body || '')) harm.push({ type: 'test-deleted', at: p.merged_at, repo: p.repo, pr: p.number });
      const sc = spot.find((e) => e.detail.repo === p.repo && Number(e.detail.pr) === p.number);
      if (sc) harm.push({ type: 'spot-check', at: sc.ts, repo: p.repo, pr: p.number });
    }
    g.changes += 1;
    if (merged) g.merged += 1;
    g.reverts += harm.filter((h) => h.type === 'revert').length;
    g.tests_flagged += harm.filter((h) => h.type === 'test-deleted').length;
    g.spot_check_failures += harm.filter((h) => h.type === 'spot-check').length;
    g.harm.push(...harm);
    g._decided.push({ at: time(decidedAt), merged, clean: merged && harm.length === 0 });
    g.list.push({ repo: p.repo, pr: p.number, issue: r.issue || null, receipt: receiptPathOf(r), result: !merged ? 'closed without merge' : harm.length ? harm.map((h) => h.type).join(', ') : 'clean', _at: time(decidedAt) });
  }
  for (const g of Object.values(groups)) {
    g.accepted_share = g.changes ? round(g.merged / g.changes, 4) : null;
    const merged = g._decided.filter((d) => d.merged).sort((a, b) => b.at - a.at);
    let n = 0;
    for (const d of merged) { if (!d.clean) break; n += 1; }
    g.consecutive_clean = n;
    g.harm.sort((a, b) => time(a.at) - time(b.at));
    g.last_harm_at = g.harm.length ? g.harm[g.harm.length - 1].at : null;
    g.first_change_at = iso(Math.min(...g._decided.map((d) => d.at)));
    g.last_decided_at = iso(Math.max(...g._decided.map((d) => d.at)));
    g.list.sort((a, b) => a._at - b._at || a.pr - b.pr);
    for (const x of g.list) delete x._at;
    delete g._decided;
  }
  return groups;
}

function daysSince(ts, now) {
  return Math.max(0, Math.floor((now - time(ts)) / DAY));
}

// Days the group has been free of revert, deleted test and failed spot check; without any, the days since its first change.
function cleanDays(g, now) {
  return daysSince(g.last_harm_at || g.first_change_at, now);
}

function evaluate(g, thresholds, now) {
  const days = cleanDays(g, now);
  const checks = [
    { name: 'clean changes in a row', have: g.consecutive_clean, need: thresholds.min_changes, ok: g.consecutive_clean >= thresholds.min_changes },
    { name: 'accepted share', have: g.accepted_share, need: thresholds.min_accepted_share, ok: g.accepted_share !== null && g.accepted_share >= thresholds.min_accepted_share },
    { name: g.last_harm_at ? 'days since last revert, deleted test or failed spot check' : 'days since the first change', have: days, need: thresholds.clean_days, ok: days >= thresholds.clean_days },
  ];
  return { met: checks.every((c) => c.ok), checks };
}

// ---------- decisions ----------

// Returns {actions: [{type: 'promote'|'demote', app, kind, from, to, group, evaluation?, harm?}], demotions: {<app>/<kind>: record}}.
// `previous` is the demotions file as stored ({demotions: {...}}) or null.
// Harm (a revert, a deleted test, a failed spot check) newer than the level's clean_days demotes ONE level, at any level from
// open-prs up. A demotion record never expires: it stays until the demotion pull request is merged (the config level is then at or
// under the record) or a promotion pull request for the kind is merged (`cleared`, found by run()). A person closing the demotion
// pull request does not lift it: the record stays, with a note (`closed`). Harm older than the newest merged ladder pull request
// of the kind (`since`) was already answered by it and is not counted again. Re-promotion is only the normal promotion pull request.
const MIN_DEMOTE = levelIndex('open-prs');
const CLOSED_NOTE = 'The demotion pull request was closed without merging. The demotion stays in force until factory.yml is changed by a person or a promotion pull request is merged.';

function plan({ config, groups, previous, now, cleared = new Set(), closed = new Set(), since = new Map() }) {
  const never = neverPromote(config);
  const old = (previous && previous.demotions) || {};
  const actions = [];
  const demotions = {};
  const noteOf = (key, rec) => (closed.has(key) ? { ...rec, note: CLOSED_NOTE } : rec);
  const seen = new Set();
  for (const g of Object.values(groups)) {
    const app = (config.apps || []).find((a) => a.name === g.app);
    if (!app) continue;
    const cur = levelFor(app, g.kind);
    const idx = levelIndex(cur);
    const key = keyOf(g.app, g.kind);
    seen.add(key);
    const rec = old[key];
    const active = Boolean(rec) && !cleared.has(key) && LEVELS.includes(rec.to) && levelIndex(rec.to) < idx; // config still above the record
    const eff = active ? levelIndex(rec.to) : idx;
    let harm = [];
    if (eff >= MIN_DEMOTE) {
      const window = thresholdsFor(config, LEVELS[eff]).clean_days;
      harm = g.harm.filter((h) => now - time(h.at) < window * DAY && (!active || time(h.at) > time(rec.at)) && time(h.at) > (since.get(key) || 0));
    }
    if (harm.length) {
      const to = LEVELS[eff - 1];
      const reason = harm.map((h) => `${h.type} on ${h.repo}#${h.pr}`).join('; ');
      const record = { app: g.app, kind: g.kind, from: active ? rec.from : cur, to, at: active ? rec.at : iso(now), reason: active ? `${rec.reason}; ${reason}` : reason, harm: [...(active && Array.isArray(rec.harm) ? rec.harm : []), ...harm], branch: PREFIX + key };
      demotions[key] = noteOf(key, record);
      actions.push({ type: 'demote', app: g.app, kind: g.kind, from: cur, to, group: g, harm: record.harm, reason: record.reason });
    } else if (active) {
      demotions[key] = noteOf(key, rec);   // still in force: the pull request stays open and the record stays
      actions.push({ type: 'demote', app: g.app, kind: g.kind, from: cur, to: rec.to, group: g, harm: Array.isArray(rec.harm) ? rec.harm : [], reason: rec.reason });
    } else if (idx < TOP && !never.has(g.kind)) {
      const next = LEVELS[idx + 1];
      const evaluation = evaluate(g, thresholdsFor(config, next), now);
      if (evaluation.met) actions.push({ type: 'promote', app: g.app, kind: g.kind, from: cur, to: next, group: g, evaluation, thresholds: thresholdsFor(config, next) });
    }
  }
  // Records of groups that no longer show up in the numbers stay while the config is still above them.
  for (const [key, rec] of Object.entries(old)) {
    if (seen.has(key) || cleared.has(key) || !rec || !LEVELS.includes(rec.to)) continue;
    const app = (config.apps || []).find((a) => a.name === rec.app);
    if (app && levelIndex(rec.to) < levelIndex(levelFor(app, rec.kind))) demotions[key] = noteOf(key, rec);
  }
  return { actions, demotions };
}

// ---------- editing factory.yml (text, so comments stay) ----------

const indentOf = (line) => /^ */.exec(line)[0].length;
const isBlank = (line) => /^\s*(#.*)?$/.test(line);

// Sets apps[<app>].autonomy.kinds.<kind> to `level`. Throws a clear message when the file's shape is not one it can edit safely.
function setLevel(source, appName, kind, level) {
  if (!KIND.test(kind) || !LEVELS.includes(level)) throw new Error('bad kind or level');
  const lines = source.split('\n');
  const head = lines.findIndex((l) => new RegExp(`^\\s*-\\s+name:\\s*["']?${appName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']?\\s*(#.*)?$`).test(l));
  if (head < 0) throw new Error(`app ${appName} not found in factory.yml`);
  const item = lines[head].indexOf('name:'); // indent of the app's own keys
  let end = lines.length;
  for (let i = head + 1; i < lines.length; i++) if (!isBlank(lines[i]) && indentOf(lines[i]) < item) { end = i; break; }
  const pad = (n) => ' '.repeat(n);
  let a = -1;
  for (let i = head + 1; i < end; i++) if (indentOf(lines[i]) === item && /^\s*autonomy:/.test(lines[i])) { a = i; break; }
  if (a < 0) {
    lines.splice(head + 1, 0, `${pad(item)}autonomy:`, `${pad(item + 2)}kinds:`, `${pad(item + 4)}${kind}: ${level}`);
    return lines.join('\n');
  }
  if (!/^\s*autonomy:\s*(#.*)?$/.test(lines[a])) throw new Error('autonomy is written inline; edit it by hand');
  let aEnd = a + 1;
  while (aEnd < end && (isBlank(lines[aEnd]) || indentOf(lines[aEnd]) > item)) aEnd += 1;
  while (aEnd > a + 1 && isBlank(lines[aEnd - 1])) aEnd -= 1;
  const child = lines.slice(a + 1, aEnd).find((l) => !isBlank(l));
  const ci = child ? indentOf(child) : item + 2;
  let k = -1;
  for (let i = a + 1; i < aEnd; i++) if (indentOf(lines[i]) === ci && /^\s*kinds:/.test(lines[i])) { k = i; break; }
  if (k < 0) {
    lines.splice(aEnd, 0, `${pad(ci)}kinds:`, `${pad(ci + 2)}${kind}: ${level}`);
    return lines.join('\n');
  }
  if (!/^\s*kinds:\s*(#.*)?$/.test(lines[k])) throw new Error('kinds is written inline; edit it by hand');
  let kEnd = k + 1;
  while (kEnd < aEnd && (isBlank(lines[kEnd]) || indentOf(lines[kEnd]) > ci)) kEnd += 1;
  while (kEnd > k + 1 && isBlank(lines[kEnd - 1])) kEnd -= 1;
  const entry = new RegExp(`^(\\s*${kind}:\\s*)\\S+(\\s*(#.*)?)$`);
  for (let i = k + 1; i < kEnd; i++) {
    if (entry.test(lines[i])) { lines[i] = lines[i].replace(entry, `$1${level}$2`); return lines.join('\n'); }
  }
  const first = lines.slice(k + 1, kEnd).find((l) => !isBlank(l));
  lines.splice(k + 1, 0, `${pad(first ? indentOf(first) : ci + 2)}${kind}: ${level}`);
  return lines.join('\n');
}

// ---------- pull request text ----------

const pct = (v) => (v === null ? 'n/a' : `${round(v * 100, 1)}%`);
const MAX_ROWS = 60;
const MARKER = (a) => `<!-- factory:ladder ${JSON.stringify({ app: a.app, kind: a.kind, from: a.from, to: a.to, type: a.type })} -->`;

function rowsOf(g) {
  const rows = g.list.slice(-MAX_ROWS).map((x) => `| ${x.repo}#${x.pr} | ${x.receipt ? `\`${x.receipt}\` on factory-data` : 'no receipt file'} | ${x.result} |`);
  const more = g.list.length - MAX_ROWS;
  return ['| Pull request | Receipt | Result |', '|---|---|---|', ...rows, ...(more > 0 ? [`| ... | ${more} older changes not listed | |`] : [])];
}

function numbers(g, now) {
  return [
    '| Measure | Value |', '|---|---|',
    `| Changes decided (merged or closed) | ${g.changes} |`,
    `| Merged | ${g.merged} (${pct(g.accepted_share)}) |`,
    `| Reverts | ${g.reverts} |`,
    `| Deleted tests flagged by slop-guard | ${g.tests_flagged} |`,
    `| Failed spot checks | ${g.spot_check_failures} |`,
    `| Clean changes in a row | ${g.consecutive_clean} |`,
    `| Days since last revert, deleted test or failed spot check | ${g.last_harm_at ? daysSince(g.last_harm_at, now) : 'none yet'} |`,
  ];
}

function prText(a, now) {
  const where = `apps[${a.app}].autonomy.kinds.${a.kind}`;
  const g = a.group;
  if (a.type === 'promote') {
    return {
      title: `Ladder: let ${a.kind} changes of ${a.app} go from ${a.from} to ${a.to}`,
      body: [
        MARKER(a), '',
        `The measured record of \`${a.kind}\` changes of app \`${a.app}\` meets the thresholds for **${a.to}**. Merging this pull request changes one line in \`factory.yml\` (\`${where}: ${a.to}\`). Nothing else changes, and the factory never merges this itself.`,
        '', '### Thresholds', '', '| Check | Have | Needed | |', '|---|---|---|---|',
        ...a.evaluation.checks.map((c) => `| ${c.name} | ${c.name === 'accepted share' ? pct(c.have) : c.have} | ${c.name === 'accepted share' ? pct(c.need) : c.need} | ${c.ok ? 'met' : 'not met'} |`),
        '', '### Numbers', '', ...numbers(g, now), '', '### Changes counted (receipts on the `factory-data` branch)', '', ...rowsOf(g),
        '', 'Review as CODEOWNERS of `factory.yml`. If you do not want this kind to pass on its own, close the pull request. The factory does not open it again until a newer change of this kind has been decided; while it is open, the factory keeps its numbers up to date.',
      ].join('\n'),
    };
  }
  return {
    title: `Ladder: demote ${a.kind} changes of ${a.app} from ${a.from} to ${a.to}`,
    body: [
      MARKER(a), '',
      `A revert, a deleted test or a failed spot check happened on \`${a.kind}\` changes of app \`${a.app}\`. The factory has **already stopped acting at ${a.from} for this kind** (a record on \`factory-data\`, \`ladder/demotions.json\`, lowers the level to ${a.to} wherever the level is read). Merging this pull request makes it permanent in \`factory.yml\` (\`${where}: ${a.to}\`) and the record is then removed. The demotion does not expire and closing this pull request does not lift it; moving back up is only ever a normal promotion pull request.`,
      '', '### What triggered it', '', ...(a.harm && a.harm.length ? a.harm.map((h) => `- ${h.type} on ${h.repo}#${h.pr} at ${h.at}`) : [`- ${a.reason || 'an earlier harm event'}`]),
      '', '### Numbers', '', ...numbers(g, now), '', '### Changes counted (receipts on the `factory-data` branch)', '', ...rowsOf(g),
    ].join('\n'),
  };
}

// ---------- reading factory-data and the pull requests ----------

const parse = (t) => { try { return JSON.parse(t); } catch (e) { return null; } };

async function blob(read, repo, sha) {
  const { data } = await read.rest.git.getBlob({ ...repo, file_sha: sha });
  return Buffer.from(data.content, 'base64').toString('utf8');
}

async function readFactoryData(read, repo, now, { months = 4 } = {}) {
  const empty = { receipts: [], activity: [], demotions: null };
  let tree;
  try {
    const ref = await read.rest.git.getRef({ ...repo, ref: `heads/${BRANCH}` });
    const commit = await read.rest.git.getCommit({ ...repo, commit_sha: ref.data.object.sha });
    tree = (await read.rest.git.getTree({ ...repo, tree_sha: commit.data.tree.sha, recursive: 'true' })).data.tree;
  } catch (e) {
    if (e.status === 404) return empty;
    throw e;
  }
  const files = new Map(tree.filter((t) => t.type === 'blob').map((t) => [t.path, t.sha]));
  const out = { ...empty };
  for (const [p, sha] of files) {
    if (/^activity\/\d{4}-\d{2}\.jsonl$/.test(p) && p >= `activity/${iso(now - months * 31 * DAY).slice(0, 7)}.jsonl`) {
      for (const line of (await blob(read, repo, sha)).split('\n')) {
        const rec = line.trim() ? parse(line) : null;
        if (rec) out.activity.push(rec);
      }
    } else if (/^receipts\/\d+\/\d+\.json$/.test(p)) {
      const rec = parse(await blob(read, repo, sha));
      if (rec) out.receipts.push({ ...rec, _path: p });
    } else if (p === 'ladder/demotions.json') {
      out.demotions = parse(await blob(read, repo, sha));
    }
  }
  return out;
}

// The demotions as stored, or null. Used by readers (intake) that only need the safe direction.
async function readDemotions(github, repo) {
  try {
    const res = await github.rest.repos.getContent({ ...repo, path: 'ladder/demotions.json', ref: BRANCH });
    return parse(Buffer.from(res.data.content, 'base64').toString('utf8'));
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

async function collectPrs(read, fullName, now, maxPages = 10) {
  const [owner, name] = fullName.split('/');
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    const { data } = await read.rest.pulls.list({ owner, repo: name, state: 'all', sort: 'updated', direction: 'desc', per_page: 100, page });
    for (const p of data) {
      out.push({ repo: fullName, number: p.number, title: p.title || '', head_ref: (p.head && p.head.ref) || '', state: p.state, merged_at: p.merged_at || null, closed_at: p.closed_at || null, body: p.body || '' });
    }
    if (data.length < 100) break;
  }
  return out;
}

// ---------- the run ----------

// For each stored demotion record and each group: `since` is the merge time of the newest ladder pull request; for records, `cleared` when a ladder pull request of that kind was merged after the record was made (the
// demotion or a later promotion), `closed` when the latest one was closed by a person without merging.
async function settle({ github, repo, previous, keys = [] }) {
  const cleared = new Set();
  const closed = new Set();
  const since = new Map();
  const recs = (previous && previous.demotions) || {};
  for (const key of new Set([...Object.keys(recs), ...keys])) {
    const rec = recs[key];
    const { data } = await github.rest.pulls.list({ ...repo, state: 'closed', head: `${repo.owner}:${PREFIX + key}`, sort: 'updated', direction: 'desc', per_page: 10 });
    const mergedAt = data.filter((p) => p.merged_at).map((p) => time(p.merged_at));
    if (mergedAt.length) since.set(key, Math.max(...mergedAt));
    if (!rec || !rec.at) continue;
    if (mergedAt.some((t) => t >= time(rec.at))) cleared.add(key);
    else if (data.some((p) => !p.merged_at && p.closed_at && time(p.closed_at) >= time(rec.at))) closed.add(key);
  }
  return { cleared, closed, since };
}

// True when a person closed (without merging) the pull request of this branch after the group's newest decided change.
async function rejected(github, repo, branch, lastDecidedAt) {
  const { data } = await github.rest.pulls.list({ ...repo, state: 'closed', head: `${repo.owner}:${branch}`, sort: 'updated', direction: 'desc', per_page: 5 });
  const closed = data.find((p) => !p.merged_at && p.closed_at);
  return Boolean(closed) && time(closed.closed_at) >= time(lastDecidedAt);
}

async function run({ github, read, repo, config, configPath, repos, core, now = Date.now() }) {
  const data = await readFactoryData(read, repo, now);
  const prs = [];
  for (const name of repos) {
    try { prs.push(...(await collectPrs(read, name, now))); } catch (e) { core.warning(`Could not read the pull requests of ${name}: ${e.message}`); }
  }
  const groups = computeGroups({ config, receipts: data.receipts, prs, activity: data.activity });
  const { cleared, closed: closedKeys, since } = await settle({ github, repo, previous: data.demotions, keys: Object.keys(groups) });
  const { actions, demotions } = plan({ config, groups, previous: data.demotions, now, cleared, closed: closedKeys, since });
  const paused = ((config.policies && config.policies.mode) || 'shadow') === 'paused';
  const track = { version: 1, generated_at: iso(now), groups: Object.values(groups).map((g) => ({ ...g, level: levelFor((config.apps || []).find((a) => a.name === g.app), g.kind), clean_days: cleanDays(g, now) })) };
  for (const a of actions) core.info(`${a.type} ${a.app}/${a.kind}: ${a.from} -> ${a.to}`);
  if (paused) { core.info('Mode is paused: nothing is written or opened.'); return { actions, track, paused }; }

  // 1. The safe direction first: the record that lowers the level at once (replaces the old one; stale entries are dropped).
  const { writeData } = require('../record-activity/record_activity.js');
  await writeData({
    github, repo, branch: BRANCH, message: 'ladder: track record and demotions',
    build: async () => [
      { path: 'ladder/track-record.json', content: `${JSON.stringify(track, null, 2)}\n` },
      { path: 'ladder/demotions.json', content: `${JSON.stringify({ version: 1, demotions }, null, 2)}\n` },
    ],
  });

  // 2. One pull request per decision on factory.yml, from the default branch.
  const base = (await github.rest.repos.get({ ...repo })).data.default_branch;
  const opened = [];
  const keep = [];
  const original = await fileAt(github, repo, configPath, base);
  for (const a of actions) {
    const branch = PREFIX + keyOf(a.app, a.kind);
    let next;
    try { next = setLevel(original, a.app, a.kind, a.to); } catch (e) { core.warning(`${a.app}/${a.kind}: ${e.message}; no pull request.`); continue; }
    const text = prText(a, now);
    const key = keyOf(a.app, a.kind);
    if (a.type === 'demote' ? closedKeys.has(key) : await rejected(github, repo, branch, a.group.last_decided_at)) { core.info(`${a.app}/${a.kind}: the pull request was closed by a person and no newer change was decided; not reopened.`); continue; }
    keep.push(branch);
    opened.push({ action: a, ...(await propose({ github, repo, base, branch, files: [{ path: configPath, content: next }], title: text.title, body: text.body, message: `ladder: ${a.type} ${a.kind} of ${a.app} to ${a.to}` })) });
  }
  // 3. Pull requests that no longer apply (thresholds fell, the demotion aged out, the level changed by hand).
  const closed = await closeStale({ github, repo, prefix: PREFIX, keep, comment: 'The measured record no longer calls for this change, so the factory closed this pull request. It opens a new one if the numbers call for it again.' });
  for (const o of opened) core.info(`${o.action.type} ${o.action.app}/${o.action.kind}: #${o.number} ${o.created ? 'opened' : 'already open'}`);
  if (closed.length) core.info(`Closed stale ladder pull requests: ${closed.map((n) => `#${n}`).join(', ')}`);
  return { actions, track, opened, closed };
}

async function main({ github, getOctokit, context, core }) {
  try {
    const env = process.env;
    const config = JSON.parse(env.CONFIG_JSON || '{}');
    const read = env.READ_TOKEN && getOctokit ? getOctokit(env.READ_TOKEN) : github;
    const { planRepos } = require('../../bundles/report/report.js');
    const { repos, skipped } = planRepos(config, { factory: `${context.repo.owner}/${context.repo.repo}`, hasClient: env.HAS_CLIENT_IDENTITY === 'true' });
    for (const s of skipped) core.info(`The ladder skips ${s.repo}: ${s.why}.`);
    const res = await run({ github, read, repo: context.repo, config, configPath: env.CONFIG_PATH || 'factory.yml', repos, core });
    const learnings = require('../learnings/learnings.js');
    await learnings.main({ github, read, context, core, config, repos, configPath: env.CONFIG_PATH || 'factory.yml' });
    return res;
  } catch (e) {
    core.setFailed(e.message);
  }
}

module.exports = {
  LEVELS, DEFAULT_PROMOTE, PREFIX, thresholdsFor, levelFor, applyDemotions, computeGroups, settle, cleanDays, evaluate, plan, setLevel, prText,
  readFactoryData, readDemotions, collectPrs, run, main,
};
