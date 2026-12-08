---
name: spec-writing
description: Longer reference and examples for spec.md and slices.json. The must-follow rules are in the prompt; read this for examples of sections, EARS and slices.
---

# Spec reference

The prompt rules win. A product owner must be able to approve the spec without reading code.

## Section examples

- Must not change: "Reuse `PriceCalculator`. Do not change the `orders` table columns."
- Design, changed behaviour: `Current: totals ignore codes -> New: totals subtract a valid coupon`.
- Test plan: name each criterion, e.g. "criterion 2: unit test on expiry".
- Tier 2 only: Design has a "Contracts" part (API or schema, before and after); the last section has a "Rollback" part.

## EARS patterns

- `WHEN <trigger> the system SHALL <behaviour>`
- `IF <bad condition> THEN the system SHALL <behaviour>`
- `WHILE <state> the system SHALL <behaviour>`
- `WHERE <feature is on> the system SHALL <behaviour>`
- `The <system> SHALL <behaviour>` (always true)

Weak: "Rejects a bad code." Strong: "Rejects an expired code and keeps the total." with `Example: OLD10 on 50.00 -> total 50.00`.

## slices.json

```json
[
  {"id": 1, "repo": "acme/shop-orders", "title": "Coupon model + migration", "acceptance": [1], "depends_on": []},
  {"id": 2, "repo": "acme/shop-orders", "title": "Apply coupon API", "acceptance": [2, 3], "depends_on": [1]}
]
```

`id` is a unique integer, `acceptance` lists criterion numbers, `depends_on` lists earlier ids.
