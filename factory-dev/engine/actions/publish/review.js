'use strict';
// publish kind `review` (CONTRACTS.md section 13): posts ONE pull request review with event COMMENT.
// The factory never approves its own work, so the event is fixed. Findings whose line is in the diff
// become inline comments; the rest go in the review body.

const proof = require('./proof');

const VERDICTS = ['approve', 'comment', 'request_changes'];
const SEVERITIES = ['low', 'medium', 'high'];
const MAX_BODY = 60000; // GitHub allows 65536 characters
const MAX_COMMENTS = 50;

const HEADLINES = {
  approve: 'Factory review: no problems found. A person still has to approve.',
  comment: 'Factory review: comments, nothing that blocks the merge.',
  request_changes: 'Factory review: changes requested.',
};

// Returns {verdict, reviewBody, findings} from a result.json, or throws with a clear message.
function validateReviewResult(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('result must be a JSON object');
  if (result.status !== 'success') {
    throw new Error(`Nothing to publish: result status is "${result.status}", expected "success"`);
  }
  const outputs = result.outputs && typeof result.outputs === 'object' ? result.outputs : {};
  if (!VERDICTS.includes(outputs.verdict)) {
    throw new Error(`outputs.verdict must be one of ${VERDICTS.join(', ')}, got ${JSON.stringify(outputs.verdict)}`);
  }
  if (typeof outputs.review_body !== 'string' || !outputs.review_body.trim()) {
    throw new Error('outputs.review_body must be a non-empty string');
  }
  if (!Array.isArray(outputs.findings)) throw new Error('outputs.findings must be a list');
  const findings = outputs.findings.map((f, i) => {
    if (!f || typeof f !== 'object' || typeof f.message !== 'string' || !f.message.trim()) {
      throw new Error(`outputs.findings[${i}] needs a message`);
    }
    return {
      path: typeof f.path === 'string' ? f.path : '',
      line: Number.isInteger(f.line) && f.line > 0 ? f.line : null,
      severity: SEVERITIES.includes(f.severity) ? f.severity : 'medium',
      message: f.message.trim(),
    };
  });
  return { verdict: outputs.verdict, reviewBody: outputs.review_body.trim(), findings };
}

// A request_changes verdict with a high severity finding needs a person (adds stage:needs-human).
function needsHuman(verdict, findings) {
  return verdict === 'request_changes' && findings.some((f) => f.severity === 'high');
}

// Returns the set of new-side line numbers a unified-diff patch shows (added and unchanged lines).
function parsePatchLines(patch) {
  const lines = new Set();
  const rows = String(patch || '').split('\n');
  if (rows[rows.length - 1] === '') rows.pop();
  let next = 0;
  let inHunk = false;
  for (const row of rows) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (hunk) {
      next = Number(hunk[1]);
      inHunk = true;
    } else if (!inHunk || row.startsWith('-') || row.startsWith('\\')) {
      continue; // removed line or "\ No newline at end of file"
    } else {
      lines.add(next);
      next += 1;
    }
  }
  return lines;
}

// files: the pulls.listFiles data. Returns Map(path -> Set(line)).
function diffLinesFromFiles(files) {
  const map = new Map();
  for (const f of files || []) {
    if (f && typeof f.filename === 'string' && f.patch) map.set(f.filename, parsePatchLines(f.patch));
  }
  return map;
}

const label = (f) => `**${f.severity}**`;

