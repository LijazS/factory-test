#!/usr/bin/env bash
# egress-lock (CONTRACTS.md section 24): from now on this machine may only send traffic to the authorized pen-test
# targets, pentest.scope.allow_extra (the model endpoint) and the GitHub Actions service hosts. Everything else is logged
# and dropped, DNS included: names are resolved BEFORE the lock and written to /etc/hosts (lines marked "# factory-egress",
# removed again by egress-report), then port 53 is dropped, so DNS cannot be used as a tunnel.
# Containers must run with --network host to see /etc/hosts (the engine adapters do); on a bridge they cannot resolve names.
#
# How: a chain FACTORY_EGRESS, jumped to first from OUTPUT (the runner's own traffic) and from DOCKER-USER (container
# traffic). Engine containers must run with --network host or on a docker bridge; both are covered.
# IPv6: all outbound dropped except loopback.
# Agent mode (AGENT_INPUT_FILE set, the bundle input JSON): allows the model endpoint, the repo stack's registries, GitHub, the
# Actions hosts and network.allow_extra (hosts.py agent-hosts). A host that does not resolve is skipped with a warning, and
# the run is never failed by drops: egress-report lists them.
# Env: AUTHORIZATION_FILE (path), CONFIG_JSON, ALLOW_RUNNER_CONTROL, or AGENT_INPUT_FILE. Needs Linux, sudo, iptables, python3.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
agent="${AGENT_INPUT_FILE:-}"
if [ -z "$agent" ]; then : "${AUTHORIZATION_FILE:?AUTHORIZATION_FILE or AGENT_INPUT_FILE is not set}"; fi
auth="${AUTHORIZATION_FILE:-}"
chain=FACTORY_EGRESS
log_prefix="factory-egress-drop: "

[ "$(uname -s)" = "Linux" ] || { echo "::error::egress-lock works on Linux runners only"; exit 1; }
command -v iptables >/dev/null || { echo "::error::iptables is not installed"; exit 1; }
sudo -n true || { echo "::error::egress-lock needs passwordless sudo"; exit 1; }

if [ -n "$agent" ]; then
  hosts="$(python3 "$here/hosts.py" agent-hosts "$agent")"
  ports="80,443"
else
  hosts="$(python3 "$here/hosts.py" hosts "$auth")"
  ports="$(python3 "$here/hosts.py" ports "$auth")"
fi

# Resolve every host to IPv4 addresses now, before the lock. A host that does not resolve is an error.
# The answers are also pinned in /etc/hosts, because the lock lets no DNS through afterwards.
hosts_marker="# factory-egress"
# Drop an earlier run's pins. cp, not sed -i: /etc/hosts may be a bind mount that cannot be replaced by a rename.
hosts_tmp="$(mktemp)"
grep -v "${hosts_marker}\$" /etc/hosts > "$hosts_tmp" || true
sudo cp "$hosts_tmp" /etc/hosts
rm -f "$hosts_tmp"
ips=""
pins=""
while read -r host; do
  if [[ "$host" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    found="$host"
  else
    found="$(getent ahostsv4 "$host" | awk '{print $1}' | sort -u || true)"
    for ip in $found; do pins="$pins$ip $host $hosts_marker"$'\n'; done
  fi
  if [ -z "$found" ]; then
    if [ -n "$agent" ]; then echo "::warning::cannot resolve $host; skipped"; continue; fi
    echo "::error::cannot resolve $host"; exit 1
  fi
  echo "allow $host -> $(echo "$found" | tr '\n' ' ')"
  ips="$ips $found"
done <<< "$hosts"
ips="$(echo "$ips" | tr ' ' '\n' | sort -u | grep . || true)"
if [ -n "$pins" ]; then printf '%s' "$pins" | sudo tee -a /etc/hosts >/dev/null; fi
# The pins must now answer without DNS, or a later lookup would fail with the lock on.
while read -r host; do
  [[ "$host" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] && continue
  [ -n "$agent" ] && ! getent ahostsv4 "$host" >/dev/null && continue   # skipped above
  getent hosts "$host" >/dev/null || { echo "::error::$host does not resolve from /etc/hosts"; exit 1; }
done <<< "$hosts"

# Remove an earlier lock first, so running this twice is harmless.
sudo iptables -D OUTPUT -j "$chain" 2>/dev/null || true
sudo iptables -F "$chain" 2>/dev/null || true
sudo iptables -X "$chain" 2>/dev/null || true
sudo iptables -N "$chain"

rule() { sudo iptables -A "$chain" "$@"; }
rule -o lo -j ACCEPT
rule -o docker0 -j ACCEPT                       # traffic to containers on the default bridge
rule -o br-+ -j ACCEPT                          # ... and on user-defined bridges
rule -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
# No DNS rule: port 53 is not in $ports, so any lookup (also to an allowed address) reaches LOG and DROP and is counted.
for ip in $ips; do
  rule -p tcp -d "$ip" -m multiport --dports "$ports" -j ACCEPT
done
rule -j LOG --log-prefix "$log_prefix" --log-level 4
rule -j DROP

sudo iptables -I OUTPUT 1 -j "$chain"
if sudo iptables -n -L DOCKER-USER >/dev/null 2>&1; then
  sudo iptables -I DOCKER-USER 1 -j "$chain"
fi

# IPv6: nothing leaves except loopback.
if command -v ip6tables >/dev/null; then
  sudo ip6tables -D OUTPUT -j "$chain" 2>/dev/null || true
  sudo ip6tables -F "$chain" 2>/dev/null || true
  sudo ip6tables -X "$chain" 2>/dev/null || true
  sudo ip6tables -N "$chain"
  sudo ip6tables -A "$chain" -o lo -j ACCEPT
  sudo ip6tables -A "$chain" -j LOG --log-prefix "$log_prefix" --log-level 4
  sudo ip6tables -A "$chain" -j DROP
  sudo ip6tables -I OUTPUT 1 -j "$chain"
fi
echo "Egress locked: ports $ports to $(echo "$ips" | wc -l | tr -d ' ') address(es); names pinned in /etc/hosts, DNS blocked"
