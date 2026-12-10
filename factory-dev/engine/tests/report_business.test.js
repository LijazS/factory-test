'use strict';
// Business numbers of the weekly report (CONTRACTS.md section 30.1). Every expected value below is worked out by hand in the comments.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const b = require(path.join(__dirname, '..', 'bundles', 'report', 'business.js'));
const m = require(path.join(__dirname, '..', 'bundles', 'report', 'metrics.js'));

const NOW = '2026-12-07T12:00:00Z'; // window (11-30 12:00, 12-07 12:00], previous window (11-23 12:00, 11-30 12:00]
const D = (day, hour = 12) => `2026-${day}T${String(hour).padStart(2, '0')}:00:00Z`;

const factoryPr = (number, created, merged, o = {}) => ({ repo: 'acme/web', number, title: `Thing ${number}`, head_ref: `factory/${number}-x`, labels: [], created_at: created, merged_at: merged, ...o });
const PRS = [
  factoryPr(1, D('12-01'), D('12-02')), // 24 h to merge; feature
  factoryPr(2, D('12-02'), D('12-03', 0)), // 12 h; bug; reverted below
  factoryPr(3, D('12-04', 6), D('12-04')), // 6 h; bug
  factoryPr(4, D('12-05', 0), D('12-05')), // 12 h; migrate-ci
  factoryPr(5, D('12-05', 6), D('12-05')), // 6 h; no receipt
  factoryPr(6, D('11-25'), D('11-26')), // previous window: 24 h; bug
  { repo: 'acme/web', number: 20, title: 'Revert "Thing 2"', head_ref: 'revert-2', labels: [], created_at: D('12-06', 8), merged_at: D('12-06') },
  { repo: 'acme/web', number: 21, title: 'Fix prod', head_ref: 'hotfix/x', labels: ['Hotfix'], created_at: D('12-06', 8), merged_at: D('12-06') },
];

const rc = (pr, bundle, created, o = {}) => ({ repo: 'acme/web', pr, bundle, model: 'm1', created_at: created, input_tokens: null, output_tokens: null, controls: [], ...o });
const SOC2 = { id: 'SOC2-CC8.1', title: 'Change management' };
const ISO = { id: 'ISO27001-A.8.32', title: 'Change management' };
const RECEIPTS = [
  rc(1, 'dev', D('12-01'), { input_tokens: 1e6, output_tokens: 1e5, controls: [SOC2, ISO] }),
  rc(2, 'dev', D('12-01', 6)), // older receipt of PR 2, no tokens: the newer one decides the kind
  rc(2, 'bugfix', D('12-02'), { input_tokens: 2e6, output_tokens: 2e5, controls: [SOC2] }),
  rc(3, 'bugfix', D('12-04')), // no token counts
  rc(4, 'migrate-ci', D('12-05'), { input_tokens: 5e5, output_tokens: 5e4, controls: [SOC2], manual_baseline_minutes: 600, migration: { mapped: 10, approximated: 2, unmapped: 1, open_questions: 3 } }),
  rc(6, 'bugfix', D('11-25'), { input_tokens: 1e6, output_tokens: 1e5 }),
];

const SETTINGS = {
  baseline_minutes: { feature: 480, bug: 120, 'sec-fix': 90, 'migrate-ci': 960 },
  price: { m1: { input: 3, output: 15 } },
  currency: 'USD',
};

const f = (first, fixed, o = {}) => ({ status: fixed ? 'fixed' : 'open', first_seen: first, fixed_at: fixed, severity: 'medium', ...o });
const FINDINGS = {
  a: f(D('11-26'), D('12-01')), // 5 days
  b: f(D('11-30'), D('12-02')), // 2 days
  c: f(D('11-20'), D('12-04')), // 14 days
  d: f(D('11-28'), D('12-05')), // 7 days
  e: f(D('11-27'), undefined), // open
  f: f(D('12-05'), undefined), // open
  g: f(D('11-10'), D('11-25')), // closed in the previous window: 15 days
  h: f(D('11-20'), D('11-28')), // 8 days
};

