'use strict';
// Runbooks (CONTRACTS.md section 29): the only way the factory touches production. A runbook is a client workflow
// named in factory.yml `ops.runbooks`; nothing else is ever dispatched. These helpers are pure and unit-tested.

const NAME_RE = /^[a-z0-9-]+$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const WORKFLOW_RE = /^[A-Za-z0-9_.-]+\.ya?ml$/;
const DEFAULT_ENVIRONMENT = 'production-ops';
const MAX_SUGGESTIONS = 3;

function listRunbooks(config) {
  const list = config && config.ops && config.ops.runbooks;
  return Array.isArray(list) ? list.filter((r) => r && typeof r === 'object') : [];
}

// The configured runbook called `name`, checked and normalised, or an error text.
// ok: {ok: true, runbook: {name, description, repo, workflow, inputs: {k: 'v'}, environment}}
function validateRunbook(config, name) {
  const wanted = String(name === undefined || name === null ? '' : name).trim();
  if (!NAME_RE.test(wanted)) return { ok: false, error: `"${wanted}" is not a runbook name (lowercase letters, digits and dashes).` };
  const matches = listRunbooks(config).filter((r) => r.name === wanted);
  if (!matches.length) {
    const known = listRunbooks(config).map((r) => r.name).join(', ') || 'none';
    return { ok: false, error: `No runbook named "${wanted}" in ops.runbooks of factory.yml (known: ${known}).` };
  }
  if (matches.length > 1) return { ok: false, error: `Runbook "${wanted}" is defined more than once in ops.runbooks.` };
  const rb = matches[0];
  if (typeof rb.repo !== 'string' || !REPO_RE.test(rb.repo)) return { ok: false, error: `Runbook "${wanted}": repo must look like owner/name.` };
  if (typeof rb.workflow !== 'string' || !WORKFLOW_RE.test(rb.workflow)) {
    return { ok: false, error: `Runbook "${wanted}": workflow must be a workflow file name such as restart.yml.` };
  }
  const inputs = {};
  for (const [key, value] of Object.entries(rb.inputs || {})) {
    if (!['string', 'number', 'boolean'].includes(typeof value)) return { ok: false, error: `Runbook "${wanted}": input "${key}" must be text, a number or true/false.` };
    inputs[key] = String(value);
  }
  const environment = typeof rb.environment === 'string' && rb.environment.trim() ? rb.environment.trim() : DEFAULT_ENVIRONMENT;
  return { ok: true, runbook: { name: wanted, description: String(rb.description || ''), repo: rb.repo, workflow: rb.workflow, inputs, environment } };
}

// Problems with a list of suggested runbook names (the investigate bundle): unknown names, repeats, more than 3.
function suggestionProblems(config, names) {
  if (!Array.isArray(names)) return ['runbooks must be a list of names'];
  const known = new Set(listRunbooks(config).map((r) => r.name));
  const problems = [];
  if (names.length > MAX_SUGGESTIONS) problems.push(`at most ${MAX_SUGGESTIONS} runbooks may be suggested, got ${names.length}`);
  if (new Set(names).size !== names.length) problems.push('a runbook is suggested twice');
  for (const n of names) if (!known.has(n)) problems.push(`runbook "${n}" does not exist in ops.runbooks`);
  return problems;
}

// Entry point of the action: reads CONFIG_JSON and RUNBOOK, sets outputs. An invalid runbook sets valid=false and the
// error; the workflow decides what to tell people (it never dispatches).
function main({ core }) {
  const config = JSON.parse(process.env.CONFIG_JSON || '{}');
  const res = validateRunbook(config, process.env.RUNBOOK);
  core.setOutput('valid', res.ok ? 'true' : 'false');
  core.setOutput('error', res.ok ? '' : res.error);
  if (!res.ok) return;
  const rb = res.runbook;
  core.setOutput('repo', rb.repo);
  core.setOutput('workflow', rb.workflow);
  core.setOutput('environment', rb.environment);
  core.setOutput('description', rb.description);
  core.setOutput('inputs', JSON.stringify(rb.inputs));
}

module.exports = { DEFAULT_ENVIRONMENT, MAX_SUGGESTIONS, listRunbooks, validateRunbook, suggestionProblems, main };
