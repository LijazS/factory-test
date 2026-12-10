'use strict';
// Loads the calculation from the <script id="roi"> block of roi-calculator.html and checks a hand-calculated case.
// Run: node software-factory/pilot/tools/roi.test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const html = fs.readFileSync(path.join(__dirname, '..', 'roi-calculator.html'), 'utf8');
const m = html.match(/<script id="roi">([\s\S]*?)<\/script>/);
assert.ok(m, 'script id="roi" not found');
const ctx = {};
vm.createContext(ctx);
vm.runInContext(m[1], ctx);
const roi = ctx.roi;
const close = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} != ${b}`);

// Hand calculation (example numbers only):
//   attempted 10 features or bug fixes, 20 CVEs, 5 other; share 0.8 -> merged 8, 16, 4 (28)
//   hours = (8*960 + 16*90 + 4*240) / 60 = (7680 + 1440 + 960) / 60 = 168
//   per change = 1,000,000/1e6*3 + 100,000/1e6*15 = 3 + 1.5 = 4.50
//   cost = 35 * 4.50 = 157.50 ; per merged = 157.50 / 28 = 5.625
//   value = 168 * 100 = 16,800 ; net = 16,800 - 157.50 = 16,642.50
const r = roi({ changes: 10, baselineChange: 960, cves: 20, baselineCve: 90, other: 5, baselineOther: 240,
  share: 0.8, tokensIn: 1000000, tokensOut: 100000, priceIn: 3, priceOut: 15, rate: 100 });
close(r.merged, 28, 'merged');
close(r.hours, 168, 'hours');
close(r.costPerChange, 4.5, 'cost per change');
close(r.cost, 157.5, 'cost');
close(r.costPerMerged, 5.625, 'cost per merged');
close(r.value, 16800, 'value');
close(r.net, 16642.5, 'net');
close(r.rows[0].hours, 128, 'feature and bug fix hours (8*960/60)');

// Edge case: an empty plan.
const ex = roi({ changes: 0, baselineChange: 0, cves: 0, baselineCve: 0, other: 0, baselineOther: 0,
  share: 1, tokensIn: 0, tokensOut: 0, priceIn: 0, priceOut: 0, rate: 0 });
close(ex.hours, 0, 'empty plan has no hours');
assert.strictEqual(ex.costPerMerged, null, 'no merged changes gives null, not zero');

console.log('roi.test.js: all checks passed');
