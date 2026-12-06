---
name: vertical-slices
description: How to work through approved slices in order. Use when starting the build, and when deciding what counts as done for a slice.
---

# Working slice by slice

A slice is a vertical piece: it cuts through every layer it needs (data, logic, API, UI) and can be tested on its own.

1. Order the slices by `depends_on`. Never start a slice before its dependencies are done and green.
2. For each slice: write tests from its acceptance criteria, make them pass, run build, test and lint, then move on.
3. A slice is done only when its tests pass and the repo's commands are green. Add its id to `slices_done` then, not before.
4. Do not bundle: no refactors, renames or "while I am here" changes that no slice asks for.
5. If a later slice shows an earlier one was wrong, fix the earlier one and re-run everything.
6. If you run out of turns or hit a wall, stop cleanly. Leave the finished slices green, list the rest as not done and return `needs_human`.
