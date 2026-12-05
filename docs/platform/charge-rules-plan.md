# Charge rules plan

**Draft 1, 5 Dec 2026.** Plan only: no code, no migration, nothing applied anywhere, no local stack started. Written from `main` at `5e7ab6b` (Phase 3 stage 12 part A merged; latest migration `20261210000100_platform_timeline_overdue`). Mark's seven decisions (5 Dec 2026) are fixed and quoted in §1. Every other choice is a proposal for Mark, and §12 lists the ones that are his to make. A Fable design review follows this draft.

**Why now.** `docs/phase-3m-plan.md` §0 lists "Charge rules (pickup-day and return-day)" as **Needed first** (Mark, 5 Dec 2026), and its Summary item 2 and the risk table (§9, "3M waits on Phase 3's end, the charge rules, the Neon move and now K2") put them between Phase 3 and the Neon cutover: Phase 3 → charge rules → Neon move → 3M (3M plan F15). The SPEC's pricing section says "Charge rules (pickup-day and return-day): after Phase 3, before 3M" (SPEC, Pricing › Still to come), and `docs/PROGRESS.md` (Gates before 3M) says "no plan yet". 3M needs them first because 3M's quotes (`search_offers`, `get_quote`, `create_booking`, renter date changes: 3M plan §4.1, §4.8) run `quote()` on the shop's pricing inputs, and decision 6 below says those quotes use the shop's charge rules. Building 3M's `marketplace_api` once, with the rules already in `quote()` and in the order snapshot, avoids re-opening its pricing inputs and its snapshot later.

**Read for this:** `docs/platform/SPEC.md` (Pricing rules in force, Still to come, decision 26); `docs/products-redesign.md` §9.17 (the Booqable-style rules designed earlier), §9.18, §9.19, decision 25; `docs/phase-3-plan.md` §3.2, §3.3, §6.1 to §6.3, §11 (decisions 7, 8, 21); `docs/phase-3m-plan.md` §0, §3, §4.1, §4.8, §8; `docs/platform/3m-open-points.md` point 3 (the no-show wait); the code and SQL listed in §2.

**Facts and inferences.** A statement with a file or section reference is documented fact. *(Inference)* marks my own reading, not checked by running anything.

## Summary

