'use strict';
// The fixed /factory comment grammar and what each verb does (CONTRACTS.md section 43, ADR-041).
//
//   /factory <verb> [arg]        first line of the comment only; everything after the first line is ignored
//
// Nothing here runs a shell or a model: a comment is cut into a verb and one validated argument, and the verb maps to one
// existing engine workflow (workflow_dispatch) with inputs this file builds from numbers it has checked. Free text in
// a comment is never read, so it cannot steer anything. Feedback for a revise belongs in the pull request's review comments.

const MAX_LINE = 200;          // a longer first line is refused, not trimmed
const ISSUE_ARG = /^#?([1-9][0-9]{0,8})$/;
const REASON_ARG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?$/;
const FACTORY_BRANCH = /^factory\/([1-9][0-9]*)-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FIX_TYPES = ['bug', 'vuln', 'pentest'];
const STOP_VARIABLE = 'FACTORY_STOP';

// verb -> {arg: 'issue' | 'reason' | null, summary}. `needs` is the identity need (identity action) beyond the built-in token.
const VERBS = {
  spec: { arg: 'issue', summary: '(re)draft the spec of an issue' },
  build: { arg: 'issue', summary: 'build an approved spec (a fix for a bug)' },
  revise: { arg: null, summary: "update the factory's pull request from its review comments (comment it on the pull request)" },
  retry: { arg: 'issue', summary: 'start the stage an item is stuck in again' },
  investigate: { arg: 'issue', summary: 'read-only analysis of an incident issue' },
  qa: { arg: 'issue', summary: 'write starter hidden tests for an approved spec' },
  stop: { arg: 'reason', needs: 'variables-write', summary: 'stop the line (sets FACTORY_STOP)' },
  'resume-line': { arg: null, needs: 'variables-write', summary: 'resume the line (clears FACTORY_STOP)' },
};

const HELP = `Commands (first line of the comment, nothing else is read): ${Object.entries(VERBS)
  .map(([v, d]) => `\`/factory ${v}${d.arg === 'issue' ? ' [issue]' : d.arg === 'reason' ? ' [reason]' : ''}\``).join(', ')}.`;

// Comment body -> {kind: 'none'} when it is not a command (ignored without a reply),
// {kind: 'invalid', reason} when it starts like one but is not valid, or {kind: 'ok', verb, arg, needs}.
// Only an ASCII "/factory" at the very start of the first line counts: a "/factory" later in the line, in a quote, in another
// line or spelled with look-alike letters is not a command.
// Text from a comment that is echoed back: no @ (no mentions), no backticks (cannot close the span), as one code span.
const echo = (text) => `\`${String(text).replace(/[@`]/g, '').slice(0, 30)}\``;

function parse(body) {
  if (typeof body !== 'string') return { kind: 'none' };
  const line = body.slice(0, MAX_LINE * 5).split(/[\r\n\u2028\u2029]/)[0];
  if (!/^\/factory(?:[ \t]|$)/.test(line)) return { kind: 'none' };
  if (line.length > MAX_LINE) return { kind: 'invalid', reason: `The first line is longer than ${MAX_LINE} characters.` };
  if (/[^\x20-\x7e\t]/.test(line)) return { kind: 'invalid', reason: 'The command line may only contain plain ASCII characters.' };
  const words = line.slice('/factory'.length).trim().split(/[ \t]+/).filter(Boolean);
  if (words.length === 0) return { kind: 'invalid', reason: 'No verb after `/factory`.' };
  const verb = words[0];
  if (!Object.prototype.hasOwnProperty.call(VERBS, verb)) return { kind: 'invalid', reason: `Unknown verb ${echo(verb)}.` };
  const def = VERBS[verb];
  const rest = words.slice(1);
  if (def.arg === null) {
    if (rest.length) {
      return { kind: 'invalid', reason: verb === 'revise'
        ? 'Feedback text is not read. Leave your feedback as review comments on the pull request, then comment `/factory revise`.'
        : `\`/factory ${verb}\` takes no argument.` };
    }
    return { kind: 'ok', verb, arg: '', needs: def.needs || '' };
  }
  if (rest.length > 1) return { kind: 'invalid', reason: `\`/factory ${verb}\` takes at most one argument; free text is not read.` };
  if (def.arg === 'issue') {
    const m = rest.length ? ISSUE_ARG.exec(rest[0]) : null;
    if (rest.length && !m) return { kind: 'invalid', reason: `${echo(rest[0])} is not an issue number.` };
    return { kind: 'ok', verb, arg: m ? m[1] : '', needs: def.needs || '' };
  }
  if (rest.length && !REASON_ARG.test(rest[0])) return { kind: 'invalid', reason: 'The reason is one word of letters, digits, dots, dashes and underscores (at most 40).' };
  return { kind: 'ok', verb, arg: rest[0] || '', needs: def.needs || '' };
}

const refuse = (reply) => ({ ok: false, reply });
const START = {
  spec: 'factory-spec.yml', investigate: 'factory-investigate.yml', qa: 'factory-qa.yml', build: 'factory-build.yml', fix: 'factory-fix.yml',
};

