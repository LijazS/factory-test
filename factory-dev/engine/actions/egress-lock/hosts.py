#!/usr/bin/env python3
"""Which hosts the egress lock lets through (CONTRACTS.md section 24). Pure functions plus a tiny CLI.

Usage: hosts.py hosts <authorization.json>     one host per line (needs CONFIG_JSON for allow_extra)
       hosts.py ports <authorization.json>     comma-separated ports: 80,443 and any explicit target port
Env: CONFIG_JSON (factory.yml as JSON), ALLOW_RUNNER_CONTROL (true/false, default true).
Standard library only.
"""
import json
import os
import sys
import urllib.parse

# What the Actions runner itself must keep reaching while the lock is on, to stream step logs and keep the job alive.
# An explicit list of the Actions service hosts only. github.com and api.github.com are NOT here: nothing between the lock and
# egress-report needs them (tokens, checkout and engine install all happen before the lock), and an allowed GitHub host is a
# data-exfiltration path (gists, issues, a repo of the attacker's). Artifact upload goes to blob storage hosts that are not
# listed either: upload-artifact runs AFTER egress-report has removed the lock, so results and logs still reach GitHub.
# GitHub does not publish a fixed list for self-hosted runners, so verify on the first run (runners/README.md). If a runner
# needs another service host, add it here by exact name; wildcards are not possible because the lock works on resolved IPs.
RUNNER_CONTROL_HOSTS = [
    "pipelines.actions.githubusercontent.com",
    "results-receiver.actions.githubusercontent.com",
    "broker.actions.githubusercontent.com",
    "vstoken.actions.githubusercontent.com",
]
DEFAULT_PORTS = [80, 443]
# DNS is never allowed while locked (it is a tunnel): the lock writes the resolved hosts to /etc/hosts first, then drops port 53.
NEVER_PORTS = {53}


def host_of(value):
    """The host of a URL or a bare 'host' or 'host:port' entry, lower case."""
    text = str(value).strip().lower()
    return urllib.parse.urlsplit(text if "//" in text else "//" + text).hostname or ""


def egress_hosts(authorization, config, runner_control=True):
    """Authorized target hosts + pentest.scope.allow_extra (+ the runner's own control hosts), sorted, no duplicates."""
    hosts = {host_of(t) for t in authorization.get("targets") or []}
    hosts |= {host_of(h) for h in (((config or {}).get("pentest") or {}).get("scope") or {}).get("allow_extra") or []}
    if runner_control:
        hosts |= set(RUNNER_CONTROL_HOSTS)
    hosts.discard("")
    return sorted(hosts)


def egress_ports(authorization):
    """80 and 443, plus any explicit port in an authorized target URL (never 53: no DNS, not even to an allowed address)."""
    ports = set(DEFAULT_PORTS)
    for target in authorization.get("targets") or []:
        try:
            port = urllib.parse.urlsplit(target).port
        except ValueError:
            port = None
        if port and port not in NEVER_PORTS:
            ports.add(port)
    return sorted(ports)


def main(argv):
    if len(argv) != 3 or argv[1] not in ("hosts", "ports"):
        raise SystemExit(__doc__)
    with open(argv[2], encoding="utf-8") as handle:
        authorization = json.load(handle)
    if argv[1] == "ports":
        print(",".join(str(p) for p in egress_ports(authorization)))
        return 0
    config = json.loads(os.environ.get("CONFIG_JSON") or "{}")
    runner_control = os.environ.get("ALLOW_RUNNER_CONTROL", "true").lower() != "false"
    hosts = egress_hosts(authorization, config, runner_control)
    if not hosts:
        raise SystemExit("no hosts to allow: refusing to lock")
    print("\n".join(hosts))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
