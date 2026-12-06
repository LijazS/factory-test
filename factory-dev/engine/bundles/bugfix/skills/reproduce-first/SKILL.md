---
name: reproduce-first
description: How to reproduce a bug with a failing test before fixing it, and what to do when you cannot. Use at the start of every bug fix.
---

# Reproduce first, fix second

1. Read the report: what happened, what should happen, steps, stack trace. Note the smallest input that shows it.
2. Write one test at the lowest level that still shows the bug (a unit test beats an end-to-end test). Name it after the behaviour, for example `test_total_ignores_negative_quantity`.
3. Run it before touching the code. It must fail, and the message must match the report. A test that fails for another reason does not count.
4. Fix the code. Smallest change, root cause. Do not edit the test to fit the fix.
5. Run the same command again: it must pass. Then run the whole build, test and lint set.
6. Record `outputs.repro`: `test_files` (the test files you added or changed) and `command` (one shell command from the repo root that runs just them). The factory re-checks this: the command must fail without your fix and pass with it.

## When you cannot reproduce

Try honestly: the exact steps, nearby inputs, the versions in the report. After a few attempts stop, return `needs_human` and write in the summary what you tried and what each attempt showed. Ask for the missing detail (input, environment, logs). Do not guess a fix.

The only exception to "no fix without a repro test" is a work item with the label `no-repro-ok`.
