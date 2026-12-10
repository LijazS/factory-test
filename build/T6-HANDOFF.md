# T6 handoff (for the orchestrator)

T6 built the ladder and the learnings in files it owns. These changes are in files other builders own, so they are written here, not applied.

## 1. Load learnings into agent runs (APPLIED: done in engine-build, engine-fix, engine-spec and engine-migrate agent jobs, tested by `WorkflowStagingTests` in `test_learnings.py`)

`bundle-runner` already takes `learnings-path` (action input) or `LEARNINGS_PATH` (env, when `runner.py` is called directly). It must point at a copy of `.factory/learnings` taken from the factory repo's **default branch**, never the workspace the agent can write. Put this next to the existing "Stage the trusted engine" step in each agent-running job (`engine-build.yml` agent job, `engine-fix.yml` agent job, `engine-spec.yml`, `engine-migrate.yml`, in the step order before the agent runs):

```yaml
      # Approved team rules (CONTRACTS.md section 41): staged from the default branch checkout, never from what the agent can write.
      - name: Stage the team rules
        run: |
          mkdir -p "$RUNNER_TEMP/learnings"
          if [ -d "$GITHUB_WORKSPACE/.factory/learnings" ]; then
            cp -R "$GITHUB_WORKSPACE/.factory/learnings/." "$RUNNER_TEMP/learnings/"
          fi
```

and on the bundle-runner step either `learnings-path: ${{ runner.temp }}/learnings` (action) or `LEARNINGS_PATH: ${{ runner.temp }}/learnings` (env of the `python3 .../runner.py` step).

Only valid in a job whose checkout is the factory repo at its default branch before the agent runs (as for `overrides`). In build and fix, where the workspace is the target app repo, add a small `actions/checkout` of the factory repo into `$RUNNER_TEMP/factory-default` (`persist-credentials: false`, default branch) and copy from there. In the default topology (factory in the app repo) the two are the same. Staging `bundles/` for overrides does the same thing, copy its pattern.

## 2. Intake is already wired

`engine-intake.yml` "Build bundle input" now applies `ladder/demotions.json` before the bundle sees the config (done, tested through `applyDemotions`). Any other place that decides by `autonomy.mode` (none exists today; `sensors.js` `STARTS_FIX` is not read for decisions) must call `ladder.applyDemotions(config, await ladder.readDemotions(github, repo))` first.

## 3. Snapshot and dashboard (T2 owners), optional

`factory-data/ladder/track-record.json` (CONTRACTS.md section 40, "Output") can be added to the snapshot as `ladder` for a "Trust" view: per app and kind: level, changes, accepted_share, consecutive_clean, clean_days, and `ladder/demotions.json` for a "demoted, pull request pending" badge. `build_snapshot.py` currently clips `apps[].autonomy.mode` only; per-kind levels are in `apps[].autonomy.kinds`.

## 4. Release / package

`package.py` rewrites callers by name; `factory-ladder.yml` (template) uses `acme/factory-engine/.github/workflows/ladder.yml@v1` like the other callers. Check the package self-test covers it (check.sh `test_package.py` passed on the private copy).
