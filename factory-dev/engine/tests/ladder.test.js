'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../actions/ladder/ladder.js');
const { fakeGithub } = require('./fake_github.js');

const NOW = Date.parse('2026-12-10T12:00:00Z');
const DAY = 86400000;
const ago = (d) => new Date(NOW - d * DAY).toISOString();

const CONFIG = {
  version: 1,
  apps: [
    { name: 'shop', autonomy: { mode: 'open-prs' }, repos: [{ name: 'o/shop' }] },
    { name: 'blog', autonomy: { mode: 'open-prs', kinds: { bug: 'pass-on-its-own' } }, repos: [{ name: 'o/blog' }] },
  ],
  ladder: { promote: { 'pass-on-its-own': { min_changes: 3, min_accepted_share: 0.75, clean_days: 7 } }, never_promote: ['feature'] },
};

// One change = receipt + pull request. days: when it was decided.
function change(repo, n, bundle, { merged = true, days, title, body = '' }) {
  const t = ago(days);
  return {
    receipt: { repo, pr: n, bundle, issue: n * 10, created_at: ago(days + 1), run_url: `https://github.com/o/factory/actions/runs/${n}000`, _path: `receipts/${n * 10}/${n}000.json` },
    pr: { repo, number: n, title: title || `Fix ${n}`, head_ref: `factory/${n * 10}-x`, state: 'closed', merged_at: merged ? t : null, closed_at: t, body },
  };
}
const split = (list) => ({ receipts: list.map((c) => c.receipt), prs: list.map((c) => c.pr) });

// Seeded history for shop/bug: 4 merged (20, 15, 12, 10 days ago), 1 closed without merge (9 days ago).
const SEED = [
  change('o/shop', 1, 'bugfix', { days: 20 }), change('o/shop', 2, 'bugfix', { days: 15 }), change('o/shop', 3, 'bugfix', { days: 12 }),
  change('o/shop', 4, 'bugfix', { days: 10 }), change('o/shop', 5, 'bugfix', { days: 9, merged: false }),
  // another kind that must never be promoted: feature
  change('o/shop', 6, 'dev', { days: 30 }), change('o/shop', 7, 'dev', { days: 25 }), change('o/shop', 8, 'dev', { days: 22 }), change('o/shop', 9, 'dev', { days: 21 }),
];

const groupsOf = (list, extra = {}) => L.computeGroups({ config: CONFIG, ...split(list), activity: [], ...extra });

test('numbers match a hand calculation', () => {
  const g = groupsOf(SEED)['shop/bug'];
  assert.equal(g.changes, 5); // 4 merged + 1 closed
  assert.equal(g.merged, 4);
  assert.equal(g.accepted_share, 0.8); // 4 / 5
  assert.equal(g.reverts, 0);
  assert.equal(g.consecutive_clean, 4);
  assert.equal(g.first_change_at, ago(20));
  assert.equal(L.cleanDays(g, NOW), 20); // no harm: days since the first change
  assert.deepEqual(g.list.map((x) => x.pr), [1, 2, 3, 4, 5]);
  assert.equal(g.list[0].receipt, 'receipts/10/1000.json');
});

test('thresholds met: one promotion to pass-on-its-own with its evidence', () => {
  const { actions } = L.plan({ config: CONFIG, groups: groupsOf(SEED), previous: null, now: NOW });
  const promos = actions.filter((a) => a.type === 'promote' && a.app === 'shop');
  assert.equal(promos.length, 1, 'feature is never promoted, bug once');
  assert.equal(promos[0].kind, 'bug');
  assert.equal(promos[0].from, 'open-prs');
  assert.equal(promos[0].to, 'pass-on-its-own');
  assert.ok(promos[0].evaluation.checks.every((c) => c.ok));
  assert.deepEqual(promos[0].evaluation.checks.map((c) => [c.have, c.need]), [[4, 3], [0.8, 0.75], [20, 7]]);
});