const issue = (number, state, created, closed, labels) => ({ number, state, created_at: created, closed_at: closed || null, labels });
const ISSUES = [
  issue(1, 'open', D('12-02'), null, ['type:bug']),
  issue(2, 'closed', D('11-20'), D('12-03'), ['type:bug']),
  issue(3, 'closed', D('12-01'), D('12-04'), ['type:vuln']),
  issue(4, 'open', D('12-05'), null, []),
  issue(5, 'closed', D('11-25'), D('11-28'), ['type:feature']), // previous window
  issue(6, 'closed', D('11-26'), D('12-01'), ['type:bug']), // opened in the previous window, closed in this one
  issue(7, 'closed', D('12-03', 0), D('12-03', 6), ['incident']), // 6 h
  issue(8, 'closed', D('12-04', 0), D('12-05', 0), ['incident']), // 24 h
];
const RELEASES = [{ app: 'shop', version: 'v1', created_at: D('11-27') }, { app: 'shop', version: 'v2', created_at: D('12-03') }, { app: 'shop', version: 'v3', created_at: D('12-06') }];

const run = (o = {}) => m.computeReport({ now: NOW, prs: PRS, issues: ISSUES, receipts: RECEIPTS, findings: FINDINGS, releases: RELEASES, settings: SETTINGS, ...o }).business;

// ---- hours saved ----

test('hours_saved: merged changes x baseline per kind; migrate-ci prefers the receipt; unclassified changes are left out', () => {
  // feature PR 1: 480 min. bug PRs 2 and 3: 2 x 120 = 240. migrate-ci PR 4: the receipt's 600 (not 960). PR 5 has no receipt.
  // Total 480 + 240 + 600 = 1320 min = 22 h. Previous window: bug PR 6 = 120 min = 2 h.
  const h = run().hours_saved;
  assert.strictEqual(h.value, 22);
  assert.strictEqual(h.previous, 2);
  assert.deepStrictEqual([h.changes, h.changes_priced, h.review_time_subtracted, h.unit], [5, 4, false, 'hours']);
  assert.deepStrictEqual(Object.keys(h.by_kind), ['bug', 'feature', 'migrate-ci', 'unclassified']);
  assert.deepStrictEqual([h.by_kind.feature.hours, h.by_kind.bug.hours, h.by_kind['migrate-ci'].hours], [8, 4, 10]);
  assert.strictEqual(h.by_kind['migrate-ci'].baseline_from_receipts, 1);
  assert.strictEqual(h.by_kind.unclassified.hours, null);
  assert.match(h.note, /Left out, no baseline: unclassified/);
  assert.match(h.basis, /review time is not subtracted/i);
});

test('hours_saved: migrate-ci falls back to the configured baseline when the receipt has none', () => {
  const receipts = RECEIPTS.map((r) => (r.pr === 4 ? { ...r, manual_baseline_minutes: undefined } : r));
  const h = run({ receipts }).hours_saved;
  assert.strictEqual(h.by_kind['migrate-ci'].hours, 16); // 960 min
  assert.strictEqual(h.value, 28); // 480 + 240 + 960 = 1680 min
});

test('hours_saved: null with a reason when no baseline is set; kinds without one are named', () => {
  const none = run({ settings: undefined, prs: PRS.filter((p) => p.number !== 4) }).hours_saved; // without the migration, whose receipt carries its own baseline
  assert.strictEqual(none.value, null);
  assert.match(none.note, /No baseline set/);
  const some = run({ settings: { baseline_minutes: { feature: 60 } } }).hours_saved;
  assert.strictEqual(some.value, 11); // 60 min for the feature, plus the migration receipt's own 600 min
  assert.match(some.note, /bug, unclassified/);
  const onlyReceipt = run({ settings: { baseline_minutes: {} }, prs: PRS.filter((p) => p.number === 4) }).hours_saved;
  assert.strictEqual(onlyReceipt.value, 10); // the receipt's own 600 min, no config needed
  const quiet = run({ prs: [] }).hours_saved;
  assert.strictEqual(quiet.value, 0);
  assert.match(quiet.note, /No factory change was merged/);
});

// ---- cost per change ----

