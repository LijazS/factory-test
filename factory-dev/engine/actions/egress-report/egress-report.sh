#!/usr/bin/env bash
# egress-report (CONTRACTS.md section 24): reads what the lock dropped, writes egress-drops.log, then removes the lock.
# Env: OUTPUT_DIR (where egress-drops.log goes). Prints `drops=<n>` to GITHUB_OUTPUT when that is set.
# The packet counter of the chain's LOG rule is the count (every packet that reaches it is dropped); the kernel log
# lines (prefix "factory-egress-drop:") are the detail.
set -uo pipefail

chain=FACTORY_EGRESS
out="${OUTPUT_DIR:?OUTPUT_DIR is not set}"
mkdir -p "$out"
log="$out/egress-drops.log"

counter() { sudo "$1" -nvxL "$chain" 2>/dev/null | awk '$3=="LOG" {n = $1} END {print n + 0}'; }
drops=$(( $(counter iptables) + $(counter ip6tables) ))
# The count alone, for the sync job (a separate runner), which fails the run when it is not 0 or cannot be read.
echo "$drops" > "$out/egress-drops.count"

{
  echo "# egress drops ($drops packet(s) dropped by the lock)"
  { sudo dmesg 2>/dev/null || sudo journalctl -k --no-pager 2>/dev/null || true; } | grep 'factory-egress-drop:' || true
} > "$log"

# Take the lock off again.
for tool in iptables ip6tables; do
  command -v "$tool" >/dev/null || continue
  sudo "$tool" -D OUTPUT -j "$chain" 2>/dev/null || true
  sudo "$tool" -D DOCKER-USER -j "$chain" 2>/dev/null || true
  sudo "$tool" -F "$chain" 2>/dev/null || true
  sudo "$tool" -X "$chain" 2>/dev/null || true
done

# Remove the host pins the lock wrote ("# factory-egress" lines). cp, not sed -i: /etc/hosts may be a bind mount.
hosts_tmp="$(mktemp)"
if grep -v '# factory-egress$' /etc/hosts > "$hosts_tmp"; then sudo cp "$hosts_tmp" /etc/hosts; fi
rm -f "$hosts_tmp"

echo "Egress drops: $drops (see egress-drops.log)"
if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "drops=$drops" >> "$GITHUB_OUTPUT"; fi
exit 0
