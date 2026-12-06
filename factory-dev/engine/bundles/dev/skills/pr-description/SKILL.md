---
name: pr-description
description: How to write outputs.pr_body for the code PR. Use at the end, when writing result.json.
---

# PR description

`outputs.pr_body` is Markdown with exactly these three sections, in this order. A reviewer should understand the change without reading the diff first.

```
## What changed
Plain sentences, grouped by behaviour (not by file). Name the main files. List any new dependency or config change here.

## How it was tested
The commands you ran and their result (build, test, lint). The new tests and which acceptance criterion each covers.

## Slices covered
- <id>: <title>
```

Rules:

- Short and factual. No marketing words, no claims you did not check.
- Only list slices you finished (the ones in `slices_done`). If some are not done, say so under "What changed".
- In revise mode, add a line per review comment: what you did about it.
- Do not repeat the work item number or add "Part of #..."; the publish step adds it.
