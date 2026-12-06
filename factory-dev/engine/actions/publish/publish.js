'use strict';
// Publishes a bundle result (CONTRACTS.md section 8). Only kind spec-pr for now.
// Files go through the Git data API (blobs, tree, commit, ref); no git push, no gh.

const fs = require('fs');
const path = require('path');

const SPEC_DIR_RE = /^specs\/[0-9]{4}-[a-z0-9-]+$/;
const MAX_FILES = 50;
const MAX_FILE_BYTES = 1024 * 1024;

// result: parsed result.json. Returns the spec dir, or throws with a clear message.
function validateResult(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new Error('result must be a JSON object');
  }
  if (result.status !== 'success') {
    throw new Error(`Nothing to publish: result status is "${result.status}", expected "success"`);
  }
  const specDir = result.outputs && result.outputs.spec_dir;
  if (typeof specDir !== 'string' || !SPEC_DIR_RE.test(specDir)) {
    throw new Error(`outputs.spec_dir must match ${SPEC_DIR_RE.source}, got ${JSON.stringify(specDir)}`);
  }
  return specDir;
}

// specs/0042-coupons -> spec/12-coupons
function branchFor(issue, specDir) {
  if (!SPEC_DIR_RE.test(specDir)) throw new Error(`Invalid spec dir "${specDir}"`);
  const slug = specDir.slice('specs/'.length + 5); // skip "0042-"
  return `spec/${issue}-${slug}`;
}

function prTitle(title, issue) {
  return `Spec: ${title} (#${issue})`;
}

function prBody({ issue, summary, files }) {
  const list = files.map((f) => `- \`${f}\``).join('\n');
  return [
    `Spec for #${issue}`,
    '',
    summary || '',
    '',
    '### Files',
    '',
    list,
    '',
    '**Merging this PR approves the spec (gate 1).** Review the files, comment on anything unclear, and merge when it is right.',
    '',
  ].join('\n');
}

// Returns [{path: 'specs/0042-x/a.md', abs}] sorted by path, for every file under workspace/specDir.
// Rejects symlinks, too many files and large files.
function listSpecFiles(root, specDir) {
  const top = path.join(root, specDir);
  let st;
  try {
    st = fs.lstatSync(top);
  } catch (e) {
    throw new Error(`Spec folder ${specDir} does not exist in the workspace`);
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${specDir} must be a real folder`);

  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (entry.isSymbolicLink()) throw new Error(`Symlinks are not allowed: ${rel}`);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile()) {
        const size = fs.statSync(abs).size;
        if (size > MAX_FILE_BYTES) throw new Error(`${rel} is larger than 1 MB`);
        files.push({ path: rel, abs });
        if (files.length > MAX_FILES) throw new Error(`More than ${MAX_FILES} files under ${specDir}`);
      }
    }
  };
  walk(top);
  if (files.length === 0) throw new Error(`No files under ${specDir}`);
  return files.sort((a, b) => (a.path < b.path ? -1 : 1));
}

async function refExists(github, repo, ref) {
  try {
    await github.rest.git.getRef({ ...repo, ref });
    return true;
  } catch (e) {
    if (e.status === 404) return false;
    throw e;
  }
}

// Commits files on top of the base branch head and points the branch at the commit.
async function commitFiles({ github, repo, base, branch, files, message }) {
  const baseRef = await github.rest.git.getRef({ ...repo, ref: `heads/${base}` });
  const baseCommit = await github.rest.git.getCommit({ ...repo, commit_sha: baseRef.data.object.sha });

  const tree = [];
  for (const f of files) {
    const blob = await github.rest.git.createBlob({
      ...repo,
      content: fs.readFileSync(f.abs).toString('base64'),
      encoding: 'base64',
    });
    tree.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.data.sha });
  }
  const newTree = await github.rest.git.createTree({ ...repo, base_tree: baseCommit.data.tree.sha, tree });
  const commit = await github.rest.git.createCommit({
    ...repo,
    message,
    tree: newTree.data.sha,
    parents: [baseRef.data.object.sha],
  });

  if (await refExists(github, repo, `heads/${branch}`)) {
    await github.rest.git.updateRef({ ...repo, ref: `heads/${branch}`, sha: commit.data.sha, force: true });
  } else {
    await github.rest.git.createRef({ ...repo, ref: `refs/heads/${branch}`, sha: commit.data.sha });
  }
}

// Updates the open PR for the branch or opens a new one. Returns the PR data.
async function openOrUpdatePr({ github, repo, base, branch, title, body, draft }) {
  const open = await github.rest.pulls.list({ ...repo, state: 'open', head: `${repo.owner}:${branch}` });
  if (open.data.length > 0) {
    const pr = open.data[0];
    await github.rest.pulls.update({ ...repo, pull_number: pr.number, body });
    return pr;
  }
  const created = await github.rest.pulls.create({ ...repo, title, head: branch, base, body, draft });
  return created.data;
}

// One handler per kind. Add later kinds here.
async function publishSpecPr({ github, context, core, result, issue, env }) {
  const repo = context.repo;
  const specDir = validateResult(result);
  const files = listSpecFiles(env.workspace, specDir);
  const branch = branchFor(issue, specDir);
  const title = (result.outputs && result.outputs.title) || env.title || 'work item';

  const base = env.base || (await github.rest.repos.get({ ...repo })).data.default_branch;
  await commitFiles({
    github,
    repo,
    base,
    branch,
    files,
    message: `Spec for #${issue}: ${title}`,
  });
  const pr = await openOrUpdatePr({
    github,
    repo,
    base,
    branch,
    title: prTitle(title, issue),
    body: prBody({ issue, summary: result.summary, files: files.map((f) => f.path) }),
    draft: env.draft,
  });

  core.setOutput('pr_number', String(pr.number));
  core.setOutput('pr_url', pr.html_url);
  core.setOutput('branch', branch);
  core.info(`Spec PR #${pr.number} on ${branch}: ${pr.html_url}`);
}

const KINDS = { 'spec-pr': publishSpecPr };

async function main({ github, context, core }) {
  try {
    const { RESULT, KIND, ISSUE, TITLE, BASE, DRAFT, GITHUB_WORKSPACE } = process.env;
    const handler = KINDS[KIND || 'spec-pr'];
    if (!handler) throw new Error(`Unknown kind "${KIND}". Supported: ${Object.keys(KINDS).join(', ')}`);
    if (!/^[1-9][0-9]*$/.test(ISSUE || '')) throw new Error(`issue must be a positive integer, got "${ISSUE}"`);
    if (!['true', 'false', '', undefined].includes(DRAFT)) throw new Error(`draft must be true or false, got "${DRAFT}"`);
    if (!RESULT) throw new Error('result path is required');
    const workspace = GITHUB_WORKSPACE || process.cwd();

    let result;
    try {
      result = JSON.parse(fs.readFileSync(path.resolve(workspace, RESULT), 'utf8'));
    } catch (e) {
      throw new Error(`Cannot read result file ${RESULT}: ${e.message}`);
    }
    await handler({
      github,
      context,
      core,
      result,
      issue: Number(ISSUE),
      env: { workspace, title: TITLE || '', base: BASE || '', draft: DRAFT === 'true' },
    });
  } catch (e) {
    core.setFailed(e.message);
  }
}

module.exports = { validateResult, branchFor, prTitle, prBody, listSpecFiles, main };
