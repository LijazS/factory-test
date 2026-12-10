import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../src/snapshot.js';

const base = (over = {}) => ({ version: 1, generated_at: '2026-12-10T09:00:00Z', schedule_minutes: 15, repo: { owner: 'acme', name: 'factory', default_branch: 'main', url: 'https://github.com/acme/factory' }, items: [], ...over });
const at = (iso) => new Date(iso);

test('checkSnapshot accepts a version 1 snapshot and fills in missing lists', () => {
  const r = S.checkSnapshot(base());
  assert.deepEqual(Object.keys(r), ['snapshot']);
  for (const k of ['items', 'pulls', 'runs', 'waiting_runs', 'releases', 'activity', 'runbooks']) assert.ok(Array.isArray(r.snapshot[k]), k);
  assert.deepEqual(r.snapshot.stop, { stopped: false, value: '' });
});

test('checkSnapshot refuses what it cannot show, with a message', () => {
  for (const bad of [null, [], 'x', {}, base({ version: 2 }), base({ generated_at: 'yesterday' }), base({ repo: null }), base({ generated_at: undefined })]) {
    assert.ok(S.checkSnapshot(bad).error, JSON.stringify(bad));
  }
  assert.match(S.checkSnapshot(base({ version: 2 })).error, /version 2/);
});

test('age and stale: older than twice the schedule is stale', () => {
  const snap = S.checkSnapshot(base()).snapshot;
  assert.equal(S.ageMinutes(snap, at('2026-12-10T09:07:30Z')), 7);
  assert.equal(S.ageMinutes(snap, at('2026-12-10T08:00:00Z')), 0, 'clock skew is never negative');
  assert.equal(S.isStale(snap, {}, at('2026-12-10T09:30:00Z')), false, 'exactly 2x is not stale yet');
  assert.equal(S.isStale(snap, {}, at('2026-12-10T09:31:00Z')), true);
  const slow = S.checkSnapshot(base({ schedule_minutes: 60 })).snapshot;
  assert.equal(S.isStale(slow, {}, at('2026-12-10T10:30:00Z')), false);
  assert.equal(S.isStale(slow, {}, at('2026-12-10T11:01:00Z')), true);
});

test('the schedule comes from the snapshot, then config.json, then 15', () => {
  assert.equal(S.scheduleMinutes({ schedule_minutes: 5 }, { snapshot_minutes: 30 }), 5);
  assert.equal(S.scheduleMinutes({}, { snapshot_minutes: 30 }), 30);
  assert.equal(S.scheduleMinutes({}, {}), 15);
  assert.equal(S.scheduleMinutes({ schedule_minutes: -3 }, {}), 15);
});

test('ageText', () => {
  assert.deepEqual([0, 1, 5, 59, 60, 125, 60 * 49].map(S.ageText), ['just now', '1 minute ago', '5 minutes ago', '59 minutes ago', '1 hour ago', '2 hours ago', '2 days ago']);
});

test('pullsOf joins an item with its pull request detail, and marks the ones that are gone', () => {
  const snap = { pulls: [{ repo: 'a/f', number: 7, item: 12, role: 'code', state: 'open' }] };
  const item = { number: 12, prs: [{ repo: 'a/f', number: 5, role: 'spec' }, { repo: 'a/f', number: 7, role: 'code' }] };
  const r = S.pullsOf(snap, item);
  assert.equal(r[0].merged_or_closed, true);
  assert.equal(r[1].state, 'open');
});