// The workflow that handles an item of this type in this stage, or null. Fix types (bug, vuln, pentest) skip the spec.
function retryTarget(stage, type) {
  const fix = FIX_TYPES.includes(type);
  if (!fix && ['intake', 'spec-drafting', 'spec-review'].includes(stage)) return 'spec';
  if (!fix && stage === 'building') return 'build';
  if (fix && ['intake', 'fixing'].includes(stage)) return 'fix';
  return null;
}

const typeOf = (labels) => ((labels || []).map((l) => /^type:(.+)$/.exec(l)).find(Boolean) || [null, ''])[1];
const stageOf = (labels) => ((labels || []).map((l) => /^stage:(?!needs-human$|blocked$)(.+)$/.exec(l)).find(Boolean) || [null, ''])[1];

// Decides what a valid command does. ctx: {actor, number (the thread the comment is on), isPullRequest, stop}.
// io: {issue(n) -> {state, isPullRequest, labels} | null, pull(n) -> {state, headRef, sameRepo} | null}.
// Returns {ok: false, reply} to refuse, or {ok: true, reply, dispatch: {workflow, inputs}} or {ok: true, reply, variable: {op, value}}.
async function plan(cmd, ctx, io) {
  if (!LOGIN.test(String(ctx.actor || ''))) return refuse('The commenter name looks wrong, so nothing was started.');
  if (ctx.stop && cmd.verb !== 'resume-line') {
    return refuse('The factory is stopped (the repository variable `FACTORY_STOP` is set), so nothing was started. Comment `/factory resume-line` to resume it.');
  }
  const who = `@${ctx.actor}`;

  if (cmd.verb === 'stop') {
    const value = `stopped by ${ctx.actor}${cmd.arg ? ` (${cmd.arg})` : ''}`;
    return { ok: true, variable: { op: 'set', value }, reply: `The line is stopped by ${who}. Every factory workflow exits at its first job until someone comments \`/factory resume-line\`. Running jobs are not cancelled.` };
  }
  if (cmd.verb === 'resume-line') {
    return { ok: true, variable: { op: 'delete' }, reply: `The line is resumed by ${who}. Factory workflows run again from their next trigger.` };
  }

  if (cmd.verb === 'revise') {
    if (!ctx.isPullRequest) return refuse('`/factory revise` works on the factory\'s pull request; comment it there.');
    const pr = await io.pull(ctx.number);
    if (!pr) return refuse(`Pull request #${ctx.number} could not be read.`);
    if (pr.state !== 'open') return refuse(`Pull request #${ctx.number} is not open.`);
    const m = FACTORY_BRANCH.exec(pr.headRef || '');
    if (!m || !pr.sameRepo) return refuse(`Pull request #${ctx.number} is not a \`factory/<issue>-<slug>\` branch of this repository, so there is nothing to revise.`);
    const issue = await io.issue(Number(m[1]));
    const workflow = issue && FIX_TYPES.includes(typeOf(issue.labels)) ? START.fix : START.build;
    return { ok: true, dispatch: { workflow, inputs: { issue_number: m[1], mode: 'revise' } }, reply: `Revising pull request #${ctx.number} for #${m[1]} (asked by ${who}). The agent reads the review comments on the pull request. Run: \`${workflow}\`.` };
  }

  // The remaining verbs work on an issue: the argument, or the thread the comment is on.
  const number = cmd.arg ? Number(cmd.arg) : ctx.isPullRequest ? 0 : ctx.number;
  if (!number) return refuse(`Say which issue: \`/factory ${cmd.verb} <issue>\`.`);
  const issue = await io.issue(number);
  if (!issue) return refuse(`Issue #${number} could not be read.`);
  if (issue.isPullRequest) return refuse(`#${number} is a pull request, not a work item.`);
  if (issue.state !== 'open') return refuse(`Issue #${number} is closed.`);
  const type = typeOf(issue.labels);
  const stage = stageOf(issue.labels);
  const inputs = { issue_number: String(number) };
  let workflow;
  let what;
  if (cmd.verb === 'retry') {
    const target = retryTarget(stage, type);
    if (!target) return refuse(`There is no way to retry #${number}${stage ? ` in stage \`${stage}\`` : ''}. Open its pull request or comment on the issue to guide it.`);
    cmd = { ...cmd, verb: target };
  }
  if (cmd.verb === 'spec') {
    if (FIX_TYPES.includes(type)) return refuse(`#${number} is a ${type}: it is fixed, it has no spec.`);
    workflow = START.spec;
    what = 'Drafting the spec for';
  } else if (cmd.verb === 'build' || cmd.verb === 'fix') {
    const fix = cmd.verb === 'fix' || FIX_TYPES.includes(type);
    workflow = fix ? START.fix : START.build;
    inputs.mode = 'build';
    what = fix ? 'Starting the fix for' : 'Building';
  } else {
    workflow = START[cmd.verb];
    what = cmd.verb === 'investigate' ? 'Investigating' : 'Writing starter tests for';
  }
  return { ok: true, dispatch: { workflow, inputs }, reply: `${what} #${number} (asked by ${who}). Run: \`${workflow}\`.` };
}

module.exports = { VERBS, HELP, MAX_LINE, STOP_VARIABLE, LOGIN, FACTORY_BRANCH, parse, plan, retryTarget };