1. **Three shop settings, read by one function.** *Count days by* (24-hour periods, the default, or calendar days), *Grace time on returns* (minutes, default 0) and *Charge late returns by the hour* (off by default). They feed `rentalDays()` and the pricer in `@mango/core`, which is already the only place a rental day is counted (`packages/core/src/rental-days.ts`, "This is the only place a rental day is counted, for every channel"). The type and the plumbing are already there: `ChargeRules` is an empty type that every caller passes through, and `snapshotQuote()` refuses a line with rules "so they can't be dropped without anyone noticing" (PROGRESS, stage D note 9).
2. **The grace setting exists already**: `tenants.late_return_grace_minutes`, built in Phase 3 stage 4 with a default of 60 (decision 21), shown in Settings › Orders. Mark's decision 2 makes its default 0, and it now also takes part in counting days. It is also the Moto Mangos no-show wait (3m-open-points point 3) and delays the overdue alert, so changing it to 0 changes those too: **Q3**.
3. **Hourly prices exist**: `price_templates.hourly` (optional, `> 0`), used today for rentals under 24 hours, "never more than the 1-day total" (`rental-price.ts`). The hourly late charge uses it, as the brief says. A product with no hourly price is charged the full day (**Q4**).
4. **Calendar days are a widening of the charged span**: from 00:00 on the pickup date to 24:00 on the return date, then counted in 24-hour wall-clock days, so months, seasons, continuations and DST all keep working through the same code.
5. **Rule order:** grace first (on a recorded return only), then day counting, then the hourly late charge with the one-day cap. §4 has the worked baht tables, every combination.
6. **Each order keeps the rules it was made with**: a new `orders.charge_rules` column, filled by the database from the shop's settings when the order is inserted; every later pricing of the order (re-price, extend, swap, change dates, late return, return-time edit, renter date change at 3M) uses it, and `store_charges()` refuses a charge whose snapshot names other rules. A settings change never re-prices an existing order.
7. **One migration, five build stages (CR1 to CR5)**, before the Neon baseline is made and well before 3M (§9). Fable builds the core maths and the migration; Opus builds the callers and the screen.
8. **Out of scope** (decision 7): minimum rental length (the booking rules' existing minimum days are untouched), half-day rates, and the five Booqable-style rules of products-redesign §9.17 (pickup-day and return-day cut-off times, skipped weekdays). §9.17 is replaced by this plan (§10).
9. **Eight questions for Mark** (§12), each with a baht example and a recommendation.

## 1. Mark's decisions (5 Dec 2026)

| # | Decision | Where in this plan |
| --- | --- | --- |
| D1 | Charge rules are per-shop settings. The default stays BSR's rule: 24 hours = 1 rental day, each additional partial 24-hour block = 1 more day, no grace period | §3, §4 |
| D2 | Grace period on return: a shop setting, length chosen by the shop, default 0 = off. At ฿300/day, picked up Monday 10:00: returned Wednesday 10:45 is 3 days (฿900) with no grace, 2 days (฿600) with a 1-hour grace | §3, §4.1, Q1 to Q3 |
| D3 | Day counting selectable per shop: "24-hour periods" (default) or "calendar days", where pickup day and return day each count. Monday 18:00 to Tuesday 09:00 is 1 day (฿300) on 24-hour periods and 2 days (฿600) on calendar days | §3, §4.2, §5 |
| D4 | Late hours charged hourly, capped at one day's price: an optional shop setting. 3 hours late at ฿50/hour = ฿150 instead of a full extra day at ฿300 | §3, §4.3, §6 |
| D5 | When staff change the return time on a late return, the shop's rules work out the extra charge automatically. Staff can override the amount under the same shop permission setting that already governs price changes (`staff_can_change_price`) | §2.3, §7.4, Q7 |
| D6 | Moto Mangos quotes use the shop's charge rules. A late charge is between the shop and the customer and carries no Moto Mangos fee (the fee is fixed by what was booked) | §2.4, §7.5 |
| D7 | Out of scope for now: minimum rental length, half-day rates, any other charge rules | Summary 8, §10 |

## 2. Where days are counted today, and every place that must use the rules

### 2.1 `@mango/core` (pure)

| File, function | What it does today | Change |
| --- | --- | --- |
| `rental-days.ts`: `ChargeRules`, `RentalDaysOptions`, `span()`, `assertNoRules()` | `ChargeRules = Readonly<Record<string, never>>`; any key throws "Charge rules are not built yet" | Becomes the real type (§3.2); `span()` widens to whole dates for calendar days (§5) |
| `rental-days.ts`: `rentalDays()` | `ceil((end − start) / 24 h)` on the location's wall clock | Counts the widened span; unchanged for the default rules |
| `rental-days.ts`: `isUnderOneDay()`, `rentalHours()` | Under 24 hours on the clock; started elapsed hours | Calendar days: "under one day" also needs the same calendar date (§6.3) |
| `rental-days.ts`: `rentalMonths()` | Whole months date to date from the pickup, leftover started days | Anchored on the widened start (00:00 on the pickup date) for calendar days (§5.3) |
| `rental-price.ts`: `tieredPrice()`, `chargedPeriods()`, `unitPrice()` | Hourly under a day capped at the 1-day total; list total up to 30 days; months plus long-stay days; per-period counts | Pass the rules through (already plumbed via `span.rules`); calendar condition on the hourly branch |
| `rental-price.ts`: `continuationPrice()` | Whole rental to the new end less the rental to the old end: the extension and the late charge | Unchanged formula; new sibling `lateReturnPrice()` for D2 and D4 (§4.3) |
| `season.ts`: `chargedPeriodStarts()`, `periodsBilled()` | Each charged day belongs to the calendar day it starts on | Calendar days: period starts at 00:00 of each date; the late part-day belongs to the date it starts on (§5.4) |
| `booked-charges.ts`: `isLong()`, `months()` | Over 30 days (with `span.rules`) gives one charge per month period | Rules already passed; month cuts anchored as `rentalMonths()` |
| `rental-period.ts`: `extensionPeriods()` | `rentalDays(rentalStart, newEnd, { timeZone })` **with no rules** | Must take the rules (a caller passing none would split differently from the pricer) |
| `rental-period.ts`: the swap's remaining share (`swapAmounts`) | `rentalDays(..., { rules: period.rules })` | Already passes them |
| `booking-rules.ts`: `checkBooking()` minimum days | `rentalDays(start, end, { timeZone })` **with no rules** | Takes the day counting (not the grace), so "minimum 2 days" means 2 charged days. The minimum itself is unchanged (D7) |
| `discounts.ts`: coupon `minDays` | Passes `line.span.rules` | Nothing |
| `quote.ts`, `quote-snapshot.ts`: `snapshotQuote()` | Refuses a line whose `span.rules` has a key; snapshot version 2 (stage 12 part A) | Stores the rules: **snapshot version 3**; a version 1 or 2 snapshot reads as the default rules (§7.2) |
| `charge-difference.ts`: `chargeDifference()` | Old charge snapshot vs new quote | Nothing new: the new quote carries the order's rules |

### 2.2 `@mango/booking` and the platform app

| Place | Today | Change |
| --- | --- | --- |
| `packages/booking/src/pricing-inputs.ts` | Reads the shop's pricing inputs (`hourly` per list) | Also reads the shop's charge rules (new booking) or the order's (`orders.charge_rules`, any later pricing) |
| `packages/booking/src/book-online.ts` (`bookOnline()`) | One `quote()` per booking | Quotes with the shop's rules; the database checks them (§7.3) |
| `apps/platform/lib/staff-booking.ts`, New order, Check a price (Pricing tab) | `quote()` with no rules | The shop's rules |
| Draft re-price, `edit_charges` callers, `add_to_order`, `change_rental_dates`, Extend, Swap | `quote()` / `continuationPrice()` with no rules | The order's rules |
| `packages/booking/src/rental-changes.ts`: `lateChargeOf()`, `lateDifferenceOf()` | `extensionPrice` from the rental's end to the return | `lateReturnPrice()` with the order's rules (§4.3) |
| `apps/platform/lib/order-change-rules.ts`: `isLate()`, `lateFrom()`, the long-rental check | Late = end + `late_return_grace_minutes` of the shop now; `rentalDays(rentalStart, newEnd, { timeZone })` without rules | The grace from the order's rules; the long check with them |
| `apps/platform/lib/order-changes.ts` (return, Edit return time) | Reads `settings.late_return_grace_minutes` | Reads the order's rules |
| `apps/platform/lib/today-board.ts`, Dashboard | "Within the grace time" from the shop's grace | Unchanged meaning (an alert, not money); reads the shop's setting |
| `apps/platform/lib/order-view.ts`: `noShowFrom()` | Moto Mangos no-show from pickup + the shop's grace | Per Q3 |

### 2.3 SQL

| Function (migration) | Today | Change |
| --- | --- | --- |
| `platform.return_rental()` (`20261207000100`) | `v_late := v_at > ends_at + tenants.late_return_grace_minutes`; `no_late_charge` when the late time prices at ฿0 | The grace from `orders.charge_rules` (one select changes); `no_late_charge` already covers "late but nothing more to pay" |
| `platform.edit_return_time()` (`20261208000100`) | Same rule, same column | Same change |
| `platform.cancel_order()` (`20261201000100`) | Moto Mangos no-show from pickup + `late_return_grace_minutes` | Per Q3 |
| `platform_private.edit_charges()` (`20261208000100`, around line 2066) | "Fewer rental days" for dropping a staff price change: `ceil(epoch / 86400)` on both spans: a fixed 24-hour count in SQL | Calls a new `platform_private.charged_days(starts, ends, zone, rules)`, the SQL twin of `rentalDays()` (day counting only), with a parity test (§9, CR2) |
| `platform_private.store_charges()` | Checks shapes, totals, groups, price changes | Also refuses a charge whose snapshot's rules differ from the order's (`charge_rules_changed`, §7.3) |
| `platform.save_order_settings()` (`20261205000100`) | Writes `tenants` (grace and others) then `pricing_settings` (swap options) | Takes the two new keys (§3.1) |
| `platform.order_view()` (`20261208000100`) | The order page's read | Returns `charge_rules` |
| `public.rental_days()` (`20261107000200_search.sql`) | The legacy marketplace's day count (24-hour, Thailand) | **Unchanged until 3M retires it** (3M stage 11). Before 3M it agrees with every shop on the default rules; §11 risk 6 |
| `today_board()`, `overdue_alerts()`, `timeline()` | Minutes and days late for display | Unchanged: not money |

No other SQL counts rental days *(inference, from a search of every migration for `86400`, `ceil(` and `interval '1 day'`; the other hits are turnaround minutes and the legacy search)*.

### 2.4 Every flow that must use the rules

| Flow | Rules used | Grace | Hourly late |
| --- | --- | --- | --- |
| Quotes (Check a price, New order, booking page) | The shop's now | No (Q1) | No |
| Booking (`create_order` via `bookOnline()` / `bookAsStaff()`) | The shop's now, copied onto the order | No | No |
| Draft re-price | The order's (Q8) | No | No |
| Extend (`extend_rental`) | The order's | No | No (an extension is booked time) |
| Swap (`swap_rental_unit`), incl. a long rental's later periods | The order's | No | No |
| Change dates, add to order | The order's | No | No |
| Early return (`return_early`) | The order's (the unused share is counted in charged days) | No | No |
| Late return (`return_rental`), Edit return time (`edit_return_time`) | The order's | Yes | Yes, when on |
| Moto Mangos quotes, search, `create_booking` (3M) | The shop's now, through `marketplace_api`'s pricing inputs | No | No |
| Moto Mangos renter date change (3M §4.8) | The order's | No | No |
| The order snapshot | Version 3 stores the rules each charge was priced with | | |

## 3. The settings

### 3.1 Names, types, defaults

| Setting | Column | Type | Default | Values |
| --- | --- | --- | --- | --- |
| Count days by | `pricing_settings.day_counting` | `text not null` | `'periods_24h'` | `'periods_24h'`, `'calendar_days'` (check) |
| Grace time on returns | `tenants.late_return_grace_minutes` (exists) | `integer not null` | **0** (was 60) | 0 to 1,440 (existing check) |
| Charge late returns by the hour | `pricing_settings.late_hourly` | `boolean not null` | `false` | |
| *(only if Q3 = split)* Wait before a Moto Mangos no-show | `tenants.no_show_wait_minutes` | `integer not null` | 60 | 0 to 1,440 |
| The order's rules | `orders.charge_rules` | `jsonb not null` | written by a trigger (§7.1) | `{"version":1,"day_counting":…,"grace_minutes":…,"late_hourly":…}`, shape checked |

- **Why the grace stays on `tenants`.** It is read today by `return_rental`, `edit_return_time`, `cancel_order`, `order_view`, `save_order_settings` and the board (§2.3). Moving or renaming it would re-create those functions for no gain. The two new settings go on `pricing_settings`, where products-redesign §9.17 put the charge rules and where `save_order_settings()` already writes the swap settings (its lock order, the shop's row then its `pricing_settings` row, is unchanged).
- **Who may change them:** owners and managers, as `save_order_settings()` already allows (it raises `42501` for anyone else). Each change is audited by `tenants_audit` and `pricing_settings_audit`, as today.
- **The default change from 60 to 0** is in the migration: the column default and every existing row. No real shop has chosen a value: live has none of Phase 3's migrations, so there the column is created at 60 and set to 0 by this migration in the same push; on staging only test shops exist. Fable checks this in review.

### 3.2 The `ChargeRules` type

```text
ChargeRules = {
  dayCounting: "periods_24h" | "calendar_days";
  graceMinutes: number;        // 0..1440, used only by lateReturnPrice()
  lateHourly: boolean;         // used only by lateReturnPrice()
}
DEFAULT_RULES = { dayCounting: "periods_24h", graceMinutes: 0, lateHourly: false }
```

`rentalDays()` and the pricer read only `dayCounting`. The grace and the hourly late charge live in one new function, `lateReturnPrice()`, because they apply only to a recorded return (Q1). With `DEFAULT_RULES` every existing figure is unchanged, which the pinned quote fixtures (`quote-pinned.fixtures.ts`) prove.

### 3.3 The settings screen (English)

A **Charge rules** card on Settings › Pricing and tax, saved with its own Save through `save_order_settings()` (only its keys sent). The grace field **moves** from Settings › Orders to this card; Settings › Orders keeps the no-show wait if Q3 splits it. Proposed keys under `Settings.pricing.chargeRules.*`:

| Key | English |
| --- | --- |
| `title` | Charge rules |
| `intro` | How the time a vehicle is out turns into days to pay for. New bookings use these rules; a booking already made keeps the rules it was made with. |
| `dayCounting` | Count days by |
| `periods24h` | 24-hour periods |
| `periods24hHelp` | Every started 24 hours from pickup is a day. Mon 10:00 to Tue 10:00 is 1 day; to Tue 10:30 is 2 days. |
| `calendarDays` | Calendar days |
| `calendarDaysHelp` | The pickup day and the return day each count, whatever the time. Mon 18:00 to Tue 09:00 is 2 days. |
| `grace` | Grace time on returns (minutes) |
| `graceHelp` | A vehicle returned late, but within this time after a day ends, is not charged another day. 0 means no grace time. The overdue alert waits for it too. 0 to 1,440. |
| `lateHourly` | Charge late returns by the hour |
| `lateHourlyHelp` | The last part of a day a vehicle is late is charged at the product’s hourly price, never more than the price of that full day. |
| `lateHourlyNoPrice` | {count, plural, one {# product has no hourly price, so a late return of it is charged the full day.} other {# products have no hourly price, so a late return of them is charged the full day.}} |
| `lateHourlyShortBookings` | An hourly price also prices bookings shorter than a day by the hour. |
| `example` | Example at {day}/day and {hour}/hour, picked up Mon 10:00, due back Wed 10:00, returned Wed 13:00: {total} |
| `history.dayCounting` | {who} set day counting to {value} |
| `history.grace` | {who} set the grace time on returns to {minutes} minutes |
| `history.lateHourlyOn` | {who} turned on hourly charging for late returns |
| `history.lateHourlyOff` | {who} turned off hourly charging for late returns |
| `OrderChanges.return.lateHours` | Late {hours, plural, one {# hour} other {# hours}} at {hourly}/hour |
| `OrderChanges.return.lateHoursCapped` | Late {hours, plural, one {# hour} other {# hours}}, charged as one day ({amount}) |
| `OrderChanges.return.withinGrace` | Within the grace time: no late charge. |
| `OrderView.chargeRules` | Charged by {rule}{grace, select, 0 {} other {, {grace} min grace time}}{hourly, select, true {, late hours by the hour} other {}} |
| *(Q3 split)* `Settings.orders.times.noShowWait` | Wait before a Moto Mangos no-show (minutes) |
| *(Q3 split)* `Settings.orders.times.noShowWaitHelp` | A Moto Mangos booking can be marked a no-show only once this time has passed after its pickup time. 0 to 1,440. |

The existing `Settings.orders.times.graceHelp` ("…has no late charge, and no overdue alert is sent") is replaced by `graceHelp` above, since the grace now works on the day count. The Thai lines are in `docs/platform/thai-review-products.md` (section "Charge rules plan") for Korn.

## 4. Rule order and the worked tables

### 4.1 The order

For a **booking or a quote** (no return yet): day counting only (step 2). For a **recorded return later than the booked end** (`return_rental`, `edit_return_time`):

1. **Grace.** Find the last day boundary at or before the return time `R`: for 24-hour periods, pickup + k × 24 hours on the location's clock; for calendar days, the last 00:00. If `R` is at most the grace after that boundary (and the boundary is after the charged start, so a rental is never 0 days), the return counts as at that boundary, never earlier than the booked end. **At exactly the grace it is still within** (≤). Past the grace, `R` counts in full (Q2).
2. **Day counting.** Count the charged days of pickup → the return as step 1 left it, by the shop's counting (§5). If that is no more than the booked days, there is nothing more to pay (today's `no_late_charge`).
3. **Hourly late charge** (when on, and the product has an hourly price). Every extra day before the last is charged as today (a continuation). The **last** extra day, which the return only part-fills, is charged at the hourly price × every started hour from that day's start to the return, **never more than charging that day in full** (its continuation price, which for a list is that day's step and after month 1 the long-stay rate). With the setting off, or no hourly price, the last day is charged in full.

Then seasons, quantity, discounts carried from the last period (`extensionPrice`'s rule) and tax, as for any late charge today.

### 4.2 Bookings and quotes (day counting only)

A price list of ฿300, ฿600, ฿900 and ฿1,200 for 1 to 4 days, hourly ฿50 where shown.

| Rental | 24-hour periods | Calendar days |
| --- | --- | --- |
| Mon 10:00 → Mon 18:00 (no hourly price) | 1 day, ฿300 | 1 day, ฿300 |
| Mon 10:00 → Mon 13:00 (hourly ฿50) | 3 h, ฿150 | 3 h, ฿150 (same date) |
| Mon 22:00 → Tue 01:00 (hourly ฿50) | 3 h, ฿150 | 2 days, ฿600 (two dates: §6.3) |
| Mon 18:00 → Tue 09:00 (D3) | 1 day, ฿300 | 2 days, ฿600 |
| Mon 10:00 → Tue 10:00, exactly 24 h | 1 day, ฿300 | 2 days, ฿600 |
| Mon 10:00 → Tue 00:00, ends at midnight | 1 day, ฿300 | 1 day, ฿300 (a return at 00:00 ends the day before) |
| Mon 10:00 → Tue 00:01 | 1 day, ฿300 | 2 days, ฿600 |
| Mon 10:00 → Wed 10:00 | 2 days, ฿600 | 3 days, ฿900 |
| Mon 10:00 → Wed 10:45 (D2, as a booking) | 3 days, ฿900 | 3 days, ฿900 |

The grace never changes a booking (Q1): the last row is ฿900 whatever the grace.

### 4.3 Late returns: every combination

Picked up **Mon 10:00, due back Wed 10:00**. On 24-hour periods that booking is 2 days, **฿600**; on calendar days it is 3 days (Mon, Tue, Wed), **฿900**. Hourly price ฿50. "Late charge" is what the return adds; "total" is booked + late. Grace "60" is a 1-hour grace.

**24-hour periods (booked ฿600)**

| Returned | Grace 0, hourly off | Grace 0, hourly on | Grace 60, hourly off | Grace 60, hourly on |
| --- | --- | --- | --- | --- |
| Wed 10:00 (on time, on the boundary) | +฿0 = ฿600 | +฿0 = ฿600 | +฿0 = ฿600 | +฿0 = ฿600 |
| Wed 10:01 | +฿300 = ฿900 | +฿50 (1 h) = ฿650 | +฿0 = ฿600 | +฿0 = ฿600 |
| Wed 10:45 (D2) | +฿300 = **฿900** | +฿50 (1 h) = ฿650 | +฿0 = **฿600** | +฿0 = ฿600 |
| Wed 11:00 (exactly the grace) | +฿300 = ฿900 | +฿50 (1 h) = ฿650 | +฿0 = ฿600 | +฿0 = ฿600 |
| Wed 11:01 (just past the grace) | +฿300 = ฿900 | +฿100 (2 h) = ฿700 | +฿300 = ฿900 | +฿100 (2 h) = ฿700 *(Q2 alternative: +฿50 = ฿650)* |
| Wed 13:00 (D4: 3 h late) | +฿300 = ฿900 | +฿150 (3 h) = **฿750** | +฿300 = ฿900 | +฿150 (3 h) = ฿750 *(Q2 alt.: +฿100 = ฿700)* |
| Wed 16:00 (6 h, exactly the cap) | +฿300 = ฿900 | +฿300 (6 h) = ฿900 | +฿300 = ฿900 | +฿300 (6 h) = ฿900 |
| Wed 18:30 (9 h, over the cap) | +฿300 = ฿900 | +฿300 (capped) = ฿900 | +฿300 = ฿900 | +฿300 (capped) = ฿900 |
| Thu 10:30 (1 day + 30 min) | +฿600 = ฿1,200 | +฿300 + ฿50 = ฿950 | +฿300 = ฿900 (30 min inside the grace after Thu 10:00) | +฿300 = ฿900 |
| Thu 13:00 (1 day + 3 h) | +฿600 = ฿1,200 | +฿300 + ฿150 = ฿1,050 | +฿600 = ฿1,200 | +฿300 + ฿150 = ฿1,050 |

A booking that ends mid-period is already paid to the next boundary. Due back **Tue 16:00** (2 days, ฿600, paid to Wed 10:00): returned Tue 19:00 or Wed 09:59 adds ฿0 in every column (today's "Late, but nothing more to pay"); returned Wed 10:30 adds ฿300 with grace 0 and hourly off, ฿50 with grace 0 and hourly on (the hours count from Wed 10:00, the start of the unpaid day), and ฿0 with grace 60.

**Calendar days (booked ฿900)**

| Returned | Grace 0, hourly off | Grace 0, hourly on | Grace 60, hourly off | Grace 60, hourly on |
| --- | --- | --- | --- | --- |
| Wed 10:00 to Wed 23:59 (any time on the return date) | +฿0 = ฿900 | +฿0 = ฿900 | +฿0 = ฿900 | +฿0 = ฿900 |
| Thu 00:00 (midnight: ends Wednesday) | +฿0 = ฿900 | +฿0 = ฿900 | +฿0 = ฿900 | +฿0 = ฿900 |
| Thu 00:30 | +฿300 = ฿1,200 | +฿50 (1 h) = ฿950 | +฿0 = ฿900 | +฿0 = ฿900 |
| Thu 01:00 (exactly the grace) | +฿300 = ฿1,200 | +฿50 (1 h) = ฿950 | +฿0 = ฿900 | +฿0 = ฿900 |
| Thu 01:01 (just past the grace) | +฿300 = ฿1,200 | +฿100 (2 h) = ฿1,000 | +฿300 = ฿1,200 | +฿100 (2 h) = ฿1,000 |
| Thu 09:00 (9 h into Thursday) | +฿300 = ฿1,200 | +฿300 (capped) = ฿1,200 | +฿300 = ฿1,200 | +฿300 (capped) = ฿1,200 |
| Fri 13:00 | +฿600 = ฿1,500 | +฿300 + ฿300 (capped) = ฿1,500 | +฿600 = ฿1,500 | +฿600 = ฿1,500 |

On calendar days the grace and the hourly charge only matter in the small hours after midnight (Q5). (Fri 13:00 assumes a 5-day total of ฿1,500.)

### 4.4 D2's example as Mark gave it

Picked up Mon 10:00 at ฿300/day, returned Wed 10:45: **3 days, ฿900** with no grace; **2 days, ฿600** with a 1-hour grace (24-hour periods, row "Wed 10:45" above, with a booking due back Wed 10:00 or earlier the same day).

## 5. Calendar days

### 5.1 Whose day

**The location's time zone**, the one every rental is already priced in (`RentalSpan.timeZone`, "days and months run on its wall clock"), which is the shop's for a one-zone shop. A booking is "as booked" at its pickup location (phase-3-plan §2.2), so a vehicle moved later does not change its day. Nothing assumes Thailand, a fixed offset or no daylight saving (root CLAUDE.md, Built for any country).

### 5.2 The rule

The charged span runs from **00:00 on the pickup date** to **00:00 after the return date** (a return at exactly 00:00 ends the day before), then is counted in 24-hour days on the wall clock, exactly as 24-hour periods count. So the days are the calendar dates touched. A day when the clocks change (23 or 25 hours) is still one day, because the count is on the wall clock (`toWallClock()`), as it already is for 24-hour periods. Availability is untouched: blocks use the real pickup and return times and buffers (products-redesign §9.17, "What does not change").

### 5.3 Months and long stays

A rental of more than 30 charged days is priced in whole months plus leftover days (SPEC, Over 30 days). On calendar days the months run date to date **from 00:00 on the pickup date**: picked up 11 Jan 18:00, month one is 11 Jan to the end of 10 Feb; leftover days are the dates after that, at the long-stay daily rate. On 24-hour periods, nothing changes (months from the pickup's clock time, as now). Each long rental's months still run from its own pickup (phase-3-plan §6.3).

| Rental (30-day total ฿5,500, long-stay ฿183.33) | 24-hour periods | Calendar days |
| --- | --- | --- |
| 1 Jan 10:00 → 1 Feb 10:00 | 1 month, ฿5,500 | 1 month + 1 Feb, ฿5,683.33 |
| 1 Jan 10:00 → 31 Jan 18:00 | 31 started days, first month not complete: ฿5,500 (`underOneMonth`) | 31 dates = 1 month: ฿5,500 |
| 1 Jan 10:00 → 3 Feb 09:00 | 1 month + 2 days, ฿5,866.66 | 1 month + 3 dates (1 to 3 Feb), ฿6,049.99 |

The grace and the hourly late charge apply to a long rental's end as to any other (§6.4).

### 5.4 Seasons

Seasons stay as built: "each charged day belongs to the calendar day it starts on" and the adjustment is the line's list price × percentage × days inside ÷ all days (`season.ts`). Mark's description (BSR splits days at a season boundary and prices each side at that season's rate) is what this gives for a per-day price. On calendar days each charged day **is** a date, so the split falls exactly at the season's first date. With a +20% season from Wednesday:

| Rental | 24-hour periods | Calendar days |
| --- | --- | --- |
| Tue 18:00 → Wed 09:00 | 1 day starting Tue: ฿300 | Tue + Wed: ฿600 + ฿600 × 20% × ½ = ฿660 |
| Mon 10:00 → Thu 10:00 | 3 days starting Mon, Tue, Wed: ฿900 + ฿60 = ฿960 | 4 dates, Wed and Thu in season: ฿1,200 + ฿1,200 × 20% × 2/4 = ฿1,320 |
| Late part-day starting Wed 10:00, 3 h at ฿50 | ฿150 + 20% = ฿180 | (a Wednesday late part-day can't arise: Wednesday is paid) |

The late part-day belongs to the date its day starts on, like any charged day.

## 6. The hourly late charge

### 6.1 What exists

Hourly prices **already exist** in the pricing model: `price_templates.hourly bigint` (optional, `> 0`; `20261115000100_platform_product_pricing.sql`), on a product's own prices and on shared price lists, with an hourly multiplier for lists priced as a base × multipliers (`price-list.ts`). Today they price a rental under 24 hours: every started hour × the hourly price, never more than the 1-day total (`rental-price.ts` rule 1; products-redesign decision 25 (5)). The SPEC's data model has `hourly_rate (optional)` (SPEC, price_structures; change request 26). So D4 needs **no new price field**, as the brief asks.

### 6.2 The options, and the choice

| Option | What | Cost |
| --- | --- | --- |
| **A. Use the existing hourly price (chosen)** | `lateReturnPrice()` reads the list's `hourly`; a product with none is charged the full day | No schema change, no pricing screen change. **Side effect:** a shop that adds hourly prices to get hourly late charges also gets hourly pricing of bookings under a day (a 3-hour booking costs ฿150, not ฿300). The card says so (`lateHourlyShortBookings`) |
| B. A separate late hourly price | A `late_hourly` amount on each price list (and multiplier) | A migration on `price_templates`, `save_price_template()` and the multiplier lists; a field on the Pricing tab and Price lists; the snapshot; about one more build stage. Decouples late charges from short bookings |
| C. A derived rate | The day's price ÷ 24, or a shop-wide percentage of a day per hour | No per-product data, one setting. The rate is not one a shop quotes (฿300 ÷ 24 = ฿12.50 an hour), and rounding needs its own rule |

A is the brief's instruction ("if hourly prices already exist, use them") and the smallest. B is the fallback if Mark answers Q4 that the side effect is unwanted. C is not recommended.

### 6.3 Hourly prices and calendar days

On calendar days the existing "under one day at the hourly price" rule applies only when pickup and return fall on the **same date**; otherwise the rental is counted in calendar days. Without this, Mon 22:00 → Tue 01:00 would be 3 hours (฿150) while D3 says a rental that touches two dates is 2 days. This follows from D3 and is not asked.

### 6.4 Details

- **Started hours** of elapsed time, as `rentalHours()` counts them (a clock change does not add or remove an hour of charge).
- **The cap** is what charging that day in full would cost: the continuation price of that one day. For a list whose 3rd day adds ฿250, the cap is ฿250; after the first month it is the long-stay daily rate (฿183.33 above: a month rental returned 3 hours late at ฿50 pays ฿150, 4 hours ฿183.33).
- **Fixed-price and free lines** are never late-charged (as today: their price does not depend on length). A flat fee per hour already charges by the hour; a flat fee per day, week or month has no hourly price and is charged the full period.
- **Extras** priced by time follow the same rule with their own hourly price, as each line of a late charge is priced today.
- **Quantity** (gear): the hourly amount × quantity, as any line.
- **The snapshot** gets a new basis, `{ kind: "late_hours", hours, hourly, capped, dayPrice }`, beside today's `hours` basis (snapshot version 3).

## 7. The order snapshot, the database checks and the late charge

### 7.1 Fixed at booking: the recommendation

**Each order keeps the shop's rules as they were when the order was made**, in `orders.charge_rules`, and every later pricing of that order uses them. A settings change re-prices nothing that exists. Reasons: a customer's late charge is worked out by the rules they booked under; a long rental's later month charges, extensions and a renter's date change (3M) stay consistent with the booking charge; and it matches how the order already keeps its tax, prices and the returning-customer decision (phase-3-plan §3.2; stage 12 part A's `returning_discount_at_booking`).

- **Written by the database, never by a caller**: a `before insert` trigger on `platform.orders` fills `charge_rules` from the shop's `pricing_settings` and `tenants` rows (no lock; a committed read). Orders are inserted only by the order functions, so no function body is re-created for it, and no caller can send rules.
- **Backfill**: every existing order gets the default rules (staging and local only; live has no orders table yet).
- **Drafts**: fixed when the draft is created, like any order (Q8).
- The alternatives were (b) read the shop's rules at every pricing (simplest, but a settings change silently re-prices a late return, an extension or a later month against what was booked) and (c) copy the rules only into each charge's snapshot (no column, but every later pricing would have to find "the booking charge's rules", which a re-price, a void or a swap can replace). (a) is one small column with one writer.

### 7.2 The snapshot

`snapshotQuote()` stores each line's rules (`charge_rules`, snake case as the rest) and the snapshot version becomes **3**. The refusal of a line with rules is removed. A version 1 or 2 snapshot reads as `DEFAULT_RULES`, which is exactly how they were priced, through a step in `UPGRADES`. Every charge's snapshot therefore says which rules priced it.

### 7.3 What the database checks

`store_charges()` compares each new charge's snapshot `charge_rules` with `orders.charge_rules` (a `jsonb` equality) and refuses a difference with `charge_rules_changed` (P0001, nothing written). Callers answer it as they answer `price_changed`: re-read and price again. This catches a quote made before a settings change that lands on a new order, and a caller that priced a later charge with the shop's current rules instead of the order's. As everywhere in the platform, the database does not redo the arithmetic: it checks shape, sums and inputs (phase-3-plan §6, "Every amount is worked out in `@mango/core` before the transaction").

The one rental-day count in SQL, `edit_charges()`'s "fewer rental days", moves to `platform_private.charged_days(starts, ends, zone, day_counting)` (revoked from `public` and `anon`, no grant: it is called only inside security-definer functions), with a test that runs it against `rentalDays()` on a generated set of spans in three zones, one with daylight saving.

### 7.4 The late charge and the staff override (D5)

- **Automatic**: Return and Edit return time already work the late charge out in the app and send it (`lateChargeOf()`, `lateDifferenceOf()`); they switch to `lateReturnPrice()` with the order's rules. A late time that prices at ฿0 (inside the grace, or inside a day already paid) is recorded late with no charge row, through the existing `no_late_charge` (migration 11, Mark, 3 Dec 2026).
- **Override**: the amount is a staff price change on the late charge's lines, through the price-change path `store_charges()` already has (`price_changed`, optional `override_reason`, `override_by`), allowed by `staff_may(…, 'change_price')`: owners and managers always, staff when `staff_can_change_price` is on, never the server. This is exactly D5's "same shop permission setting that already governs price changes". A changed amount must be above ฿0.
- **Waive** (฿0 with a reason) stays where it is: `staff_can_waive_late_charge` (decision 8). Q7 asks whether D5 means a price change may also reach ฿0.
- **SQL's "late"** stays "the recorded time is after the booked end plus the order's grace": it decides whether a charge, a waiver or `no_late_charge` is required, and the overdue state. The money is the app's figure, as today.

### 7.5 Moto Mangos (D6)

- **Quotes.** 3M's `search_offers` and `get_quote` return pricing inputs and the server runs `quote()` (3M plan §4.1, decided: "There is no second pricer and no SQL copy"). Those inputs gain the shop's charge rules, so search, the listing page, checkout and the renter's booking show the same days and price as the shop's desk. The marketplace's `perDay` (total ÷ days) uses the charged days. This is a 3M stage 3 task, recorded in the 3M plan by a pointer (§9).
- **Booking.** `create_booking` sits on `create_order`, so the trigger fixes the rules on the Moto Mangos order too; the fee is worked out from the same `quote()` (3M plan §3.3).
- **Late charge: no fee.** Already the 3M plan's rule: "Extension, addition, swap, late return, a price change at the counter: Unchanged; new charges carry no fee" (3M plan §3.6 table) and `store_charges()` refuses a fee line on a later charge (3M stage 4a). Nothing new to build.
- **Renter date change** (3M §4.8) prices with the order's rules.

## 8. Data, migration, RLS

**One migration**, `<timestamp>_platform_charge_rules.sql`, written once so it loads on both Supabase and Neon (neon-move-plan §8a item 11, option a: no `auth.` object, `app_uid()`/`app_role()` only):

1. `pricing_settings.day_counting`, `pricing_settings.late_hourly` with checks; `tenants.late_return_grace_minutes` default 0 and every row set to 0 (§3.1); *(Q3 split)* `tenants.no_show_wait_minutes`.
2. `orders.charge_rules jsonb`, backfilled with the default rules, then `not null` and a check on its shape (`version` 1, the three keys, their types and ranges).
3. The `before insert` trigger on `orders` (a `platform_private` trigger function, `revoke all … from public, anon`).
4. `platform_private.charged_days()`.
5. Re-created behind the MD5 guard: `save_order_settings()` (two keys), `store_charges()` (the rules check), `edit_charges()` (calls `charged_days()`), `return_rental()` and `edit_return_time()` (the grace from the order), `order_view()` (returns the rules), *(Q3)* `cancel_order()`. No lock, lock order, lock timeout or grant changes: each change is a read of a column of a row the function already reads. The charge-writers and lock-takers lists are unchanged.

**RLS.** No new table, so no new policy and no new grant; `default-grants.test.ts` is unaffected. The new columns follow their tables' policies: `pricing_settings` is hidden from mechanics and drivers as today; `orders.charge_rules` is readable wherever the order is, and holds nothing sensitive. The trigger runs as the inserting function's definer.

**Neon.** The migration is ordinary SQL with no Supabase feature. Landing it before the Neon baseline is made (move stage 2) keeps it out of the two-histories window entirely (§9).

## 9. Build stages

| Stage | What | Migration | Model | Tests |
| --- | --- | --- | --- | --- |
| CR0 | This plan; Mark's answers to §12; Fable design review and re-check | None | Opus (plan), **Fable review** | None (docs) |
| CR1 | **Core maths** in `@mango/core`: the `ChargeRules` type and `DEFAULT_RULES`; calendar widening in `span()`, `rentalDays()`, `isUnderOneDay()`, `rentalMonths()`; `lateReturnPrice()` (grace, counting, hourly with the cap); seasons' period starts; `extensionPeriods()` and the booking rules' minimum days take the rules; snapshot version 3 with the upgrade step | None | **Fable build** (money) | Every row of §4.2, §4.3, §5.3 and §5.4 as a unit test; the pinned fixtures unchanged with `DEFAULT_RULES`; properties: more time never costs less, the hourly part-day never above the day, calendar ≥ 24-hour periods for the same span, a late charge never negative; DST spring-forward and fall-back days in `Europe/London` and `America/New_York` for calendar days and for grace at a boundary; version 1 and 2 snapshots read as default rules; a version 3 round trip |
| CR2 | **The migration** (§8) | **One** | **Fable build** (migration, RLS, money) | Settings saved, audited, refused outside their ranges and for staff, mechanics and drivers; default 0 on a new shop; the trigger fills an order's rules from the shop's and a caller can't set them; backfill; `store_charges()` refuses `charge_rules_changed`; `charged_days()` parity with `rentalDays()` over generated spans in three zones; `return_rental()` and `edit_return_time()` judge late by the order's grace after the shop's has changed; *(Q3)* the no-show wait one minute either side; MD5 guards; default-grants unchanged |
| CR3 | **Callers**: shop rules for quotes and new bookings (`bookOnline()`, `bookAsStaff()`, New order, Check a price, booking page); the order's rules for draft re-price, extend, swap, change dates, add to order, early return, return and Edit return time; the hourly late line on the order page; the override as a price change | None | **Opus build + Fable review** (money) | End to end on the local stack: §4.3's rows through Return and through Edit return time (a late charge with money gets a `difference`), override by an owner and by staff with and without `staff_can_change_price`, waive unchanged; a settings change between quote and save answers `charge_rules_changed` and re-prices; an order made before a settings change keeps its rules for an extension and a late return; a long rental's later months priced with the order's rules |
| CR4 | **Screens**: the Charge rules card on Settings › Pricing and tax (grace moved from Settings › Orders), the products-without-hourly warning, the example line, History, the order page's rule line and late-hours wording; English and Thai | None | **Opus** (UI) | Playwright at 375 and 1280 px, English and Thai; the warning count right on the seed; the example line equals `lateReturnPrice()` |
| CR5 | **Docs**: SPEC (Pricing rules in force, Still to come, decision 26's line), products-redesign §9.17 marked replaced, INTEGRATION §4.1 ("a rental day"), a help article, PROGRESS | None | **Sonnet** | None (docs) |

**Order and slot.** CR1 → CR2 → CR3 → CR4, CR5 beside CR4. After Phase 3 stage 12 part B, **before Neon move stage 2** (the baseline), so the baseline includes the migration; if the move starts first, the migration follows the move plan's option (a). Staging gets the migration on Mark's word, as every Phase 3 migration. 3M then picks the rules up in its stage 3 (`marketplace_api` pricing inputs) and stage 6b (renter date changes) with no further migration. Fable reviews CR1 (money maths), CR2 (migration and money paths) and CR3 (late charge, override, snapshot check).

## 10. What this replaces and what it leaves out

- **products-redesign §9.17** designed five Booqable-style rules (charge or skip the pickup or return day by a time of day; skip weekdays), all off by default, with worked examples "not confirmed, on purpose" until now. D7 puts them out of scope; this plan's three settings replace §9.17 for now, and §9.17's examples stay unconfirmed. Calendar days equal §9.17's "charge the full pickup day" and "charge the full return day" with every cut-off time at the day's edge.
- **Minimum rental length** (D7): the booking rules' existing minimum days (`minDaysFor`) stay as they are; they now count charged days by the shop's counting.
- **Half-day rates** (D7): none.
- **INTEGRATION §4.1** ("a rental day is every started 24 hours from pickup") becomes "a charged day by the shop's charge rules" at 3M, when the marketplace takes its days from the platform (products-redesign §9.17, Conflict with the contract).

## 11. Risks

| # | Risk | Mitigation |
| --- | --- | --- |
| 1 | **Money: a wrong day count overcharges** every booking of a shop on calendar days | CR1's table tests and properties; the pinned fixtures prove the default is unchanged; Fable review |
| 2 | A settings change re-prices an existing order | Rules fixed on the order by the database; `store_charges()` refuses a mismatch |
| 3 | The SQL twin of the day count drifts from `rentalDays()` | One SQL use only (`edit_charges()`'s "fewer days"); a parity test over generated spans |
| 4 | Calendar days around a clock change | Wall-clock counting, already used; DST tests in CR1 |
| 5 | **Grace 60 → 0** also makes the Moto Mangos no-show markable at pickup time and the overdue alert immediate | Q3 |
| 6 | Before 3M, the legacy marketplace (`public.rental_days()`, 24-hour) quotes a BSR listing differently from the platform if BSR switches to calendar days | The legacy marketplace already reads its own prices; 3M replaces it. The card could warn while a shop has a legacy listing *(only if Mark wants it)* |
| 7 | Availability changed by a charge rule | Never: blocks use real times and buffers; no rule touches `reservations` or `unit_blocks`. CR3 test: the block is identical with and without each rule |
| 8 | An hourly price added for late charges cheapens short bookings | The card's line; Q4 |
| 9 | Old snapshots misread | The version 3 upgrade step reads 1 and 2 as default rules; tested |

## 12. Questions for Mark

Each is a business choice with money attached. The rest of the plan is decided as written unless the review changes it.

**Q1. Does the grace apply only to the recorded return, or to booked times too?** At ฿300/day with a 1-hour grace, a customer books Mon 10:00 → Wed 10:45. Return only: the quote is 3 days, **฿900**, and a return at Wed 10:45 of a booking due Wed 10:00 is ฿600. Booked times too: the quote is 2 days, **฿600**, so anyone can book up to 59 minutes past a day for free. **Recommendation: the recorded return only**, as D2 says "grace period on return".

**Q2. Past the grace, are the late hours counted from the due time or from the end of the grace?** Due Wed 10:00, 1-hour grace, ฿50/hour, returned Wed 13:00. From the due time: 3 hours, **฿150**. From the grace's end: 2 hours, **฿100**. Without hourly charging the question doesn't arise (the day is charged either way). **Recommendation: from the due time**: the grace is a tolerance, not a free hour; once it is passed the customer pays for all the late time.

**Q3. The existing 60-minute grace also sets the Moto Mangos no-show wait and delays the overdue alert. With BSR at 0, should those stay tied to it?** Built in Phase 3 with a default of 60 (decision 21); 3m-open-points point 3 (decided 26 Nov 2026) lets a Moto Mangos order be marked a no-show only from pickup plus this grace, because a no-show keeps the renter's fee. At 0, a renter due 10:00 can be marked a no-show at 10:00 and lose their fee (for a ฿900 booking, a ฿90 fee). **Recommendation: split it**: a new "Wait before a Moto Mangos no-show" setting, default 60 minutes, in Settings › Orders; the overdue alert keeps following the grace (at 0, a vehicle is overdue the minute it is due, which is BSR's rule).

**Q4. With hourly late charging on, what happens to a product with no hourly price, and is it all right that an hourly price also prices short bookings?** Day ฿300, no hourly price, 3 hours late: (a) the full day, **฿300**; (b) the day ÷ 24 per hour, 3 × ฿12.50 = **฿37.50**. And if BSR adds ฿50/hour to get hourly late charges, a 3-hour booking becomes **฿150** instead of ฿300. **Recommendation: (a) the full day, and accept the side effect for now** (the card warns); if BSR wants hourly late charges without hourly bookings, add a separate late hourly price later (option B, about one more stage).

**Q5. On calendar days the grace only helps returns just after midnight. Is that what you want?** Calendar days, 1-hour grace, due Wed: returned Thu 00:40 is **฿900** (Thursday forgiven); returned Thu 09:00 is **฿1,200** (Thursday charged). A "return before 10:00 the next morning is free" rule is one of the Booqable-style rules D7 leaves out. **Recommendation: yes, as is**; revisit with the other charge rules.

**Q6. Should calendar-day counting use the hourly price for a short rental across midnight?** Hourly ฿50, Mon 22:00 → Tue 01:00: by the hour **฿150**; by calendar days 2 days, **฿600**. **Recommendation: calendar days (฿600)**: D3 says the pickup day and the return day each count; the hourly price applies to a same-date rental only (Mon 10:00 → 13:00 = ฿150).

**Q7. Can staff with the price-change permission set a late charge to ฿0, or is ฿0 still a waiver?** A ฿300 late charge: a price change to ฿100 is D5's override. To ฿0: (a) a waiver, which needs `staff_can_waive_late_charge` and a reason (as built); (b) allowed as a price change under `staff_can_change_price`. **Recommendation: (a)**: keeps the two permissions meaning what they say, and a ฿0 late charge always has a reason on record.

**Q8. A draft made before a settings change: old rules or new?** BSR switches to calendar days on Friday. A draft made Thursday for Mon 18:00 → Tue 09:00 is reserved on Saturday. Old rules: **฿300**; new rules: **฿600**. **Recommendation: old rules (fixed when the order is created)**: one rule for every order, and staff see the price the draft showed. The alternative follows your 5 Dec decision for the returning-customer discount (drafts re-decided at every re-price) and costs one more writer of `orders.charge_rules`.

## 13. Doc edits this plan needs (owner keeps the spec)

- SPEC: Pricing rules in force gains the three settings; Still to come loses "Charge rules (pickup-day and return-day)"; "A rental day is every started 24 hours from pickup time" gains "unless the shop counts calendar days".
- products-redesign §9.17: marked replaced by this plan for now (D7).
- phase-3-plan §6.3 "Late return": the grace's default 0 and its new meaning; the hourly late charge.
- 3m-open-points point 3 and the 3M plan: the no-show wait per Q3; stage 3's pricing inputs carry the rules.
- INTEGRATION §4.1 at 3M.
- PROGRESS: the gate "charge rules (no plan yet)" points here.
