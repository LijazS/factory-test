#!/usr/bin/env bash
# ADR-027 check: the dashboard build may hold only app files, never data or secrets.
# Usage: check-site-files.sh <dir> [--source]
#   <dir>      a build folder; it is checked as it is.
#   --source   <dir> is the dashboard source folder: check the copy that would be deployed
#              (tests/, package.json, .gitignore and config.json.example are left out of it).
# Exit 1 on a disallowed file type, a symlink, or a file named like a secret (*.env*, *.pem, *.key).
# engine-pages.yml applies the same rules inline, because tests/ is not part of the deployed copy.
set -euo pipefail
dir="${1:?usage: check-site-files.sh <dir> [--source]}"

if [ "${2:-}" = "--source" ]; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  cp -R "$dir"/. "$tmp"/
  rm -rf "$tmp/tests" "$tmp/package.json" "$tmp/.gitignore" "$tmp/config.json.example"
  dir="$tmp"
fi

secrets=$(find "$dir" -type f \( -name '*.env*' -o -name '*.pem' -o -name '*.key' \) -print)
other=$(find "$dir" \( -type f ! \( -name '*.html' -o -name '*.css' -o -name '*.js' -o -name '*.json' -o -name '*.svg' -o -name '*.png' -o -name '*.ico' -o -name '*.md' \) -o -type l \) -print)

if [ -n "$secrets$other" ]; then
  echo "Files not allowed in the dashboard build (ADR-027):"
  printf '%s\n%s\n' "$secrets" "$other" | sed '/^$/d' | sort -u
  exit 1
fi
echo "dashboard build files ok: $(find "$dir" -type f | wc -l | tr -d ' ') files"
