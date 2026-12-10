'use strict';
// Opens or updates ONE pull request from a branch the factory owns (CONTRACTS.md section 40). Shared by the ladder and the learnings.
// Idempotent: the branch is rewritten only when a file differs, the pull request is created once and its text updated only
// when it differs. Never merges, never approves. Works with the built-in token (the files are not workflow files).

const text = (res) => (res && res.data && res.data.content ? Buffer.from(res.data.content, 'base64').toString('utf8') : null);

async function fileAt(github, repo, filePath, ref) {
  try {
    const res = await github.rest.repos.getContent({ ...repo, path: filePath, ref });
    return Array.isArray(res.data) ? null : text(res);
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

async function headOf(github, repo, branch) {
  try {
    return (await github.rest.git.getRef({ ...repo, ref: `heads/${branch}` })).data.object.sha;
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

// files: [{path, content}]. Returns {number, url, created, branch_written, body_updated}.
async function propose({ github, repo, base, branch, files, title, body, message }) {
  const baseSha = await headOf(github, repo, base);
  if (!baseSha) throw new Error(`Branch ${base} not found`);
  const have = await headOf(github, repo, branch);
  let same = Boolean(have);
  if (have) for (const f of files) if ((await fileAt(github, repo, f.path, branch)) !== f.content) same = false;
  let written = false;
  if (!same) {
    const baseTree = (await github.rest.git.getCommit({ ...repo, commit_sha: baseSha })).data.tree.sha;
    const tree = await github.rest.git.createTree({
      ...repo, base_tree: baseTree, tree: files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', content: f.content })),
    });
    const commit = await github.rest.git.createCommit({ ...repo, message, tree: tree.data.sha, parents: [baseSha] });
    if (have) await github.rest.git.updateRef({ ...repo, ref: `heads/${branch}`, sha: commit.data.sha, force: true });
    else await github.rest.git.createRef({ ...repo, ref: `refs/heads/${branch}`, sha: commit.data.sha });
    written = true;
  }
  const open = await github.rest.pulls.list({ ...repo, state: 'open', head: `${repo.owner}:${branch}`, per_page: 5 });
  const existing = open.data[0];
  if (!existing) {
    const made = await github.rest.pulls.create({ ...repo, title, body, head: branch, base });
    return { number: made.data.number, url: made.data.html_url, created: true, branch_written: written, body_updated: false };
  }
  let updated = false;
  if (existing.body !== body || existing.title !== title) {
    await github.rest.pulls.update({ ...repo, pull_number: existing.number, title, body });
    updated = true;
  }
  return { number: existing.number, url: existing.html_url, created: false, branch_written: written, body_updated: updated };
}

// Closes open pull requests from branches under `prefix` that are not in `keep` (branch names), with a comment saying why.
async function closeStale({ github, repo, prefix, keep, comment }) {
  const open = await github.rest.pulls.list({ ...repo, state: 'open', per_page: 100 });
  const closed = [];
  for (const pr of open.data) {
    const ref = pr.head && pr.head.ref;
    if (!ref || !ref.startsWith(prefix) || keep.includes(ref)) continue;
    await github.rest.issues.createComment({ ...repo, issue_number: pr.number, body: comment });
    await github.rest.pulls.update({ ...repo, pull_number: pr.number, state: 'closed' });
    closed.push(pr.number);
  }
  return closed;
}

module.exports = { fileAt, headOf, propose, closeStale };
