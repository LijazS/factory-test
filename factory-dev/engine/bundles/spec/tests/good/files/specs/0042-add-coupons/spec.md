# Add coupons at checkout

## Problem & users

Shoppers have discount codes from marketing emails but cannot use them. Support gets about 20 tickets a week asking for manual refunds.

## Acceptance criteria

1. WHEN a shopper enters a valid coupon code at checkout, the system SHALL lower the order total by the coupon amount.
   Example: total 50.00, code SAVE5 (5.00 off) -> total 45.00.
2. IF the code is expired or unknown, THEN the system SHALL reject it with a clear message and leave the total unchanged.
   Example: code OLD10 (expired) -> message "Coupon not valid", total stays 50.00.
3. WHEN a second coupon is applied to the same order, the system SHALL refuse it.
   Example: SAVE5 already applied, then SAVE7 -> rejected, total stays 45.00.
4. WHERE the order has a coupon, the checkout page SHALL show the code field and the discount line.
   Example: SAVE5 applied -> a line "Coupon SAVE5: -5.00" is visible.

## Out of scope

- Creating coupons (admins use the existing tool).
- Stacking several coupons.

## Must not change

- Reuse the existing admin coupon tool; do not add a second way to create coupons.
- Do not change the existing `orders` table columns.

## Affected apps & repos

- `acme/shop-orders`: coupon storage and the apply endpoint.
- `acme/shop-frontend`: the code field on the checkout page.

## Design

Contracts:

- New table `coupons(code, amount_cents, expires_at)`; additive migration, no change to existing tables.
- New endpoint `POST /orders/{id}/coupon` with body `{"code": "SAVE5"}`. Returns 200 with the new total, or 422 with `{"error": "invalid_coupon"}`.

Sequence: the page posts the code, the orders service looks it up, applies it to the order and returns the total.

## Slices

| Slice | Repo | Covers |
|---|---|---|
| 1 Coupon model + migration | acme/shop-orders | 1 |
| 2 Apply coupon API | acme/shop-orders | 2, 3 |
| 3 Coupon field on checkout page | acme/shop-frontend | 4 |

## Test plan

- Unit: coupon lookup, expiry, once-per-order rule (criteria 1 to 3).
- API test: apply a valid and an invalid code.
- End to end: enter a code on the checkout page and see the new total (criteria 1 and 4).

## Risks, open questions, rollback

- Risk: a coupon applied twice by concurrent requests. Use a unique constraint on (order, coupon).
- Open question 1: should coupons apply before or after tax?
- Rollback: the new endpoint and field sit behind a flag `coupons_enabled`; turn it off, then drop the table in a later release.
