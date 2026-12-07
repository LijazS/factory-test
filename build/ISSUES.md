# Build issues

Problems, workarounds and doubts found while building. Newest first. Close an item by setting its status and saying how it was resolved; don't delete rows.

| # | Date | Phase | Issue | Impact | Status | Resolution / link |
|---|---|---|---|---|---|---|
| 30 | 2026-12-07 | 4b | Verify lane now needs `pull-requests: write` (to add its line to the PR proof block) | Wider token on verify; PR code still runs with no token | Open | Accept, or move proof edits to a separate small job |
| 29 | 2026-12-07 | 4b | Multi-repo legs share `receipts/<issue>/<run_id>.json` (last leg wins) | Proof links of sibling PRs show one repo's receipt | Open | Add the leg index to the receipt path and proof link |
| 28 | 2026-12-07 | 4b | Phase 4b exit test needs the App with alert permissions (ISSUES #25) and a real critical alert | Can't be marked Done offline | Open | Owner runs it after pushing and granting permissions |
| 27 | 2026-12-07 | 4 | Scanner versions and download names in `vuln-scan/tools.json` were set without network access | First real run may fail to install a tool (fails loudly on checksum/name) | Open | Verify on the first scan run and fix `tools.json` |
| 26 | 2026-12-07 | 4 | App permission `checks` raised from read to write (verify lane) | Breaking permission change for clients | Open | Follow the permission-change SOP in RELEASE.md before the first client release |
| 25 | 2026-12-07 | 4 | Importing Dependabot/code-scanning alerts needs App permissions `security_events: read` and `vulnerability_alerts: read`, not in the manifest | Import is skipped (403/404 tolerated) | Open | Owner decides; add via the permission-change SOP |
| 24 | 2026-12-07 | 4 | A grouped SCA issue gives sec-fix one finding; others in the group wait for the next scan | Slower closure of multi-CVE packages | Open | Pass all group fingerprints to sec-fix |
| 23 | 2026-12-07 | 4 | `type:vuln` issues opened with `GITHUB_TOKEN` don't trigger intake/fix; `schedules.vuln_scan` is not read (cron is fixed in the caller) | Without the App, findings sit until someone runs `/factory` | Open | App token fixes triggering; document cron in the caller |
| 22 | 2026-12-07 | 4 | Phase 4 exit test needs GitHub, the App and Juice Shop + the owner's app | Can't be marked Done offline | Open | Owner runs it after pushing |
| 21 | 2026-12-07 | 3 | `software-factory/examples/github-app-manifest.json` still lists the older, wider permissions | Two manifests disagree | Open | Point docs at `factory-dev/github-app/manifest.json`; delete or update the example |
| 20 | 2026-12-07 | 3 | Reconcile App token covers every repo in the installation (no `repositories:` scope) | Wider token than needed | Open | Load config before minting and scope to factory + configured repos |
| 19 | 2026-12-07 | 3 | Targets owned by a different account than the factory repo stop the leg; `/factory revise` only works for PRs in the factory repo | Cross-org apps and cross-repo revise unsupported | Open | One token per owner; dispatch revise per repo |
| 18 | 2026-12-07 | 3 | Review job asks for `contents: write` only to write `factory-data` | Wider permission on the review job | Open | Move record-activity to its own small job |
| 17 | 2026-12-07 | 3 | No second-vendor runtime adapter yet; `models.review` defaults to claude-code | Review isn't truly independent yet | Open | Add a `codex` (or other vendor) adapter under `runtime/`; no runner change needed |
| 16 | 2026-12-07 | 3 | Repos with no CI checks never count as green | Drafts stay draft; stuck rule flags them after 24 h | Open | Accept, or let `apps[].repos[].require_checks: false` skip the rule |
| 15 | 2026-12-07 | 3 | Phase 3 exit test needs the App installed and a 2–3 repo feature | Can't be marked Done offline | Open | Owner creates the App from `factory-dev/github-app/manifest.json`, adds `FACTORY_APP_ID`/`FACTORY_APP_PRIVATE_KEY`, runs one multi-repo feature |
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
