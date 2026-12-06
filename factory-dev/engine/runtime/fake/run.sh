#!/usr/bin/env bash
# fake adapter (CONTRACTS.md section 5): for tests and dry runs only.
# Copies $FACTORY_FAKE_RESULT to the output; if $FACTORY_FAKE_FILES is a folder, copies it into the workspace.
# With FACTORY_FAKE_RESULT unset it leaves no result, which lets tests cover the missing-result path.
set -uo pipefail

mkdir -p "$OUTPUT_DIR"

if [ -n "${FACTORY_FAKE_FILES:-}" ] && [ -d "$FACTORY_FAKE_FILES" ]; then
  cp -R "$FACTORY_FAKE_FILES"/. "$WORKSPACE"/
fi

if [ -n "${FACTORY_FAKE_RESULT:-}" ]; then
  cp "$FACTORY_FAKE_RESULT" "$OUTPUT_DIR/result.json"
fi
