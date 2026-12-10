'use strict';
// Weekly report metrics (CONTRACTS.md section 30). Pure: data in, {value, numerator, denominator, note} out.
// report.js reads GitHub and factory-data and hands the data over; nothing here touches the network.
//
// Input data (all times ISO strings):
//   prs       [{repo, number, title, head_ref, state, created_at, merged_at, closed_at, body, factory_lines, human_lines}]
//             every PR updated in the last 30 days; the two line counts are set (or null) only for spec and code PRs
//             that were merged in the window, see splitLines()
//   issues    [{number, state, closed_at, labels: [names]}] open work items plus the ones closed recently
//   receipts  [{issue, created_at, cost_usd}]
//   findings  the `findings` object of findings/index.json (fingerprint -> record), or null when there is no index
//   activity  [{ts, event}]
// Business numbers (hours saved, cost, ...) live in business.js; computeReport puts them under `business`. Extra inputs for them:
//   releases  [{app, version, created_at}], settings the `report` section of factory.yml, issues also need created_at,
//   prs also labels, receipts also repo, pr, bundle, model, tokens, controls.
// A rate is a fraction (0.25 = 25%). value is null when the metric cannot be computed, and note says why.

const business = require('./business.js');

const DAY = 86400000;
const WINDOW_DAYS = 7;
const REVERT_DAYS = 30;
const MINOR_EDIT_LINES = 20; // a spec PR merged with at most this many human-changed lines counts as "minor edits"
const SPEC_PREFIX = 'spec/';
const CODE_PREFIX = 'factory/';
const SLOP_LINE = /slop-guard: (\d+) blocking finding\(s\), (\d+) warning\(s\) in \d+ changed file\(s\), (\d+) changed line\(s\)/;

const isSpec = (pr) => String(pr.head_ref || '').startsWith(SPEC_PREFIX);
const isCode = (pr) => String(pr.head_ref || '').startsWith(CODE_PREFIX);
const time = (ts) => (ts ? Date.parse(ts) : NaN);
const inRange = (ts, from, to) => time(ts) >= from && time(ts) <= to;
const round = (n, digits) => Math.round(n * 10 ** digits) / 10 ** digits;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function metric({ numerator, denominator, digits = 4, note = '', window_days = WINDOW_DAYS, value }) {
  const v = value !== undefined ? value : denominator > 0 ? round(numerator / denominator, digits) : null;
  return { value: v, numerator, denominator, note, window_days };
}

// ISO week of a date: {year, week}. The ISO year can differ from the calendar year around New Year.
function isoWeek(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day); // the Thursday of this week decides the year
  const year = d.getUTCFullYear();
  const week = Math.ceil(((d - Date.UTC(year, 0, 1)) / DAY + 1) / 7);
  return { year, week };
}

