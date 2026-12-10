# CI/CD and release SOPs

How each part of the factory is tested, versioned and shipped, and the standard procedures for releasing, upgrading clients, hotfixing and changing App permissions. Code layout: `factory-dev/README.md`.

## 1. What ships, and how

| Part | Source (dev) | Ships as | Version |
|---|---|---|---|
| Engine | `factory-dev/engine/` | `factory-engine` repo, mirrored into each client org (ADR-007) | Semver tag `vX.Y.Z` plus moving major tag `vX` |
| Dashboard | `factory-dev/dashboard/` | Built static files attached to the engine release; deployed by the client's `factory-pages` workflow | Same as engine |
| Client App files (optional, `client-app` mode) | `factory-dev/github-app/` | Manifest and `permissions.md` inside the engine release; the sign-in helper is archived (ADR-041) | Same as engine |
| Template | `factory-dev/template/` | `factory-template` repo | Same as engine; changes noted in release notes |

One version number for everything keeps support simple: a client is "on v1.4".

## 2. CI (every pull request)

Workflows in the repo root `.github/workflows/`, each filtered to its folder's paths.

| Workflow | Runs on changes to | Checks |
|---|---|---|
| `ci-engine` | `factory-dev/engine/**` | `actionlint`, `zizmor`, JSON Schema validation, bundle tests on a fixture repo |
| `ci-dashboard` | `factory-dev/dashboard/**` | Lint, unit tests, build, link and accessibility check |
| `ci-github-app` | `factory-dev/github-app/**` | Manifest validation, every permission documented in `permissions.md` |
| `ci-template` | `factory-dev/template/**` | `actionlint`, `factory.yml` schema validation |
| `e2e` | Nightly and before every release | Creates a repo from the template in a test org, runs setup, runs one order end to end (feature and CVE fix) |

Branch protection on `main`: all CI green, one review, no direct pushes.

## 3. Release SOP

1. **Freeze.** Pick the commit; open a release PR that updates `CHANGELOG.md` (Added / Changed / Fixed / Breaking / Permission changes / Template changes).
2. **Verify.** `e2e` green on that commit; ADRs for any behaviour change are Decided.
3. **Tag.** Merge the release PR, tag `vX.Y.Z`, move `vX`. Third-party actions pinned by SHA.
4. **Publish.** Release workflow: moves `.github/workflows/engine-*.yml` into the engine (dropping the prefix) and rewrites `./factory-dev/engine/actions/<name>` to `<org>/factory-engine/actions/<name>@<tag>` (ADR-028), builds the dashboard, packages the github-app files, creates a signed GitHub release with artifacts and notes, pushes the engine to `factory-engine` and syncs `template/` to `factory-template`.
5. **Client upgrade.** Each client's `sync-engine` workflow opens a PR in their engine mirror; they review and merge (section 4).
6. **Announce.** Release notes to clients, highlighting breaking, permission and template changes.

Version rules: patch = fixes only; minor = new features, backward compatible; major = breaking `factory.yml`, workflow inputs or permissions.

## 4. Client upgrade SOP

1. The `sync-engine` PR appears in the client's engine mirror.
2. The client's platform admin reads the release notes, merges the PR.
3. If the release has **template changes**, the factory opens a second PR in the client's factory repo with the updated caller workflows or `factory.yml` migration.
4. If it has **permission changes**, follow section 6 before merging.
5. Run `factory-setup` in check mode; the dashboard shows the new version.

## 5. Hotfix and rollback SOP

- **Hotfix:** branch from the release tag, fix, CI and `e2e` green, release `vX.Y.(Z+1)` through the normal steps.
- **Rollback (us):** move the `vX` tag back to the last good release and publish a notice.
- **Rollback (client):** revert the `sync-engine` merge in their mirror; callers pinned to `vX` pick it up. **Stop the line** pauses everything while deciding.

## 6. Permission-change SOP

A new client-App permission or event changes what clients who use `client-app` mode have agreed to. Clients on the default built-in token are not affected (they grant permissions in their own workflow files, which the upgrade pull request shows).

1. Record it in an ADR and in `github-app/permissions.md` (which lane needs it, and why).
2. Update `manifest.json` in the same change (CI checks the two agree); mark the release as having permission changes, which the `sync-engine` pull request flags in its "Permission changes" section.
3. Client: an org owner approves the new permissions in the App settings before merging the upgrade. Until then, the lane that needs it stays off; nothing else breaks.
