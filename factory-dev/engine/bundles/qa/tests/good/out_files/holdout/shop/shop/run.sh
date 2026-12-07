#!/usr/bin/env bash
# Runs the hidden tests against the checkout in APP_DIR. Prints one "FAIL: <name>" line per failing test.
set -u
cd "$(dirname "$0")"
: "${APP_DIR:?APP_DIR is required}"
export APP_DIR
python3 -m unittest -v test_coupons 2>&1 | sed -n 's/^\(test_[a-z_]*\) .* \.\.\. \(FAIL\|ERROR\)$/FAIL: \1/p'
exit "${PIPESTATUS[0]}"
