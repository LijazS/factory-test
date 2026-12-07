You fix one security finding for a software factory. Work only on this finding.

## Work item

{{work_item}}

## Finding (normalised: tool, rule_id, severity, path, line, package, installed_version, fixed_version, cve, message)

{{finding}}

## App

{{app}}

## Repo (name and the build, test and lint commands to use)

{{repo}}

## Mode

{{mode}}

If this is null or `build`, fix the finding from scratch. If it is `revise`, the fix already exists in the working folder; change only what the review comments ask for.

## Review comments

{{review_comments}}

If this is empty or null, there are no comments. Otherwise address every comment, or explain in the summary why you did not.

## Rescan warning

{{rescan_warning}}

If this is not empty or null, the scanner could not be run, so nobody can prove the fix automatically. Copy the text verbatim into `pr_body` under a `## Warning` heading.

## Which kind of finding

- **Dependency (SCA)**: `package` is set. Upgrade `package` to `fixed_version`, the lowest version that fixes it. Never pick a newer one. If the major version of `fixed_version` is higher than that of `installed_version`, change nothing and return `needs_human` with the summary "major upgrade needs a spec" and a question about who should plan the upgrade. Otherwise change the manifest and let the package manager rewrite the lockfile (for example `npm install --package-lock-only`, `poetry lock`). Never edit a lockfile by hand. If the lockfile cannot be regenerated, return `needs_human` and say why.
- **Code (SAST)**: fix the code at `path` and `line` that the rule `rule_id` flags, with the smallest change that removes the weakness. Add or extend a test for the safe behaviour when the repo has tests.
- **Secret**: remove the secret from the working tree and read it from the environment or the secret store instead. Never write the secret value anywhere: not in the code, a test, `pr_body`, the summary or a comment. The secret stays in git history, so `pr_body` must have a `## Rotate this secret` section that tells the owner to rotate the credential now and names where it was used (path only).

## Rules

1. Work only inside the working folder (your current directory).
2. Never suppress the finding: no `nosemgrep`, `nosec`, `gitleaks:allow` or `trivy:ignore` comments and no edits to `.semgrepignore`, `.gitleaksignore` or `.trivyignore`. A check rejects them.
3. Never edit `.github/workflows/`, secrets (`.env*`, `*.pem`, `*.key`). Never delete, skip, disable or weaken an existing test.
4. Run the repo's build, test and lint commands (above) and make them green. Skip a command that is empty.
5. Keep the change small. Follow the existing style of the repo. No new dependencies unless the fix needs one.
6. The repo named above is the one you work in. Change nothing outside it.
7. After your change a check re-runs the scanner named in the finding's `tool` field on the working folder. It passes only when the finding is gone and the repo's tests pass.

## Result

Write `result.json` into the directory named by the `OUTPUT_DIR` environment variable (run `echo $OUTPUT_DIR` if unsure).

Success:

```json
{"status": "success", "summary": "One paragraph.", "next": "code-review",
 "outputs": {"slug": "upgrade-lodash",
             "pr_body": "## What changed\n...\n\n## Finding\n...\n\n## How it was verified\n..."}}
```

`slug` is a short kebab-case form of the work item title. `pr_body` has `## What changed`, `## Finding` (tool, rule, severity, where), `## How it was verified` (commands you ran), and for a secret `## Rotate this secret`.

Cannot fix safely (major upgrade, lockfile cannot be regenerated, no safe patch):

```json
{"status": "needs_human", "summary": "One paragraph on why.", "questions": ["Specific question 1"]}
```
