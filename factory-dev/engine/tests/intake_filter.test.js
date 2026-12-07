'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { filterIntake } = require(path.join(__dirname, '..', 'actions', 'set-status', 'intake_filter.js'));

const APPS = ['shop', 'web'];
const ok = (o = {}) => ({ status: 'success', next: 'spec-drafting', outputs: { type: 'feature', app: 'shop', tier: 1 }, labels: ['type:feature', 'app:shop', 'tier:1'], ...o });
const person = (labels = []) => ({ labels, authorType: 'User' });
const bot = (labels = []) => ({ labels, authorType: 'Bot' });
const run = (result, issue = person(), appNames = APPS) => filterIntake({ result, issue, appNames });

test('a normal feature passes: type, app and tier labels, next stage', () => {
  const r = run(ok());
  assert.deepStrictEqual(r, { type: 'feature', labels: ['app:shop', 'tier:1'], stage: 'spec-drafting', untrusted: false, dropped: [] });
});

test('bug and chore types are allowed for anyone and route to their stage', () => {
  assert.strictEqual(run(ok({ next: 'fixing', outputs: { type: 'bug' } })).stage, 'fixing');
  assert.strictEqual(run(ok({ outputs: { type: 'chore' } })).type, 'chore');
});

test('a person-opened issue cannot become type:vuln or type:pentest, even when the label is on it', () => {
  for (const t of ['vuln', 'pentest']) {
    const r = run(ok({ next: 'fixing', outputs: { type: t } }), person([`type:${t}`]));
    assert.strictEqual(r.type, 'feature');
    assert.strictEqual(r.stage, 'intake');
    assert.strictEqual(r.untrusted, true);
  }
});

test('a Bot-opened issue keeps vuln and pentest only when it already carries the label', () => {
  assert.strictEqual(run(ok({ next: 'fixing', outputs: { type: 'vuln' } }), bot(['type:vuln', 'source:sensor'])).type, 'vuln');
  assert.strictEqual(run(ok({ next: 'fixing', outputs: { type: 'pentest' } }), bot(['type:pentest'])).stage, 'fixing');
  const r = run(ok({ next: 'fixing', outputs: { type: 'pentest' } }), bot(['type:bug']));
  assert.deepStrictEqual([r.type, r.stage, r.untrusted], ['bug', 'intake', true]);
});

test('an unknown or odd type falls back and stops at intake', () => {
  const r = run(ok({ outputs: { type: 'admin' } }));
  assert.deepStrictEqual([r.type, r.stage, r.untrusted], ['feature', 'intake', true]);
});

test('source:* labels need a Bot author that already carries them', () => {
  const asked = ok({ labels: ['source:sensor', 'source:jira', 'app:shop'] });
  assert.deepStrictEqual(run(asked, person(['source:sensor'])).labels, ['app:shop']);
  assert.deepStrictEqual(run(asked, bot([])).labels, ['app:shop']);
  assert.deepStrictEqual(run(asked, bot(['source:sensor'])).labels, ['source:sensor', 'app:shop']);
});

test('stage overlays and stage labels are never taken from the result', () => {
  const r = run(ok({ labels: ['stage:released', 'stage:blocked', 'stage:needs-human', 'app:shop'] }), bot(['stage:blocked']));
  assert.deepStrictEqual(r.labels, ['app:shop']);
});

test('type:* labels in the result are ignored (the type goes through the type field)', () => {
  assert.deepStrictEqual(run(ok({ labels: ['type:pentest', 'type:vuln'] })).labels, []);
});

test('app labels only for configured apps; tier labels only 0 to 2; other labels dropped', () => {
  const r = run(ok({ labels: ['app:shop', 'app:evil', 'tier:2', 'tier:9', 'priority:high', '', 5] }));
  assert.deepStrictEqual(r.labels, ['app:shop', 'tier:2']);
  assert.deepStrictEqual(run(ok({ labels: ['app:shop'] }), person(), []).labels, []);
});

test('next must be spec-drafting or fixing and match the type', () => {
  for (const next of ['released', 'building', 'ready-to-release', 'fixing']) {
    const r = run(ok({ next }));
    assert.deepStrictEqual([r.stage, r.untrusted], ['intake', true], next);
  }
});

test('a result that is not a success never advances; no next stays at intake without distrust', () => {
  assert.strictEqual(run(ok({ status: 'needs_human' })).stage, 'intake');
  assert.deepStrictEqual([run(ok({ next: undefined })).stage, run(ok({ next: undefined })).untrusted], ['intake', false]);
});

test('missing or malformed result fields do not throw', () => {
  assert.deepStrictEqual(run({}), { type: 'feature', labels: [], stage: 'intake', untrusted: false, dropped: [] });
  assert.doesNotThrow(() => run({ labels: 'x', outputs: null }, undefined));
});
