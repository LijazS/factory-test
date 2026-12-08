'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const m = require(path.join(__dirname, '..', 'bundles', 'report', 'metrics.js'));

const NOW = '2026-12-07T12:00:00Z';
const to = Date.parse(NOW);
const from = to - 7 * 86400000;
const D = (day, hour = 12) => `2026-${day}T${String(hour).padStart(2, '0')}:00:00Z`; // D('12-02') -> 2 December

let seq = 100;
const pr = (o) => ({ repo: 'acme/web', number: seq++, title: 'Thing', head_ref: 'factory/1-thing', state: 'closed', created_at: D('12-01'), merged_at: null, closed_at: null, body: '', factory_lines: null, human_lines: null, ...o });
const merged = (at, o = {}) => pr({ merged_at: at, closed_at: at, ...o });
const specPr = (o) => merged(D('12-02'), { repo: 'acme/factory', head_ref: 'spec/1-a', human_lines: 0, ...o });
const slop = (hits, warns, lines) => `## Proof\n- \`slop-guard\`: **passed**. slop-guard: ${hits} blocking finding(s), ${warns} warning(s) in 3 changed file(s), ${lines} changed line(s)`;

// ---- the week name ----

test('weekName uses the ISO week and the ISO year', () => {
  assert.strictEqual(m.weekName(new Date('2026-12-07T12:00:00Z')), '2026-W50');
  assert.strictEqual(m.weekName(new Date('2026-01-01T00:00:00Z')), '2026-W01');
  assert.strictEqual(m.weekName(new Date('2027-01-01T00:00:00Z')), '2026-W53'); // a Friday: still week 53 of 2026
  assert.strictEqual(m.weekName(new Date('2024-12-30T00:00:00Z')), '2025-W01'); // a Monday: already week 1 of 2025
  assert.strictEqual(m.reportPath('2026-W50'), 'reports/2026-W50.json');
});

// ---- line split ----

test('splitLines: the factory lines, and the human lines after the factory\'s last commit', () => {
  const c = (bot, lines, merge = false) => ({ bot, lines, merge });
  assert.deepStrictEqual(m.splitLines([c(true, 100), c(false, 5), c(true, 20), c(false, 3), c(false, 4)]), { factory_lines: 120, human_lines: 7 });
  assert.deepStrictEqual(m.splitLines([c(false, 9), c(true, 40)]), { factory_lines: 40, human_lines: 0 }); // edits before the last factory commit do not count
  assert.deepStrictEqual(m.splitLines([c(true, 40), c(false, 50, true), c(false, 2)]), { factory_lines: 40, human_lines: 2 }); // merge commits are ignored
  assert.deepStrictEqual(m.splitLines([]), { factory_lines: 0, human_lines: 0 });
});

// ---- spec acceptance ----

test('spec_acceptance: merged with at most 20 human lines over merged or closed in the window', () => {
  const prs = [
    specPr({ human_lines: 0 }),
    specPr({ human_lines: m.MINOR_EDIT_LINES }),
    specPr({ human_lines: m.MINOR_EDIT_LINES + 1 }),
    pr({ head_ref: 'spec/4-d', closed_at: D('12-05') }), // closed without merge
    specPr({ human_lines: null }), // commits unreadable: left out
    specPr({ merged_at: D('11-20'), closed_at: D('11-20') }), // before the window
    merged(D('12-02'), { head_ref: 'factory/9-x', human_lines: 0 }), // not a spec PR
  ];
  const r = m.specAcceptance(prs, from, to);
  assert.deepStrictEqual([r.value, r.numerator, r.denominator], [0.5, 2, 4]);
  assert.match(r.note, /1 merged spec PR left out/);
});

test('spec_acceptance: cannot be computed without spec PRs in the window', () => {
  const r = m.specAcceptance([specPr({ merged_at: D('11-20'), closed_at: D('11-20') })], from, to);
  assert.deepStrictEqual([r.value, r.numerator, r.denominator], [null, 0, 0]);
  assert.match(r.note, /No spec PR was merged or closed in the last 7 days/);
});

