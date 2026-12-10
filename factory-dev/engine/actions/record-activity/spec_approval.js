'use strict';
// Who approved the merged spec pull request of a work item: the data behind ISO 27001 A 8.25 on a build receipt
// (CONTRACTS.md section 14). Reads only; the built-in token is enough (pull requests: read on the factory repo).
//
// An approver is a person whose latest review of the pull request is APPROVED and was made on the commit that was merged
// (a later push makes an earlier approval stale), who is not the author and not a bot. Nobody found means an empty list,
// which the control rules read as "not approved": nothing is claimed that the data does not show.

const SPEC_BRANCH_RE = /^spec\/[1-9][0-9]*-[a-z0-9]+(?:-[a-z0-9]+)*$/;

// reviews: the pull request's reviews as the API returns them. Returns sorted lowercase-insensitive unique logins.
function approversOf(reviews, author, headSha) {
  const latest = new Map();
  const sorted = [...(Array.isArray(reviews) ? reviews : [])].sort((a, b) => String(a.submitted_at || '').localeCompare(String(b.submitted_at || '')));
  for (const r of sorted) {
    const login = r && r.user && typeof r.user.login === 'string' ? r.user.login : '';
    if (!login || (r.user.type && r.user.type !== 'User')) continue;
    // COMMENTED does not change an earlier verdict; the others replace it.
    if (['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)) latest.set(login.toLowerCase(), { login, review: r });
  }
  const names = [];
  for (const { login, review } of latest.values()) {
    if (review.state !== 'APPROVED') continue;
    if (headSha && review.commit_id !== headSha) continue;
    if (author && login.toLowerCase() === String(author).toLowerCase()) continue;
    names.push(login);
  }
  return names.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

// meta: the status comment's metadata ({spec_pr, spec_branch}). specBranch: the branch the run was started with (may be '').
// Returns {pr, approvers} or null when the merged spec pull request cannot be found.
async function specApproval({ github, repo, meta, specBranch }) {
  const m = meta && typeof meta === 'object' ? meta : {};
  let pr = null;
  if (Number.isInteger(m.spec_pr) && m.spec_pr > 0) {
    pr = (await github.rest.pulls.get({ ...repo, pull_number: m.spec_pr })).data;
  } else {
    const branch = [specBranch, m.spec_branch].find((b) => typeof b === 'string' && SPEC_BRANCH_RE.test(b));
    if (!branch) return null;
    const found = await github.rest.pulls.list({ ...repo, state: 'all', head: `${repo.owner}:${branch}`, per_page: 10 });
    pr = found.data.find((p) => p.merged_at) || null;
  }
  if (!pr || !pr.merged_at) return null;
  const reviews = await github.paginate(github.rest.pulls.listReviews, { ...repo, pull_number: pr.number, per_page: 100 });
  return { pr: pr.number, approvers: approversOf(reviews, pr.user && pr.user.login, pr.head && pr.head.sha) };
}

module.exports = { approversOf, specApproval };