test('thresholds not met: too few in a row, low share, too recent', () => {
  const tight = (promote) => ({ ...CONFIG, ladder: { promote: { 'pass-on-its-own': promote } } });
  const run = (cfg) => L.plan({ config: cfg, groups: L.computeGroups({ config: cfg, ...split(SEED), activity: [] }), previous: null, now: NOW }).actions.filter((a) => a.app === 'shop' && a.kind === 'bug');
  assert.equal(run(tight({ min_changes: 5, min_accepted_share: 0.75, clean_days: 7 })).length, 0, '4 in a row is not 5');
  assert.equal(run(tight({ min_changes: 3, min_accepted_share: 0.85, clean_days: 7 })).length, 0, '0.8 is under 0.85');
  assert.equal(run(tight({ min_changes: 3, min_accepted_share: 0.75, clean_days: 21 })).length, 0, '20 days is under 21');
  assert.equal(run(tight({ min_changes: 3, min_accepted_share: 0.75, clean_days: 20 })).length, 1, 'exactly 20 days passes');
});

test('defaults apply when factory.yml has no ladder section', () => {
  assert.deepEqual(L.thresholdsFor({}, 'pass-on-its-own'), { min_changes: 50, min_accepted_share: 0.9, clean_days: 30 });
  assert.deepEqual(L.thresholdsFor({ ladder: { promote: { 'pass-on-its-own': { min_changes: 7 } } } }, 'pass-on-its-own'), { min_changes: 7, min_accepted_share: 0.9, clean_days: 30 });
});

test('a revert breaks the row and resets the clean days', () => {
  const list = [...SEED, change('o/shop', 20, 'bugfix', { days: 14, title: 'Revert "Fix 2"' })];
  // PR 20 is the revert of PR 2 (merged 14 days ago, after PR 2 at 15 days); it is itself a bugfix change but has no receipt of its own here.
  list.pop();
  const prs = [...split(list).prs, { repo: 'o/shop', number: 20, title: 'Revert "Fix 2"', head_ref: 'revert-2', state: 'closed', merged_at: ago(14), closed_at: ago(14), body: '' }];
  const g = L.computeGroups({ config: CONFIG, receipts: split(list).receipts, prs, activity: [] })['shop/bug'];
  assert.equal(g.reverts, 1);
  assert.equal(g.consecutive_clean, 2); // newest first: 4 and 3 are clean, 2 is reverted
  assert.equal(L.cleanDays(g, NOW), 14);
  const { actions } = L.plan({ config: CONFIG, groups: { 'shop/bug': g }, previous: null, now: NOW });
  assert.equal(actions.length, 0);
});

test('deleted test flagged by slop-guard and a failed spot check count as harm', () => {
  const flagged = change('o/shop', 4, 'bugfix', { days: 10, body: '## Proof\n- slop-guard: 1 blocking finding(s), 0 warning(s) in 2 changed file(s), 30 changed line(s) (test-tampering: 1)\n' });
  const list = [SEED[0], SEED[1], SEED[2], flagged];
  const spot = [{ ts: ago(5), event: 'spot-check-failed', detail: { repo: 'o/shop', pr: 2 } }];
  const g = groupsOf(list, { activity: spot })['shop/bug'];
  assert.equal(g.tests_flagged, 1);
  assert.equal(g.spot_check_failures, 1);
  assert.equal(g.consecutive_clean, 0);
  assert.equal(g.last_harm_at, ago(5));
});

test('demotion: pass-on-its-own with a recent revert drops one level and is recorded', () => {
  const list = [change('o/blog', 1, 'bugfix', { days: 9 }), change('o/blog', 2, 'bugfix', { days: 4 })];
  const prs = [...split(list).prs, { repo: 'o/blog', number: 3, title: 'Revert "Fix 2"', head_ref: 'revert-2', state: 'closed', merged_at: ago(3), closed_at: ago(3), body: '' }];
  const groups = L.computeGroups({ config: CONFIG, receipts: split(list).receipts, prs, activity: [] });
  const { actions, demotions } = L.plan({ config: CONFIG, groups, previous: null, now: NOW });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].type, 'demote');
  assert.equal(actions[0].to, 'open-prs');
  assert.equal(demotions['blog/bug'].to, 'open-prs');
  assert.equal(demotions['blog/bug'].at, ago(0));
  // the time of the record is kept while the same demotion stands
  const again = L.plan({ config: CONFIG, groups, previous: { demotions }, now: NOW + DAY });
  assert.equal(again.demotions['blog/bug'].at, demotions['blog/bug'].at);
  // an old revert (outside the 7 days of the level's clean_days) does not demote
  const old = L.computeGroups({ config: CONFIG, receipts: split(list).receipts, prs: [...split(list).prs, { ...prs[2], merged_at: ago(8) }], activity: [] });
  assert.equal(L.plan({ config: CONFIG, groups: old, previous: null, now: NOW }).actions.length, 0);
});