// "2026-W50"
function weekName(date) {
  const { year, week } = isoWeek(date);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

const reportPath = (week) => `reports/${week}.json`;

// commits: the PR's commits in order, [{bot: boolean, lines: n, merge: boolean}]. Merge commits ("update branch") are ignored.
// factory = lines in the factory's commits; human = lines in human commits after the factory's last commit.
function splitLines(commits) {
  const list = commits.filter((c) => !c.merge);
  let lastBot = -1;
  list.forEach((c, i) => {
    if (c.bot) lastBot = i;
  });
  const sum = (items) => items.reduce((total, c) => total + (c.lines || 0), 0);
  return { factory_lines: sum(list.filter((c) => c.bot)), human_lines: sum(list.slice(lastBot + 1).filter((c) => !c.bot)) };
}

// Factory PRs decided (merged or closed without merge) in the window.
const decidedIn = (prs, from, to) => prs.filter((p) => inRange(p.merged_at || p.closed_at, from, to));

function specAcceptance(prs, from, to) {
  const decided = decidedIn(prs.filter(isSpec), from, to);
  const unread = decided.filter((p) => p.merged_at && !Number.isFinite(p.human_lines));
  const counted = decided.filter((p) => !unread.includes(p));
  const accepted = counted.filter((p) => p.merged_at && p.human_lines <= MINOR_EDIT_LINES);
  let note = '';
  if (!decided.length) note = 'No spec PR was merged or closed in the last 7 days.';
  else if (unread.length) note = `${plural(unread.length, 'merged spec PR')} left out: the commits could not be read.`;
  return metric({ numerator: accepted.length, denominator: counted.length, note });
}

function prMergeRate(prs, from, to) {
  const decided = decidedIn(prs.filter(isCode), from, to);
  const merged = decided.filter((p) => p.merged_at);
  return metric({ numerator: merged.length, denominator: decided.length, note: decided.length ? '' : 'No factory PR was merged or closed in the last 7 days.' });
}

function reworkRate(prs, from, to) {
  const merged = prs.filter(isCode).filter((p) => inRange(p.merged_at, from, to));
  const usable = merged.filter((p) => Number.isFinite(p.factory_lines) && Number.isFinite(p.human_lines));
  const factory = usable.reduce((n, p) => n + p.factory_lines, 0);
  const human = usable.reduce((n, p) => n + p.human_lines, 0);
  let note = '';
  if (!merged.length) note = 'No factory PR was merged in the last 7 days.';
  else if (!usable.length) note = 'The commits of the merged factory PRs could not be read.';
  else if (!factory) note = 'The factory commits changed no lines.';
  else if (usable.length < merged.length) note = `${plural(merged.length - usable.length, 'merged PR')} left out: the commits could not be read.`;
  return metric({ numerator: human, denominator: factory, note });
}

// Merged factory PRs of the last 30 days that were reverted: a merged PR titled Revert "<title>" in the same repo, merged later.
function revertRate(prs, now) {
  const from = now - REVERT_DAYS * DAY;
  const merged = prs.filter(isCode).filter((p) => inRange(p.merged_at, from, now));
  const reverted = merged.filter((p) =>
    prs.some((r) => r.repo === p.repo && r.number !== p.number && r.merged_at && time(r.merged_at) >= time(p.merged_at) && r.title === `Revert "${p.title}"`));
  return metric({ numerator: reverted.length, denominator: merged.length, window_days: REVERT_DAYS, note: merged.length ? '' : 'No factory PR was merged in the last 30 days.' });
}

function median(numbers) {
  const sorted = [...numbers].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Days from first_seen to fixed_at for high and critical findings fixed in the window.
// numerator: findings fixed in the window; denominator: those plus the high/critical findings still open.
function medianFixDays(findings, from, to) {
  if (!findings) return metric({ numerator: 0, denominator: 0, value: null, note: 'There is no findings index on factory-data yet.' });
  const urgent = Object.values(findings).filter((f) => f && (f.severity === 'high' || f.severity === 'critical'));
  const open = urgent.filter((f) => f.status === 'open').length;
  const fixed = urgent.filter((f) => f.status === 'fixed' && inRange(f.fixed_at, from, to) && Number.isFinite(time(f.first_seen)));
  const days = fixed.map((f) => (time(f.fixed_at) - time(f.first_seen)) / DAY);
  if (!fixed.length) {
    return metric({ numerator: 0, denominator: open, value: null, note: `No high or critical vulnerability was fixed in the last 7 days (${open} still open).` });
  }
  return metric({ numerator: fixed.length, denominator: fixed.length + open, value: round(median(days), 2), note: open ? `${open} still open.` : '' });
}

// From the slop-guard proof line on the PR body: hits are blocking findings plus warnings.
function slopPer1000(prs, from, to) {
  const mine = prs.filter(isCode).filter((p) => inRange(p.created_at, from, to));
  let hits = 0;
  let lines = 0;
  let found = 0;
  for (const p of mine) {
    const m = SLOP_LINE.exec(String(p.body || ''));
    if (!m) continue;
    found++;
    hits += Number(m[1]) + Number(m[2]);
    lines += Number(m[3]);
  }
  let note = '';
  if (!mine.length) note = 'No factory PR was opened in the last 7 days.';
  else if (!found) note = 'No slop-guard proof line on the factory PRs of the last 7 days.';
  else if (!lines) note = 'The slop-guard lines report no changed lines.';
  else if (found < mine.length) note = `${plural(mine.length - found, 'PR')} without a slop-guard line.`;
  return metric({ numerator: hits, denominator: lines, value: lines ? round((hits * 1000) / lines, 2) : null, note });
}

// All receipt cost of the window over the work items merged in it (distinct issues of the merged factory PRs).
function costPerMergedItem(prs, receipts, from, to) {
  const items = new Set();
  for (const p of prs.filter(isCode).filter((q) => inRange(q.merged_at, from, to))) {
    const m = /^factory\/(\d+)-/.exec(p.head_ref);
    if (m) items.add(Number(m[1]));
  }
  const mine = receipts.filter((r) => inRange(r.created_at, from, to));
  const priced = mine.filter((r) => Number.isFinite(r.cost_usd));
  const cost = round(priced.reduce((n, r) => n + r.cost_usd, 0), 4);
  let note = '';
  if (!items.size) note = 'No work item was merged in the last 7 days.';
  else if (!mine.length) note = 'No receipts for the last 7 days.';
  else if (priced.length < mine.length) note = `${plural(mine.length - priced.length, 'receipt')} without a cost.`;
  return metric({ numerator: cost, denominator: items.size, note });
}

// needs-human and blocked sit on top of a stage: an item in them still has its real stage, so they are not stages.
const OVERLAYS = { 'needs-human': 'needs_human', blocked: 'blocked' };

// Open work items and the ones closed in the window.
function inWindow(issues, from, to) {
  return issues.filter((issue) => issue.state === 'open' || inRange(issue.closed_at, from, to));
}

// stage label -> count; overlays are left out (see overlayCounts).
function stageCounts(issues, from, to) {
  const counts = {};
  for (const issue of inWindow(issues, from, to)) {
    for (const name of issue.labels || []) {
      const stage = name.startsWith('stage:') ? name.slice('stage:'.length) : '';
      if (stage && !(stage in OVERLAYS)) counts[stage] = (counts[stage] || 0) + 1;
    }
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

// {needs_human, blocked}: how many items carry each overlay.
function overlayCounts(issues, from, to) {
  const counts = { needs_human: 0, blocked: 0 };
  for (const issue of inWindow(issues, from, to)) {
    for (const [label, key] of Object.entries(OVERLAYS)) {
      if ((issue.labels || []).includes(`stage:${label}`)) counts[key] += 1;
    }
  }
  return counts;
}

function activityCounts(activity, from, to) {
  const counts = {};
  for (const a of activity) {
    if (a && a.event && inRange(a.ts, from, to)) counts[a.event] = (counts[a.event] || 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function computeReport({ now, prs = [], issues = [], receipts = [], findings = null, activity = [], releases = [], settings }) {
  const to = Date.parse(now);
  const from = to - WINDOW_DAYS * DAY;
  return {
    version: 1,
    week: weekName(new Date(to)),
    generated_at: new Date(to).toISOString(),
    window: { from: new Date(from).toISOString(), to: new Date(to).toISOString() },
    metrics: {
      spec_acceptance: specAcceptance(prs, from, to),
      pr_merge_rate: prMergeRate(prs, from, to),
      rework_rate: reworkRate(prs, from, to),
      revert_rate: revertRate(prs, to),
      median_fix_days: medianFixDays(findings, from, to),
      slop_per_1000_lines: slopPer1000(prs, from, to),
      cost_per_merged_item: costPerMergedItem(prs, receipts, from, to),
    },
    business: business.computeBusiness({ now: new Date(to).toISOString(), prs, issues, receipts, findings, releases, settings }),
    stages: stageCounts(issues, from, to),
    overlays: overlayCounts(issues, from, to),
    activity: activityCounts(activity, from, to),
  };
}

// Adds `previous` (last week's value, or null) to every metric so the report can show the direction.
function withPrevious(report, previous) {
  const before = (previous && previous.metrics) || {};
  const metrics = {};
  for (const [key, m] of Object.entries(report.metrics)) {
    metrics[key] = { ...m, previous: before[key] && before[key].value !== undefined ? before[key].value : null };
  }
  return { ...report, metrics };
}

// ---------- text ----------

const LABELS = {
  spec_acceptance: ['Spec acceptance (merged with minor edits)', 'percent', '>= 70%'],
  pr_merge_rate: ['Factory PR merge rate', 'percent', '>= 50%'],
  rework_rate: ['Rework rate (human lines / factory lines)', 'percent', '<= 30%, falling'],
  revert_rate: ['Revert rate within 30 days', 'percent', '<= 5%'],
  median_fix_days: ['Median days to fix high/critical vulnerabilities', 'days', '< 3 days'],
  slop_per_1000_lines: ['Slop-guard hits per 1,000 lines', 'number', 'falling'],
  cost_per_merged_item: ['Cost per merged item', 'usd', 'below an engineer-hour'],
};

function formatValue(kind, value) {
  if (value === null || value === undefined) return 'n/a';
  if (kind === 'percent') return `${round(value * 100, 1)}%`;
  if (kind === 'days') return `${round(value, 1)} days`;
  if (kind === 'usd') return `$${value.toFixed(2)}`;
  return String(value);
}

function metricLine(key, m) {
  const [label, kind] = LABELS[key];
  const basis = m.denominator ? ` (${m.numerator}/${m.denominator})` : '';
  const prev = m.previous !== null && m.previous !== undefined && m.value !== null ? `, last week ${formatValue(kind, m.previous)}` : '';
  return { label, text: `${formatValue(kind, m.value)}${basis}${prev}`, note: m.note };
}

const stageText = (stages) => Object.entries(stages).map(([k, n]) => `${k} ${n}`).join(', ') || 'none';
const overlayText = (o) => `${(o && o.needs_human) || 0} need a person, ${(o && o.blocked) || 0} blocked`;

// Markdown for the issue comment.
function renderMarkdown(report) {
  const rows = Object.entries(report.metrics).map(([key, m]) => {
    const line = metricLine(key, m);
    return `| ${line.label} | ${line.text} | ${LABELS[key][2]} | ${String(line.note).replace(/\|/g, '/')} |`;
  });
  const view = report.business
    ? ['### Business view', '', ...business.businessLines(report.business).map((l) => `- **${l.label}:** ${l.text.replace(/\.$/, '')}. _Basis: ${l.basis}_`), '', '### Success metrics', '']
    : [];
  return [
    `## Factory weekly report ${report.week}`,
    '',
    `Window: ${report.window.from.slice(0, 10)} to ${report.window.to.slice(0, 10)} (UTC)`,
    '',
    ...view,
    '| Metric | This week | Target | Note |',
    '|---|---|---|---|',
    ...rows,
    '',
    `Work items by stage: ${stageText(report.stages)}.`,
    `Of these: ${overlayText(report.overlays)}.`,
  ].join('\n');
}

// Plain text for Slack.
function renderText(report) {
  const lines = Object.entries(report.metrics).map(([key, m]) => {
    const line = metricLine(key, m);
    return `${line.label}: ${line.text}${line.note ? ` - ${line.note}` : ''}`;
  });
  const view = report.business ? ['Business view', ...business.businessLines(report.business).map((l) => `${l.label}: ${l.text} (${l.basis})`), ''] : [];
  return [`Factory weekly report ${report.week}`, ...view, ...lines, `Work items by stage: ${stageText(report.stages)}.`, `Of these: ${overlayText(report.overlays)}.`].join('\n');
}

module.exports = {
  WINDOW_DAYS, REVERT_DAYS, MINOR_EDIT_LINES, isSpec, isCode, isoWeek, weekName, reportPath, splitLines, specAcceptance, prMergeRate, reworkRate,
  revertRate, medianFixDays, slopPer1000, costPerMergedItem, stageCounts, overlayCounts, activityCounts, computeReport, withPrevious, renderMarkdown, renderText,
};