// Returns {event, body, comments}. diffLines is a Map(path -> Set(line)); an empty map puts every finding in the body.
function buildReview({ verdict, reviewBody, findings, diffLines, runUrl }) {
  const comments = [];
  const rest = [];
  for (const f of findings) {
    const inDiff = f.path && f.line && diffLines.has(f.path) && diffLines.get(f.path).has(f.line);
    if (inDiff && comments.length < MAX_COMMENTS) {
      comments.push({ path: f.path, line: f.line, side: 'RIGHT', body: `${label(f)}: ${f.message}` });
    } else {
      rest.push(f);
    }
  }
  const parts = [`**${HEADLINES[verdict]}**`, '', reviewBody];
  if (rest.length) {
    parts.push('', '### Findings');
    for (const f of rest) {
      const where = f.path ? ` \`${f.path}${f.line ? `:${f.line}` : ''}\`` : '';
      parts.push(`- ${label(f)}${where}: ${f.message}`);
    }
  }
  if (comments.length) parts.push('', `${comments.length} more finding(s) are inline comments on the diff.`);
  if (runUrl) parts.push('', `[Run details](${runUrl})`);
  let body = parts.join('\n');
  if (body.length > MAX_BODY) body = body.slice(0, MAX_BODY - 20) + '\n\n(truncated)';
  return { event: 'COMMENT', body, comments };
}

// "owner/name" -> {owner, repo}; empty -> fallback (the context repo).
function resolveRepo(value, fallback) {
  if (!value) return { owner: fallback.owner, repo: fallback.repo };
  const m = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/.exec(String(value));
  if (!m) throw new Error(`repo must look like owner/name, got "${value}"`);
  return { owner: m[1], repo: m[2] };
}

async function publishReview({ github, context, core, result, issue, env }) {
  const { verdict, reviewBody, findings } = validateReviewResult(result);
  if (!/^[1-9][0-9]*$/.test(String(env.pr || ''))) throw new Error(`pr must be a positive integer, got "${env.pr}"`);
  const repo = resolveRepo(env.repo, context.repo);
  const pull_number = Number(env.pr);

  const pr = (await github.rest.pulls.get({ ...repo, pull_number })).data;
  if (pr.state !== 'open') throw new Error(`PR #${pull_number} is ${pr.state}; nothing to review`);
  const files = await github.paginate(github.rest.pulls.listFiles, { ...repo, pull_number, per_page: 100 });

  const runUrl = context.runId ? `${context.serverUrl || 'https://github.com'}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}` : '';
  const make = (diffLines) => buildReview({ verdict, reviewBody, findings, diffLines, runUrl });
  let review = make(diffLinesFromFiles(files));
  const send = (r) =>
    github.rest.pulls.createReview({ ...repo, pull_number, commit_id: pr.head.sha, event: r.event, body: r.body, comments: r.comments });

  let posted;
  try {
    posted = await send(review);
  } catch (e) {
    // GitHub rejects the whole review when one inline position is wrong; post it again with everything in the body.
    if (e.status !== 422 || review.comments.length === 0) throw e;
    core.info(`Inline comments rejected (${e.message}); posting the findings in the review body`);
    review = make(new Map());
    posted = await send(review);
  }

  // The verdict also goes into the proof block of the pull request body (CONTRACTS.md section 22). A failure only warns.
  const counted = `${findings.length} finding${findings.length === 1 ? '' : 's'}`;
  try {
    await proof.appendToPr({ github, ...repo, pull_number, key: 'review', line: `Factory review: ${verdict}, ${counted}${runUrl ? ` ([run](${runUrl}))` : ''}` });
  } catch (e) {
    core.warning(`Could not add the review verdict to the proof block: ${e.message}`);
  }

  const high = needsHuman(verdict, findings);
  core.setOutput('pr_number', String(pull_number));
  core.setOutput('pr_url', pr.html_url);
  core.setOutput('branch', pr.head.ref);
  core.setOutput('review_id', String(posted.data.id));
  core.setOutput('verdict', verdict);
  core.setOutput('needs_human', high ? 'true' : 'false');
  core.info(`Review of #${pull_number} posted as COMMENT: ${verdict}, ${review.comments.length} inline, ${findings.length - review.comments.length} in body (work item #${issue})`);
}

module.exports = {
  validateReviewResult,
  needsHuman,
  parsePatchLines,
  diffLinesFromFiles,
  buildReview,
  resolveRepo,
  publishReview,
};
