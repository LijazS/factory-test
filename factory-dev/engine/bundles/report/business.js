'use strict';
// Business numbers of the weekly report (CONTRACTS.md section 30.1, software-factory/docs/ROI.md). Pure: data in, numbers out.
// Every number comes from receipts, issues, PRs, the findings index, release records or values the client set in factory.yml
// (`report.baseline_minutes`, `report.price`, `report.currency`). A missing input gives value null and a note, never a guess.
//
// Input data (times are ISO strings):
//   prs       [{repo, number, title, head_ref, labels: [names], created_at, merged_at}]   see metrics.js
//   issues    [{number, state, created_at, closed_at, labels: [names]}]
//   receipts  [{repo, pr, bundle, model, created_at, input_tokens, output_tokens, controls: [{id, title}], versions: {model},
//               manual_baseline_minutes?, migration?: {mapped, approximated, unmapped, open_questions}, kind?}]
//   findings  the `findings` object of findings/index.json, or null
//   releases  [{app, version, created_at}] from releases/<app>/<version>.json on factory-data
//   settings  the `report` section of factory.yml, or undefined
// Windows are (from, to]: a change at exactly `from` belongs to the window before.

const DAY = 86400000;
const HOUR = 3600000;
const WINDOW_DAYS = 7;
const CODE_PREFIX = 'factory/';
const REVERT_PREFIX = 'Revert "';
// Receipts name the bundle; the kind of work is what the client prices. Any other bundle name is its own kind.
const KIND_BY_BUNDLE = { dev: 'feature', bugfix: 'bug', 'sec-fix': 'sec-fix', 'migrate-ci': 'migrate-ci' };

const time = (ts) => (ts ? Date.parse(ts) : NaN);
const inWin = (ts, w) => time(ts) > w.from && time(ts) <= w.to;
const round = (n, digits) => Math.round(n * 10 ** digits) / 10 ** digits;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const sum = (list) => list.reduce((n, x) => n + x, 0);
// Plain code-point comparison: localeCompare depends on the runner's locale, so two runs could order the same keys differently.
const sortKeys = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