test('cost_per_change: tokens x price per model; total, per merged change, per kind, previous window', () => {
  // price 3 in / 15 out per million. PR 1: 1*3 + 0.1*15 = 4.5. PR 2 (bugfix receipt): 2*3 + 0.2*15 = 9. PR 4: 0.5*3 + 0.05*15 = 2.25.
  // Receipts without token counts (PR 2 older, PR 3) are left out. Total 15.75 over 5 merged changes = 3.15. Previous: 1*3 + 0.1*15 = 4.5 over 1 change.
  const c = run().cost_per_change;
  assert.deepStrictEqual([c.total, c.per_change, c.value, c.currency, c.changes], [15.75, 3.15, 3.15, 'USD', 5]);
  assert.strictEqual(c.previous, 4.5);
  assert.deepStrictEqual([c.receipts_priced, c.receipts_unpriced], [3, 2]);
  assert.deepStrictEqual(c.by_kind.bug, { receipts: 1, cost: 9, changes: 2, per_change: 4.5 });
  assert.deepStrictEqual(c.by_kind.feature, { receipts: 1, cost: 4.5, changes: 1, per_change: 4.5 });
  assert.deepStrictEqual(c.by_kind['migrate-ci'], { receipts: 1, cost: 2.25, changes: 1, per_change: 2.25 });
  assert.deepStrictEqual(c.by_kind.unclassified, { receipts: 0, cost: 0, changes: 1, per_change: null });
  assert.match(c.note, /2 receipts left out \(2 receipts without token counts\)/);
});

test('cost_per_change: null with a reason without a price, without token counts, or for a model with no price', () => {
  const noPrice = run({ settings: { baseline_minutes: {} } }).cost_per_change;
  assert.deepStrictEqual([noPrice.value, noPrice.total], [null, null]);
  assert.match(noPrice.note, /No price set/);
  const noTokens = run({ receipts: RECEIPTS.map((r) => ({ ...r, input_tokens: null, output_tokens: null })) }).cost_per_change;
  assert.strictEqual(noTokens.value, null);
  assert.match(noTokens.note, /5 receipts without token counts/);
  const otherModel = run({ settings: { price: { other: { input: 1, output: 1 } }, currency: 'USD' } }).cost_per_change;
  assert.strictEqual(otherModel.value, null);
  assert.match(otherModel.note, /no price for model m1/);
  const noReceipts = run({ receipts: [] }).cost_per_change;
  assert.match(noReceipts.note, /No receipts/);
});

test('cost_per_change: a missing currency is said, the model can come from versions.model', () => {
  const receipts = [{ ...RECEIPTS[0], model: '', versions: { model: 'm1' } }];
  const c = run({ receipts, settings: { price: SETTINGS.price } }).cost_per_change;
  assert.strictEqual(c.total, 4.5);
  assert.strictEqual(c.currency, null);
  assert.match(c.note, /report.currency is not set/);
});

// ---- CVE exposure window ----

test('cve_exposure_window: median and p90 days of findings fixed in the window, open count, oldest open, previous window', () => {
  // Fixed in the window: a 5, b 2, c 14, d 7 days -> sorted 2, 5, 7, 14: median (5+7)/2 = 6, p90 = ceil(0.9*4) = 4th value = 14.
  // Open at the end: e (first seen 11-27, 10 days before 12-07), f (2 days): 2 open, oldest 10.
  // Previous window (11-23 to 11-30): g 15 days, h 8 days -> median 11.5, p90 = 2nd value = 15.
  // Open at 11-30 12:00: a, b, c, d, e (f was not seen yet) = 5; oldest is c, seen 11-20: 10 days.
  const v = run().cve_exposure_window;
  assert.deepStrictEqual([v.value, v.median_days, v.p90_days, v.closed, v.still_open, v.oldest_open_days], [6, 6, 14, 4, 2, 10]);
  assert.strictEqual(v.previous, 11.5);
  assert.deepStrictEqual(v.previous_window, { median_days: 11.5, p90_days: 15, closed: 2, still_open: 5, oldest_open_days: 10 });
});

test('cve_exposure_window: null with a reason without an index; open counts survive a window with no fix', () => {
  const none = run({ findings: null }).cve_exposure_window;
  assert.strictEqual(none.value, null);
  assert.match(none.note, /no findings index/);
  const quiet = run({ findings: { e: FINDINGS.e } }).cve_exposure_window;
  assert.deepStrictEqual([quiet.value, quiet.closed, quiet.still_open, quiet.oldest_open_days], [null, 0, 1, 10]);
  assert.match(quiet.note, /No vulnerability was fixed in the last 7 days \(1 still open\)/);
});

// ---- backlog burned ----

