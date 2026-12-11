'use strict';
// Ties together the pull requests of one work item (CONTRACTS.md section 11), after the per-repo build legs.
// Each leg leaves pr-<index>.json: {repo, pr_number, pr_url, branch, spec_dir, summary, checks_passed, checks_total}
// when it opened a pull request, or {repo, blocked: true} when it stopped and already reported why. This file reads them, decides the
// final status, and rewrites the siblings block in every pull request body. No gh; REST calls only.

const fs = require('fs');
const path = require('path');

const START = '<!-- factory:siblings -->';
const END = '<!-- /factory:siblings -->';
const LEG_FILE_RE = /^pr-([0-9]+)\.json$/;

// Reads pr-<n>.json files from dir, sorted by n. A missing folder means no legs; an unreadable file counts as blocked.
function readLegs(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  const legs = [];
  for (const name of fs.readdirSync(dir)) {
    const m = LEG_FILE_RE.exec(name);
    if (!m) continue;
    let value;
    try {
      value = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    } catch (e) {
      value = null;
    }
    const ok = value && typeof value === 'object' && !Array.isArray(value);
    legs.push({ ...(ok ? value : { blocked: true }), index: Number(m[1]) });
  }
  return legs.sort((a, b) => a.index - b.index);
}

// {repo: 'acme/shop', pr_number: 12} -> acme/shop#12
function refOf(pr) {
  return `${pr.repo}#${pr.pr_number}`;
}

// The markdown block listing the other pull requests; empty when there are none.
function siblingsBlock(self, prs) {
  const others = prs.filter((p) => refOf(p) !== refOf(self));
  if (others.length === 0) return '';
  const lines = others.map((p) => `- [${refOf(p)}](${p.pr_url})`);
  return [
    START,
    '### Sibling pull requests',
    '',
    'This work item changes several repositories. Merge these together:',
    '',
    ...lines,
    END,
  ].join('\n');
}

// Replaces the siblings block in body, or appends it when the body has none. An empty block removes it.
function withSiblings(body, block) {
  const text = body || '';
  const start = text.indexOf(START);
  const end = start === -1 ? -1 : text.indexOf(END, start);
  if (start !== -1 && end !== -1) {
    const before = text.slice(0, start).replace(/\s+$/, '');
    const after = text.slice(end + END.length).trim();
    return [before, block, after].filter(Boolean).join('\n\n') + '\n';
  }
  if (!block) return text;
  return text.replace(/\s+$/, '') + '\n\n' + block + '\n';
}

// Updates every pull request body that needs it. A failure is a warning: the status update still matters more.
async function linkSiblings({ github, core, prs }) {
  if (prs.length < 2) return;
  for (const pr of prs) {
    const [owner, repo] = pr.repo.split('/');
    try {
      const { data } = await github.rest.pulls.get({ owner, repo, pull_number: Number(pr.pr_number) });
      const body = withSiblings(data.body, siblingsBlock(pr, prs));
      if (body !== (data.body || '')) {
        await github.rest.pulls.update({ owner, repo, pull_number: Number(pr.pr_number), body });
      }
    } catch (e) {
      core.warning(`Could not link ${refOf(pr)}: ${e.message}`);
    }
  }
}

// legs: from readLegs. buildResult: result of the build matrix job. mode: build or revise.
// workingStage: the stage while the agent works (building or fixing). Returns {stage, labels, message, meta, prs}.
// An empty stage means "do not touch the status": every leg that stopped has already said why.
function decide({ legs, buildResult, mode, app, workingStage }) {
  const prs = legs.filter((l) => l.pr_number);
  const blocked = legs.filter((l) => l.blocked);
  const failed = buildResult !== 'success';
  const refs = prs.map(refOf);
  const none = { stage: '', labels: '', message: '', meta: {}, prs: refs };

  if (prs.length === 0) {
    if (blocked.length > 0 || failed) return none;
    return {
      ...none,
      stage: workingStage,
      labels: 'stage:needs-human',
      message: 'No repo needed a change, so no pull request was opened. Check the repo: values in the spec slices.',
    };
  }

  const first = prs[0];
  // A revise updates one pull request; it must not shrink the list written by the first build.
  const meta = {};
  if (mode === 'build') {
    meta.prs = refs;
    meta.branch = first.branch || '';
    if (first.spec_dir) meta.spec_dir = first.spec_dir;
    if (app) meta.app = app;
  } else if (first.branch) {
    meta.branch = first.branch;
  }

  // The proof chip of the board card counts the checks of the first pull request (CONTRACTS.md section 22).
  if (Number.isInteger(first.checks_passed) && Number.isInteger(first.checks_total)) {
    meta.proof = { pr: refOf(first), checks_passed: first.checks_passed, checks_total: first.checks_total };
  }

  const list = prs.map((p) => `- [${refOf(p)}](${p.pr_url})`).join('\n');
  if (blocked.length === 0 && !failed) {
    const message = prs.length === 1
      ? `Pull request ready for review: ${first.pr_url}\n\n${first.summary || ''}`
      : `Pull requests ready for review (drafts until every check passes):\n${list}`;
    return { stage: 'code-review', labels: '', message: message.trim(), meta, prs: refs };
  }
  const message = `Opened ${prs.length} pull request${prs.length === 1 ? '' : 's'}:\n${list}\n\nAt least one other repo needs a person. See the run link and the comments above.`;
  return { stage: workingStage, labels: 'stage:needs-human', message, meta, prs: refs };
}

// Env: LEGS_DIR, BUILD_RESULT, MODE, APP, WORKING_STAGE. Sets outputs stage, labels, message, meta, prs (JSON list of owner/name#number).
async function main({ github, core }) {
  try {
    const { LEGS_DIR, BUILD_RESULT, MODE, APP, WORKING_STAGE } = process.env;
    const legs = readLegs(LEGS_DIR);
    const out = decide({ legs, buildResult: BUILD_RESULT || 'success', mode: MODE || 'build', app: APP || '', workingStage: WORKING_STAGE || 'building' });
    await linkSiblings({ github, core, prs: legs.filter((l) => l.pr_number) });
    core.setOutput('stage', out.stage);
    core.setOutput('labels', out.labels);
    core.setOutput('message', out.message);
    core.setOutput('meta', Object.keys(out.meta).length ? JSON.stringify(out.meta) : '');
    core.setOutput('prs', JSON.stringify(out.prs));
  } catch (e) {
    core.setFailed(e.message);
  }
}

module.exports = { START, END, readLegs, refOf, siblingsBlock, withSiblings, linkSiblings, decide, main };
