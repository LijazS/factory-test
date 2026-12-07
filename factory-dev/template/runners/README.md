# Runners (optional)

By default every engine job runs on GitHub-hosted `ubuntu-latest`. Security scans, holdout tests and pen tests can run on your own runners instead, when they must reach private registries, staging inside your VPC or internal package mirrors. Nothing here is needed to start.

## The key

In `factory.yml`:

```yaml
runners:
  verify: factory-verify        # scans (engine-scan) and verify jobs; default ubuntu-latest
  # pentest: factory-pentest    # pen-test jobs
  # build: ubuntu-latest        # build and fix legs
```

`runners.<lane>` is one runner label, or a list such as `[self-hosted, factory-verify]`. Jobs read it with `runs-on`. A lane you leave out uses `ubuntu-latest`. Scanner binaries are installed on every run at the versions pinned in the engine's `vuln-scan/tools.json`, so a plain runner with `python3` and outbound HTTPS is enough (to GitHub releases, PyPI and the scanner rule sources).

## Option 1: CodeBuild-hosted runner (AWS)

1. In CodeBuild, create a project with the GitHub Actions runner webhook for your org or the factory repo (connect GitHub through CodeConnections), and put it in your VPC if scans must reach private resources.
2. Set the label to the project name with a `codebuild-` prefix:

   ```yaml
   runners:
     verify: codebuild-factory-verify
   ```

   The engine adds the run id and attempt (`codebuild-<project>-<run_id>-<run_attempt>`), which CodeBuild needs to route the job. Do not add them yourself.
3. Check with "Run workflow" on `factory-scan`: the job should start on a CodeBuild runner.

## Option 2: Actions Runner Controller (ARC) on EKS

1. Install ARC and create a runner scale set whose name is `factory-verify` (the scale set name is the label), in a namespace and node group that can reach what the scans need.
2. Register it for your org or the factory repo (GitHub App or token, as ARC documents).
3. Set `runners.verify: factory-verify`.

Runners are ephemeral in both options: each job gets a clean machine, so no scan output or token stays behind.

## Pen-test runners

Pen tests should run on an **ephemeral** runner of their own, in their own lane:

```yaml
runners:
  pentest: factory-pentest      # see "The key" above; CodeBuild: codebuild-factory-pentest
```

- **Ephemeral:** one job per machine, destroyed afterwards, so the engine, its sandbox containers, test-account secrets and logs never outlive the run. Use a runner group limited to the factory repo.
- **Docker:** Strix starts its own sandbox container, so the runner needs Docker and its socket. Access to the socket is root on the runner: a prompt-injected Strix can flush the egress lock and rewrite files on disk. So for Strix the lock is **best effort**, and the run does not depend on it alone: the pen-test job holds no App key and no write token, runs everything after the lock from a staged copy of the engine, and a separate sync job on a fresh runner re-validates the findings (scope, redaction, fingerprints) and fails the run as needs-human if the lock saw any drop. Another reason never to share or reuse the machine. The PentAGI adapter mounts no socket and drops all capabilities.
- **Two layers of egress control.** The `egress-lock` step (iptables, Linux only) allows only the authorized targets and `pentest.scope.allow_extra` (the model endpoint); everything else is logged and dropped, DNS included (the lock resolves the hosts first and pins them in `/etc/hosts`, then drops port 53, so DNS cannot carry data out; engine containers must use `--network host`), IPv6 is dropped except loopback, and any drop ends the run as needs-human. It resolves host names to IPs once, before the lock, so a target behind a changing CDN address can fail. It is a second line of defence. The first line, on a self-hosted runner, is the **network layer**: put the pen-test runners in a subnet (or ARC namespace) whose security group or network policy allows outbound traffic only to the staging targets, the model endpoint, GitHub and your registry. Then a bug in a script cannot open a path the network does not have.
- **Runner control traffic.** The lock keeps connections that were open before it starts and also allows an explicit list of the GitHub Actions service hosts (`RUNNER_CONTROL_HOSTS` in `actions/egress-lock/hosts.py`; not `github.com` or `api.github.com`) so the runner keeps streaming logs. Artifacts, results and the findings sync happen after the lock is removed. That list is best effort. On GitHub-hosted runners a new connection to another GitHub endpoint can be dropped, which is reported as out-of-scope traffic. Check the first run's `egress-drops.log`. On a runner whose network layer already allows GitHub, set `allow-runner-control: false` on the lock step and let the network layer do the work.
- **Install before the lock.** The engine image and Python packages are installed before the lock; nothing can be installed after it.
- Keep no standing credentials on the runner: the model key and test accounts arrive as job secrets.

## Verify runners

`engine-verify.yml` runs the hidden tests of a pull request inside a container (`docker run --network none --read-only`, non-root, the app mounted read-only, only `<app>/<repo>` of the holdout tree mounted), and the workflow step, not the container, writes the exit code and the log. So the runner needs **Docker** and must be **thrown away after the job** (GitHub-hosted, CodeBuild or ARC). A self-hosted runner that is reused between jobs is **not supported** for `runners.verify`: pull request code runs on it, and a container escape or a leftover image, container or cache would carry over to the next job. The image comes from `verify.images` in `factory.yml`, per stack (pin a digest); without an entry the default is `node:22-slim` for stack `node` and `python:3.12-slim` for any other stack. The tests run with **no network**, so `run.sh` must work offline: use an image that already holds the test dependencies (and `bash`).

## Security notes

- Give runners no more network and cloud access than the scans need. Holdout tests and scan output stay inside your account.
- Use a runner group limited to the factory repo so other repos cannot send jobs to it.
- Self-hosted runners do not need the model key; only the build and fix jobs do.