test('demotion takes effect at once through applyDemotions (never raises)', () => {
  const rec = { demotions: { 'blog/bug': { app: 'blog', kind: 'bug', to: 'open-prs' }, 'shop/bug': { app: 'shop', kind: 'bug', to: 'pass-on-its-own' }, 'x/y': { app: 'nope', kind: 'bug', to: 'watch' } } };
  const out = L.applyDemotions(CONFIG, rec);
  assert.equal(L.levelFor(out.apps[1], 'bug'), 'open-prs');
  assert.equal(L.levelFor(out.apps[0], 'bug'), 'open-prs', 'a record that would raise the level is ignored');
  assert.equal(L.levelFor(CONFIG.apps[1], 'bug'), 'pass-on-its-own', 'the input is not changed');
  assert.deepEqual(L.applyDemotions(CONFIG, null), CONFIG);
});

const YML = `version: 1
apps:
  - name: shop
    criticality: low
    autonomy:
      mode: open-prs   # keep
    sensors: [alerts]
    repos:
      - name: o/shop
  - name: blog
    autonomy:
      mode: open-prs
      kinds:
        feature: propose
        bug: pass-on-its-own   # earned
    repos:
      - name: o/blog
policies:
  mode: shadow
`;

test('setLevel edits only the one line and keeps comments', () => {
  const a = L.setLevel(YML, 'shop', 'bug', 'pass-on-its-own');
  assert.equal(a, YML.replace('      mode: open-prs   # keep\n', '      mode: open-prs   # keep\n      kinds:\n        bug: pass-on-its-own\n'));
  const b = L.setLevel(YML, 'blog', 'bug', 'open-prs');
  assert.equal(b, YML.replace('bug: pass-on-its-own   # earned', 'bug: open-prs   # earned'));
  const c = L.setLevel(YML, 'blog', 'sec-fix', 'pass-on-its-own');
  assert.ok(c.includes('      kinds:\n        sec-fix: pass-on-its-own\n        feature: propose'));
  const d = L.setLevel('apps:\n  - name: z\n    repos: []\n', 'z', 'bug', 'propose');
  assert.equal(d, 'apps:\n  - name: z\n    autonomy:\n      kinds:\n        bug: propose\n    repos: []\n');
  assert.throws(() => L.setLevel(YML, 'nope', 'bug', 'propose'), /not found/);
  assert.throws(() => L.setLevel('apps:\n  - name: z\n    autonomy: {mode: watch}\n', 'z', 'bug', 'propose'), /inline/);
  assert.throws(() => L.setLevel(YML, 'shop', 'Bug!', 'propose'));
});

test('pull request text shows the numbers and the receipts', () => {
  const g = groupsOf(SEED)['shop/bug'];
  const { actions } = L.plan({ config: CONFIG, groups: { 'shop/bug': g }, previous: null, now: NOW });
  const t = L.prText(actions[0], NOW);
  assert.match(t.title, /let bug changes of shop go from open-prs to pass-on-its-own/);
  for (const needle of ['| Changes decided (merged or closed) | 5 |', '| Merged | 4 (80%) |', '| Reverts | 0 |', '| Clean changes in a row | 4 |', '| clean changes in a row | 4 | 3 | met |', '| accepted share | 80% | 75% | met |',
    '`receipts/10/1000.json` on factory-data', '| o/shop#5 | `receipts/50/5000.json` on factory-data | closed without merge |', 'apps[shop].autonomy.kinds.bug: pass-on-its-own']) {
    assert.ok(t.body.includes(needle), `missing: ${needle}\n${t.body}`);
  }
  assert.ok(t.body.startsWith('<!-- factory:ladder '));
});

// ---------- the whole run against a fake GitHub ----------

const core = { info() {}, warning() {}, setFailed(e) { throw new Error(e); } };

