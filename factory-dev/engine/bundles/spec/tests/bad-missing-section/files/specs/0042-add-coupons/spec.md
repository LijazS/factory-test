# Add coupons at checkout

## Problem & users

Shoppers have discount codes from marketing emails but cannot use them. Support gets about 20 tickets a week asking for manual refunds.

## Acceptance criteria

1. A shopper can enter a valid coupon code at checkout and the order total drops by the coupon amount.
2. An expired or unknown code is rejected with a clear message and the total does not change.
3. A coupon can be used once per order.
4. The checkout page shows the code field and the discount line.

## Out of scope

- Creating coupons (admins use the existing tool).
- Stacking several coupons.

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

## Testing notes

- Unit: coupon lookup, expiry, once-per-order rule (criteria 1 to 3).
- API test: apply a valid and an invalid code.
- End to end: enter a code on the checkout page and see the new total (criteria 1 and 4).

## Risks, open questions, rollback

- Risk: a coupon applied twice by concurrent requests. Use a unique constraint on (order, coupon).
- Open question 1: should coupons apply before or after tax?
- Rollback: the new endpoint and field sit behind a flag `coupons_enabled`; turn it off, then drop the table in a later release.
