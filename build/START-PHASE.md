# Start or resume a build phase

Bootstrap prompt for building the factory one phase at a time. In Claude Code run `/phase` (next phase) or `/phase 2` (a given phase). In any other tool, paste: "Follow build/START-PHASE.md for phase <n or next>."

## 1. Get your bearings (read only these)

1. `build/PLAN-ROUND4.md` and `software-factory/docs/TRUST-FIRST.md`: the current round (phases T0–T7) and its direction.
2. `build/PROGRESS.md`: which phase is current, what's done, where the last session stopped.
3. `build/ISSUES.md`: open issues that affect this phase.
4. The phase's section in `build/PLAN-ROUND4.md` (round 4) or `software-factory/docs/PLAN.md` (earlier phases): its goal, checklist and exit test.
5. `context/factory-design.md`, then only the docs the phase's tasks name.

If no phase was given, take the first one in `PROGRESS.md` that isn't Done. Don't start a phase while the previous phase's exit test hasn't passed, unless the user says so.

## 2. Plan, then wait

- Write a short plan: the checklist items in order, files you'll create or change, and how you'll run the exit test.
- List any **Open** ADR in `software-factory/docs/DECISIONS.md` that this phase depends on, with a recommended option. Ask the user to decide.
- Stop and wait for the user's OK before writing code.

## 3. Build

- Code lives in `factory-dev/`, in four parts: `engine/`, `dashboard/`, `github-app/`, `template/` (ADR-026). Read the README of each part you touch first, and keep it up to date if what's in the folder changes.
- CI and releases follow `software-factory/docs/RELEASE.md`.
- Run the part's lint and test commands before each commit. When you add or change a command, update the Commands section of `AGENTS.md` in the same commit.
- Keep it simple: no extra services, frameworks or abstractions the docs didn't call for.
- Work one checklist item at a time; commit after each with a clear message.
- Hit a problem, a workaround or a doubt? Add it to `build/ISSUES.md` straight away.
- Make a design choice the docs didn't settle? Add an ADR to `DECISIONS.md` (next number, the template at the end of that file, and a row in its table). Never edit an old ADR's decision; supersede it.

## 4. Finish the phase

1. Run the phase's exit test and keep the evidence (command output, run link, screenshot path).
2. Tick the done items in `PLAN.md`.
3. Update `build/PROGRESS.md`: status, dates, what was built, exit-test result and evidence, and the next step.
4. Update `build/ISSUES.md` (close fixed items) and `DECISIONS.md` (any Open ADR now decided).
5. If the design changed, update the affected docs, following the wiring rules in `context/factory-design.md`.
6. Commit, give the user a five-line summary, and stop. Don't roll into the next phase.

If the session ends mid-phase, fill in "Where the last session stopped" in `PROGRESS.md` before stopping.
