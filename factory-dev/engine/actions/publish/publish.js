'use strict';
// Publishes a bundle result (CONTRACTS.md sections 8 and 8.1): kinds spec-pr and code-pr.
// Files go through the Git data API (blobs, tree, commit, ref); no git push, no gh.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const proof = require('./proof');

const SPEC_DIR_RE = /^specs\/[0-9]{4}-[a-z0-9-]+$/;
const MAX_FILES = 50;
const MAX_FILE_BYTES = 1024 * 1024;

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

// "owner/name" -> {owner, repo}; empty means the repository the workflow runs in.
function targetRepo(context, input) {
  if (!input) return context.repo;
  if (!REPO_RE.test(input) || input.split('/').some((part) => /^\.+$/.test(part))) throw new Error(`repo must look like owner/name, got "${input}"`);
  const [owner, repo] = input.split('/');
  return { owner, repo };
}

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
  const repo = targetRepo(context, env.repo);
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

// ---- code-pr (CONTRACTS.md section 8.1) ----

const MAX_CODE_FILES = 300;
const MAX_CODE_FILE_BYTES = 5 * 1024 * 1024;
const MAX_PR_BODY = 50000;
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const BRANCH_MOVED = 'branch moved; re-run revise from the latest branch head';

// "Fix the Coupon bug!" -> "fix-the-coupon-bug"
function slugify(text) {
  const slug = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return slug || 'change';
}

// SLUG env first, then outputs.slug, then the title. An explicit value must already be a valid slug.
function pickSlug(envSlug, outputSlug, title) {
  for (const value of [envSlug, outputSlug]) {
    if (value === undefined || value === null || value === '') continue;
    if (typeof value !== 'string' || value.length > 50 || !SLUG_RE.test(value)) {
      throw new Error(`Invalid slug ${JSON.stringify(value)}: use lowercase letters, digits and single dashes (max 50)`);
    }
    return value;
  }
  return slugify(title);
}

const PREFIX_RE = /^[a-z][a-z0-9-]{0,19}$/;

// factory/<issue>-<slug>; the prefix is "qa" for the starter hidden tests in the holdout repo (CONTRACTS.md section 19).
function codeBranch(issue, slug, prefix) {
  const p = prefix || 'factory';
  if (!PREFIX_RE.test(p)) throw new Error(`Invalid branch prefix ${JSON.stringify(p)}: use lowercase letters, digits and dashes (max 20)`);
  return `${p}/${issue}-${slug}`;
}

// ref is how the work item is written outside the factory repo ("owner/factory#12"); default "#12".
function codePrTitle(type, title, issue, ref) {
  const t = typeof type === 'string' && /^[a-z][a-z-]{0,19}$/.test(type) ? type : 'feature';
  return `${t}: ${title} (${ref || `#${issue}`})`;
}

