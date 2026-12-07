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

## Security notes

- Give runners no more network and cloud access than the scans need. Holdout tests and scan output stay inside your account.
- Use a runner group limited to the factory repo so other repos cannot send jobs to it.
- Self-hosted runners do not need the model key; only the build and fix jobs do.