test('backlog_burned: closed against opened by type: label, previous window', () => {
  // Opened in the window: issues 1 (bug), 3 (vuln), 4 (other), 7, 8 (other) = 5. Closed: 2 (bug), 3 (vuln), 6 (bug), 7, 8 (other) = 5. Net 0.
  // bug 1 opened / 2 closed (+1); vuln 1/1 (0); other 3 opened / 2 closed (-1). Previous: opened 5 and 6, closed 5 -> 1 closed - 2 opened = -1.
  const x = run().backlog_burned;
  assert.deepStrictEqual([x.value, x.opened, x.closed, x.previous, x.open_now], [0, 5, 5, -1, 2]);
  assert.deepStrictEqual(x.by_kind, { bug: { opened: 1, closed: 2, net: 1 }, other: { opened: 3, closed: 2, net: -1 }, vuln: { opened: 1, closed: 1, net: 0 } });
  assert.deepStrictEqual(run({ issues: [] }).backlog_burned.by_kind, {});
});

// ---- migrations ----

test('migrations: merged migrate-ci changes, job totals and open questions from receipts', () => {
  const x = run().migrations;
  assert.deepStrictEqual([x.value, x.merged, x.with_counts, x.jobs, x.open_questions, x.previous], [1, 1, 1, { mapped: 10, approximated: 2, unmapped: 1 }, 3, 0]);
  assert.strictEqual(x.note, '');
});

test('migrations: receipts without counts give null totals and say so; no migration gives 0', () => {
  const receipts = RECEIPTS.map((r) => ({ ...r, migration: undefined }));
  const x = run({ receipts }).migrations;
  assert.deepStrictEqual([x.value, x.jobs, x.open_questions], [1, null, null]);
  assert.match(x.note, /no mapping counts/);
  const none = run({ prs: PRS.filter((p) => p.number !== 4) }).migrations;
  assert.deepStrictEqual([none.value, none.jobs], [0, null]);
  assert.match(none.note, /No migrate-ci change was merged/);
});

// ---- DORA ----

test('dora: deployment frequency, lead time, change failure rate and time to restore, each with a basis', () => {
  const d = run().dora;
  assert.deepStrictEqual([d.deployment_frequency.value, d.deployment_frequency.previous], [2, 1]); // releases 12-03 and 12-06; 11-27
  // Lead times 24, 12, 6, 12, 6 hours -> median 12. Previous window: PR 6, 24 h.
  assert.deepStrictEqual([d.lead_time_for_changes.value, d.lead_time_for_changes.n, d.lead_time_for_changes.previous], [12, 5, 24]);
  // Pool: 5 factory PRs plus the hotfix PR = 6. Failures: PR 2 (reverted by PR 20) and the hotfix PR = 2 -> 0.3333. Previous: 0 of 1.
  assert.deepStrictEqual([d.change_failure_rate.value, d.change_failure_rate.numerator, d.change_failure_rate.denominator, d.change_failure_rate.previous], [0.3333, 2, 6, 0]);
  // Incidents closed in the window: 6 h and 24 h -> median 15.
  assert.deepStrictEqual([d.time_to_restore.value, d.time_to_restore.n, d.time_to_restore.previous], [15, 2, null]);
  for (const key of Object.keys(d)) assert.ok(d[key].basis.length > 20, key);
});

test('dora: null with a reason when the data is missing', () => {
  const d = run({ prs: [], issues: [], releases: [] }).dora;
  for (const key of Object.keys(d)) {
    assert.strictEqual(d[key].value, null, key);
    assert.ok(d[key].note.length > 0, key);
  }
  assert.match(d.deployment_frequency.note, /apps\[\]\.release/);
  const old = run({ releases: [{ app: 'shop', version: 'v0', created_at: D('10-01') }] }).dora;
  assert.strictEqual(old.deployment_frequency.value, 0);
});

// ---- controls coverage ----

test('controls_coverage: share of merged changes whose newest receipt claims each control', () => {
  // 5 merged changes. Claims: PR 1 SOC2 + ISO, PR 2 SOC2, PR 3 none, PR 4 SOC2, PR 5 no receipt.
  // At least one control: 3/5 = 0.6. SOC2 3/5 = 0.6, ISO 1/5 = 0.2. Previous: PR 6 claims none, 0/1.
  const c = run().controls_coverage;
  assert.deepStrictEqual([c.value, c.numerator, c.denominator, c.without_receipt, c.previous], [0.6, 3, 5, 1, 0]);
  assert.deepStrictEqual(c.controls, {
    'ISO27001-A.8.32': { title: 'Change management', claimed: 1, share: 0.2 },
    'SOC2-CC8.1': { title: 'Change management', claimed: 3, share: 0.6 },
  });
  assert.match(c.note, /1 merged change without a receipt/);
  const none = run({ prs: [] }).controls_coverage;
  assert.deepStrictEqual([none.value, none.controls], [null, {}]);
});

