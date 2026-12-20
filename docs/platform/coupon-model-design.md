# Coupon model redesign (deferred)

Decided 20 Dec 2026 by Mark. Deferred to the end of the build: nothing here is built yet. Main keeps today's coupon code (one coupon per order) until this is built. Until then, if a shop starts using the platform, staff should not create coupons.

## Mark's model (decided)

1. Every coupon is set, when it is made in settings, as SINGLE-USE or MULTI-USE.
2. MULTI-USE (for example 10% off): applies to every line on that order, now and later (first month, extensions, added rentals, products) for as long as the order goes on.
3. SINGLE-USE (for example 20% off): applies only to the lines added to the order on the day it is used (first month, an extension, an added rental, products: whatever is added that day). One and done.
4. NO STACKING: a line gets one discount only, the biggest. A 10% multi-use and a 20% single-use on the same line: the line gets 20%. This also ends stacking for coupons marked "can be combined" (฿900 with a 10% returning discount and a 10% coupon: ฿729 today, ฿810 after). Confirmed by Mark.
5. A coupon can't be added to, changed on or removed from a line once that line is paid. Staff return/delete the line and enter it again with the coupon.
6. Deposits confirm the order. Coupons never apply to deposits. A deposit payment does not make a line paid; a line is paid when its rental/products are paid for. A line whose payments are fully refunded counts as unpaid.

Example (฿6,000 a month): multi-use 10% -> January ฿5,400, February extension ฿5,400, March ฿5,400. Single-use 20% used on the February extension -> February ฿4,800, January ฿5,400, March ฿5,400. January paid -> no coupon can go on January.

## Decisions taken with the model

- a. A coupon's conditions (minimum days, minimum spend, products, first pickup day) are checked once, when it is applied, and never re-checked later.
- b. A line that later changes (new dates, swap, return early) keeps its coupon's percentage on its new price.
- c. Fixed-amount coupons stay (details: open question 5 below).
- d. The returning-customer discount follows the same no-stacking rule: the biggest discount wins per line.
- e. Existing coupons become single-use when this ships. Mark (20 Dec): no shop has customers on coupons yet, so no special handling for existing orders is needed; check again when this is built.

## Open questions (decide when this is built)