// proofBlock: the `## Proof` section from proof.js (CONTRACTS.md section 22); it comes before the "Part of" line.
function codePrBody({ issue, prBody, summary, ref, proofBlock }) {
  const parts = [];
  if (typeof prBody === 'string' && prBody.trim()) parts.push(prBody.trim().slice(0, MAX_PR_BODY));
  if (summary) parts.push(summary);
  if (proofBlock) parts.push(proofBlock);
  parts.push(`Part of ${ref || `#${issue}`}`);
  return parts.join('\n\n') + '\n';
}

// Parses `git status --porcelain -z -uall` output into [{path, deleted}] sorted by path.
// Entries are "XY path\0"; a rename or copy is "XY new\0old\0". A rename removes the old path.
function parsePorcelain(output) {
  const parts = String(output || '').split('\0');
  const byPath = new Map();
  let i = 0;
  while (i < parts.length) {
    const entry = parts[i++];
    if (entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const file = entry.slice(3);
    if (x === '!' || y === '!') continue; // ignored files
    if (x === 'R' || y === 'R' || x === 'C' || y === 'C') {
      const original = parts[i++];
      if ((x === 'R' || y === 'R') && original) byPath.set(original, { path: original, deleted: true });
    }
    byPath.set(file, { path: file, deleted: x === 'D' || y === 'D' });
  }
  return [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
}

// False for .claude/ and the root .mcp.json (the runner deletes both before an agent runs, so a tracked copy would show as deleted), .git, absolute paths and anything that leaves the workspace.
function isPublishablePath(p) {
  if (!p || p.startsWith('/') || p.includes('\\') || p.includes('\0')) return false;
  const segments = p.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..' || s === '.git')) return false;
  if (segments[0] === '.claude') return false;
  if (p === '.mcp.json') return false;
  if (segments[0] === '.factory-spec') return false; // read-only copy of the spec for a build in another repo (CONTRACTS.md section 11)
  return true;
}

function git(workspace, args) {
  return execFileSync('git', args, { cwd: workspace, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

// Returns [{path, deleted, mode?, content?}]; content is a Buffer. Throws "bundle produced no changes" when empty.
function collectChanges(workspace, parentSha) {
  let top;
  let head;
  let output;
  try {
    top = fs.realpathSync(git(workspace, ['rev-parse', '--show-toplevel']).trim());
    head = git(workspace, ['rev-parse', 'HEAD']).trim();
    output = git(workspace, ['status', '--porcelain', '-z', '-uall']);
  } catch (e) {
    throw new Error(`Cannot read the workspace changes with git: ${e.message}`);
  }
  if (top !== fs.realpathSync(workspace)) throw new Error('The workspace must be the root of the git repository');
  if (head !== parentSha) {
    throw new Error(`Workspace HEAD ${head} is not PARENT_SHA ${parentSha}; the bundle must leave its changes uncommitted`);
  }

  const changes = parsePorcelain(output).filter((c) => isPublishablePath(c.path));
  if (changes.length === 0) throw new Error('bundle produced no changes');
  if (changes.length > MAX_CODE_FILES) throw new Error(`More than ${MAX_CODE_FILES} changed files`);

  for (const c of changes) {
    if (c.deleted) continue;
    const abs = path.join(workspace, ...c.path.split('/'));
    let st;
    try {
      st = fs.lstatSync(abs);
    } catch (e) {
      throw new Error(`Changed file ${c.path} is missing from the workspace`);
    }
    if (st.isSymbolicLink()) {
      c.mode = '120000';
      c.content = Buffer.from(fs.readlinkSync(abs));
    } else if (st.isFile()) {
      if (st.size > MAX_CODE_FILE_BYTES) throw new Error(`${c.path} is larger than 5 MB`);
      c.mode = st.mode & 0o111 ? '100755' : '100644';
      c.content = fs.readFileSync(abs);
    } else {
      throw new Error(`${c.path} is not a regular file`); // for example a submodule or a folder
    }
  }
  return changes;
}

async function publishCodePr({ github, context, core, result, issue, env }) {
  const repo = targetRepo(context, env.repo);
  // In another repository a bare #12 would point at that repository's own issue 12.
  const sameRepo = repo.owner.toLowerCase() === context.repo.owner.toLowerCase() && repo.repo.toLowerCase() === context.repo.repo.toLowerCase();
  const ref = sameRepo ? '' : `${context.repo.owner}/${context.repo.repo}#${issue}`;
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('result must be a JSON object');
  if (result.status !== 'success') {
    throw new Error(`Nothing to publish: result status is "${result.status}", expected "success"`);
  }
  if (!/^[0-9a-f]{40}$/.test(env.parentSha || '')) {
    throw new Error('PARENT_SHA is required: the 40-character workspace HEAD the bundle started from');
  }
  const outputs = result.outputs && typeof result.outputs === 'object' ? result.outputs : {};
  const title = outputs.title || env.title || 'work item';
  const slug = pickSlug(env.slug, outputs.slug, title);
  const branch = codeBranch(issue, slug, env.branchPrefix);
  const prTitle = codePrTitle(env.type, title, issue, ref);

  // Nothing is written to GitHub until the changes are known to be valid.
  const changes = collectChanges(env.workspace, env.parentSha);
  const base = env.base || (await github.rest.repos.get({ ...repo })).data.default_branch;

  const parent = await github.rest.git.getCommit({ ...repo, commit_sha: env.parentSha });
  const tree = [];
  for (const c of changes) {
    if (c.deleted) {
      tree.push({ path: c.path, mode: '100644', type: 'blob', sha: null });
      continue;
    }
    const blob = await github.rest.git.createBlob({ ...repo, content: c.content.toString('base64'), encoding: 'base64' });
    tree.push({ path: c.path, mode: c.mode, type: 'blob', sha: blob.data.sha });
  }
  const newTree = await github.rest.git.createTree({ ...repo, base_tree: parent.data.tree.sha, tree });
  const commit = await github.rest.git.createCommit({
    ...repo,
    message: prTitle,
    tree: newTree.data.sha,
    parents: [env.parentSha],
  });

  // Never force: if the branch moved since the bundle started, a person or another run changed it.
  try {
    if (await refExists(github, repo, `heads/${branch}`)) {
      await github.rest.git.updateRef({ ...repo, ref: `heads/${branch}`, sha: commit.data.sha, force: false });
    } else {
      await github.rest.git.createRef({ ...repo, ref: `refs/heads/${branch}`, sha: commit.data.sha });
    }
  } catch (e) {
    if (e.status === 422) throw new Error(BRANCH_MOVED);
    throw e;
  }

  // Rewritten on each publish: the checks of this run. The review and verify lines are added again for the new head.
  const server = context.serverUrl || 'https://github.com';
  const receipt = context.runId ? proof.receiptPath(issue, context.runId) : '';
  const proofBlock = proof.proofBlock({
    result,
    runUrl: context.runId ? `${server}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}` : '',
    receipt,
    receiptUrl: receipt ? `${server}/${context.repo.owner}/${context.repo.repo}/blob/factory-data/${receipt}` : '',
  });
  const pr = await openOrUpdatePr({
    github,
    repo,
    base,
    branch,
    title: prTitle,
    body: codePrBody({ issue, prBody: outputs.pr_body, summary: result.summary, ref, proofBlock }),
    draft: env.draft,
  });

  core.setOutput('pr_number', String(pr.number));
  core.setOutput('pr_url', pr.html_url);
  core.setOutput('branch', branch);
  core.info(`Code PR ${repo.owner}/${repo.repo}#${pr.number} on ${branch}: ${pr.html_url} (${changes.length} files)`);
}

const KINDS = { 'spec-pr': publishSpecPr, 'code-pr': publishCodePr, review: require('./review').publishReview };

async function main({ github, context, core }) {
  try {
    const { RESULT, KIND, ISSUE, TITLE, BASE, DRAFT, GITHUB_WORKSPACE, WORKSPACE, PARENT_SHA, SLUG, TYPE, REPO, PR, BRANCH_PREFIX } = process.env;
    const handler = KINDS[KIND || 'spec-pr'];
    if (!handler) throw new Error(`Unknown kind "${KIND}". Supported: ${Object.keys(KINDS).join(', ')}`);
    if (!/^[1-9][0-9]*$/.test(ISSUE || '')) throw new Error(`issue must be a positive integer, got "${ISSUE}"`);
    if (!['true', 'false', '', undefined].includes(DRAFT)) throw new Error(`draft must be true or false, got "${DRAFT}"`);
    if (!RESULT) throw new Error('result path is required');
    // WORKSPACE is the folder to publish from (a checked-out target repo); GITHUB_WORKSPACE is the default.
    const workspace = WORKSPACE || GITHUB_WORKSPACE || process.cwd();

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
      env: {
        workspace,
        title: TITLE || '',
        base: BASE || '',
        draft: DRAFT === 'true',
        parentSha: PARENT_SHA || '',
        slug: SLUG || '',
        branchPrefix: BRANCH_PREFIX || '',
        type: TYPE || '',
        repo: REPO || '',
        pr: PR || '',
      },
    });
  } catch (e) {
    core.setFailed(e.message);
  }
}

module.exports = {
  targetRepo,
  validateResult,
  branchFor,
  prTitle,
  prBody,
  listSpecFiles,
  slugify,
  pickSlug,
  codeBranch,
  codePrTitle,
  codePrBody,
  parsePorcelain,
  isPublishablePath,
  collectChanges,
  main,
};
