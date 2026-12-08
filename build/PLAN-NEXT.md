# Plan: open agent commands + better specs (round 3)

Written 2026-12-09. Owner decisions needed are marked **Decide**.

## Part A — Any command, locked network (agents that can actually work)

Why: a fixed command list can't cover client repos (make, gradle, npm scripts, single tests). After the agent/publish split the agent job holds no write token and no App key, so the real risk is the model key leaking over the network, not commands.

| # | Change | Where |
|---|---|---|
| A1 | New shell mode `open` (any Bash). dev, bugfix, sec-fix default to `open`; spec, review, investigate, qa stay read-only (no Bash). `allowlist` stays for clients who want it. | bundle.schema.json, bundle.yml files, runner.py `allowed_tools` |
| A2 | Network lock on every agent job that runs Bash: allow the model endpoint (api.anthropic.com, or Bedrock/Vertex host from config) + package registries for the repo's `stack` (npm/yarn, PyPI, Maven Central, Go proxy, crates, RubyGems, NuGet) + GitHub Actions service hosts. Everything else dropped and logged. | reuse actions/egress-lock (hosts.py gets a `registries_for(stack)` table); engine-build/fix agent jobs |
| A3 | `network.allow_extra` in factory.yml for hosts a client needs (private registry, docs site). | schema, hosts.py |
| A4 | Drops are reported in the Proof and the run summary; a run with drops is not failed (agents probe), but the hosts are listed so a person can allow them. | egress-report, publish proof |
| A5 | Tests: hosts per stack, allow_extra, open mode allows any Bash, read-only bundles get none. | test_bundle_runner, test_pentest (hosts) |

Risk left: the lock is iptables on a GitHub-hosted runner (best effort; root could lift it). Hardening later: run the agent in a container with no NET_ADMIN.
**Decide:** default `open` for dev/bugfix/sec-fix (recommended) or opt-in per app.

## Part B — Better specs and builds (accuracy and tokens)

Findings from research, and what each changes here:

| Finding | Change in our bundles |
|---|---|
| Spec size should follow risk, not tool verbosity; Kiro turned a small bug into 4 stories / 16 criteria. What matters is whether the spec can tell right code from wrong code. | **B1 Right-size.** Tier 1: max 5 acceptance criteria, Design ≤ 10 lines, no user stories. Tier 2 gets the full form. spec_lint enforces the caps. Each criterion must be *discriminating*: it would fail for a plausible wrong implementation. |
| EARS ("WHEN … the system SHALL …") makes each criterion testable and convertible to a test. | **B2 EARS criteria.** Acceptance criteria written as EARS, each with one concrete example (input → expected). spec_lint checks the WHEN/IF/WHILE … SHALL shape. |
| Specs should state constraints: what to reuse and what must not change. | **B3 Constraints section** (`## Must not change`) replaces free-form risks for that purpose; dev prompt treats it as hard rules. |
| Brownfield changes are best described as deltas (ADDED / MODIFIED / REMOVED behaviour) — OpenSpec. | **B4 Behaviour delta** in Design: "Current → New" lines for modified behaviour. (Living per-capability specs: later, not now.) |
| Clarify before planning; analyze cross-artifact consistency before implementing — Spec Kit's quality gates. | **B5 Clarify pass** inside the spec agent (fixed ambiguity checklist: users, inputs/limits, errors, permissions, data, non-goals) → questions go to the PR, not guesses. **B6 Analyze check** (deterministic, in spec_lint): every criterion covered by a slice and a test-plan line; every slice criterion exists; no orphan slices. |
| Agents do best with one feature at a time, a JSON feature list whose only editable field is pass/fail, and a progress file (Anthropic long-running harness). | **B7 Slice loop.** slices.json gets `status` (todo/done); dev works one slice at a time, writes the slice's tests first, then code, runs them, flips `status`. The publish job rejects changes to anything in slices.json except `status`. |
| Tests first: write failing tests from the criteria, then implement without editing them. | **B8 Test-first proof.** dev records criterion → test names; repro-style check: new tests fail on the base, pass on the head (reuse repro_check logic). Proof lists criterion → test → pass. |
| Always-present compressed context beats on-demand skills (Vercel: 8 KB index in AGENTS.md 100% vs skills 79%). | **B9 Passive context.** Move the must-follow rules from the `spec-writing` / dev skills into the prompts (short), keep skills only for long reference. Give each agent a compact **repo map** (tree to depth 3 + key files + the repo's AGENTS.md if present, ≤ 8 KB) in its input instead of letting it explore from scratch. |
| Context is a finite attention budget; load just-in-time, use subagents for exploration. | **B10 Token budget.** Explorer subagent on a cheaper model (`models.explore`, default Haiku/Sonnet); main agent gets the map + explorer summary. Per-tier max turns (tier 1: 25, tier 2: 60). Prompts trimmed (target −30% words). Record tokens per stage in receipts → weekly report shows cost per spec / per slice. |
| The spec itself needs review before code. | **B11 Spec review (tier 2 only).** The review bundle (second model) comments on the spec PR: ambiguity, missing criteria, contradictions. Human still approves. |

## Part C — Measure it (so "better" is a number)

| # | Change |
|---|---|
| C1 | **Bundle evals**: 10 golden work items (5 feature, 5 bug) on a small fixture repo; run spec+build with the real model nightly-on-demand; score: spec lint pass, criteria count vs cap, build tests pass, tokens, turns, cost. Stored in factory-data/evals/. |
| C2 | Weekly report adds: tokens per merged item, spec rework (spec PR revisions), first-pass build success. |
| C3 | Re-run round-2 adversarial testers after A+B. |

## Order and size

1. A1–A5 (unblocks agents) — 1 fixer.
2. B1, B2, B3, B5, B6, B9 (spec bundle + lint) — 1 fixer.  B7, B8, B10 (dev/bugfix + runner + publish) — 1 fixer.  B4, B11 after.
3. C1–C2 — 1 fixer. Then round-2 testers.
Opus reviews each; owner pushes after each batch.