1. Several months booked in one go. 3 months at ฿6,000 booked today with a 20% single-use: ฿14,400 (all three, all added today) or ฿16,800 (first month only)? Recommend all three: it is "what was added that day", with no extra rule.
2. Later the same day. 20% applied at 10:00, a ฿200 helmet added at 15:00: ฿160 automatically? Recommend yes, if unpaid, with no rule for midnight.
3. Products. A scooters-only coupon and a helmet added later: recommend the helmet gets nothing. "Its products" and "season discounts" stay a per-line filter; the other conditions are checked once.
4. Multi-use fixed. ฿500 off each line makes a ฿50 helmet free; ฿500 off each bill makes two helmets cost less added separately than together. Recommend not offering it: multi-use is percentage only.
5. Fixed single-use across months. ฿1,000 on 3 months of ฿6,000: by price is ฿333.33 a month, which needs rounding and leaves most of it on unpaid months. Recommend today's rule between bills (first bill ฿5,000, the rest carried) and by price inside a bill. On a changed line the baht share stays, never below ฿0.
6. Staff price changes. ฿6,000 typed down to ฿5,000 with a 10% coupon: is the typed price a "discount" that the coupon must beat, or a price the coupon comes off? Recommend unchanged from today (the two don't compete).
7. Partly paid, and ties. A bill with ฿1,000 of ฿5,400 paid: recommend it counts as paid. Equal discounts: the one already on the line stays, so a single-use is not spent for nothing.
8. Orders already out. Their next extension goes from ฿5,400 to ฿6,000 (section 5). Recommend accepting it after the count, with no data fix. Coordinator's alternative if orders with coupons exist by then: record a coupon already on an active order as multi-use for that order only, so its next extension stays at ฿5,400.
9. Returning-customer discount. Recommend it is judged once per order, then acts like a multi-use on rental lines. Booked A with a ฿100 coupon beating 10%, then B ฿900 added: ฿900 today, ฿810 after.

## When this is built

7 stages, about 1.5 to 2 weeks (section 7 of the report). Models proposed: Opus builds with Fable plan checks and Fable reviews for the money stages; Mark to confirm at the time. Closes #320 (items 2-6) and #324 when done; #320 item 7 (the count of orders with more than one booking charge) is separate and stays a pre-publish check. Re-check the report's file and function names against main first: they were read at main cc1286126170818ab905a51ea7aeeb6344c0d14c (20 Dec 2026).

## Design report (20 Dec 2026, read-only design chat, at main cc12861)

Coupon model design: single-use and multi-use (main at cc12861)

Read-only: nothing written, no stack, no tests run. The database and app maps come from two read-only helpers reading origin/main; I read discounts.ts, the issues, PROGRESS and the plan myself. Test counts are it( counts unless PROGRESS gives a case count. PROGRESS has no record of PR 323 yet; I took it from #320, #324 and the migration header.

### 1. The model in data

Today

| Where | What it holds |
|---|---|
| orders.coupon_id, coupon_amount | One coupon per order, both set or both empty |
| coupon_redemptions | One live use per order (unique index); amount sent by the app |
| Charge and line snapshots | discounts[] entries with source: "coupon", coupon_id, percent_bp, amount |
| order_lines | discount_total only; no coupon column |
| charge_rules | Day counting, grace and late rules; nothing to do with coupons |

Mark's "line" is a charge. First month, an extension, an added rental and added products are each an order_charges row. Paid is known per charge only (payment_allocations); a charge refunded in full adds up to 0 and already reads as unpaid; deposit money never sits on a charge. So rules 5 and 6 need no new money code.

Smallest change (one migration)

| Change | Why |
|---|---|
| coupons.usage: single or multi, default single | Rules 1 and e |
| New table order_coupons: order, coupon, usage, percent_bp or amount, applied_at, removed_at | The coupons on an order, drafts included, with the terms frozen when applied (decision a) |
| order_lines.coupon_id, coupon_amount | "This line got this coupon"; the percentage is read from order_coupons |
| coupon_redemptions unique index becomes (order, coupon) | An order can hold one multi-use and several single-use coupons |
| orders.coupon_id, coupon_amount | No longer written; the total is the sum over lines. Dropped in a later cleanup |

The coupon's total is derived from the lines, not kept in step by every function. That is where most of the PR 274-323 bugs lived.
Extend, add, swap and return early then need no coupon row lock: they add no use, and under decision a they re-check nothing. Only applying and releasing take the coupon's row, so the lock order doesn't change.

"The day": the calendar date on the order's location clock (as valid_from is judged today, never a Bangkok constant) of order_coupons.applied_at. A line belongs to the day its charge was first created; a re-issued line keeps its coupon.

"One and done" against the limits

| Limit | Counts |
|---|---|
| Total uses | One use per order per coupon, single-use or multi-use |
| Uses per customer | The same, by the order's customer |
| Same single-use coupon again on the same order | Refused while its use is live |
| Use given back | When no live line carries it (order cancelled, hold run out, lines deleted) |

### 2. Every path that touches coupons

Database

| Function | Verdict | Why |
|---|---|---|
| swap_order_coupon() | Removed | Replaced by apply_order_coupon() and remove_order_coupon(), on any live status |
| change_rental_dates() | Changed | coupon_amount, coupon_off, coupon_kept_as_booked, coupon_dropped, coupon_untouched and the five-place scan all go; a re-issued line keeps its coupon |
| cancel_rental() | Changed | coupon_amount goes; the use is released when no line carries it |
| store_charges() | Changed | Writes the two line columns through one shared check: a line may carry only a coupon the replaced line carried, or one live on the order |
| reserve_core(), reserve_existing() | Changed | coupon writes order_coupons and the line columns; coupon_off goes; the uses check under the coupon's row stays |
| confirm_hold, cancel_reservation, unreserve_order, settle_order_hold, the sweep | Changed, small | Release or re-take every coupon of the order, in id order |
| save_order() (customer change) | Changed, small | Per-customer check for each live coupon |
| add_to_order(), extend_rental(), swap_rental_unit(), return_early() | Changed | Lines may now carry a coupon; no coupon lock |
| save_coupon(), coupon_inputs*() | Changed | usage added; with_returning_discount no longer read |
| order_view() | Changed | Returns the order's coupons and each line's coupon |
| coupon_uses(), replace_charges(), order_charges_guard, return_rental(), pick_up() | Kept | |

App and packages

| Path | Verdict | Why |
|---|---|---|
| core/discounts.ts decideDiscounts() | Rewritten | Per line, biggest wins; no stacking; no order-wide comparison |
| core/booked-charges.ts | Changed | Percentage on every line added that day; fixed split per Q5 |
| quote(), quote-snapshot.ts | Kept | A line simply gets one discount entry |
| booking/coupons.ts, book-online.ts, staff-booking.ts, new-order flow | Changed | New decision and request shape; the #278 "both ways" pricing goes |
| order-changes.ts repricePart() | Mostly removed | additionOnly, asBooked, setAside, couponOnly, couponOff, couponDropped, couponKeptAsBooked, reused, BROKEN_BY_DATES, couponChangeRefusal() go |
| repricedParts() booked/added split | Removed | An added rental is a line like any other |
| extensionFor(), swapFor(), additionFor() | Changed | They price the line with its stored coupon or the order's multi-use; keep_last_discount carries only a staff price change |
| tookReturningDiscount*, withFlagKept() | Removed | Replaced by the per-line rule (Q9) |
| order-edit-confirm.ts, change-actions.ts | Changed | confirmCoupon becomes apply/remove; coupon keys go from dates, cancel and reserve |
| order-view-read.ts menu | Changed | "Coupons" on every live order, not only draft and held |
| Coupon settings (form, save, history) | Changed | The toggle in; "can be combined" out |
| Price check | Changed, small | Same decision, new words |
| Marketplace app | No change | It has no coupon code |

### 3. Mark's rulings

| Ruling | Verdict |
|---|---|
| #243 / PR 274 (tie between coupon and returning discount) | Retired; one tie rule in Q7 |
| #121 | Retired with #243 |
| #267 / PR 297 (draft refused, booked kept as booked, reused code) | Retired; "kept as booked" becomes the rule for every order (a) |
| #278 item 1 / PR 286 (compare on stored prices) | Retired, pending Q6 |
| #278 Q3-Q6 (booked cancel keeps both discounts) | Retired: no stacking |
| #288 / PR 300 (swap bills the new bike's season) | Kept; not a coupon rule |
| #299 / PR 302 (shop's change kept, customer's dates drop it) | Retired: never re-checked |
| #303 Q1 / PR 314 (added rental never touches the coupon) | Retired |
| #303 Q2 (an addition stays kind addition) | Kept |
| #315 / PR 319 (moved together = A alone + B alone) | Retired |
| #320 item 1 / PR 323 (swap prices the booked part alone) | Retired |
| #320 items 2-6, #324 (all) | Closed as moot |
| #320 item 7 (count of orders with two booking charges) | Kept: it is about the deposit |
| #119 / PR 292 (Reserve dialog, total_changed) | Kept; coupon_off retired |
| 5 Dec: returning discount fixed at booking | Replaced by d |
| Decisions 13 and 17 (no coupon on extensions) | Replaced |
| 4 Dec: a staff price change survives as the same percentage | Kept; the pattern for b |
| 18 Nov: a coupon that takes ฿0 uses no use; "can be used on season discounts" | Kept |

### 4. Tests

| File | Size | Verdict |
|---|---|---|
| tests/db/coupon-booked.test.ts | 107 cases | Retired |
| tests/db/coupon-added.test.ts | 109 | Retired |
| tests/db/coupon-together.test.ts | 112 | Retired |
| tests/db/coupon-spent.test.ts | 85 | Retired; about 6 rewritten as "never re-checked" |
| tests/db/coupon-278.test.ts | 18 | Retired |
| tests/db/coupon-swap.test.ts | 46 it | Rewritten as apply/remove |
| tests/db/coupon-dates.test.ts | 40 | Rewritten (b) |
| tests/db/reserve-discounts.test.ts | 25 | About 15 rewritten |
| tests/db/coupons.test.ts | 58 | Kept; about 10 changed |
| tests/db/order-changes.test.ts | 99 | About 21 rewritten |
| tests/db/order-core.test.ts, order-edits*.test.ts (4 files) | 134 | About 26 changed |
| rental-changes-money, swap-follow-ups, new-order-shown-total, charge-rules-snapshots | | 1-2 each changed |
| List tests: lock-takers, charge-writers, price-writer-factory, default-grants, tenant-isolation | | Lists updated; RLS test for the new table |
| core/discounts.test.ts | 73 | About 31 rewritten |
| core/booked-charges.test.ts, phase-2-accept.test.ts | 38 | About 10 changed |
| change-actions.test.ts | 82 | About 16 rewritten |
| lib/coupon-screens.test.ts, lib/coupons.test.ts | 83 | About 10 changed |
| lib/returning-reprice.test.ts | 12 | Retired or rewritten (Q9) |
| book-online.test.ts, staff-booking.test.ts, order-view-read.test.ts | | About 8 changed |
| e2e/coupons.spec.ts, coupon-dates.spec.ts, price-check.spec.ts | 16 | About 10 rewritten |

About 430 database cases go, and five new-stack shard weights with them.

### 5. Existing data

Coupons: all become single by default. A coupon with "can be combined" on stops stacking: ฿900 with a 10% returning discount and a 10% coupon is ฿729 today and ฿810 after.
Orders: the migration fills order_coupons and the line columns from orders.coupon_id and the line snapshots, as single-use, applied on the redemption's day. Paid lines are untouched.
One visible change on a live order: its next extension. Today it carries the last month's ratio (฿5,400); after, an order with an old (single-use) coupon extends at ฿6,000 (Q8).
Read-only counts before a publish, on staging and live:
- coupons by kind, and those with with_returning_discount on;
- orders with a coupon, by status;
- live redemptions;
- open lines whose snapshot holds a coupon entry, and orders where those don't add up to orders.coupon_amount;
- orders that are out with a coupon (the extension change);
- the existing two-booking-charges count.

The eighteen local migrations: land the redesign's database stages first and push once. Six of the eighteen (20270101000200, 000500 to 000900) are bodies this replaces, so staging would be checked twice. Nothing breaks the other way: the new migrations are new files guarded on the latest md5s. If the redesign will take more than about a week, push the eighteen now.

### 6. Staff screens

Order menu: "Coupons" replaces "Change coupon", on every live order.
The dialog lists the order's coupons ("WELCOME10: 10% on everything added to this order", "SAVE20: used 5 Feb, ฿1,200 off"), with a code box and Check. The preview shows each line's Was and Now, and why a line is skipped.
Totals card: each line shows its coupon; one "Coupons" total.
Settings: a two-way choice under Kind, and "Can be combined with the returning-customer discount" goes.

| Key | English (Thai needed, for Korn's review) |
|---|---|
| Toggle label | "How it is used" |
| Single-use | "Single-use: off what is added to the order on the day it is used" |
| Multi-use | "Multi-use: off everything on the order, now and later" |
| Note | "A line gets one discount only: the biggest." |
| Confirm | "Use this coupon" |
| Skipped, paid | "Paid: not changed. Return or delete the line and enter it again to use a coupon." |
| Skipped, smaller | "Another discount on this line is bigger." |
| Remove | "Take off unpaid lines" |
| Refusal | "This coupon has already been used on this order." |

### 7. Build plan

| Stage | PR | Migration | Money | Build / check | Pins |
|---|---|---|---|---|---|
| 1 | Core: per-line decision, planBookedCharges | No | Yes | Opus build, Fable plan check and review | ฿6,000 with 10% multi and 20% single: ฿4,800, not ฿4,320; ฿1,000 fixed never below ฿0 |
| 2 | Schema, backfill, the toggle (stored, not yet used) | Yes | No | Opus build, Fable review | Existing coupons read single; a backfilled order's totals unchanged |
| 3 | New order and online booking | Yes (reserve_core) | Yes | Fable plan, Opus build, Fable review | Multi 10%: January ฿5,400; last-use race still one winner |
| 4 | apply_order_coupon(), remove_order_coupon(), the dialog | Yes | Yes | Fable plan, Opus build, Fable review | January paid ฿5,400, 20% applied in February: February ฿4,800, January untouched; refunded January takes it |
| 5 | Later lines: extend, add, swap, return early | Yes | Yes | Fable plan, Opus build, Fable review | Multi: February and March ฿5,400; single in February: March ฿5,400 |
| 6 | Changed lines: dates, cancel; the old keys and swap_order_coupon() dropped | Yes | Yes | Fable plan, Opus build, Fable review | 20% extension cut to 2 weeks: 20% off the 2-week price; expired coupon stays |
| 7 | Retire tests, CLAUDE.md lock paragraph, PROGRESS, close #320 and #324, shard weights | No | No | Sonnet or Opus | Counts recorded |

Stages 3 to 6 each pin the reverse mix (old app on the new body, new app on the old), as PRs 314-323 did.

### 8. Questions for Mark

1. Several months booked in one go. 3 months at ฿6,000 booked today with a 20% single-use: ฿14,400 (all three, all added today) or ฿16,800 (first month only)? Recommend all three: it is "what was added that day", with no extra rule.
2. Later the same day. 20% applied at 10:00, a ฿200 helmet added at 15:00: ฿160 automatically? Recommend yes, if unpaid, with no rule for midnight.
3. Products. A scooters-only coupon and a helmet added later: recommend the helmet gets nothing. "Its products" and "season discounts" stay a per-line filter; the other conditions are checked once.
4. Multi-use fixed. ฿500 off each line makes a ฿50 helmet free; ฿500 off each bill makes two helmets cost less added separately than together. Recommend not offering it: multi-use is percentage only.
5. Fixed single-use across months. ฿1,000 on 3 months of ฿6,000: by price is ฿333.33 a month, which needs rounding and leaves most of it on unpaid months. Recommend today's rule between bills (first bill ฿5,000, the rest carried) and by price inside a bill. On a changed line the baht share stays, never below ฿0.
6. Staff price changes. ฿6,000 typed down to ฿5,000 with a 10% coupon: is the typed price a "discount" that the coupon must beat, or a price the coupon comes off? Recommend unchanged from today (the two don't compete).
7. Partly paid, and ties. A bill with ฿1,000 of ฿5,400 paid: recommend it counts as paid. Equal discounts: the one already on the line stays, so a single-use is not spent for nothing.
8. Orders already out. Their next extension goes from ฿5,400 to ฿6,000 (section 5). Recommend accepting it after the count, with no data fix.
9. Returning-customer discount. Recommend it is judged once per order, then acts like a multi-use on rental lines. Booked A with a ฿100 coupon beating 10%, then B ฿900 added: ฿900 today, ฿810 after.

Better left out than given a rule: choosing which lines a coupon goes on, a coupon box inside each Add and Extend dialog, and anything special for late charges (they are a new line that day, like any other).