// ---- the report ----

test('an empty week gives null or zero with a reason for every business number, never an error', () => {
  const x = m.computeReport({ now: NOW }).business;
  assert.deepStrictEqual(Object.keys(x), ['hours_saved', 'cost_per_change', 'cve_exposure_window', 'backlog_burned', 'migrations', 'dora', 'controls_coverage']);
  for (const key of ['hours_saved', 'cost_per_change', 'cve_exposure_window', 'controls_coverage']) {
    assert.strictEqual(x[key].value, null, key);
    assert.ok(x[key].note.length > 0, key);
  }
  assert.deepStrictEqual([x.backlog_burned.value, x.migrations.value], [0, 0]);
});

test('the seven success metrics are unchanged and business sits beside them', () => {
  const report = m.computeReport({ now: NOW, prs: PRS, issues: ISSUES, receipts: RECEIPTS, findings: FINDINGS, releases: RELEASES, settings: SETTINGS });
  assert.deepStrictEqual(Object.keys(report.metrics), ['spec_acceptance', 'pr_merge_rate', 'rework_rate', 'revert_rate', 'median_fix_days', 'slop_per_1000_lines', 'cost_per_merged_item']);
  assert.ok(report.business.hours_saved);
});

test('markdown and Slack text open with the business view, plain words and a basis on every line', () => {
  const report = m.withPrevious(m.computeReport({ now: NOW, prs: PRS, issues: ISSUES, receipts: RECEIPTS, findings: FINDINGS, releases: RELEASES, settings: SETTINGS }), null);
  const md = m.renderMarkdown(report);
  assert.ok(md.indexOf('### Business view') < md.indexOf('| Metric |'));
  assert.match(md, /- \*\*Hours saved:\*\* 22 h across 4 of 5 merged changes, last week 2 h\. Left out, no baseline: unclassified\. _Basis: Merged factory changes x/);
  assert.match(md, /\*\*Cost per change:\*\* 3\.15 USD per merged change, 15\.75 USD in total over 3 receipts, last week 4\.50 USD/);
  assert.match(md, /\*\*CVE exposure window:\*\* median 6 days, 90th percentile 14 days to fix \(4 fixed\); 2 still open, oldest 10 days, last week median 11\.5 days/);
  assert.match(md, /\*\*Backlog burned:\*\* 5 work items closed, 5 opened \(net \+0\), last week -1/);
  assert.match(md, /\*\*Migrations:\*\* 1 CI migration merged; jobs 10 mapped, 2 approximated, 1 unmapped; 3 open questions/);
  assert.match(md, /\*\*Change failure rate:\*\* 33\.3% \(2\/6\), last week 0%/);
  assert.match(md, /\*\*Controls coverage:\*\* 60% of merged changes claim a control \(3\/5\): ISO27001-A\.8\.32 20%, SOC2-CC8\.1 60%/);
  const text = m.renderText(report);
  assert.match(text, /^Factory weekly report 2026-W50\nBusiness view\nHours saved: 22 h/);
  const empty = m.renderMarkdown(m.withPrevious(m.computeReport({ now: NOW }), null));
  assert.match(empty, /\*\*Hours saved:\*\* n\/a \(No baseline set: add report\.baseline_minutes to factory\.yml\)\. _Basis/);
});

test('sortKeys orders by plain code-point comparison, not by the runner locale (no localeCompare)', () => {
  const B = require('../bundles/report/business.js');
  assert.deepStrictEqual(Object.keys(B.sortKeys({ b: 1, a: 1, B: 1, 'migrate-ci': 1, bug: 1 })), ['B', 'a', 'b', 'bug', 'migrate-ci']);
  assert.ok(!/localeCompare/.test(require('fs').readFileSync(require.resolve('../bundles/report/business.js'), 'utf8').replace(/\/\/.*$/gm, '')));
});
