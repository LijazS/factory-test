'use strict';
// Which controls a receipt provides evidence for (CONTRACTS.md section 14). Pure: the rules are data in
// schemas/controls.json, so a compliance team can read and extend them without touching code.

const defaultRules = require('../../schemas/controls.json');

// The value at a dotted path, or undefined.
function pick(obj, path) {
  return path.split('.').reduce((v, k) => (v && typeof v === 'object' ? v[k] : undefined), obj);
}

// "Empty" means missing, null, '', or an empty list/object. Zero and false count as present.
function isEmpty(v) {
  if (v === undefined || v === null) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') return Object.keys(v).length === 0;
  return false;
}

// receipt: the receipt object (without `controls`). Returns [{id, framework, ref, title, why, evidence: [field paths]}].
// A control is listed only when every field in its `requires` has a value, so no claim ever points at nothing.
function controlsFor(receipt, rules = defaultRules) {
  const list = rules && Array.isArray(rules.controls) ? rules.controls : [];
  return list
    .filter((c) => Array.isArray(c.requires) && c.requires.length > 0 && c.requires.every((p) => !isEmpty(pick(receipt, p))))
    .map((c) => ({ id: c.id, framework: c.framework, ref: c.ref, title: c.title, why: c.why, evidence: [...c.requires] }));
}

module.exports = { controlsFor, pick, isEmpty };
