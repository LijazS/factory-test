# Build issues

Problems, workarounds and doubts found while building. Newest first. Close an item by setting its status and saying how it was resolved; don't delete rows.

| # | Date | Phase | Issue | Impact | Status | Resolution / link |
|---|---|---|---|---|---|---|
| 14 | 2026-12-07 | 2 | Pages site loads Google Fonts (copied prototype CSS) | Extra outside request; CSP must allow fonts.googleapis.com | Open | Self-host fonts or use system fonts before the pilot |
| 13 | 2026-12-07 | 2 | Checks API needs `checks: read`; dashboard PR status falls back to "unknown" without it | Fine-grained tokens without it show no CI state | Open | Document in the sign-in help; the App token in Phase 3 has it |
| 12 | 2026-12-07 | 2 | `publish` commits every workspace change; build outputs like `node_modules/` could be committed if a repo lacks `.gitignore` | Huge or junk PRs | Open | Respect `.gitignore` (done) and add a size guard from `limits.max_files` |
| 11 | 2026-12-07 | 2 | PRs opened with `GITHUB_TOKEN` don't trigger other workflows, so CI won't run on factory PRs | No CI evidence on factory PRs until the App token | Open | Fixed by the GitHub App token in Phase 3 |
| 10 | 2026-12-07 | 2 | `engine-build`/`engine-fix` don't request `id-token: write` | Bedrock/Vertex OIDC auth won't work; Anthropic API key does | Open | Add when the first client uses Bedrock |
| 9 | 2026-12-07 | 2 | Phase 2 exit test needs GitHub, a model key and 15 real work items on the factory repo | Can't be marked Done offline | Open | Owner runs it after pushing |
| 8 | 2026-12-07 | 1 | Claude Code CLI installed unpinned (`npm install -g @anthropic-ai/claude-code`) | Behaviour can change between runs | Open | Pin a version once the machine can check the registry |
| 7 | 2026-12-07 | 1 | Intake dedupe looks at one page (100) of open issues | Duplicates beyond that are missed | Open | Paginate or use search when a client has more |
| 6 | 2026-12-07 | 1 | Bundle references accept only `core/<name>@<major>`; `local/` bundles (BUNDLES.md §1.2) not yet supported | Client-defined new bundles can't run yet; overriding a core bundle works | Open | Add `local/` resolution with the first custom bundle |
| 5 | 2026-12-07 | 1 | Phase 1 exit test needs GitHub, `ANTHROPIC_API_KEY` secret and 10 real requests | Can't be marked Done offline | Open | Owner runs it after pushing |
| 4 | 2026-12-07 | 0 | `software-factory/examples/workflows/engine-spec.yml` uses `gh api`; the owner's rule is no `gh` CLI | Engine code uses `actions/github-script` instead; example is stale | Open | Update the example when Phase 1 builds `spec` |
| 3 | 2026-12-07 | 0 | Third-party actions pinned by tag, not SHA | Supply-chain risk until pinned | Open | Pin SHAs in Phase 7 (PLAN) once the machine can reach GitHub |
| 2 | 2026-12-07 | 0 | Exit test needs a pushed repo: open an issue on GitHub and check the status comment and labels | Phase 0 can't be marked Done offline | Open | Owner pushes, opens a test issue, records the result here |
| 1 | 2026-12-07 | 0 | GitHub App manifest spike needs live GitHub; this build machine can't reach github.com | Phase 0 spike not done | Blocked | Owner runs the spike after pushing, or connects GitHub |
