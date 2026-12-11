# Handoff: Lumen Factory round 5 (first real runs on GitHub)

Start here after `AGENTS.md`. Round 4 was validated and fixed offline (see `build/PROGRESS.md`, "Round 4 validation and fixes", and `build/ISSUES.md` #84-#99). The migrate-ci lane was removed (ADR-043). Everything is pushed to `origin` (LijazS/factory-test) as of `d8d604c`.

## Rules (owner, non-negotiable)
- Commits are authored by the owner only: `git -c user.name=LijazS -c user.email=lijazsalim@gmail.com commit ...`. No `Co-Authored-By`, session links, "Generated with" or any mention of Claude in commits, PRs or files. `.claude/settings.json` already turns attribution off; check it is still so.
- Pushing: only plain `git push origin main`, never `--force` unless the owner says so. Run `bash factory-dev/scripts/check.sh` first; push only when it exits 0.
- `gh` is read-only: `gh run list`, `gh run view --log-failed`, `gh issue view`, `gh pr view`. Never create, comment, merge, label or edit anything with `gh` or the API. Issues, comments and merges on GitHub are done by the owner.
- Keep designs simple. Don't invent GitHub behaviour: anything unconfirmed goes into `build/ISSUES.md` as "to verify"; when a real run confirms or refutes it, update that row.
- Keep `build/PROGRESS.md` and `build/ISSUES.md` current. Finish each session with a short summary: what ran, what broke, what you fixed (commit hashes), what needs the owner.

## State at handoff (2026-12-11)
- Repo settings: no repository variables (so `FACTORY_IDENTITY` is unset, built-in token mode); "Allow GitHub Actions to create and approve pull requests" is on; workflow token default is read-only (jobs request their own permissions). Old App secrets may still exist but are unused in built-in token mode.
- After the round-4 push: `ci-dashboard`, `ci-github-app`, `ci-template`, `factory-pages`, and the scheduled `factory-scan`, `factory-sensors`, `factory-reconcile`, `e2e` runs were green. `ci-engine` lint failed on one actionlint finding (SC2015 in `engine-pages.yml`), fixed in `d8d604c`; its re-run was in progress at handoff. zizmor has never run on GitHub yet (it is the step after actionlint): read its result first and fix what it reports.
- Specs from earlier testing are on main: `specs/0001-*` and `specs/0014-*` (their issues may now be picked up by reconcile).

## What to do, in order
1. **CI green.** `gh run list -L 10`; for any failure `gh run view <id> --log-failed`. Fix, run check.sh, commit, push. Repeat until `ci-engine` (tests + actionlint + zizmor) is green.
2. **T1 exit test (built-in token, no App).** Ask the owner to open a small Feature issue with the issue form (for example a one-line README addition). Watch with `gh run list` / `gh run view`: intake labels and status comment, spec PR, owner merges it, build, code PR with Proof, verify check, owner merges, receipt in `factory-data`. Then the same for a Bug issue (the owner picks a real small bug; the fix PR must show a test failing before and passing after). Record each step's result in PROGRESS; fix breaks as they appear.
3. **T2 exit test.** Dashboard (Pages address in Settings, Pages) shows live items from `data/snapshot.json`; every button opens GitHub. Owner tries `/factory retry <n>` (should start a run) and an injection attempt such as `/factory build 1; echo hi` (should be refused).
4. **"To verify" rows** in ISSUES (#51-#57, #66, #67, #69, #72, #74-#76, #84, #99 and any new): settle each from real run logs; close or fix.
5. **Then, decisions for the owner** (don't build without a yes): network lock on spec/review/qa/investigate agent jobs; rate limit on `/factory` comments; secret scan of agent output; external anchor for the hash chain; spot-check and auto-merge jobs (#73); the 10 old commit messages that name "Claude Code" as a product (#98).

## Useful commands
- All checks: `bash factory-dev/scripts/check.sh`
- Failed run logs: `gh run view <run-id> --log-failed`
- Runs of one workflow: `gh run list -w engine-build.yml -L 5`