// ---- merge rate ----

test('pr_merge_rate: merged over merged or closed; open PRs and other branches do not count', () => {
  const prs = [
    merged(D('12-02')),
    merged(D('12-03')),
    merged(D('12-04')),
    pr({ closed_at: D('12-04') }),
    pr({ state: 'open' }),
    merged(D('11-01')), // before the window
    merged(D('12-02'), { head_ref: 'feature/mine' }),
  ];
  const r = m.prMergeRate(prs, from, to);
  assert.deepStrictEqual([r.value, r.numerator, r.denominator, r.note], [0.75, 3, 4, '']);
});

test('pr_merge_rate: cannot be computed when nothing was decided', () => {
  const r = m.prMergeRate([pr({ state: 'open' })], from, to);
  assert.deepStrictEqual([r.value, r.numerator, r.denominator], [null, 0, 0]);
  assert.match(r.note, /No factory PR was merged or closed/);
});

// ---- rework ----

test('rework_rate: human lines over factory lines of the merged factory PRs', () => {
  const prs = [
    merged(D('12-02'), { factory_lines: 100, human_lines: 10 }),
    merged(D('12-03'), { factory_lines: 300, human_lines: 0 }),
    merged(D('12-03'), { factory_lines: null, human_lines: null }), // unreadable
    merged(D('11-20'), { factory_lines: 500, human_lines: 500 }), // before the window
  ];
  const r = m.reworkRate(prs, from, to);
  assert.deepStrictEqual([r.value, r.numerator, r.denominator], [0.025, 10, 400]);
  assert.match(r.note, /1 merged PR left out/);
});

test('rework_rate: notes for no PRs, unreadable commits and no factory lines', () => {
  assert.match(m.reworkRate([], from, to).note, /No factory PR was merged/);
  const unread = m.reworkRate([merged(D('12-02'))], from, to);
  assert.strictEqual(unread.value, null);
  assert.match(unread.note, /could not be read/);
  const none = m.reworkRate([merged(D('12-02'), { factory_lines: 0, human_lines: 4 })], from, to);
  assert.strictEqual(none.value, null);
  assert.match(none.note, /changed no lines/);
});

// ---- reverts ----

test('revert_rate: merged factory PRs of the last 30 days with a later merged Revert "<title>" PR in the same repo', () => {
  const prs = [
    merged(D('11-15'), { number: 1, title: 'Old thing' }), // outside 7 days, inside 30
    merged(D('11-25'), { number: 2, title: 'Revert "Old thing"', head_ref: 'revert-1' }),
    merged(D('12-02'), { number: 3, title: 'Fine' }),
    merged(D('12-03'), { number: 4, title: 'Other repo' }),
    merged(D('12-05'), { number: 5, title: 'Revert "Other repo"', head_ref: 'revert-4', repo: 'acme/api' }), // other repo: not a revert of #4
    merged(D('11-01'), { number: 6, title: 'Too old' }), // merged more than 30 days ago
    merged(D('11-02'), { number: 7, title: 'Revert "Too old"', head_ref: 'revert-6' }),
    pr({ number: 8, title: 'Unmerged', closed_at: D('12-01') }),
    pr({ number: 9, title: 'Revert "Fine"', head_ref: 'revert-3', closed_at: D('12-06') }), // revert PR closed without merge
  ];
  const r = m.revertRate(prs, to);
  assert.deepStrictEqual([r.value, r.numerator, r.denominator, r.window_days], [0.3333, 1, 3, 30]);
});

test('revert_rate: cannot be computed without merged factory PRs', () => {
  const r = m.revertRate([], to);
  assert.deepStrictEqual([r.value, r.denominator], [null, 0]);
  assert.match(r.note, /last 30 days/);
});

