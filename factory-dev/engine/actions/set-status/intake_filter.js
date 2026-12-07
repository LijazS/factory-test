'use strict';
// Allowlist for what the intake bundle may ask set-status to do (security review finding 4).
// The bundle is a script or an agent (bundles.intake.use can point at any bundle), so its result is treated as untrusted:
//   - type: feature, bug or chore. vuln and pentest only when the issue already carries that label AND a Bot opened it.
//   - labels: app:<name> for configured apps, tier:0..2, and source:* only under the same Bot-and-already-carried rule.
//     type:* is set through `type`; stage:* (overlays included) is never taken from the result.
//   - next: spec-drafting or fixing, and only the one that belongs to the (sanitised) type.

const AGENT_TYPES = ['feature', 'bug', 'chore'];
const BOT_TYPES = ['vuln', 'pentest'];
const NEXT_BY_TYPE = {
  feature: 'spec-drafting',
  chore: 'spec-drafting',
  bug: 'fixing',
  vuln: 'fixing',
  pentest: 'fixing',
};

// result: the bundle's result.json. issue: {labels: [names], authorType: 'Bot' | 'User' | ...}. appNames: apps[].name of factory.yml.
// Returns {type, labels, stage, untrusted, dropped}. `untrusted` is true when the bundle asked for something not allowed
// that matters for routing (a type or next stage); the caller then stops the item at intake for a person.
function filterIntake({ result, issue, appNames }) {
  const res = result || {};
  const outputs = res.outputs || {};
  const current = (issue && issue.labels) || [];
  const bot = !!issue && issue.authorType === 'Bot';
  const dropped = [];
  let untrusted = false;

  const wanted = typeof outputs.type === 'string' && outputs.type ? outputs.type : 'feature';
  let type;
  if (AGENT_TYPES.includes(wanted)) {
    type = wanted;
  } else if (BOT_TYPES.includes(wanted) && bot && current.includes(`type:${wanted}`)) {
    type = wanted;
  } else {
    untrusted = true;
    dropped.push(`type:${wanted}`);
    type = AGENT_TYPES.find((t) => current.includes(`type:${t}`)) || 'feature';
  }

  const labels = [];
  for (const raw of Array.isArray(res.labels) ? res.labels : []) {
    const name = typeof raw === 'string' ? raw.trim() : '';
    // type:* goes through `type` (set-status adds that label itself), so the bundle's own type:* label is ignored quietly.
    if (name.startsWith('type:')) continue;
    let keep = false;
    if (/^app:/.test(name)) keep = (appNames || []).includes(name.slice(4));
    else if (/^tier:[0-2]$/.test(name)) keep = true;
    else if (/^source:/.test(name)) keep = bot && current.includes(name);
    // stage:* is never taken from the bundle, anything else is not a factory label.
    if (!keep) dropped.push(name || String(raw));
    else if (!labels.includes(name)) labels.push(name);
  }

  let stage = 'intake';
  if (res.status === 'success' && res.next) {
    if (!untrusted && res.next === NEXT_BY_TYPE[type]) stage = res.next;
    else {
      untrusted = true;
      dropped.push(`next:${res.next}`);
    }
  }
  return { type, labels, stage, untrusted, dropped };
}

module.exports = { AGENT_TYPES, BOT_TYPES, NEXT_BY_TYPE, filterIntake };
