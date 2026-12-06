---
name: spec-writing
description: How to write spec.md and slices.json for a factory work item. Use when drafting or revising a spec; covers the eight sections, tier rules, slicing and open questions.
---

# Writing a spec

Write `specs/<NNNN>-<slug>/spec.md` and `slices.json`. Plain words, short sentences. A product owner must be able to approve it without reading code.

## spec.md: eight `## ` sections, in this order

1. `## Problem & users`: the request in plain words. Who has the problem and why it matters.
2. `## Acceptance criteria`: a numbered list (`1.`, `2.`, ...). Each item is one testable statement.
3. `## Out of scope`: what this will not do. Write "Nothing noted" if truly empty.
4. `## Affected apps & repos`: each repo as `owner/name`, with one line on why it changes.
5. `## Design`: how it works. Tier 1: a few lines. Tier 2: components, `Contracts` (API and schema changes), data changes and a sequence outline.
6. `## Slices`: a table or list summarising `slices.json` (id, repo, title, criteria covered).
7. `## Test plan`: how each acceptance criterion is checked, in plain language (unit, integration, end to end).
8. `## Risks, open questions, rollback`: risks, every open question, and how to roll back.

Do not rename or drop headings; the spec lint check looks for them.

## Tier rules

The tier is the `tier:<n>` label on the work item.

| Tier | Spec |
|---|---|
| 1 | Short: sections 1, 2, 4, 6 and 7 carry the content; Design and Risks can be a few lines. |
| 2 | Full. Design must have a "Contracts" part (API or schema, before and after) and the last section must have a "Rollback" part. A tech lead approves these specs. |

Tier 0 items skip the spec stage.

## Slices

- Each slice is a vertical, end-to-end, testable piece of about 100 to 300 changed lines. Split anything bigger; merge anything much smaller.
- One repo per slice. Use repo names from the factory config.
- Order by dependency: foundations first (model, migration), then behaviour, then UI.

`slices.json` is a list:

```json
[
  {"id": 1, "repo": "acme/shop-orders", "title": "Coupon model + migration", "acceptance": [1], "depends_on": []},
  {"id": 2, "repo": "acme/shop-orders", "title": "Apply coupon at checkout API", "acceptance": [2, 3], "depends_on": [1]}
]
```

`id` is a unique integer, `acceptance` lists criterion numbers from spec.md, `depends_on` lists ids of earlier slices.

## Open questions, not guesses

If you do not know something (a contract, a rule, a limit), write it as a question under section 8 and make the design say "depends on question N". If acceptance criteria cannot be written at all, stop and return `needs_human` with specific questions.
