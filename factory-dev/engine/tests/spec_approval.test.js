'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { approversOf, specApproval } = require(path.join(__dirname, '..', 'actions', 'record-activity', 'spec_approval.js'));
const { buildReceipt } = require(path.join(__dirname, '..', 'actions', 'record-activity', 'record_activity.js'));

const HEAD = 'a'.repeat(40);
const rev = (login, state, at, commit = HEAD, type = 'User') => ({ user: { login, type }, state, submitted_at: at, commit_id: commit });

test('approversOf takes the latest verdict per person, on the merged commit, never the author or a bot', () => {
  const reviews = [
    rev('Ann', 'APPROVED', '2026-12-01T10:00:00Z'),
    rev('bob', 'APPROVED', '2026-12-01T10:05:00Z'),
    rev('bob', 'CHANGES_REQUESTED', '2026-12-01T10:10:00Z'),
    rev('cy', 'APPROVED', '2026-12-01T10:15:00Z'),
    rev('cy', 'COMMENTED', '2026-12-01T10:20:00Z'),
    rev('dee', 'APPROVED', '2026-12-01T10:25:00Z', 'b'.repeat(40)),
    rev('author', 'APPROVED', '2026-12-01T10:30:00Z'),
    rev('ci-bot', 'APPROVED', '2026-12-01T10:35:00Z', HEAD, 'Bot'),
  ];
  assert.deepStrictEqual(approversOf(reviews, 'Author', HEAD), ['Ann', 'cy']);
  assert.deepStrictEqual(approversOf([], 'x', HEAD), []);
  assert.deepStrictEqual(approversOf(undefined, 'x', HEAD), []);
});

function fakeGithub({ pulls = {}, list = [], reviews = [] } = {}) {
  const calls = [];
  const github = {
    rest: {
      pulls: {
        get: async (p) => { calls.push(['get', p.pull_number]); return { data: pulls[p.pull_number] }; },
        list: async (p) => { calls.push(['list', p.head]); return { data: list }; },
        listReviews: 'listReviews',
      },
    },
    paginate: async (fn, p) => { calls.push(['reviews', p.pull_number]); return reviews; },
  };
  return { github, calls };
}
const REPO = { owner: 'o', repo: 'r' };
const MERGED = { number: 7, merged_at: '2026-12-02T00:00:00Z', user: { login: 'author' }, head: { sha: HEAD } };

test('specApproval reads the pull request named in the status metadata', async () => {
  const { github, calls } = fakeGithub({ pulls: { 7: MERGED }, reviews: [rev('ann', 'APPROVED', '2026-12-01T10:00:00Z')] });
  assert.deepStrictEqual(await specApproval({ github, repo: REPO, meta: { spec_pr: 7 }, specBranch: '' }), { pr: 7, approvers: ['ann'] });
  assert.deepStrictEqual(calls, [['get', 7], ['reviews', 7]]);
});

test('specApproval finds the merged pull request by the spec branch when the metadata has no number', async () => {
  const { github, calls } = fakeGithub({ list: [{ number: 5, merged_at: null }, MERGED], reviews: [rev('ann', 'APPROVED', '2026-12-01T10:00:00Z')] });
  assert.deepStrictEqual(await specApproval({ github, repo: REPO, meta: {}, specBranch: 'spec/12-coupons' }), { pr: 7, approvers: ['ann'] });
  assert.deepStrictEqual(calls[0], ['list', 'o:spec/12-coupons']);
});

test('specApproval returns null when nothing is merged or the branch is not a spec branch', async () => {
  const unmerged = fakeGithub({ pulls: { 7: { ...MERGED, merged_at: null } } });
  assert.strictEqual(await specApproval({ github: unmerged.github, repo: REPO, meta: { spec_pr: 7 } }), null);
  const none = fakeGithub({ list: [] });
  assert.strictEqual(await specApproval({ github: none.github, repo: REPO, meta: {}, specBranch: 'spec/12-coupons' }), null);
  assert.strictEqual(await specApproval({ github: none.github, repo: REPO, meta: { spec_branch: 'feature/x' }, specBranch: '../x' }), null);
  assert.deepStrictEqual(none.calls.filter((c) => c[0] === 'list').length, 1);
});

test('a merged pull request without approvals gives an empty list, which does not claim A 8.25', async () => {
  const { github } = fakeGithub({ pulls: { 7: MERGED }, reviews: [rev('author', 'APPROVED', '2026-12-01T10:00:00Z')] });
  const sa = await specApproval({ github, repo: REPO, meta: { spec_pr: 7 } });
  assert.deepStrictEqual(sa, { pr: 7, approvers: [] });
  const fields = { repo: 'o/r', pr: 3, parent_sha: 'p', head_sha: 'h', checks: [{ name: 't', passed: true }], spec_approval: sa };
  const none = buildReceipt({ issue: 12, runUrl: 'https://x/run/1', createdAt: '2026-12-07T10:00:00.000Z', fields });
  assert.ok(!none.controls.some((c) => c.id === 'ISO27001-A.8.25'));
  const some = buildReceipt({ issue: 12, runUrl: 'https://x/run/1', createdAt: '2026-12-07T10:00:00.000Z', fields: { ...fields, spec_approval: { pr: 7, approvers: ['ann'] } } });
  assert.ok(some.controls.some((c) => c.id === 'ISO27001-A.8.25'));
});
