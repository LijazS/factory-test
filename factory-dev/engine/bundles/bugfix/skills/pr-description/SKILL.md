---
name: pr-description
description: How to write outputs.pr_body for the bug fix PR, with the failing-before and passing-after proof. Use at the end, when writing result.json.
---

# PR description

`outputs.pr_body` is Markdown with these sections, in this order. A reviewer should see the proof without running anything.

```
## What changed
The root cause in one or two sentences, then the fix. Name the main files.

## Failing before / Passing after
Repro command: `<outputs.repro.command>`
- Before the fix: FAILS, with the key line of the failure message.
- After the fix: PASSES.

## How it was tested
The repo's build, test and lint commands you ran and their result.
```

Rules:

- Short and factual. Quote the real failure line, do not paraphrase it.
- Name the test file(s) from `outputs.repro.test_files`.
- In revise mode, add a line per review comment: what you did about it.
- Do not repeat the work item number or add "Part of #..."; the publish step adds it.
