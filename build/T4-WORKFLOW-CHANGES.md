# T4 workflow changes (kept as a record)

**Status: Applied (2026-12-10).** Sections 1 to 5 are in `engine-build.yml`, `engine-fix.yml` and `engine-evidence.yml`. What differs from the text below:

- **Pin (1):** `actions/attest-build-provenance@e8998f94...` (the `release-engine.yml` line) is used everywhere; `actions/attest` was not pinned. A test checks every use against the release workflow's pin.
- **`spec_approval` (2):** filled in `engine-build.yml` only (a fix has no spec). New step "Find who approved the spec" runs `actions/record-activity/spec_approval.js` with the identity token: the spec pull request is `spec_pr` from the status metadata, else the merged `spec/<issue>-<slug>` branch; approvers are people whose latest review is APPROVED on the merged head commit, minus the author and bots. No approval found gives an empty list and A 8.25 is not claimed. Not run against real pull requests (ISSUES #69).
- **Controls line (3):** reads the controls from the receipt file the record step wrote (`RECEIPT_FILE`), not from a rebuilt receipt, so the line and the receipt agree and the run link is in both. The record step has `id: record`; attest and the controls line run only when it succeeded. A step creates `$RUNNER_TEMP/receipt` first.
- **Callers do change (not in this note):** the job that calls `engine-build`, `engine-fix` or `engine-evidence` must grant `id-token: write` and `attestations: write`, or GitHub refuses to start the run. Done in the dogfood and template callers (ISSUES #66).
- **Evidence (4, 5):** the pack is checked with `verify_pack.py` (a failing pack fails the run) and attested with `continue-on-error`; attesting each receipt inside the pack was not done (the run-time attestation of section 3 is the stronger one). Plan availability is still unverified (ISSUES #67).
- **Migrate:** `engine-migrate.yml` has the same receipt, attestation and controls steps.

Original note, as written when phase T4 finished: phase T4 changed engine code only. The workflow edits below were not made (another builder owns `.github/workflows/*`). Apply them to `engine-build.yml` and `engine-fix.yml` (the same text in both), and `engine-evidence.yml`. The `factory-*.yml` callers in the template do not change, but `package.py` copies the engine workflows, so re-run `check.sh`.

## 1. Pin

`actions/attest-build-provenance@e8998f949152b193b063cb0ec769d69d929409be # v2` is already used by `release-engine.yml`; use the same line. `actions/attest` is not pinned anywhere in this repo. TODO: if you prefer `actions/attest`, look up its release SHA and pin it; do not use a tag.

## 2. The receipt carries the versions (build and fix, step "Check the agent output" onward)

`verify_leg.py inspect` now also outputs `bundle_hash`, `bundle_prompt_sha256` and `bundle_engine` (checked to be 64 hex characters / a plain word). In the `Open or update the pull request` neighbour step that builds the receipt (`const ran = ...`), add to its `env:`

```yaml
          RAN_HASH: ${{ steps.inspect.outputs.bundle_hash }}
          RAN_PROMPT_SHA256: ${{ steps.inspect.outputs.bundle_prompt_sha256 }}
          RAN_ENGINE: ${{ steps.inspect.outputs.bundle_engine }}
```

and in the script, after `bundle`/`model` in the object given to `core.setOutput('receipt', JSON.stringify({ ... }))`:

```js
                versions: {
                  engine: process.env.RAN_ENGINE || null,
                  bundle: { name: ran.name || name, version: ran.version || null, hash: process.env.RAN_HASH || null },
                  prompt_sha256: process.env.RAN_PROMPT_SHA256 || null,
                  model: ran.model || null,
                  adapter: ran.runtime || null,
                },
```

Like the bundle name, these come from the agent job's `leg.json`, so a compromised agent job could write other values; the pull request and the run are the independent record. `spec_approval` (`{pr, approvers: [login]}`) is not filled by any step yet: without it the A 8.25 control is never claimed. To fill it, the build workflow would read the merged spec PR's approving reviews (as `check-authorization` does for the pen-test file) and pass them as `spec_approval`.

## 3. Write the receipt to a file, attest it, show the controls on the PR (build and fix)

The publish job needs, in its `permissions:`, in addition to what it has:

```yaml
      id-token: write        # sign the attestation
      attestations: write    # store the attestation
```

Change `Record the receipt` env (add one line) and add two steps after it:

```yaml
          RECEIPT_FILE: ${{ runner.temp }}/receipt/receipt.json   # the exact bytes written to factory-data
```

(create the folder first: `mkdir -p "$RUNNER_TEMP/receipt"` in a step before, or make the script do it.)

```yaml
      - name: Attest the receipt
        if: steps.leg.outputs.receipt != ''
        continue-on-error: true
        uses: actions/attest-build-provenance@e8998f949152b193b063cb0ec769d69d929409be # v2
        with:
          subject-path: ${{ runner.temp }}/receipt/receipt.json
```

The attestation's subject is the sha256 of the receipt bytes, so name the file by that when checking: `gh attestation verify <file> --repo <owner>/<repo>`. The file on factory-data is `receipts/<issue>/<run id>.json` with the same bytes.

```yaml
      - name: Show the controls on the pull request
        if: steps.leg.outputs.receipt != ''
        continue-on-error: true
        uses: actions/github-script@f28e40c7f34bde8b3046d885e986cb6290c5673b # v7
        env:
          RECEIPT: ${{ steps.leg.outputs.receipt }}
          ISSUE: ${{ needs.resolve.outputs.issue }}
          PR: ${{ steps.publish.outputs.pr_number }}
          TARGET: ${{ matrix.target.name }}
        with:
          github-token: ${{ steps.token.outputs.token }}
          script: |
            const rec = require(process.env.RUNNER_TEMP + '/engine/actions/record-activity/record_activity.js');
            const proof = require(process.env.RUNNER_TEMP + '/engine/actions/publish/proof.js');
            const receipt = rec.buildReceipt({ issue: process.env.ISSUE, runUrl: '', createdAt: new Date().toISOString(), fields: JSON.parse(process.env.RECEIPT) });
            const line = proof.controlsLine(receipt.controls);
            if (!line) return;
            const [owner, repo] = process.env.TARGET.split('/');
            await proof.appendToPr({ github, owner, repo, pull_number: Number(process.env.PR), key: 'controls', line });
```

Note: `runUrl: ''` here would drop the controls that need `run_url` (ITIL change record, A 8.15) from the line. Pass the same run URL the record step uses (`${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}`) as an env var and use it, so the PR line matches the receipt. The PR line is replaced on each publish and rewritten here, so it stays in step with the receipt.

## 4. Attest the evidence zip (engine-evidence.yml)

The job that builds the evidence needs `id-token: write` and `attestations: write` next to its `contents: read`. After `Build the evidence`:

```yaml
      - name: Attest the evidence pack
        uses: actions/attest-build-provenance@e8998f949152b193b063cb0ec769d69d929409be # v2
        with:
          subject-path: ${{ runner.temp }}/evidence/evidence-*.zip
```

Optionally also attest each receipt in the pack (the attestation then says the exported bytes were seen by this workflow at export time; the run-time attestation of section 3 is the stronger one): `subject-path: data/receipts/**/*.json` (the action takes a glob; check its subject limit for large ranges and split by month if needed). To hand an auditor the attestation, download it with `gh attestation download <zip> --repo <owner>/<repo>` and give them the `.jsonl` bundle with `verify_pack.py <zip> --attestation <bundle> --repo <owner>/<repo>`.

Availability: GitHub's artifact attestations may need a specific plan for private repositories; check the client's plan before relying on this section (not verified here).

## 5. Run the pack check in CI (optional)

In `engine-evidence.yml`, after the build: `python3 factory-dev/engine/actions/evidence/verify_pack.py "$RUNNER_TEMP"/evidence/evidence-*.zip` (the glob must match one file) so a pack that fails its own checks fails the run.