function world() {
  const yml = YML.replace('name: blog', 'name: blog2').replace('o/blog', 'o/blog2');
  const cfg = { ...CONFIG, apps: [CONFIG.apps[0]] };
  const gh = fakeGithub({
    files: { 'factory.yml': yml },
    prsByRepo: { 'o/shop': SEED.map((c) => ({ ...c.pr, labels: [], head: { ref: c.pr.head_ref } })) },
  });
  // receipts live on factory-data
  const receipts = new Map(SEED.map((c) => [c.receipt._path, JSON.stringify(c.receipt)]));
  const id = 'cdata1';
  gh.st.commits.set(id, { tree: receipts, parents: [] });
  gh.st.refs.set('factory-data', id);
  return { gh, cfg, yml };
}

test('run opens exactly one promotion pull request, writes the track record, and is idempotent', async () => {
  const { gh, cfg } = world();
  const args = { github: gh, read: gh, repo: { owner: 'o', repo: 'factory' }, config: cfg, configPath: 'factory.yml', repos: ['o/shop'], core, now: NOW };
  const first = await L.run(args);
  assert.equal(first.opened.length, 1);
  assert.equal(first.opened[0].created, true);
  assert.equal(gh.st.pulls.length, 1);
  const pr = gh.st.pulls[0];
  assert.equal(pr.head.ref, 'ladder/shop/bug');
  assert.match(pr.title, /bug changes of shop/);
  const branch = gh.files('ladder/shop/bug');
  assert.match(branch['factory.yml'], /kinds:\n {8}bug: pass-on-its-own/);
  assert.ok(!gh.files('main')['factory.yml'].includes('kinds:\n        bug: pass-on-its-own'), 'main is untouched: never merged');
  const data = gh.files('factory-data');
  const track = JSON.parse(data['ladder/track-record.json']);
  assert.equal(track.groups.find((g) => g.kind === 'bug').accepted_share, 0.8);
  assert.deepEqual(JSON.parse(data['ladder/demotions.json']).demotions, {});

  const refBefore = gh.st.refs.get('ladder/shop/bug');
  const pullCalls = () => gh.st.calls.filter((c) => c.startsWith('pulls.')).length;
  const callsBefore = pullCalls();
  const second = await L.run(args);
  assert.equal(second.opened[0].created, false);
  assert.equal(gh.st.pulls.length, 1, 'no duplicate');
  assert.equal(pullCalls(), callsBefore, 'pull request not touched');
  assert.equal(gh.st.refs.get('ladder/shop/bug'), refBefore, 'branch not rewritten');
});

test('a person closing the promotion pull request is respected until a newer change is decided', async () => {
  const { gh, cfg } = world();
  const args = { github: gh, read: gh, repo: { owner: 'o', repo: 'factory' }, config: cfg, configPath: 'factory.yml', repos: ['o/shop'], core, now: NOW };
  await L.run(args);
  gh.st.pulls[0].state = 'closed';
  gh.st.pulls[0].closed_at = ago(0);
  await L.run(args);
  assert.equal(gh.st.pulls.filter((p) => p.state === 'open').length, 0);
});

test('stale ladder pull requests are closed when the numbers no longer call for them', async () => {
  const { gh, cfg } = world();
  const args = { github: gh, read: gh, repo: { owner: 'o', repo: 'factory' }, config: cfg, configPath: 'factory.yml', repos: ['o/shop'], core, now: NOW };
  await L.run(args);
  const strict = { ...cfg, ladder: { promote: { 'pass-on-its-own': { min_changes: 9, min_accepted_share: 0.9, clean_days: 7 } } } };
  const res = await L.run({ ...args, config: strict });
  assert.deepEqual(res.closed, [100]);
  assert.equal(gh.st.pulls[0].state, 'closed');
  assert.equal(gh.st.comments.length, 1);
});