// ---- time to fix ----

const finding = (o) => ({ severity: 'high', status: 'fixed', first_seen: D('11-26'), fixed_at: D('12-01'), ...o });

test('median_fix_days: median of first_seen to fixed_at for high and critical findings fixed in the window', () => {
  const findings = {
    a: finding({}), // 5 days
    b: finding({ severity: 'critical', first_seen: D('11-30'), fixed_at: D('12-02') }), // 2 days
    c: finding({ severity: 'medium' }), // not urgent
    d: finding({ status: 'open', fixed_at: undefined }),
    e: finding({ first_seen: D('10-01'), fixed_at: D('11-01') }), // fixed before the window
  };
  const r = m.medianFixDays(findings, from, to);
  assert.deepStrictEqual([r.value, r.numerator, r.denominator, r.note], [3.5, 2, 3, '1 still open.']);
});

test('median_fix_days: notes for no fixes and no index', () => {
  const none = m.medianFixDays({ a: finding({ status: 'open' }) }, from, to);
  assert.deepStrictEqual([none.value, none.numerator, none.denominator], [null, 0, 1]);
  assert.match(none.note, /No high or critical vulnerability was fixed in the last 7 days \(1 still open\)/);
  const missing = m.medianFixDays(null, from, to);
  assert.strictEqual(missing.value, null);
  assert.match(missing.note, /no findings index/);
});

// ---- slop-guard ----

test('slop_per_1000_lines: hits over changed lines from the proof lines of PRs opened in the window', () => {
  const prs = [
    pr({ body: slop(1, 2, 100) }),
    pr({ body: slop(0, 0, 200) }),
    pr({ body: 'no proof here' }),
    pr({ body: slop(9, 9, 10), created_at: D('11-01') }), // opened before the window
  ];
  const r = m.slopPer1000(prs, from, to);
  assert.deepStrictEqual([r.value, r.numerator, r.denominator], [10, 3, 300]);
  assert.match(r.note, /1 PR without a slop-guard line/);
});

test('slop_per_1000_lines: cannot be computed without PRs, without proof lines or without lines', () => {
  assert.match(m.slopPer1000([], from, to).note, /No factory PR was opened/);
  const noLine = m.slopPer1000([pr({ body: 'x' })], from, to);
  assert.strictEqual(noLine.value, null);
  assert.match(noLine.note, /No slop-guard proof line/);
  const zero = m.slopPer1000([pr({ body: slop(0, 0, 0) })], from, to);
  assert.strictEqual(zero.value, null);
  assert.match(zero.note, /no changed lines/);
});

// ---- cost ----

test('cost_per_merged_item: receipt cost of the window over distinct merged work items', () => {
  const prs = [
    merged(D('12-02'), { head_ref: 'factory/10-x' }),
    merged(D('12-03'), { head_ref: 'factory/11-y' }),
    merged(D('12-05'), { head_ref: 'factory/10-more' }), // same work item as the first
    merged(D('11-20'), { head_ref: 'factory/12-old' }),
  ];
  const receipts = [
    { issue: 10, created_at: D('12-01'), cost_usd: 0.5 },
    { issue: 11, created_at: D('12-02'), cost_usd: 1.25 },
    { issue: 11, created_at: D('12-03'), cost_usd: null },
    { issue: 12, created_at: D('11-20'), cost_usd: 9 }, // outside the window
  ];
  const r = m.costPerMergedItem(prs, receipts, from, to);
  assert.deepStrictEqual([r.value, r.numerator, r.denominator], [0.875, 1.75, 2]);
  assert.match(r.note, /1 receipt without a cost/);
});

