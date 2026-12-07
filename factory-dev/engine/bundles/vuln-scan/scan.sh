#!/usr/bin/env bash
# Run the enabled scanners on one checkout and leave their output in <out-dir> (CONTRACTS.md section 17).
# Usage: scan.sh <target-dir> <out-dir> <scanner,scanner,...>      env: SEMGREP_CONFIG (default p/default)
# Output files: semgrep.sarif, osv-scanner.json, gitleaks.sarif, trivy.sarif. A scanner that fails, or leaves no
# output, gets <tool>.failed with the reason, so findings of that tool are never closed by a broken run.
# Always exits 0: one broken scanner must not stop the others.
set -uo pipefail

target=$1
out=$2
scanners=$3
mkdir -p "$out"
rm -f "$out"/*.failed
cd "$target" || exit 0

# run <tool> <output-file> <command...>: exit codes 0 and 1 are fine (osv-scanner exits 1 when it finds something).
run() {
  local tool=$1 file=$2
  shift 2
  echo "== $tool =="
  "$@"
  local rc=$?
  if [ "$tool" = osv-scanner ] && [ "$rc" -eq 128 ] && [ ! -s "$file" ]; then
    echo '{"results": []}' > "$file" # nothing to scan: no lockfiles in this repo
    return 0
  fi
  if [ "$rc" -gt 1 ] || [ ! -s "$file" ]; then
    echo "exit $rc" > "$out/$tool.failed"
    echo "::warning::$tool did not finish (exit $rc)"
  fi
  return 0
}

for scanner in ${scanners//,/ }; do
  case "$scanner" in
    semgrep)
      run semgrep "$out/semgrep.sarif" \
        semgrep scan --config "${SEMGREP_CONFIG:-p/default}" --metrics=off --quiet --sarif --output "$out/semgrep.sarif" . ;;
    osv-scanner)
      run osv-scanner "$out/osv-scanner.json" \
        bash -c 'osv-scanner scan source --recursive --format json . > "$1"' _ "$out/osv-scanner.json" ;;
    gitleaks)
      run gitleaks "$out/gitleaks.sarif" \
        gitleaks detect --no-git --source . --redact --no-banner --exit-code 0 --report-format sarif --report-path "$out/gitleaks.sarif" ;;
    trivy-config)
      run trivy "$out/trivy.sarif" \
        trivy fs --scanners misconfig --quiet --exit-code 0 --format sarif --output "$out/trivy.sarif" . ;;
    *) echo "::warning::unknown scanner '$scanner', skipped" ;;
  esac
done
exit 0