function median(numbers) {
  const sorted = [...numbers].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Nearest rank: the smallest value with at least p of the values at or below it.
function percentile(numbers, p) {
  const sorted = [...numbers].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

const kindOfReceipt = (r) => (typeof r.kind === 'string' && r.kind) || KIND_BY_BUNDLE[r.bundle] || r.bundle || 'unknown';
const isCode = (p) => String(p.head_ref || '').startsWith(CODE_PREFIX);
const labelsOf = (item) => (item.labels || []).map((l) => String(l).toLowerCase());

// Merged factory changes of a window, each with the newest receipt of its PR (or null).
function mergedChanges(prs, receipts, w) {
  const newest = new Map();
  for (const r of receipts) {
    if (!r || !r.repo || r.pr === null || r.pr === undefined) continue;
    const key = `${r.repo}#${r.pr}`;
    const have = newest.get(key);
    if (!have || time(r.created_at) >= time(have.created_at)) newest.set(key, r);
  }
  return prs.filter((p) => isCode(p) && inWin(p.merged_at, w)).map((p) => {
    const receipt = newest.get(`${p.repo}#${p.number}`) || null;
    return { pr: p, receipt, kind: receipt ? kindOfReceipt(receipt) : 'unclassified' };
  });
}

const settingsOf = (s) => (s && typeof s === 'object' ? s : {});

// ---------- hours saved ----------

function hoursSavedFor(changes, baselines) {
  const byKind = {};
  for (const c of changes) {
    const e = (byKind[c.kind] = byKind[c.kind] || { changes: 0, priced: 0, minutes: 0, from_receipts: 0 });
    e.changes += 1;
    const own = c.kind === 'migrate-ci' && c.receipt ? num(c.receipt.manual_baseline_minutes) : null;
    const minutes = own !== null ? own : num(baselines[c.kind]);
    if (minutes === null) continue;
    e.priced += 1;
    e.minutes += minutes;
    if (own !== null) e.from_receipts += 1;
  }
  return byKind;
}

function hoursSaved(prs, receipts, settings, w, prevW) {
  const baselines = settingsOf(settings).baseline_minutes && typeof settings.baseline_minutes === 'object' ? settings.baseline_minutes : {};
  const basis = 'Merged factory changes x the minutes a person needs by hand (report.baseline_minutes in factory.yml; for migrate-ci the receipt\'s manual_baseline_minutes when it has one). '
    + 'Human review time is not subtracted: no measured review time is recorded.';
  const total = (byKind) => round(sum(Object.values(byKind).map((e) => e.minutes)) / 60, 2);
  const changes = mergedChanges(prs, receipts, w);
  const byKind = hoursSavedFor(changes, baselines);
  const prevKinds = hoursSavedFor(mergedChanges(prs, receipts, prevW), baselines);
  const pricedAny = sum(Object.values(byKind).map((e) => e.priced));
  const prevPriced = sum(Object.values(prevKinds).map((e) => e.priced));
  const out = {};
  for (const [kind, e] of Object.entries(sortKeys(byKind))) {
    out[kind] = {
      changes: e.changes,
      changes_priced: e.priced,
      baseline_minutes: num(baselines[kind]),
      baseline_from_receipts: e.from_receipts,
      hours: e.priced ? round(e.minutes / 60, 2) : null,
      note: e.priced ? (e.priced < e.changes ? `${plural(e.changes - e.priced, 'change')} without a baseline.` : '') : `No baseline: set report.baseline_minutes.${kind} in factory.yml.`,
    };
  }
  const left = Object.entries(out).filter(([, e]) => e.hours === null).map(([k]) => k);
  let value = null;
  let note = '';
  if (!Object.keys(baselines).length && !pricedAny) note = 'No baseline set: add report.baseline_minutes to factory.yml.';
  else if (!changes.length) {
    value = 0;
    note = 'No factory change was merged in the last 7 days.';
  } else if (!pricedAny) note = `No baseline for ${left.join(', ')}: set report.baseline_minutes.<kind> in factory.yml.`;
  else {
    value = total(byKind);
    if (left.length) note = `Left out, no baseline: ${left.join(', ')}.`;
  }
  let previous = null;
  if (prevPriced) previous = total(prevKinds);
  else if (Object.keys(baselines).length && !sum(Object.values(prevKinds).map((e) => e.changes))) previous = 0;
  return {
    value, unit: 'hours', changes: changes.length, changes_priced: pricedAny, by_kind: out,
    review_time_subtracted: false, previous, basis, note,
  };
}

// ---------- cost per change ----------

const modelOf = (r) => (r.model || (r.versions && r.versions.model) || '');

function costFor(receipts, price, w) {
  const mine = receipts.filter((r) => inWin(r.created_at, w));
  const priced = [];
  const noTokens = [];
  const noPrice = new Set();
  for (const r of mine) {
    const input = num(r.input_tokens);
    const output = num(r.output_tokens);
    if (input === null || output === null) {
      noTokens.push(r);
      continue;
    }
    const p = price[modelOf(r)];
    if (!p || num(p.input) === null || num(p.output) === null) {
      noPrice.add(modelOf(r) || 'unknown model');
      continue;
    }
    priced.push({ kind: kindOfReceipt(r), cost: (input / 1e6) * p.input + (output / 1e6) * p.output });
  }
  return { mine, priced, noTokens, noPrice };
}

function costPerChange(prs, receipts, settings, w, prevW) {
  const s = settingsOf(settings);
  const price = s.price && typeof s.price === 'object' ? s.price : {};
  const currency = typeof s.currency === 'string' && s.currency ? s.currency : null;
  const basis = 'Tokens in the receipts of the window x report.price per model (per million tokens), divided by factory changes merged in the window. '
    + 'Receipts of runs that did not end in a merged change count in the total. Cache-read tokens are not priced.';
  const empty = { value: null, unit: 'currency', currency, total: null, per_change: null, changes: 0, receipts_priced: 0, receipts_unpriced: 0, by_kind: {}, previous: null, basis, note: '' };
  const changes = mergedChanges(prs, receipts, w);
  if (!Object.keys(price).length) return { ...empty, changes: changes.length, note: 'No price set: add report.price (input and output per million tokens, per model) to factory.yml.' };
  const cur = costFor(receipts, price, w);
  const prev = costFor(receipts, price, prevW);
  const perChange = (c, n) => (n ? round(sum(c.priced.map((x) => x.cost)) / n, 4) : null);
  const prevChanges = mergedChanges(prs, receipts, prevW).length;
  const previous = prev.priced.length ? perChange(prev, prevChanges) : null;
  const unpriced = cur.mine.length - cur.priced.length;
  const base = { ...empty, changes: changes.length, receipts_priced: cur.priced.length, receipts_unpriced: cur.mine.length - cur.priced.length, previous };
  if (!cur.mine.length) return { ...base, note: 'No receipts for the last 7 days.' };
  if (!cur.priced.length) {
    const why = [];
    if (cur.noTokens.length) why.push(`${plural(cur.noTokens.length, 'receipt')} without token counts`);
    if (cur.noPrice.size) why.push(`no price for model ${[...cur.noPrice].join(', ')}`);
    return { ...base, note: `No receipt could be priced: ${why.join('; ')}.` };
  }
  const total = round(sum(cur.priced.map((x) => x.cost)), 4);
  const kinds = {};
  for (const x of cur.priced) {
    const e = (kinds[x.kind] = kinds[x.kind] || { receipts: 0, cost: 0, changes: 0 });
    e.receipts += 1;
    e.cost += x.cost;
  }
  for (const c of changes) {
    const e = (kinds[c.kind] = kinds[c.kind] || { receipts: 0, cost: 0, changes: 0 });
    e.changes += 1;
  }
  const by_kind = Object.fromEntries(Object.entries(sortKeys(kinds)).map(([k, e]) => [k, {
    receipts: e.receipts, cost: round(e.cost, 4), changes: e.changes, per_change: e.changes && e.receipts ? round(e.cost / e.changes, 4) : null,
  }]));
  const notes = [];
  if (unpriced) {
    const why = [];
    if (cur.noTokens.length) why.push(`${plural(cur.noTokens.length, 'receipt')} without token counts`);
    if (cur.noPrice.size) why.push(`no price for model ${[...cur.noPrice].join(', ')}`);
    notes.push(`${plural(base.receipts_unpriced, 'receipt')} left out (${why.join('; ')}).`);
  }
  if (!changes.length) notes.push('No factory change was merged in the last 7 days, so there is no cost per change.');
  if (!currency) notes.push('report.currency is not set: amounts have no currency.');
  return { ...base, value: perChange(cur, changes.length), total, per_change: perChange(cur, changes.length), by_kind, note: notes.join(' ') };
}

// ---------- CVE exposure window ----------

const closedAt = (f) => (f.status === 'fixed' && Number.isFinite(time(f.fixed_at)) ? time(f.fixed_at) : Infinity);

function exposureAt(findings, w) {
  const list = Object.values(findings).filter((f) => f && Number.isFinite(time(f.first_seen)));
  const days = list.filter((f) => closedAt(f) > w.from && closedAt(f) <= w.to).map((f) => (closedAt(f) - time(f.first_seen)) / DAY);
  const open = list.filter((f) => time(f.first_seen) <= w.to && closedAt(f) > w.to);
  const ages = open.map((f) => (w.to - time(f.first_seen)) / DAY);
  return {
    median_days: days.length ? round(median(days), 2) : null,
    p90_days: days.length ? round(percentile(days, 0.9), 2) : null,
    closed: days.length,
    still_open: open.length,
    oldest_open_days: ages.length ? round(Math.max(...ages), 2) : null,
  };
}

function cveExposureWindow(findings, w, prevW) {
  const basis = 'Days from a finding first seen to fixed, for findings fixed in the window (findings index, all severities). Still open and oldest open are counted at the end of the window.';
  const blank = { median_days: null, p90_days: null, closed: 0, still_open: 0, oldest_open_days: null };
  if (!findings) return { value: null, unit: 'days', ...blank, previous: null, previous_window: blank, basis, note: 'There is no findings index on factory-data yet.' };
  const cur = exposureAt(findings, w);
  const prev = exposureAt(findings, prevW);
  let note = '';
  if (!cur.closed) note = `No vulnerability was fixed in the last 7 days (${cur.still_open} still open).`;
  return { value: cur.median_days, unit: 'days', ...cur, previous: prev.median_days, previous_window: prev, basis, note };
}

// ---------- backlog burned ----------

function kindOfIssue(issue) {
  const label = (issue.labels || []).find((l) => String(l).startsWith('type:'));
  return label ? String(label).slice('type:'.length) : 'other';
}

function backlogFor(issues, w) {
  const byKind = {};
  const entry = (i) => (byKind[kindOfIssue(i)] = byKind[kindOfIssue(i)] || { opened: 0, closed: 0, net: 0 });
  for (const i of issues) {
    if (inWin(i.created_at, w)) entry(i).opened += 1;
    if (inWin(i.closed_at, w)) entry(i).closed += 1;
  }
  for (const e of Object.values(byKind)) e.net = e.closed - e.opened;
  const opened = sum(Object.values(byKind).map((e) => e.opened));
  const closed = sum(Object.values(byKind).map((e) => e.closed));
  return { opened, closed, net: closed - opened, by_kind: sortKeys(byKind) };
}

function backlogBurned(issues, w, prevW) {
  const cur = backlogFor(issues, w);
  const prev = backlogFor(issues, prevW);
  return {
    value: cur.net, unit: 'items', opened: cur.opened, closed: cur.closed, by_kind: cur.by_kind,
    open_now: issues.filter((i) => i.state === 'open').length, previous: prev.net,
    basis: 'Work items closed minus work items opened in the window, by their type: label (net above zero means the backlog shrank). Closed for any reason counts.',
    note: '',
  };
}

// ---------- migrations ----------

function migrations(prs, receipts, w, prevW) {
  const merged = mergedChanges(prs, receipts, w).filter((c) => c.kind === 'migrate-ci');
  const counted = merged.filter((c) => {
    const m = c.receipt && c.receipt.migration;
    return m && num(m.mapped) !== null && num(m.approximated) !== null && num(m.unmapped) !== null;
  });
  const jobs = counted.length ? {
    mapped: sum(counted.map((c) => c.receipt.migration.mapped)),
    approximated: sum(counted.map((c) => c.receipt.migration.approximated)),
    unmapped: sum(counted.map((c) => c.receipt.migration.unmapped)),
  } : null;
  const questions = counted.filter((c) => num(c.receipt.migration.open_questions) !== null);
  let note = '';
  if (!merged.length) note = 'No migrate-ci change was merged in the last 7 days.';
  else if (!counted.length) note = 'The receipts of the merged migrations carry no mapping counts (receipt field migration), so job totals are unknown.';
  else if (counted.length < merged.length) note = `${plural(merged.length - counted.length, 'migration')} left out of the job totals: the receipt has no mapping counts.`;
  return {
    value: merged.length, unit: 'migrations', merged: merged.length, with_counts: counted.length, jobs,
    open_questions: questions.length ? sum(questions.map((c) => c.receipt.migration.open_questions)) : null,
    previous: mergedChanges(prs, receipts, prevW).filter((c) => c.kind === 'migrate-ci').length,
    basis: 'migrate-ci changes merged in the window; job counts and open questions come from their receipts (questions still left for a person when the run ended).',
    note,
  };
}

// ---------- DORA ----------

function failureRate(prs, w) {
  const pool = prs.filter((p) => (isCode(p) || labelsOf(p).includes('hotfix')) && inWin(p.merged_at, w));
  const failed = pool.filter((p) => labelsOf(p).includes('hotfix')
    || prs.some((r) => r.repo === p.repo && r.number !== p.number && r.merged_at && time(r.merged_at) >= time(p.merged_at) && r.title === `${REVERT_PREFIX}${p.title}"`));
  return { numerator: failed.length, denominator: pool.length };
}

function leadTime(prs, w) {
  const hours = prs.filter((p) => isCode(p) && inWin(p.merged_at, w) && Number.isFinite(time(p.created_at))).map((p) => (time(p.merged_at) - time(p.created_at)) / HOUR);
  return hours;
}

function restoreTime(issues, w) {
  return issues.filter((i) => labelsOf(i).some((l) => l === 'incident' || l === 'type:incident') && inWin(i.closed_at, w) && Number.isFinite(time(i.created_at)))
    .map((i) => (time(i.closed_at) - time(i.created_at)) / HOUR);
}

function dora(prs, issues, releases, w, prevW) {
  const rel = (win) => releases.filter((r) => inWin(r.created_at, win)).length;
  const medianOrNull = (h) => (h.length ? round(median(h), 1) : null);
  const lead = leadTime(prs, w);
  const restore = restoreTime(issues, w);
  const cfr = failureRate(prs, w);
  const cfrPrev = failureRate(prs, prevW);
  return {
    deployment_frequency: {
      value: releases.length ? rel(w) : null, unit: 'releases per week', previous: releases.length ? rel(prevW) : null,
      basis: 'Releases recorded on factory-data (releases/<app>/<version>.json) in the window.',
      note: releases.length ? '' : 'No release records on factory-data: set apps[].release in factory.yml and release through the factory.',
    },
    lead_time_for_changes: {
      value: medianOrNull(lead), unit: 'hours', n: lead.length, previous: medianOrNull(leadTime(prs, prevW)),
      basis: 'Median hours from the factory PR being opened to it being merged into the default branch. The first commit and the production release are not measured.',
      note: lead.length ? '' : 'No factory PR was merged in the last 7 days.',
    },
    change_failure_rate: {
      value: cfr.denominator ? round(cfr.numerator / cfr.denominator, 4) : null, unit: 'fraction', numerator: cfr.numerator, denominator: cfr.denominator,
      previous: cfrPrev.denominator ? round(cfrPrev.numerator / cfrPrev.denominator, 4) : null,
      basis: 'Merged factory PRs and PRs labelled hotfix in the window, of which the labelled hotfix ones, and the ones later reverted by a merged PR titled Revert "<title>", count as failures.',
      note: cfr.denominator ? '' : 'No factory PR or hotfix was merged in the last 7 days.',
    },
    time_to_restore: {
      value: medianOrNull(restore), unit: 'hours', n: restore.length, previous: medianOrNull(restoreTime(issues, prevW)),
      basis: 'Median hours from an issue labelled incident being opened to it being closed, for incidents closed in the window.',
      note: restore.length ? '' : 'No incident issue was closed in the last 7 days.',
    },
  };
}

// ---------- controls coverage ----------

function controlsFor(changes) {
  const withReceipt = changes.filter((c) => c.receipt);
  const claims = (c) => (Array.isArray(c.receipt.controls) ? c.receipt.controls : []).filter((x) => x && x.id);
  const controls = {};
  for (const c of withReceipt) {
    for (const x of claims(c)) {
      const e = (controls[x.id] = controls[x.id] || { title: x.title || '', claimed: 0 });
      e.claimed += 1;
    }
  }
  const any = withReceipt.filter((c) => claims(c).length).length;
  return { total: changes.length, withReceipt: withReceipt.length, any, controls };
}

function controlsCoverage(prs, receipts, w, prevW) {
  const cur = controlsFor(mergedChanges(prs, receipts, w));
  const prev = controlsFor(mergedChanges(prs, receipts, prevW));
  const share = (n, d) => (d ? round(n / d, 4) : null);
  const controls = Object.fromEntries(Object.entries(sortKeys(cur.controls)).map(([id, e]) => [id, { title: e.title, claimed: e.claimed, share: share(e.claimed, cur.total) }]));
  let note = '';
  if (!cur.total) note = 'No factory change was merged in the last 7 days.';
  else if (cur.withReceipt < cur.total) note = `${plural(cur.total - cur.withReceipt, 'merged change')} without a receipt.`;
  return {
    value: share(cur.any, cur.total), unit: 'fraction', numerator: cur.any, denominator: cur.total, without_receipt: cur.total - cur.withReceipt, controls,
    previous: share(prev.any, prev.total),
    basis: 'Merged factory changes whose receipt (newest one of the PR) claims the control, over merged factory changes in the window. value: changes that claim at least one control.',
    note,
  };
}

// ---------- the whole block ----------

function computeBusiness({ now, prs = [], issues = [], receipts = [], findings = null, releases = [], settings }) {
  const to = Date.parse(now);
  const w = { from: to - WINDOW_DAYS * DAY, to };
  const prevW = { from: to - 2 * WINDOW_DAYS * DAY, to: w.from };
  return {
    hours_saved: hoursSaved(prs, receipts, settings, w, prevW),
    cost_per_change: costPerChange(prs, receipts, settings, w, prevW),
    cve_exposure_window: cveExposureWindow(findings, w, prevW),
    backlog_burned: backlogBurned(issues, w, prevW),
    migrations: migrations(prs, receipts, w, prevW),
    dora: dora(prs, issues, releases, w, prevW),
    controls_coverage: controlsCoverage(prs, receipts, w, prevW),
  };
}

// ---------- text ----------

const pct = (v) => `${round(v * 100, 1)}%`;
const hours = (v) => `${round(v, 1)} h`;
const vs = (prev, fmt) => (prev === null || prev === undefined ? '' : `, last week ${fmt(prev)}`);
const money = (v, currency) => `${v.toFixed(2)}${currency ? ` ${currency}` : ''}`;

// [{label, text, basis}] in the order of the report. text is plain words; "n/a" plus the reason when the number cannot be computed.
function businessLines(b) {
  const na = (m) => `n/a (${m.note.replace(/\.$/, '')})`;
  const out = [];
  const h = b.hours_saved;
  out.push({ label: 'Hours saved', basis: h.basis, text: h.value === null ? na(h) : `${hours(h.value)} across ${h.changes_priced} of ${h.changes} merged changes${vs(h.previous, hours)}${h.note ? `. ${h.note}` : ''}` });
  const c = b.cost_per_change;
  out.push({
    label: 'Cost per change', basis: c.basis,
    text: c.total === null ? na(c) : `${c.per_change === null ? 'n/a per change' : `${money(c.per_change, c.currency)} per merged change`}, ${money(c.total, c.currency)} in total over ${plural(c.receipts_priced, 'receipt')}${c.per_change === null ? '' : vs(c.previous, (v) => money(v, c.currency))}${c.note ? `. ${c.note}` : ''}`,
  });
  const v = b.cve_exposure_window;
  const days = (d) => `${round(d, 1)} days`;
  out.push({
    label: 'CVE exposure window', basis: v.basis,
    text: v.median_days === null
      ? `n/a (${v.note.replace(/\.$/, '')})`
      : `median ${days(v.median_days)}, 90th percentile ${days(v.p90_days)} to fix (${v.closed} fixed); ${v.still_open} still open${v.oldest_open_days === null ? '' : `, oldest ${days(v.oldest_open_days)}`}${vs(v.previous, (p) => `median ${days(p)}`)}`,
  });
  const bl = b.backlog_burned;
  out.push({ label: 'Backlog burned', basis: bl.basis, text: `${bl.closed} work items closed, ${bl.opened} opened (net ${bl.value >= 0 ? '+' : ''}${bl.value})${vs(bl.previous, (p) => `${p >= 0 ? '+' : ''}${p}`)}` });
  const m = b.migrations;
  const jobs = m.jobs ? `; jobs ${m.jobs.mapped} mapped, ${m.jobs.approximated} approximated, ${m.jobs.unmapped} unmapped${m.open_questions === null ? '' : `; ${plural(m.open_questions, 'open question')}`}` : '';
  out.push({ label: 'Migrations', basis: m.basis, text: `${plural(m.merged, 'CI migration')} merged${jobs}${m.note && m.merged ? `. ${m.note}` : ''}` });
  const d = b.dora;
  out.push({ label: 'Deployment frequency', basis: d.deployment_frequency.basis, text: d.deployment_frequency.value === null ? na(d.deployment_frequency) : `${d.deployment_frequency.value} release${d.deployment_frequency.value === 1 ? '' : 's'} this week${vs(d.deployment_frequency.previous, String)}` });
  out.push({ label: 'Lead time for changes', basis: d.lead_time_for_changes.basis, text: d.lead_time_for_changes.value === null ? na(d.lead_time_for_changes) : `median ${hours(d.lead_time_for_changes.value)} from PR opened to merged (${d.lead_time_for_changes.n} PRs)${vs(d.lead_time_for_changes.previous, hours)}` });
  const f = d.change_failure_rate;
  out.push({ label: 'Change failure rate', basis: f.basis, text: f.value === null ? na(f) : `${pct(f.value)} (${f.numerator}/${f.denominator})${vs(f.previous, pct)}` });
  const t = d.time_to_restore;
  out.push({ label: 'Time to restore', basis: t.basis, text: t.value === null ? na(t) : `median ${hours(t.value)} (${plural(t.n, 'incident')})${vs(t.previous, hours)}` });
  const cc = b.controls_coverage;
  const ids = Object.entries(cc.controls).map(([id, e]) => `${id} ${pct(e.share)}`).join(', ');
  out.push({ label: 'Controls coverage', basis: cc.basis, text: cc.value === null ? na(cc) : `${pct(cc.value)} of merged changes claim a control (${cc.numerator}/${cc.denominator})${ids ? `: ${ids}` : ''}${cc.note ? `. ${cc.note}` : ''}` });
  return out;
}

module.exports = {
  KIND_BY_BUNDLE, kindOfReceipt, mergedChanges, percentile, hoursSaved, costPerChange, cveExposureWindow, backlogBurned, migrations, dora,
  controlsCoverage, computeBusiness, businessLines, sortKeys,
};