test('demotion in a run: record on factory-data first, then the pull request', async () => {
  const cfg = { ...CONFIG, apps: [CONFIG.apps[1]] };
  const list = [change('o/blog', 1, 'bugfix', { days: 9 }), change('o/blog', 2, 'bugfix', { days: 4 })];
  const revert = { repo: 'o/blog', number: 3, title: 'Revert "Fix 2"', head_ref: 'revert-2', state: 'closed', merged_at: ago(3), closed_at: ago(3), body: '' };
  const gh = fakeGithub({ files: { 'factory.yml': YML }, prsByRepo: { 'o/blog': [...split(list).prs, revert].map((p) => ({ ...p, head: { ref: p.head_ref } })) } });
  gh.st.commits.set('cdata1', { tree: new Map(list.map((c) => [c.receipt._path, JSON.stringify(c.receipt)])), parents: [] });
  gh.st.refs.set('factory-data', 'cdata1');
  const res = await L.run({ github: gh, read: gh, repo: { owner: 'o', repo: 'factory' }, config: cfg, configPath: 'factory.yml', repos: ['o/blog'], core, now: NOW });
  assert.equal(res.opened[0].action.type, 'demote');
  const rec = JSON.parse(gh.files('factory-data')['ladder/demotions.json']);
  assert.equal(rec.demotions['blog/bug'].to, 'open-prs');
  // what a reader (intake) sees right now, before anything is merged:
  const seen = L.applyDemotions(cfg, await L.readDemotions(gh, { owner: 'o', repo: 'factory' }));
  assert.equal(L.levelFor(seen.apps[0], 'bug'), 'open-prs');
  assert.match(gh.files('ladder/blog/bug')['factory.yml'], /bug: open-prs {3}# earned/);
  assert.match(gh.st.pulls[0].title, /demote bug changes of blog from pass-on-its-own to open-prs/);
  // once the lowering is merged (config now says open-prs) the record is dropped on the next run
  Object.assign(gh.st.pulls[0], { state: 'closed', merged_at: ago(0), closed_at: ago(0) });
  const merged = { ...cfg, apps: [{ ...cfg.apps[0], autonomy: { mode: 'open-prs', kinds: { bug: 'open-prs' } } }] };
  await L.run({ github: gh, read: gh, repo: { owner: 'o', repo: 'factory' }, config: merged, configPath: 'factory.yml', repos: ['o/blog'], core, now: NOW });
  assert.deepEqual(JSON.parse(gh.files('factory-data')['ladder/demotions.json']).demotions, {});
});

test('paused mode computes and writes nothing', async () => {
  const { gh, cfg } = world();
  const res = await L.run({ github: gh, read: gh, repo: { owner: 'o', repo: 'factory' }, config: { ...cfg, policies: { mode: 'paused' } }, configPath: 'factory.yml', repos: ['o/shop'], core, now: NOW });
  assert.equal(res.paused, true);
  assert.equal(gh.st.pulls.length, 0);
  assert.equal(gh.files('factory-data')['ladder/demotions.json'], undefined);
});

// ---------- demotion persistence and harm at any level (review M1) ----------

const harmWorld = () => {
  const list = [change('o/blog', 1, 'bugfix', { days: 9 }), change('o/blog', 2, 'bugfix', { days: 4 })];
  const revert = { repo: 'o/blog', number: 3, title: 'Revert "Fix 2"', head_ref: 'revert-2', state: 'closed', merged_at: ago(3), closed_at: ago(3), body: '' };
  return { list, revert };
};

test('a demotion record does not expire: it stays, with its pull request, long after the harm left the window', () => {
  const { list, revert } = harmWorld();
  const prs = [...split(list).prs, revert];
  const groups = L.computeGroups({ config: CONFIG, receipts: split(list).receipts, prs, activity: [] });
  const first = L.plan({ config: CONFIG, groups, previous: null, now: NOW });
  const later = NOW + 90 * DAY; // well past the 7 days of clean_days and past clean_days of any level
  const again = L.plan({ config: CONFIG, groups, previous: { demotions: first.demotions }, now: later });
  assert.equal(again.demotions['blog/bug'].to, 'open-prs');
  assert.equal(again.demotions['blog/bug'].at, first.demotions['blog/bug'].at);
  assert.equal(again.actions.length, 1);
  assert.equal(again.actions[0].type, 'demote', 'the pull request is kept, not closed as stale, and no promotion is offered');
  assert.equal(L.levelFor(L.applyDemotions(CONFIG, { demotions: again.demotions }).apps[1], 'bug'), 'open-prs');
});

test('the record goes away only when the demotion is merged or a promotion pull request is merged', () => {
  const { list, revert } = harmWorld();
  const groups = L.computeGroups({ config: CONFIG, receipts: split(list).receipts, prs: [...split(list).prs, revert], activity: [] });
  const rec = L.plan({ config: CONFIG, groups, previous: null, now: NOW }).demotions;
  const merged = { ...CONFIG, apps: [CONFIG.apps[0], { ...CONFIG.apps[1], autonomy: { mode: 'open-prs', kinds: { bug: 'open-prs' } } }] };
  assert.deepEqual(L.plan({ config: merged, groups, previous: { demotions: rec }, now: NOW + DAY, since: new Map([['blog/bug', NOW]]) }).demotions, {}, 'the harm the merged demotion answered is not counted again');
  assert.equal(L.plan({ config: merged, groups, previous: { demotions: rec }, now: NOW + DAY }).demotions['blog/bug'].to, 'propose', 'without the merge the same harm would demote again');
  assert.deepEqual(L.plan({ config: CONFIG, groups, previous: { demotions: rec }, now: NOW + DAY, cleared: new Set(['blog/bug']), since: new Map([['blog/bug', NOW]]) }).demotions, {});
});

test('a demotion pull request closed by a person keeps the record and says so', () => {
  const { list, revert } = harmWorld();
  const groups = L.computeGroups({ config: CONFIG, receipts: split(list).receipts, prs: [...split(list).prs, revert], activity: [] });
  const rec = L.plan({ config: CONFIG, groups, previous: null, now: NOW }).demotions;
  const out = L.plan({ config: CONFIG, groups, previous: { demotions: rec }, now: NOW + DAY, closed: new Set(['blog/bug']) });
  assert.match(out.demotions['blog/bug'].note, /closed without merging/);
  assert.equal(out.demotions['blog/bug'].to, 'open-prs');
});

test('harm at open-prs demotes one level to propose; below open-prs nothing is demoted', () => {
  const cfg = { ...CONFIG, apps: [{ name: 'shop', autonomy: { mode: 'open-prs' }, repos: [{ name: 'o/shop' }] }, { name: 'zed', autonomy: { mode: 'propose' }, repos: [{ name: 'o/zed' }] }] };
  const list = [change('o/shop', 1, 'bugfix', { days: 9 }), change('o/shop', 2, 'bugfix', { days: 4 }), change('o/zed', 1, 'bugfix', { days: 9 }), change('o/zed', 2, 'bugfix', { days: 4 })];
  const reverts = [{ repo: 'o/shop', number: 3, title: 'Revert "Fix 2"', head_ref: 'r', state: 'closed', merged_at: ago(3), closed_at: ago(3), body: '' },
    { repo: 'o/zed', number: 3, title: 'Revert "Fix 2"', head_ref: 'r', state: 'closed', merged_at: ago(3), closed_at: ago(3), body: '' }];
  const groups = L.computeGroups({ config: cfg, receipts: split(list).receipts, prs: [...split(list).prs, ...reverts], activity: [] });
  const { actions, demotions } = L.plan({ config: cfg, groups, previous: null, now: NOW });
  assert.deepEqual(actions.map((a) => [a.app, a.type, a.from, a.to]), [['shop', 'demote', 'open-prs', 'propose']]);
  assert.equal(demotions['shop/bug'].to, 'propose');
  assert.equal(demotions['zed/bug'], undefined);
});

test('settle: a merged ladder pull request clears the record, a closed one is noted', async () => {
  const gh = fakeGithub({ files: { 'factory.yml': YML } });
  const repo = { owner: 'o', repo: 'factory' };
  const previous = { demotions: { 'blog/bug': { app: 'blog', kind: 'bug', to: 'open-prs', at: ago(10) }, 'shop/bug': { app: 'shop', kind: 'bug', to: 'propose', at: ago(10) } } };
  const closed = (ref, merged) => ({ number: ref === 'ladder/blog/bug' ? 7 : 8, state: 'closed', title: 't', body: '', head: { ref }, merged_at: merged ? ago(2) : null, closed_at: ago(2), labels: [] });
  gh.st.pulls.push(closed('ladder/blog/bug', true), closed('ladder/shop/bug', false));
  const res = await L.settle({ github: gh, repo, previous });
  assert.deepEqual([...res.cleared], ['blog/bug']);
  assert.deepEqual([...res.closed], ['shop/bug']);
});
