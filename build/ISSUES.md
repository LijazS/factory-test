# Build issues

Problems, workarounds and doubts found while building. Newest first. Close an item by setting its status and saying how it was resolved; don't delete rows.

| # | Date | Phase | Issue | Impact | Status | Resolution / link |
|---|---|---|---|---|---|---|
| 4 | 2026-12-07 | 0 | `software-factory/examples/workflows/engine-spec.yml` uses `gh api`; the owner's rule is no `gh` CLI | Engine code uses `actions/github-script` instead; example is stale | Open | Update the example when Phase 1 builds `spec` |
| 3 | 2026-12-07 | 0 | Third-party actions pinned by tag, not SHA | Supply-chain risk until pinned | Open | Pin SHAs in Phase 7 (PLAN) once the machine can reach GitHub |
| 2 | 2026-12-07 | 0 | Exit test needs a pushed repo: open an issue on GitHub and check the status comment and labels | Phase 0 can't be marked Done offline | Open | Owner pushes, opens a test issue, records the result here |
| 1 | 2026-12-07 | 0 | GitHub App manifest spike needs live GitHub; this build machine can't reach github.com | Phase 0 spike not done | Blocked | Owner runs the spike after pushing, or connects GitHub |
