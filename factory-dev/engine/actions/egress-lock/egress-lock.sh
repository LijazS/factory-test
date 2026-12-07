#!/usr/bin/env bash
# egress-lock (CONTRACTS.md section 24): from now on this machine may only send traffic to the authorized pen-test
# targets, pentest.scope.allow_extra (the model endpoint) and its DNS resolvers. Everything else is logged and dropped.
#
# How: a chain FACTORY_EGRESS, jumped to first from OUTPUT (the runner's own traffic) and from DOCKER-USER (container
# traffic). Engine containers must run with --network host or on a docker bridge; both are covered.
# IPv6: all outbound dropped except loopback.
# Env: AUTHORIZATION_FILE (path), CONFIG_JSON, ALLOW_RUNNER_CONTROL. Needs Linux, sudo, iptables, python3.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
auth="${AUTHORIZATION_FILE:?AUTHORIZATION_FILE is not set}"
chain=FACTORY_EGRESS
log_prefix="factory-egress-drop: "

[ "$(uname -s)" = "Linux" ] || { echo "::error::egress-lock works on Linux runners only"; exit 1; }
command -v iptables >/dev/null || { echo "::error::iptables is not installed"; exit 1; }
sudo -n true || { echo "::error::egress-lock needs passwordless sudo"; exit 1; }

hosts="$(python3 "$here/hosts.py" hosts "$auth")"
ports="$(python3 "$here/hosts.py" ports "$auth")"

# Resolve every host to IPv4 addresses now, before the lock. A host that does not resolve is an error.
ips=""
while read -r host; do
  if [[ "$host" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    found="$host"
  else
    found="$(getent ahostsv4 "$host" | awk '{print $1}' | sort -u || true)"
  fi
  [ -n "$found" ] || { echo "::error::cannot resolve $host"; exit 1; }
  echo "allow $host -> $(echo "$found" | tr '\n' ' ')"
  ips="$ips $found"
done <<< "$hosts"
ips="$(echo "$ips" | tr ' ' '\n' | sort -u | grep . || true)"

# The resolvers this machine uses, so lookups keep working.
resolvers="$(cat /etc/resolv.conf /run/systemd/resolve/resolv.conf 2>/dev/null | awk '$1=="nameserver" && $2 ~ /^[0-9.]+$/ {print $2}' | sort -u || true)"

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
for r in $resolvers; do
  rule -p udp -d "$r" --dport 53 -j ACCEPT
  rule -p tcp -d "$r" --dport 53 -j ACCEPT
done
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
echo "Egress locked: ports $ports to $(echo "$ips" | wc -l | tr -d ' ') address(es), DNS to: ${resolvers:-none}"
