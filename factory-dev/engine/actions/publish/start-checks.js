'use strict';
// Starts review and verify on the pull requests a build or fix leg opened or updated (TRUST-FIRST.md, "PRs it opens don't
// start other workflows"). With the built-in token, GitHub does not run pull_request workflows for a pull request the
// workflow token opened or pushed to (the runs show as action_required), so the engine dispatches them itself; with a
// client identity the pull_request trigger already runs them, and the workflow step is skipped. Only pull requests in
// this repository: the built-in token cannot dispatch elsewhere. A failed dispatch warns and never fails the job.

const WORKFLOWS = ['factory-review.yml', 'factory-verify.yml'];
const REF_RE = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#([1-9][0-9]{0,8})$/;

// ['acme/shop#12', 'acme/web#3'], 'acme/shop' -> [{workflow, pr: '12'}, ...] for this repository only, without duplicates.
function plan(prs, repo) {
  const out = [];
  const seen = new Set();
  for (const ref of Array.isArray(prs) ? prs : []) {
    const m = REF_RE.exec(String(ref));
    if (!m || m[1].toLowerCase() !== String(repo).toLowerCase() || seen.has(m[2])) continue;
    seen.add(m[2]);
    for (const workflow of WORKFLOWS) out.push({ workflow, pr: m[2] });
  }
  return out;
}

// Env: PRS (JSON list of owner/name#number), GITHUB_REPOSITORY.
async function main({ github, core }) {
  let prs = [];
  try {
    prs = JSON.parse(process.env.PRS || '[]');
  } catch (e) {
    core.warning(`start-checks: PRS is not JSON: ${e.message}`);
    return;
  }
  const repo = process.env.GITHUB_REPOSITORY || '';
  const [owner, name] = repo.split('/');
  const runs = plan(prs, repo);
  if (!runs.length) return;
  let ref;
  try {
    ref = (await github.rest.repos.get({ owner, repo: name })).data.default_branch;
  } catch (e) {
    core.warning(`start-checks: could not read the default branch: ${e.message}`);
    return;
  }
  for (const { workflow, pr } of runs) {
    try {
      await github.rest.actions.createWorkflowDispatch({ owner, repo: name, workflow_id: workflow, ref, inputs: { pr, repo: '' } });
      core.info(`Dispatched ${workflow} for #${pr}`);
    } catch (e) {
      core.warning(`Could not dispatch ${workflow} for #${pr}: ${e.message}. Start it by hand: Actions, ${workflow}, Run workflow.`);
    }
  }
}

module.exports = { WORKFLOWS, plan, main };