test('cost_per_merged_item: cannot be computed without merged items; notes missing receipts', () => {
  const none = m.costPerMergedItem([], [{ created_at: D('12-01'), cost_usd: 3 }], from, to);
  assert.deepStrictEqual([none.value, none.numerator, none.denominator], [null, 3, 0]);
  assert.match(none.note, /No work item was merged/);
  const noReceipts = m.costPerMergedItem([merged(D('12-02'), { head_ref: 'factory/10-x' })], [], from, to);
  assert.deepStrictEqual([noReceipts.value, noReceipts.denominator], [0, 1]);
  assert.match(noReceipts.note, /No receipts/);
});

// ---- stages and activity ----

test('stageCounts: open items and items closed in the window, per stage label', () => {
  const issues = [
    { number: 1, state: 'open', labels: ['stage:intake', 'type:bug'] },
    { number: 2, state: 'open', labels: ['stage:building', 'stage:needs-human'] },
    { number: 3, state: 'closed', closed_at: D('12-03'), labels: ['stage:released'] },
    { number: 4, state: 'closed', closed_at: D('10-03'), labels: ['stage:released'] },
    { number: 5, state: 'open', labels: ['stage:blocked', 'stage:fixing'] },
  ];
  assert.deepStrictEqual(m.stageCounts(issues, from, to), { building: 1, fixing: 1, intake: 1, released: 1 });
  assert.deepStrictEqual(m.overlayCounts(issues, from, to), { needs_human: 1, blocked: 1 });
  assert.deepStrictEqual(m.activityCounts([{ ts: D('12-02'), event: 'review' }, { ts: D('12-03'), event: 'review' }, { ts: D('11-01'), event: 'review' }, { ts: D('12-03'), event: 'pr-opened' }], from, to), { 'pr-opened': 1, review: 2 });
});

// ---- the whole report ----

test('computeReport: every metric has value, numerator, denominator and note; an empty week gives notes, not errors', () => {
  const report = m.computeReport({ now: NOW });
  assert.strictEqual(report.week, '2026-W50');
  assert.deepStrictEqual(Object.keys(report.metrics), [
    'spec_acceptance', 'pr_merge_rate', 'rework_rate', 'revert_rate', 'median_fix_days', 'slop_per_1000_lines', 'cost_per_merged_item',
  ]);
  for (const [key, metric] of Object.entries(report.metrics)) {
    assert.strictEqual(metric.value, null, key);
    assert.ok(typeof metric.note === 'string' && metric.note.length > 0, `${key} explains why`);
    assert.ok('numerator' in metric && 'denominator' in metric, key);
  }
  assert.deepStrictEqual(report.window, { from: '2026-11-30T12:00:00.000Z', to: '2026-12-07T12:00:00.000Z' });
});

test('withPrevious adds last week\'s values; renderers show value, basis, direction and note', () => {
  const prs = [merged(D('12-02'), { factory_lines: 100, human_lines: 10 }), merged(D('12-03'), { factory_lines: 100, human_lines: 10 })];
  const report = m.computeReport({ now: NOW, prs });
  const previous = { metrics: { rework_rate: { value: 0.2 }, pr_merge_rate: { value: 0.5 } } };
  const withPrev = m.withPrevious(report, previous);
  assert.strictEqual(withPrev.metrics.rework_rate.previous, 0.2);
  assert.strictEqual(withPrev.metrics.spec_acceptance.previous, null);
  assert.strictEqual(m.withPrevious(report, null).metrics.rework_rate.previous, null);
  const md = m.renderMarkdown(withPrev);
  assert.match(md, /## Factory weekly report 2026-W50/);
  assert.match(md, /Rework rate \(human lines \/ factory lines\) \| 10% \(20\/200\), last week 20% \| <= 30%, falling/);
  assert.match(md, /Spec acceptance .* \| n\/a \| >= 70% \| No spec PR was merged or closed/);
  const text = m.renderText(withPrev);
  assert.match(text, /^Factory weekly report 2026-W50\n/);
  assert.match(text, /Factory PR merge rate: 100% \(2\/2\), last week 50%/);
});
