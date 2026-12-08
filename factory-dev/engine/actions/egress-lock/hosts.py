#!/usr/bin/env python3
"""Which hosts the egress lock lets through (CONTRACTS.md section 24). Pure functions plus a tiny CLI.

Usage: hosts.py hosts <authorization.json>     one host per line (needs CONFIG_JSON for allow_extra)
       hosts.py agent-hosts <bundle-input.json> one host per line for an agent job that runs Bash (model, registries, GitHub)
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
# Agent jobs (dev, bugfix, sec-fix run any Bash): the model endpoint and the repo's package registries only. GitHub is NOT
# allowed: an agent with any command could push or post what it read to another account's repo. The checkout happens before
# the lock and the publish job does the pushing, so the agent never needs GitHub. Wildcards are not possible (the lock works on
# resolved IPs), so only exact names are listed. A missing host shows up in the drops: add it with network.allow_extra.
AGENT_HOSTS = ["api.anthropic.com"]
REGISTRIES = {
    "node": ["registry.npmjs.org", "registry.yarnpkg.com"],
    "python": ["pypi.org", "files.pythonhosted.org"],
    "java": ["repo.maven.apache.org", "repo1.maven.org", "plugins.gradle.org", "services.gradle.org"],
    "go": ["proxy.golang.org", "sum.golang.org"],
    "rust": ["crates.io", "static.crates.io", "index.crates.io"],
    "ruby": ["rubygems.org"],
    "dotnet": ["api.nuget.org"],
}
STACK_ALIASES = {
    "nodejs": "node", "javascript": "node", "typescript": "node", "js": "node", "ts": "node",
    "py": "python", "kotlin": "java", "gradle": "java", "maven": "java", "golang": "go",
    "csharp": "dotnet", "c#": "dotnet", ".net": "dotnet", "cargo": "rust",
}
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


def registries_for(stack):
    """Package registry hosts for a repo stack (node, python, java, go, rust, ruby, dotnet). An unknown or empty stack gets all of them."""
    key = str(stack or "").strip().lower()
    key = STACK_ALIASES.get(key, key)
    if key in REGISTRIES:
        return list(REGISTRIES[key])
    return sorted({h for hosts in REGISTRIES.values() for h in hosts})


def agent_hosts(input_obj):
    """Hosts for an agent job: model endpoint, GitHub, the repo stack's registries, models.host for bedrock/vertex, network.allow_extra."""
    config = (input_obj or {}).get("config") or {}
    hosts = set(AGENT_HOSTS) | set(RUNNER_CONTROL_HOSTS) | set(registries_for(((input_obj or {}).get("repo") or {}).get("stack")))
    models = config.get("models") or {}
    if str(models.get("provider") or "").lower() in ("bedrock", "vertex"):
        hosts.add(host_of(models.get("host") or ""))   # the provider's endpoint, when the config names it
    hosts |= {host_of(h) for h in (config.get("network") or {}).get("allow_extra") or []}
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
    if len(argv) != 3 or argv[1] not in ("hosts", "ports", "agent-hosts"):
        raise SystemExit(__doc__)
    with open(argv[2], encoding="utf-8") as handle:
        authorization = json.load(handle)
    if argv[1] == "agent-hosts":
        print("\n".join(agent_hosts(authorization)))
        return 0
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
