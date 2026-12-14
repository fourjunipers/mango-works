# Charge rules plan

**Draft 7, 6 Dec 2026.** Draft 7 applies Fable's re-check of draft 6 (FIX, two small changes and one minor note): the difference guard of §7.4 asks for a waiver only when the return is late by SQL's test and the call sends neither `no_late_charge` nor `free_booking`; a fixed-price vehicle gives the boundaries from its own pickup and booked end, class always day (Fable's ruling on proposal 1; proposal 2 confirmed); a carried change just under 100% that rounds to ฿0 is `no_late_charge` (corrected in CR2: "never a free period" means it never rounds to ฿0, §7.4). Changed in draft 7: §4.1, §4.3, §7.4, §8, §9, §12, §14. Draft 6 applied Fable's re-check of draft 5 (FIX, four open points and four minor notes) and Mark's decisions H and I (§1.2): **H** a booking comped at ฿0 by a carried 100% price change gets an automatic "no late charge" with a note, no reason and no permission; **I** extras follow their vehicle (the grace boundaries and the hourly-or-day class come from the vehicle's line, and every extra on that rental snaps with it). Also: the ฿0-only-as-a-waiver rule is about a charge's total, never single lines; a price change that nets a late charge holding money to ฿0 is a waiver, guarded in `store_charges()`; the discount carry is described exactly as `extensionFor()` does it. Changed in draft 6: §1.2, §2.2, §3.3, §4.1, §4.3, §4.5, §7.4, §8, §9, §11, §12, §14. Draft 5 recorded Mark's answers (6 Dec 2026) to draft 4's two readings, as decision G (§1.2): the mid-period booking's grace boundaries are accepted as written, and an hourly booking that runs past 24 hours gets the grace at each charged-day boundary after that point. Changed in draft 5: §1.2, §3.3 (`graceHelp`), §4.1, §4.3, §12, §14. Draft 1 (`13e7912`, PR 124) asked Mark eight questions; draft 2 (`5323d2d`) recorded his answers (§1.1); draft 3 (`3fef52e`) applied Fable's design review of draft 2 (FIX, nine findings) and Mark's decisions A to E (§1.2). **Draft 4 records Mark's decision F (6 Dec 2026): for day bookings the grace applies at every day boundary from the booked end onwards**, replacing draft 3's "the grace counts once, from the booked end" for day bookings; hourly bookings keep decision A. Changed in draft 4: §1.1 (Q5), §1.2, §3.3, §4.1, §4.3, §12, §14. Draft 3 changed: §1.2, §2, §3.1, §3.3, §4 (rewritten), §5.3, §5.4, §6.3, §6.4, §7.2 to §7.4, §8, §9, §11, §12, §14 (new: what changed). Plan only: no code, no migration, nothing applied anywhere, no local stack started. Written from `main` at `5e7ab6b` (Phase 3 stage 12 part A merged; latest migration `20261210000100_platform_timeline_overdue`). Mark's seven decisions (5 Dec 2026) are fixed and quoted in §1. Every other choice is a proposal; §12 has no question left for Mark. Fable's re-check follows this draft.

**Why now.** `docs/phase-3m-plan.md` §0 lists "Charge rules (pickup-day and return-day)" as **Needed first** (Mark, 5 Dec 2026), and its Summary item 2 and the risk table (§9, "3M waits on Phase 3's end, the charge rules, the Neon move and now K2") put them between Phase 3 and the Neon cutover: Phase 3 → charge rules → Neon move → 3M (3M plan F15). The SPEC's pricing section says "Charge rules (pickup-day and return-day): after Phase 3, before 3M" (SPEC, Pricing › Still to come), and `docs/PROGRESS.md` (Gates before 3M) says "no plan yet". 3M needs them first because 3M's quotes (`search_offers`, `get_quote`, `create_booking`, renter date changes: 3M plan §4.1, §4.8) run `quote()` on the shop's pricing inputs, and decision 6 below says those quotes use the shop's charge rules. Building 3M's `marketplace_api` once, with the rules already in `quote()` and in the order snapshot, avoids re-opening its pricing inputs and its snapshot later.

**Read for this:** `docs/platform/SPEC.md` (Pricing rules in force, Still to come, decision 26); `docs/products-redesign.md` §9.17 (the Booqable-style rules designed earlier), §9.18, §9.19, decision 25; `docs/phase-3-plan.md` §3.2, §3.3, §6.1 to §6.3, §11 (decisions 7, 8, 21); `docs/phase-3m-plan.md` §0, §3, §4.1, §4.8, §8; `docs/platform/3m-open-points.md` point 3 (the no-show wait); the code and SQL listed in §2.

**Facts and inferences.** A statement with a file or section reference is documented fact. *(Inference)* marks my own reading, not checked by running anything.

## Summary

1. **Three shop settings, read by one function.** *Count days by* (24-hour periods, the default, or calendar days), *Grace time on returns* (minutes, default 0) and *Charge late returns by the hour* (off by default). They feed `rentalDays()` and the pricer in `@mango/core`, which is already the only place a rental day is counted (`packages/core/src/rental-days.ts`, "This is the only place a rental day is counted, for every channel"). The type and the plumbing are already there: `ChargeRules` is an empty type that every caller passes through, and `snapshotQuote()` refuses a line with rules "so they can't be dropped without anyone noticing" (PROGRESS, stage D note 9).
2. **The grace setting exists already**: `tenants.late_return_grace_minutes`, built in Phase 3 stage 4 with a default of 60 (decision 21), shown in Settings › Orders. Mark's decision 2 makes its default 0, and it now also takes part in counting days. It was also the Moto Mangos no-show wait (3m-open-points point 3) and delays the overdue alert. **Decided (Q3):** the no-show wait becomes its own setting (default 60 minutes); the overdue alert keeps following the grace. The migration sets every shop's grace to 0, BSR's included (§3.1 says what that does to BSR's overdue alerts).
3. **Hourly prices exist**: `price_templates.hourly` (optional, `> 0`), used today for rentals under 24 hours, "never more than the 1-day total" (`rental-price.ts`). The hourly late charge uses it, as the brief says. A product with no hourly price is charged the full day (decided, Q4).
4. **Calendar days are a widening of the charged span**: from 00:00 on the pickup date to 24:00 on the return date, then counted in 24-hour wall-clock days, so months, seasons, continuations and DST all keep working through the same code.
5. **Rule order** (on a recorded return only): the grace, at the booked end and at every charged-day boundary after it (decisions F and G), worked out per rental from the vehicle's line (decision I); then the price of pickup → return by the shop's day counting, with the hourly late charge on the last part-day when it is on; the late charge is that price less the price of pickup → booked end, carrying the booking's discount as Extend does (decision B). §4 has the worked baht tables, every combination.
6. **Each order keeps the rules it was made with**: a new `orders.charge_rules` column, filled by the database from the shop's settings when the order is inserted; every later pricing of the order (re-price, extend, swap, change dates, late return, return-time edit, renter date change at 3M) uses it, and `store_charges()` refuses a charge whose snapshot names other rules. A settings change never re-prices an existing order.
7. **One migration, five build stages (CR1 to CR5)**, before the Neon baseline is made and well before 3M (§9). Opus builds every stage but the docs (Sonnet); CR1, CR2 and CR3 each get an independent Fable review before merge (Mark's 30 Nov rule for money and migration stages).
8. **Out of scope** (decision 7): minimum rental length (the booking rules' existing minimum days are untouched), half-day rates, and the five Booqable-style rules of products-redesign §9.17 (pickup-day and return-day cut-off times, skipped weekdays). §9.17 is replaced by this plan (§10).
9. **Mark answered all eight questions, then decided A to E after Fable's review** (§1.2), and F: the grace forgives a return just after the booked end and, for day bookings, just after every later day boundary; late charges carry the booking's discount; a late day past month one is the long-stay rate; months in both counting modes; staff with the price-change permission may take a late charge to ฿0, always recorded as a waiver with a reason; G: an hourly booking past 24 hours gets the grace at each charged-day boundary; H: a booking made free by a 100% price change stays free when late, with no reason or permission; I: extras follow their vehicle's boundaries. Earlier: (5 Dec 2026, §1.1 and §12). Q6 differs from draft 1's recommendation, and Q8 adds a stated reason: Q6 (rentals under 24 hours keep the hourly price on calendar days, capped at the calendar-day price) and Q8 (rules fixed at creation, drafts included, stated as a deliberate difference from the returning-customer discount rule, §7.1).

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

### 1.1 Mark's answers to draft 1 (5 Dec 2026)

| Q | Answer | Where |
| --- | --- | --- |
| Q1 | The grace applies to the actual (recorded) return only, never to booked times or quotes | §2.4, §4.1 |
| Q2 | Past the grace, late hours count from the due time | §4.1, §4.3 |
| Q3 | A separate "Wait before a no-show" setting, default 60 minutes. The overdue alert keeps following the grace | §3.1, §3.3, §8 |
| Q4 | No hourly price means a full day. The side effect (an hourly price also prices short bookings) is accepted, with the settings-card warning | §3.3, §6.2 |
| Q5 | On calendar days the grace only helps returns just after midnight: left as is. *(Draft 3 had narrowed this under decision A; decision F restores it: a return before 00:00 + the grace doesn't count the new calendar day, §4.3)* | §4.3 |
| Q6 | Rentals under 24 hours keep using the hourly price in both counting modes, capped at what the calendar-day count would cost. With no hourly price, calendar days apply (Mon 22:00 → Tue 01:00 = 2 days, ฿600) | §4.2, §6.3 |
| Q7 | ~~No: ฿0 stays a waiver, needing the waive permission and a reason~~ **Replaced by decision E (6 Dec 2026)** | §7.4 |
| Q8 | The rules are fixed when the order is created, drafts included; the plan states that this deliberately differs from the discount rule (drafts re-decide), and why | §7.1 |

**Also (Mark, 5 Dec 2026):** CR1 and CR2 are built on Opus, each followed by an independent Fable review before merge (his 30 Nov rule for money and migration stages); CR3 Opus plus Fable review, CR4 Opus, CR5 Sonnet (§9). The migration sets the grace to 0 for existing shops as well as changing the default, because BSR uses no grace (§3.1).

### 1.2 Mark's decisions after Fable's design review (6 Dec 2026)

Where one of these conflicts with §1.1 or §12, it replaces it.

| # | Decision | Where |
| --- | --- | --- |
| A | **The grace is measured from the booked end time, as for every booking**, hourly bookings included. Booked Mon 10:00–13:00 (฿150 at ฿50/hour), 1-hour grace: returned 13:45 is +฿0; returned 16:00 is +฿150 (3 late hours from 13:00). *For day bookings, extended by decision F below* | §4.1, §4.3 |
| B | **Late charges carry the booking's discounts the same way Extend does.** This changes today's `lateChargeFor()`, which carries none. Paid ฿2,500 against ฿3,000 on daily pricing: a late day is ฿250, not ฿300. A CR3 change with tests | §4.1, §4.5, §7.4, §9 |
| C | **Past the first month, a late day uses the long-stay daily rate** (set per product; the starting point is the monthly price ÷ 30). A ฿3,000/month rental returned one day late is ฿100, not ฿300; with decision B and the same discount, ฿83.33. Confirmed from the code below | §4.5, §6.4 |
| D | **Months and counting modes.** 24-hour periods: 1 Jan 10:00 → 1 Feb 10:00 is exactly one month; a return later than 10:00 on 1 Feb (past the grace) adds a day, or late hours if hourly late charging is on. Calendar days: a month is 1 Jan → 31 Jan (both dates counted); 1 Jan → 1 Feb is one month plus one day (฿5,683.33 at ฿5,500/month). D3's behaviour kept | §5.3 |
| F | **(6 Dec 2026, after draft 3) The grace applies at every day boundary, not only at the booked end, for day bookings.** 1-hour grace, ฿300/day, booked Mon 10:00 → Wed 10:00: back Wed 10:00 ฿600; Wed 10:30 ฿600 (within the grace); Thu 10:30 ฿900 (one day late, then within the grace on Thursday); Thu 12:00 ฿1,200 (one day to Thu 10:00, then one more day for being past Thursday's grace). On 24-hour periods the boundaries are the booked time each day; on calendar days they are midnights in the shop's time zone, so a return before 01:00 doesn't count the new calendar day (Q5's behaviour from draft 2). With hourly late charging on, late hours past a boundary's grace count from that boundary (Q2): back Thu 12:00 at ฿50/hour = ฿900 + 2 hours = ฿1,000, capped at the day price. **Hourly bookings keep decision A**: the grace runs from the booked end; a booking with no later day boundary has only that one grace *(for an hourly booking that runs past 24 hours, see G)*. Replaces draft 3's "the grace counts once, from the booked end" for day bookings | §4.1, §4.3, §12 |
| G | **(6 Dec 2026, Mark's answers to draft 4's two readings.)** (1) **A booking that ends mid-day on 24-hour periods**: the grace boundaries are the booked end, then the charged-day boundaries. Picked up Mon 10:00, due Tue 16:00 (2 days, paid to Wed 10:00): boundaries at Tue 16:00, Wed 10:00, Thu 10:00 and so on; back Wed 10:30 adds ฿0. (2) **An hourly booking that runs past 24 hours**: its one grace is at the booked end; once the rental runs past 24 hours from pickup it is charged in days, so the grace also applies at each charged-day boundary after that point (24-hour periods: every 24 hours from pickup; calendar days: each midnight), the same as a day booking. Booked Mon 10:00–13:00 (฿150 at ฿50/hour), 1-hour grace, back Tue 10:30: within the grace at Tue 10:00, so 1 day (฿300), +฿150. Replaces draft 4's "B only" for hourly bookings | §4.1, §4.3, §12 |
| H | **(6 Dec 2026, after Fable's re-check of draft 5.) A booking comped at ฿0 that is returned late gets an automatic "no late charge".** When the rental's vehicle line carries a 100% staff price change (the carry of §4.1 step 4 then makes every late piece of it ฿0), the return is recorded late with no charge and a note that it was carried from the free booking. It needs **no reason and no permission**: any staff member who may record the return can. This is not a waiver (decision E is about staff taking a late charge to ฿0; H is the booking's own ฿0 carried on). A CR3 test with staff who have neither the waive nor the change-price permission | §4.1, §4.5, §7.4, §8, §9 |
| I | **(6 Dec 2026, after Fable's re-check of draft 5.) Extras follow their vehicle.** The grace boundaries and the hourly-or-day class are worked out **per rental, from the vehicle's line** (its own pickup and booked end), and every extra on that rental snaps with it. Fixed-price and free lines are ignored when deciding the class and the boundaries; an extra priced by the hour never makes the rental "hourly". *(Draft 7, Fable's ruling: a fixed-price or free vehicle still gives the boundaries from its own pickup and booked end, class day.)* Bike from Mon 10:00, helmet added Tue 15:00, both due Wed 10:00, 1-hour grace, back Thu 10:30: bike and helmet both snap to Thu 10:00 | §4.1, §4.3, §9 |
| E | **Q7 changes: staff with the change-price permission can take a late charge to ฿0.** The app records a ฿0 late charge as a waiver and requires a reason, so the order history shows why. "A changed amount must be above ฿0" is dropped, and so is Fable's proposed refusal of a 100% change on a `late_return` line. Instead every path to ฿0 (Return dialog, Edit return time, price change) records it as a waiver with a reason, with CR3 tests | §7.4, §9, §12 |

## 2. Where days are counted today, and every place that must use the rules

### 2.1 `@mango/core` (pure)

| File, function | What it does today | Change |
| --- | --- | --- |
| `rental-days.ts`: `ChargeRules`, `RentalDaysOptions`, `span()`, `assertNoRules()` | `ChargeRules = Readonly<Record<string, never>>`; any key throws "Charge rules are not built yet" | Becomes the real type (§3.2); `span()` widens to whole dates for calendar days (§5) |
| `rental-days.ts`: `rentalDays()` | `ceil((end − start) / 24 h)` on the location's wall clock | Counts the widened span; unchanged for the default rules |
| `rental-days.ts`: `isUnderOneDay()`, `rentalHours()` | Under 24 hours on the clock; started elapsed hours | **`isUnderOneDay()` measures the unwidened span** (the real pickup and return on the location's clock), never the calendar widening, in both modes, so Q6 holds; on calendar days the hourly result is capped at the calendar-day count's price (§6.3) |
| `rental-days.ts`: `rentalMonths()` | Whole months date to date from the pickup, leftover started days | Anchored on the widened start (00:00 on the pickup date) for calendar days (§5.3) |
| `rental-price.ts`: `tieredPrice()`, `chargedPeriods()`, `unitPrice()` | Hourly under a day capped at the 1-day total; list total up to 30 days; months plus long-stay days; per-period counts | Pass the rules through (already plumbed via `span.rules`); calendar condition on the hourly branch |
| `rental-price.ts`: `continuationPrice()` | Whole rental to the new end less the rental to the old end: the extension and the late charge | Unchanged formula; new sibling `lateReturnPrice()` (§4.1), returning the late amount in pieces (whole late days, and the hourly part-day as its own piece) |
| `season.ts`: `chargedPeriodStarts()`, `periodsBilled()` | Each charged day belongs to the calendar day it starts on | Calendar days: period starts at 00:00 of each date; the late part-day belongs to the date it starts on (§5.4) |
| `booked-charges.ts`: `isLong()`, `months()` | Over 30 days (with `span.rules`) gives one charge per month period | Rules already passed; month cuts anchored as `rentalMonths()` |
| `rental-period.ts`: the swap's remaining share (`swapAmounts`) | `rentalDays(..., { rules: period.rules })` | Already passes them |
| `booking-rules.ts`: `checkBooking()` minimum days | `rentalDays(start, end, { timeZone })` **with no rules** | Takes the day counting (not the grace), so "minimum 2 days" means 2 charged days. The minimum itself is unchanged (D7) |
| `discounts.ts`: coupon `minDays` | Passes `line.span.rules` | Nothing |
| `quote.ts`: the line input and step 1 | A line with `rentalStart` is priced as a continuation (`continuationPrice()`) | **A line flag `lateReturn: { bookedEnd, rentalStart }`** on `QuoteLineInput` (in place of `rentalStart` alone): step 1 calls `lateReturnPrice()` instead of `continuationPrice()`, and the hourly part-day comes back as its own priced piece of the line, so seasons, quantity, the carried discount and tax apply to each piece. This is how `lateReturnPrice()` reaches `quote()` in CR1 |
| `quote-snapshot.ts`: `snapshotQuote()` | Refuses a line whose `span.rules` has a key; snapshot version 2 (stage 12 part A) | Stores the rules once per charge: **snapshot version 3** (§7.2); a version 1 or 2 snapshot reads as the default rules |
| `charge-difference.ts`: `chargeDifference()` | Old charge snapshot vs new quote | Nothing new: the new quote carries the order's rules |

### 2.2 `@mango/booking` and the platform app

| Place | Today | Change |
| --- | --- | --- |
| `packages/booking/src/pricing-inputs.ts` | Reads the shop's pricing inputs (`hourly` per list) | Also reads the shop's charge rules (new booking) or the order's (`orders.charge_rules`, any later pricing) |
| `packages/booking/src/book-online.ts` (`bookOnline()`) | One `quote()` per booking | Quotes with the shop's rules; the database checks them (§7.3) |
| `apps/platform/lib/staff-booking.ts`, New order, Check a price (Pricing tab) | `quote()` with no rules | The shop's rules |
| Draft re-price, `edit_charges` callers, `add_to_order`, `change_rental_dates`, Extend, Swap | `quote()` / `continuationPrice()` with no rules | The order's rules |
| `packages/booking/src/rental-changes.ts`: `lateChargeOf()`, `lateDifferenceOf()` | `extensionPrice` from the rental's end to the return | `lateReturnPrice()` with the order's rules (§4.3) |
| `apps/platform/lib/order-change-rules.ts`: `isLate()`, `lateFrom()`, the long-rental check (around line 54) | Late = end + `late_return_grace_minutes` of the shop now; `rentalDays(rentalStart, newEnd, { timeZone })` without rules | The grace from the order's rules; the long check with them (CR3) |
| `apps/platform/lib/order-change-rules.ts`: `extensionPeriods()` | `rentalDays(rentalStart, newEnd, { timeZone })` **with no rules** | Takes the order's rules (a caller passing none would split differently from the pricer) (CR3) |
| `apps/platform/lib/order-changes.ts`: `lateChargeFor()` (line 329; return, Edit return time) | Reads `settings.late_return_grace_minutes`; prices the late line as a continuation and **carries no discount** | The order's rules; the `lateReturn` line; the boundaries and class per rental from the vehicle's line (decision I); **the booking's discount carried exactly as `extensionFor()` carries it** (§4.1 step 4: a staff price change in force carried per line and in place of the ratio; otherwise the last booked period's ratio on the vehicle line only, as the `keep_last_discount` staff discount); a 100% carried change gives "no late charge" with the free-booking note (decision H) (decisions B, H, I, CR3) |
| `apps/platform/lib/order-changes.ts`: `lastPeriodOf()` (line 426) | The rental's latest `period` line that is not void and not taken back by a credit; `null` when it charged ฿0 | **Skips the lines of `late_return` charges and of the `difference` charges beside them**: a late charge's lines are `period` lines too (`lateChargeOf()` builds them as a booking charge's), so on Edit return time today's query would pick the earlier late charge as "the last period". "Last" means the last booked period (booking, period, extension, swap), never a late charge (CR3) |
| `apps/platform/lib/order-changes.ts` line 772 (the early return's "special price" preview) | `days: Math.round((ends − starts) / 86 400 000)` | `rentalDays()` with the order's rules (CR3) |
| `apps/platform/lib/order-changes.ts` lines 1741 and 1748 (change dates: "fewer rental days" and its preview) | `Math.ceil(ms / 86 400 000)` and `Math.round(was / 86 400 000)`: a fixed 24-hour count "as `edit_charges()` counts them" | `rentalDays()` with the order's rules, so the dialog and `edit_charges()` (which moves to `charged_days()`, §2.3) always agree (CR3) |
| `apps/platform/lib/order-view-read.ts` line 238 (a rental's day count when no period line says it) | `Math.ceil((ends − starts) / 86 400 000)` | `rentalDays()` with the order's rules (CR3) |
| `apps/platform/lib/today-board.ts`: `latenessOf()`, Dashboard | "Within the grace time" from the shop's grace (`opts.graceMinutes`) | **Each item's own order's grace**, which `today_board()` returns (§2.3; CR2) |
| `apps/platform/lib/order-view.ts`: `noShowFrom()` | Moto Mangos no-show from pickup + the shop's grace | From pickup + `no_show_wait_minutes`, read from `order_view()`: **ships in CR2 with the database change** |
| `apps/platform/lib/order-settings.ts` line 55 (`defaultOrderSettings`), `apps/platform/lib/order-data.ts` line 193 | Fallback grace `60` when a shop has no row | Fallback `0`; a fallback `no_show_wait_minutes` of 60 beside it (CR2) |

### 2.3 SQL

| Function (migration) | Today | Change |
| --- | --- | --- |
| `platform.return_rental()` (`20261207000100`) | `v_late := v_at > ends_at + tenants.late_return_grace_minutes`; `no_late_charge` when the late time prices at ฿0; a waiver needs `staff_may(…, 'waive_late_charge')` | The grace from `orders.charge_rules`; **a waiver allowed to `staff_may(…, 'waive_late_charge')` or `staff_may(…, 'change_price')`** (decision E); calls `set_price_change_rules()` before `store_charges()`, as `extend_rental()` does, so a carried staff price change is accepted on the late lines (decision B) |
| `platform.edit_return_time()` (`20261208000100`) | Same rule, same column | Same changes |
| `platform.cancel_order()` (latest body in `20261202000100`, item 7) | Moto Mangos no-show from pickup + `late_return_grace_minutes` | From pickup + `tenants.no_show_wait_minutes` (Q3) |
| `platform_private.rentals_past_end()` (latest body in `20261206000100`) | `overdue_at = ends_at + tenants.late_return_grace_minutes` | **The order's grace** (`orders.charge_rules`), so the overdue time and the late charge use one grace (CR2) |
| `platform.today_board()` (`20261204000100`) | Returns items; the app applies the shop's grace | Also returns each return item's order grace (CR2) |
| `platform_private.edit_charges()` (`20261208000100`, around line 2066) | "Fewer rental days" for dropping a staff price change: `ceil(epoch / 86400)` on both spans: a fixed 24-hour count in SQL | Calls a new `platform_private.charged_days(starts, ends, zone, rules)`, the SQL twin of `rentalDays()` (day counting only), with a parity test (§9, CR2) |
| `platform_private.store_charges()` | Checks shapes, totals, groups, price changes | Also refuses a charge whose snapshot's rules differ from the order's (`charge_rules_changed`, §7.3) |
| `platform.save_order_settings()` (`20261205000100`) | Writes `tenants` (grace and others) then `pricing_settings` (swap options) | Takes the two new keys (§3.1) |
| `platform.order_view()` (`20261208000100`) | The order page's read | Returns `charge_rules` and `no_show_wait_minutes` (CR2) |
| `public.rental_days()` (`20261107000200_search.sql`) | The legacy marketplace's day count (24-hour, Thailand) | **Unchanged until 3M retires it** (3M stage 11). Before 3M it agrees with every shop on the default rules; §11 risk 6 |
| `overdue_alerts()`, `timeline()` | Minutes and days late for display, from `rentals_past_end()` | Unchanged bodies: they follow `rentals_past_end()` |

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
| Wait before a Moto Mangos no-show (Q3) | `tenants.no_show_wait_minutes` | `integer not null` | 60 | 0 to 1,440 |
| The order's rules | `orders.charge_rules` | `jsonb not null` | written by a trigger (§7.1) | `{"version":1,"day_counting":…,"grace_minutes":…,"late_hourly":…}`, shape checked |

- **Why the grace stays on `tenants`.** It is read today by `return_rental`, `edit_return_time`, `cancel_order`, `order_view`, `save_order_settings` and the board (§2.3). Moving or renaming it would re-create those functions for no gain. The two new settings go on `pricing_settings`, where products-redesign §9.17 put the charge rules and where `save_order_settings()` already writes the swap settings (its lock order, the shop's row then its `pricing_settings` row, is unchanged).
- **Who may change them:** owners and managers, as `save_order_settings()` already allows (it raises `42501` for anyone else). Each change is audited by `tenants_audit` and `pricing_settings_audit`, as today.
- **The grace goes to 0 for every shop, not only new ones** (Mark, 5 Dec 2026: BSR uses no grace). The migration changes the column default and sets every existing row to 0. Live has none of Phase 3's migrations, so there the column is created at 60 and set to 0 in the same push; on staging only BSR's test copy and test shops exist. The no-show wait column is added at 60 for every shop, so Moto Mangos no-shows keep today's timing.
- **What that does to BSR's overdue alerts.** The overdue time is the booked end plus the grace (`platform_private.rentals_past_end()`, `overdue_at`), and from CR2 that grace is **the order's** (`orders.charge_rules`), not the shop's current setting. Overdue days are **24-hour steps from `overdue_at`**. At grace 0, a rental is overdue **the minute it is due** instead of 60 minutes later, and every alert comes exactly 60 minutes earlier:
  - the Dashboard's "Due back {when}, within the grace time" state (`Dashboard.board.lateInGrace`) no longer appears for BSR: a late return shows as late at once (the board and the order list already flag a return late at its end; only the alerts waited for the grace);
  - the staff and customer overdue alerts (`overdue_alert_days`, `overdue_customer_days`) each become due 60 minutes earlier: due Mon 23:30, "1 day overdue" is reached at **Tue 23:30** (it was Wed 00:30);
  - the end-of-rental email (`end_of_rental_email`) is unchanged: it was always due at the booked end;
  - `return_rental()` and `edit_return_time()` judge "late" from the booked end, so any return after it asks for a late charge, a waiver or `no_late_charge` (D1's rule).
- **Orders made before the migration** carry the default rules (grace 0) after the backfill (§7.1), so their overdue time moves the same way.

### 3.2 The `ChargeRules` type

```text
ChargeRules = {
  dayCounting: "periods_24h" | "calendar_days";
  graceMinutes: number;        // 0..1440, used only by lateReturnPrice()
  lateHourly: boolean;         // used only by lateReturnPrice()
}
DEFAULT_RULES = { dayCounting: "periods_24h", graceMinutes: 0, lateHourly: false }
```

`rentalDays()` and the pricer read only `dayCounting`. The grace and the hourly late charge live in one new function, `lateReturnPrice()`, because they apply only to a recorded return (Q1). The grace also sets the overdue time and SQL's "late" (§3.1, §7.4), both read from the order. With `DEFAULT_RULES` every existing figure is unchanged, which the pinned quote fixtures (`quote-pinned.fixtures.ts`) prove.

### 3.3 The settings screen (English)

A **Charge rules** card on Settings › Pricing and tax, saved with its own Save through `save_order_settings()` (only its keys sent). The grace field **moves** from Settings › Orders to this card; Settings › Orders gains the no-show wait in its place (Q3). Proposed keys under `Settings.pricing.chargeRules.*`:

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
| `graceHelp` | A vehicle back within this time after its booked return time pays nothing more. Once a rental is charged by the day, the same grace applies each time a new day would start: that time on later days, or midnight if you count calendar days. Past the grace, the late time counts from when that day started. 0 means no grace time. The overdue alert waits for it too. 0 to 1,440. |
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
| `OrderChanges.return.zeroIsWaiver` | A late charge of {zero} is recorded as waived. Give a reason: it is kept in the order’s history. |
| `OrderChanges.return.discountKept` | Includes the booking’s discount ({percent}% off), as on an extension |
| `OrderChanges.return.freeBookingCarried` | No late charge: the booking was free, so the late time is free too. |
| `OrderView.history.lateFreeBooking` | {who} recorded the return late with no late charge, carried from the free booking |
| `OrderView.chargeRules` | Charged by {rule}{grace, select, 0 {} other {, {grace} min grace time}}{hourly, select, true {, late hours by the hour} other {}} |
| `Settings.orders.times.noShowWait` | Wait before a Moto Mangos no-show (minutes) |
| `Settings.orders.times.noShowWaitHelp` | A Moto Mangos booking can be marked a no-show only once this time has passed after its pickup time. 0 to 1,440. |

The existing `Settings.orders.times.graceHelp` ("…has no late charge, and no overdue alert is sent") is replaced by `graceHelp` above, since the grace now works on the day count. The Thai lines are in `docs/platform/thai-review-products.md` (section "Charge rules plan") for Korn.

## 4. Rule order and the worked tables

### 4.1 The order

Names: **P** the pickup, **B** the booked end, **R** the recorded return, **G** the order's grace. `price(P → X)` is the price of one unit for a rental from P to X by the order's day counting (§5), with every rule of today's pricer: the hourly price under 24 hours (Q6, §6.3), the list total up to 30 days, months and long-stay days past that, flat fees per period, fixed and free.

For a **booking or a quote** (no return yet): `price(P → B)`. No grace, no hourly late charge.

For a **recorded return later than the booked end** (`return_rental`, `edit_return_time`):

1. **Grace at each boundary** (decisions A, F, G and I). **Per rental, not per line** (decision I): the class (day or hourly) and the grace boundaries are worked out from **the rental's vehicle line**, with its own P and B, and every extra on that rental snaps with it: if the vehicle's return counts as at a boundary b, so does each extra's, and each extra is then priced on its own span (its own pickup and booked end) to b in steps 2 and 3. Fixed-price and free prices are ignored when deciding the class (a fixed or free extra decides nothing), and **an extra priced by the hour never makes the rental hourly**. **When the vehicle's line is itself fixed-price or free** (Fable's ruling on draft 6), the boundaries still come from **the vehicle's own pickup and booked end**, and the class is always **day**: B, then every charged-day boundary after it. The **grace boundaries** are:
   - for a **day booking** (the vehicle line priced by days, months, or a flat fee per day, week or month): the booked end B, then **every charged-day boundary after it**. On 24-hour periods those are pickup + k × 24 hours on the location's clock, which is the booked time each day whenever the booking is a whole number of days (the usual case: due Wed 10:00 gives Wed 10:00, Thu 10:00, Fri 10:00, …). On calendar days they are each 00:00 after B in the location's time zone;
   - for an **hourly booking** (the vehicle line priced by the hour: the hourly price under 24 hours, or a flat fee per hour): **B**, then, once the rental has run past 24 hours from pickup, **each charged-day boundary after that point** (decision G): on 24-hour periods every 24 hours from pickup (P + 24 h, P + 48 h, …); on calendar days each midnight after P + 24 h. A return less than 24 hours after pickup is still priced by the hour (Q6), so the only grace it can fall in is the one at B, also on calendar days (no grace at a midnight before P + 24 h).

   Take the **latest** grace boundary `b ≤ R`. If `R ≤ b + G` (at exactly the grace it is still within), the return counts as at b: if b is B there is **nothing more to pay**; if b is a later boundary, the days up to b are charged and nothing after it. **The latest boundary always wins**: a return that is both exactly the grace of one boundary and exactly on the next (a grace of 1,440 on 24-hour periods: due Wed 10:00, back Thu 10:00) counts as at the later one, Thu 10:00, and pays that day (+฿300 in §4.3's example); back Thu 09:59 it counts as at Wed 10:00, +฿0. Otherwise R counts in full; step 1 decides only the snapping, and where a late part-day runs from is step 3's L (the start of its charged day: from the due time, Q2, when B starts that day; from the boundary otherwise), never from the grace's end.
2. **The late charge is `priceLate(P → R) − price(P → B)`**, per line on that line's own P and B (for an extra snapped by its vehicle, R is the vehicle's b), where `priceLate` is `price` with step 3 applied to its last day. This one definition covers every way of pricing: a daily list (the extra days), a rental under 24 hours priced by the hour (the extra hours, capped as §6.3 caps them), a long rental (leftover days at the long-stay rate, decision C), a flat fee per hour (late hours × the fee), per day, week or month (the started periods), and a fixed or free line (always ฿0). A result of ฿0 or less means **nothing more to pay** (`no_late_charge`): for example a return inside a day already paid for.
3. **The hourly part-day** (when the order's rules have hourly late charging on, the line's product has an hourly price, and P → R counts more days than P → B: `rentalDays()` of the two spans with the order's rules, n > m; and P → R is 24 hours or more, because under 24 hours a line with an hourly price is already priced by the hour, Q6). R here is the return as step 1 left it. Let L be the start of the last charged day of P → R (24-hour periods: P + (n − 1) × 24 hours on the clock; calendar days: 00:00 on R's date). **L governs where the part-day runs from**, also when step 1's boundary b is earlier: on calendar days an hourly booking back Tue 10:30 runs from Tue 00:00, not from Monday's booked end (§4.3). On a day booking L is the boundary b whenever b starts that charged day. An extra uses its own P, so its L is the start of its own last charged day. **Only if R is before that day's end** (R < L + 1 day), and so never for a return snapped to a boundary by step 1: the last day is replaced by `min(hourly × started hours from L to R, what that day costs in full)`, where "in full" is `price(P → L + 1 day) − price(P → L)` (that day's list step, or the long-stay rate past month one). A return **exactly at the end of a day** is a full day, as exactly 24 hours is a day today. The part-day is its own priced piece (seasons, §5.4). With the setting off or no hourly price, the last day is charged in full (Q4).
4. **The booking's discount is carried exactly as `extensionFor()` carries it** (decision B; `apps/platform/lib/order-changes.ts`, `extensionFor()`, line 478):
   - **A staff price change in force replaces the ratio; it never stacks with it.** The changes in force are those on the order's charges that are not void (`changesToCarry()` over `changedLines()`), each carried onto its own line, the same percentage off the late piece (`carryOnto()`, `markCarried()`), and stored through `set_price_change_rules()` as `extend_rental()` does. On a line that carries a change the last period's ratio is **not** applied, because the last period already holds the change and it would be taken twice: ฿3,000 changed to ฿2,500 (1/6 off) gives a late day of **฿250**, not ฿300 × 5/6 × 5/6 = ฿208.33.
   - **Otherwise the last booked period's ratio, on the vehicle line only.** With no change carried on the vehicle line, the ratio of the last booked period (`lastPeriodOf()`: amount charged ÷ price before the staff discount, after seasons, `carryDiscount()`, one rounding, half up) is applied to the vehicle line alone, as the `keep_last_discount` staff discount on line `"0"`. Extras keep their own price: bike at 5/6 = ฿250, helmet ฿20 a day stays ฿20.
   - **"Last" means the last booked period**, never a late charge, also on Edit return time, where the earlier late charge's `period` lines must be skipped (§2.2, `lastPeriodOf()`).
   - **A ฿0 last period carries nothing** (`lastPeriodOf()` returns `null` when it charged ฿0, as for Extend), so the late day is full price. A booking made free by a **100% staff price change** is the change-in-force case instead: every late piece of the vehicle line is ฿0 and decision H applies (an automatic "no late charge" with the free-booking note).

   Then seasons on each piece's own days, quantity and tax, as for any line today.

`lateReturnPrice()` in `@mango/core` implements steps 1 to 3 and returns the pieces; the `lateReturn` line flag brings it into `quote()` (§2.1), and step 4 is the existing `extensionFor()` code, shared rather than copied. **Today's `lateChargeFor()` carries no discount; decision B changes that in CR3.**

### 4.2 Bookings and quotes

A price list of ฿300, ฿600, ฿900 and ฿1,200 for 1 to 4 days, hourly ฿50 where shown.

| Rental | 24-hour periods | Calendar days |
| --- | --- | --- |
| Mon 10:00 → Mon 18:00 (no hourly price) | 1 day, ฿300 | 1 day, ฿300 |
| Mon 10:00 → Mon 13:00 (hourly ฿50) | 3 h, ฿150 | 3 h, ฿150 |
| Mon 22:00 → Tue 01:00 (hourly ฿50) | 3 h, ฿150 (cap 1 day, ฿300) | 3 h, ฿150 (cap 2 calendar days, ฿600: Q6) |
| Mon 22:00 → Tue 01:00 (no hourly price) | 1 day, ฿300 | 2 days, ฿600 (Q6) |
| Mon 18:00 → Tue 09:00 (D3, no hourly price) | 1 day, ฿300 | 2 days, ฿600 |
| Mon 18:00 → Tue 09:00 (hourly ฿50: 15 h = ฿750) | Capped at 1 day, ฿300 | Capped at 2 calendar days, ฿600 |
| Mon 18:00 → Tue 09:00 (hourly ฿30: 15 h = ฿450) | Capped at 1 day, ฿300 | ฿450 (under the ฿600 cap) |
| Mon 08:00 → Mon 20:00 (hourly ฿50: 12 h = ฿600) | Capped at 1 day, ฿300 | Capped at 1 calendar day, ฿300 |
| Mon 10:00 → Tue 10:00, exactly 24 h | 1 day, ฿300 | 2 days, ฿600 |
| Mon 10:00 → Tue 00:00, ends at midnight | 1 day, ฿300 | 1 day, ฿300 (a return at 00:00 ends the day before) |
| Mon 10:00 → Tue 00:01 | 1 day, ฿300 | 2 days, ฿600 |
| Mon 10:00 → Wed 10:00 | 2 days, ฿600 | 3 days, ฿900 |
| Mon 10:00 → Wed 10:45 (D2, as a booking) | 3 days, ฿900 | 3 days, ฿900 |

So D3's ฿600 on calendar days holds **with no hourly price**; with one it is the smaller of the hours and the 2-day price (฿600 at ฿50 an hour, ฿450 at ฿30). The grace never changes a booking (Q1): the last row is ฿900 whatever the grace.

### 4.3 Late returns: every combination

Picked up **Mon 10:00, due back Wed 10:00**. On 24-hour periods that booking is 2 days, **฿600**; on calendar days it is 3 days (Mon, Tue, Wed), **฿900**. Hourly price ฿50; no discount on the booking (§4.5 has discounts). "+" is what the return adds; the figure after "=" is booked + late. Grace "60" is a 1-hour grace at every boundary (decision F); assumed totals: ฿1,200 for 4 days, ฿1,500 for 5.

**24-hour periods (booked ฿600; grace boundaries Wed 10:00, Thu 10:00, Fri 10:00, …)**

| Returned | Grace 0, hourly off | Grace 0, hourly on | Grace 60, hourly off | Grace 60, hourly on |
| --- | --- | --- | --- | --- |
| Wed 10:00 (on time, on the boundary) | +฿0 = ฿600 | +฿0 = ฿600 | +฿0 = ฿600 | +฿0 = ฿600 |
| Wed 10:01 | +฿300 = ฿900 | +฿50 (1 h) = ฿650 | +฿0 = ฿600 | +฿0 = ฿600 |
| Wed 10:30 (F; D2's 10:45 the same) | +฿300 = ฿900 | +฿50 (1 h) = ฿650 | +฿0 = **฿600** | +฿0 = ฿600 |
| Wed 11:00 (exactly the grace) | +฿300 = ฿900 | +฿50 (1 h) = ฿650 | +฿0 = ฿600 | +฿0 = ฿600 |
| Wed 11:01 (just past the grace) | +฿300 = ฿900 | +฿100 (2 h) = ฿700 | +฿300 = ฿900 | +฿100 (2 h from 10:00) = ฿700 |
| Wed 13:00 (D4: 3 h late) | +฿300 = ฿900 | +฿150 (3 h) = **฿750** | +฿300 = ฿900 | +฿150 (3 h) = ฿750 |
| Wed 16:00 (6 h, exactly the cap) | +฿300 = ฿900 | +฿300 (6 h) = ฿900 | +฿300 = ฿900 | +฿300 (6 h) = ฿900 |
| Wed 18:30 (9 h, over the cap) | +฿300 = ฿900 | +฿300 (capped) = ฿900 | +฿300 = ฿900 | +฿300 (capped) = ฿900 |
| Thu 10:00 (exactly one day late, on a boundary) | +฿300 = ฿900 | +฿300 = ฿900 | +฿300 = ฿900 | +฿300 = ฿900 |
| Thu 10:30 (F: within Thursday's grace) | +฿600 = ฿1,200 | +฿300 + ฿50 = ฿950 | +฿300 = **฿900** | +฿300 = ฿900 |
| Thu 11:00 (exactly Thursday's grace) | +฿600 = ฿1,200 | +฿300 + ฿50 = ฿950 | +฿300 = ฿900 | +฿300 = ฿900 |
| Thu 11:01 (just past Thursday's grace) | +฿600 = ฿1,200 | +฿300 + ฿100 (2 h) = ฿1,000 | +฿600 = ฿1,200 | +฿300 + ฿100 (2 h from Thu 10:00) = ฿1,000 |
| Thu 12:00 (F) | +฿600 = ฿1,200 | +฿300 + ฿100 (2 h) = ฿1,000 | +฿600 = **฿1,200** | +฿300 + ฿100 = **฿1,000** |
| Thu 18:30 (8.5 h into the day, over the cap) | +฿600 = ฿1,200 | +฿300 + ฿300 (capped) = ฿1,200 | +฿600 = ฿1,200 | +฿300 + ฿300 (capped) = ฿1,200 |
| Fri 10:45 (within Friday's grace) | +฿900 = ฿1,500 | +฿600 + ฿50 = ฿1,250 | +฿600 = ฿1,200 | +฿600 = ฿1,200 |

So with a grace, every boundary forgives the first G minutes of a new day; past them the whole new day (or, with hourly late on, its hours from the boundary) is charged.

**The latest boundary wins** (§4.1 step 1). With the largest grace, 1,440 minutes, the same booking returned Thu 09:59 is within Wednesday's grace (+฿0); returned **Thu 10:00** it is both exactly Wednesday's grace and on Thursday's boundary, and counts as at Thu 10:00: +฿300 = ฿900; Thu 10:30 is within Thursday's grace, +฿300.

**A booking that ends mid-period** is already paid to the next charged-day boundary. Due back **Tue 16:00** (2 days, ฿600, paid to Wed 10:00): its grace boundaries are Tue 16:00, then Wed 10:00, Thu 10:00, …. Returned Tue 16:45 adds ฿0 (within the grace at the booked end); Tue 19:00 or Wed 09:59 adds ฿0 in every column (past the grace, but still 2 days: "Late, but nothing more to pay"); **Wed 10:30 adds ฿0 with grace 60** (within the grace at the Wed 10:00 boundary), and ฿300 (hourly off) or ฿50 (hourly on) with grace 0; Wed 11:30 adds ฿300 (hourly off) or ฿100 (hourly on, 2 started hours from Wed 10:00) with grace 0 or 60.

**Hourly bookings and flat per-hour fees** (decision A: the grace at the booked end; decision G: past 24 hours from pickup, also at each charged-day boundary. The two modes agree while the return is under 24 hours after pickup)

| Booked | Returned | Grace 0 | Grace 60 |
| --- | --- | --- | --- |
| Mon 10:00–13:00 at ฿50/hour (฿150) | 13:45 | 4 h ฿200 − ฿150 = +฿50 | +฿0 (within the grace) |
| same | 14:00 (exactly the grace) | 4 h ฿200 − ฿150 = +฿50 | +฿0 |
| same | 14:01 (just past the grace) | 5 h ฿250 − ฿150 = +฿100 | +฿100 (hours from 13:00) |
| same | 16:00 | 6 h ฿300 − ฿150 = **+฿150** | **+฿150** (3 late hours from 13:00) |
| same | 18:00 | 8 h = ฿400, capped at 1 day ฿300, − ฿150 = +฿150 | +฿150 |
| same, 24-hour periods | Tue 10:00 (exactly 24 h, on the boundary) | 1 day ฿300 − ฿150 = +฿150 (hourly late on: the same, a full day) | +฿150 |
| same, 24-hour periods | **Tue 10:30** (24 h 30 min) | hourly late off: 2 days ฿600 − ฿150 = +฿450; on: ฿300 + 1 h ฿50 − ฿150 = +฿200 | **G: within the grace at Tue 10:00, so 1 day ฿300, +฿150** (hourly late on: the same, a snapped return is a full day) |
| same, 24-hour periods | Tue 11:00 (exactly Tuesday's grace) | off: +฿450; on: +฿200 | +฿150 (off or on) |
| same, 24-hour periods | Tue 11:01 (just past Tuesday's grace) | off: +฿450; on: ฿300 + 2 h ฿100 − ฿150 = +฿250 | off: +฿450; on: +฿250 (2 h from Tue 10:00) |
| same, 24-hour periods | Tue 12:00 (26 h) | off: +฿450; on: ฿300 + 2 h ฿100 − ฿150 = +฿250 | the same (past Tuesday's grace) |
| same, calendar days | Tue 00:30 (14 h 30 min, two dates) | 15 h = ฿750, capped at 2 calendar days ฿600, − ฿150 = +฿450 | +฿450: still under 24 h, priced by the hour, so no grace at midnight |
| same, calendar days | **Tue 10:30** (24 h 30 min: Mon and Tue) | 2 calendar days ฿600 − ฿150 = +฿450; hourly late on: ฿300 + Tuesday from 00:00, 11 h = ฿550 capped at ฿300, − ฿150 = +฿450 | +฿450 off or on: past 24 h the boundaries are the midnights after Tue 10:00, and the booked end's grace (to 14:00 Mon) is long past |
| same, calendar days | Wed 00:00 (on the boundary: ends Tuesday) | +฿450 (off or on) | +฿450 |
| same, calendar days | Wed 00:30 (within the grace at Wed 00:00) | off: 3 days ฿900 − ฿150 = +฿750; on: ฿600 + 1 h ฿50 − ฿150 = +฿500 | **+฿450** (counts as Wed 00:00: Mon and Tue) |
| same, calendar days | Wed 01:01 (just past Wednesday's grace) | off: +฿750; on: ฿600 + 2 h ฿100 − ฿150 = +฿550 | off: +฿750; on: +฿550 |
| A flat fee of ฿80 per hour, 3 h (฿240) | 2 h late | 5 h ฿400 − ฿240 = +฿160 | +฿160 (past the grace: from the booked end) |
| the same, Mon 10:00–13:00, 24-hour periods | Tue 10:30 (24 h 30 min) | 25 started hours ฿2,000 − ฿240 = +฿1,760 | **G: within the grace at Tue 10:00, so ฿80 × 24 = ฿1,920 − ฿240 = +฿1,680** (× 24, not × 25) |

**Calendar days (booked ฿900; grace boundaries Wed 10:00, then Thu 00:00, Fri 00:00, …)**

| Returned | Grace 0, hourly off | Grace 0, hourly on | Grace 60, hourly off | Grace 60, hourly on |
| --- | --- | --- | --- | --- |
| Wed 10:00 to Wed 23:59 (any time on the return date) | +฿0 = ฿900 | +฿0 = ฿900 | +฿0 = ฿900 | +฿0 = ฿900 |
| Thu 00:00 (midnight, on the boundary: ends Wednesday) | +฿0 = ฿900 | +฿0 = ฿900 | +฿0 = ฿900 | +฿0 = ฿900 |
| Thu 00:30 (within the grace after midnight) | +฿300 = ฿1,200 | +฿50 (1 h) = ฿950 | +฿0 = **฿900** | +฿0 = ฿900 |
| Thu 01:00 (exactly the grace) | +฿300 = ฿1,200 | +฿50 (1 h) = ฿950 | +฿0 = ฿900 | +฿0 = ฿900 |
| Thu 01:01 (just past the grace) | +฿300 = ฿1,200 | +฿100 (2 h) = ฿1,000 | +฿300 = ฿1,200 | +฿100 (2 h from 00:00) = ฿1,000 |
| Thu 09:00 (9 h into Thursday) | +฿300 = ฿1,200 | +฿300 (capped) = ฿1,200 | +฿300 = ฿1,200 | +฿300 (capped) = ฿1,200 |
| Fri 00:00 (exactly the end of Thursday: a full day) | +฿300 = ฿1,200 | +฿300 = ฿1,200 | +฿300 = ฿1,200 | +฿300 = ฿1,200 |
| Fri 00:30 (within Friday's grace) | +฿600 = ฿1,500 | +฿300 + ฿50 = ฿1,250 | +฿300 = ฿1,200 | +฿300 = ฿1,200 |
| Fri 01:01 (just past Friday's grace) | +฿600 = ฿1,500 | +฿300 + ฿100 = ฿1,300 | +฿600 = ฿1,500 | +฿300 + ฿100 = ฿1,300 |
| Fri 13:00 | +฿600 = ฿1,500 | +฿300 + ฿300 (capped) = ฿1,500 | +฿600 = ฿1,500 | +฿300 + ฿300 (capped) = ฿1,500 |

On calendar days the grace forgives a return just after midnight (Q5, as in draft 2), and a return within the grace after the booked end, which only matters for a booking due within the grace before midnight: due **Wed 23:30**, returned Thu 00:15, +฿0 with grace 60 (it is inside both graces); with grace 0, +฿300 (hourly off) or +฿50 (hourly on).

**Extras follow their vehicle** (decision I). The bike as above (฿300, ฿600, ฿900, ฿1,200 for 1 to 4 days); a helmet at ฿20 a day with no hourly price unless shown. The vehicle's line decides the class and the boundaries; each line is then priced on its own span.

| Rental | Returned | Grace 0 | Grace 60 |
| --- | --- | --- | --- |
| Bike Mon 10:00 → Wed 10:00 (฿600); helmet **added Tue 15:00**, due Wed 10:00 (1 day, ฿20); 24-hour periods | Thu 10:30 | bike 4 days +฿600; helmet Tue 15:00 → Thu 10:30, 2 days, +฿20: **+฿620** | the bike's boundary Thu 10:00 snaps **both**: bike 3 days +฿300; helmet Tue 15:00 → Thu 10:00, 2 days, +฿20: **+฿320** |
| the same | Thu 15:30 | bike +฿600; helmet Tue 15:00 → Thu 15:30, 3 days, +฿40: +฿640 | +฿640: past the bike's Thursday grace, so nothing snaps; the helmet's own day starts (Wed 15:00, Thu 15:00) are not boundaries, so it is not snapped to Thu 15:00 (+฿20) as it would be line by line |
| Bike Mon 10:00–13:00 with **no hourly price** (1 calendar day, ฿300); helmet **priced by the hour**, ฿10/hour and ฿20/day, same span (3 h ฿30, capped at 1 calendar day, ฿20); calendar days. The helmet doesn't make the rental hourly: it is a day rental, boundaries Mon 13:00, then Tue 00:00, Wed 00:00, … | Tue 00:30 | bike Mon and Tue +฿300; helmet 15 h ฿150, capped at 2 calendar days ฿40, +฿20: +฿320 (hourly late on: the same; the bike has no hourly price and the helmet is under 24 h) | snapped to Tue 00:00 with the bike: bike Mon only, +฿0; helmet 14 h ฿140, capped at 1 calendar day ฿20, +฿0: **+฿0** |
| A **fixed-price** tour bike, ฿1,000, Mon 10:00 → Wed 10:00, with a helmet at ฿20 a day on the same span (฿40); 24-hour periods. The bike's price is ignored, but its own pickup and booked end give the boundaries (Wed 10:00, Thu 10:00, …), and the class is day | Wed 10:30 | bike +฿0 (fixed); helmet 3 days +฿20: +฿20 | +฿0 |
| the same | Thu 10:30 | bike +฿0; helmet 4 days +฿40: +฿40 | snapped to Thu 10:00: helmet 3 days +฿20: **+฿20** |
| The same fixed-price bike, with a helmet **added Tue 10:30**, due Wed 10:00 (1 day, ฿20) | Thu 10:45 | bike +฿0; helmet Tue 10:30 → Thu 10:45, 48 h 15 min, 3 days, +฿40: +฿40 | snapped to the **bike's** Thu 10:00 boundary: helmet Tue 10:30 → Thu 10:00, 47 h 30 min, 2 days, **+฿20** (the helmet's own day starts, Wed 10:30 and Thu 10:30, are not boundaries) |

### 4.4 D2's example as Mark gave it

Picked up Mon 10:00 at ฿300/day, returned Wed 10:45: **3 days, ฿900** with no grace; **2 days, ฿600** with a 1-hour grace (24-hour periods, booking due back Wed 10:00).

### 4.5 Discounts and long rentals (decisions B and C)

**The discount** is carried exactly as `extensionFor()` carries it (§4.1 step 4): a staff price change in force, per line and in place of the ratio; otherwise the last booked period's ratio (amount charged ÷ price before the staff discount, after seasons, `carryDiscount()`, rounded half up once) on the vehicle line only.

| Booking | Late return | Late charge |
| --- | --- | --- |
| Daily pricing, list ฿3,000 for the booked days, ฿2,500 charged (5/6, by a coupon or the returning-customer discount) | one extra day at ฿300 | **฿250** (today: ฿300) |
| the same | 3 hours late, hourly ฿50, hourly late on | ฿150 × 5/6 = **฿125** |
| the same, with a helmet at ฿20 a day, its own line undiscounted | one extra day | bike ฿300 × 5/6 = ฿250; helmet **฿20** (the ratio is the vehicle line's only): ฿270 |
| ฿3,000 **changed by staff to ฿2,500** (a 1/6 price change, in force) | one extra day | the change carried, ฿300 − 1/6 = **฿250**; the last period's ratio (also 5/6, since it holds the change) is not applied on top, so not ฿208.33 |
| the same price change on the bike only, helmet ฿20 a day unchanged | one extra day | bike ฿250; helmet ฿20: ฿270 |
| Edit return time on a rental that already has a late charge of ฿250 (5/6 carried) | the return moved one day later | the ratio still comes from the last **booked** period (5/6), never from the late charge: two late days ฿500 (a `difference` of +฿250 beside the first when it holds money; otherwise it is replaced) |
| A booking that **charged ฿0** (a 100% coupon, say: the last period charged nothing) | one extra day | nothing to carry (`lastPeriodOf()` gives `null`): **฿300**, full price |
| A booking **comped by a 100% staff price change** (decision H) | one extra day | the change carried: ฿0. Recorded late with **no late charge** and the note "carried from the free booking", no reason, no permission (§7.4) |
| A month, ฿3,000/month, long-stay rate ฿100 (monthly ÷ 30), 1 Jan 10:00 → 1 Feb 10:00, 24-hour periods | returned 2 Feb 10:00 (one day) | **฿100** (not ฿300) |
| the same month, ฿2,500 charged (5/6) | one day | ฿100 × 5/6 = **฿83.33** |
| the same month, no discount, hourly ฿50, hourly late on | 1 Feb 13:00 (3 h) | min(฿150, ฿100) = **฿100** (capped at the long-stay day) |
| the same month, ฿2,500 charged, hourly ฿50, hourly late on | 1 Feb 11:00 (1 h) | ฿50 × 5/6 = **฿41.67** |

**Confirmed from the code (decision C).** `continuationPrice()` prices the late line as `unitPrice(P → R) − unitPrice(P → B)`; past 30 days `tieredPrice()` prices whole months at the monthly price plus leftover days × `longStayRate()`, which is the product's own long-stay daily rate or, when it has none, the monthly price ÷ 30 rounded half up (`rental-price.ts`). One late day past month one is therefore exactly one long-stay day (฿3,100 − ฿3,000 = ฿100). Step 3's cap, "what that day costs in full", is the same difference for that one day, so the cap is the long-stay rate too. Leftover days never cost more than one more month (`leftoverCapped`), as today.

## 5. Calendar days

### 5.1 Whose day

**The location's time zone**, the one every rental is already priced in (`RentalSpan.timeZone`, "days and months run on its wall clock"), which is the shop's for a one-zone shop. A booking is "as booked" at its pickup location (phase-3-plan §2.2), so a vehicle moved later does not change its day. Nothing assumes Thailand, a fixed offset or no daylight saving (root CLAUDE.md, Built for any country).

### 5.2 The rule

The charged span runs from **00:00 on the pickup date** to **00:00 after the return date** (a return at exactly 00:00 ends the day before), then is counted in 24-hour days on the wall clock, exactly as 24-hour periods count. So the days are the calendar dates touched. A day when the clocks change (23 or 25 hours) is still one day, because the count is on the wall clock (`toWallClock()`), as it already is for 24-hour periods. Availability is untouched: blocks use the real pickup and return times and buffers (products-redesign §9.17, "What does not change").

**When the clocks go back (issue 142; Mark, 14 Dec 2026).** A later return never costs less than an earlier one. The wall clock runs backwards for an hour on that night, so a return is read on the location's clock as **the latest time that clock has shown since the pickup**: in the stretch after the clocks go back, until they read again what they read when they went back, it counts as at that moment (02:00 in New York); everywhere else it is the clock's own reading. A night with a clock change is still one day, and Bangkok, which has no clock changes, is unchanged to the minute. Both modes and both copies read it so: `returnWall()` in `rental-days.ts` (used by `rentalDays()`, `isUnderOneDay()`, `rentalMonths()` and `lateReturnPoint()`) and `platform_private.charged_days()` (migration `20261226000100`), each finding the moment the clocks went back to the second, from the offsets 6 hours apart. The shared table is `packages/core/src/clock-change-days.cases.ts`, run against both.

- New York, Sun 7 Nov 2027, pickup Fri 01:30 EDT, due Sat 01:30, ฿300 a day: back at 01:54 EDT, +฿600; seven minutes later, at 01:01 EST, +฿600 too (it was +฿300).
- **The accepted consequence (Mark, 14 Dec):** an end that is an instant in the second reading of the hour can count one day more. Booked Sat 01:30 EDT to Sun 01:30 EST is 2 days, ฿600 (it was 1 day, ฿300), because Sun 01:59 EDT, an hour earlier, is already 2 days. A time picked on a screen is always the first reading; the second is reached by an instant: "now", or the Extend and Add-products dialogs' default end (+24 real hours, kept on purpose).
- Calendar days: the return's date is the one it reads as, and its first instant is that date's 00:00 read back on the clock. In Havana, where midnight is read twice, a return at the second 00:00 counts Sunday (it ended Saturday before).
- A span that runs forward in time is never refused any more: 01:50 EDT to 01:10 EST is 1 day (it was refused, null in SQL).
- When the clocks go forward nothing changes: the clock only jumps ahead, and Sat 10:00 to Sun 10:00 (23 hours) is one day.

### 5.3 Months and long stays

A rental of more than 30 charged days is priced in whole months plus leftover days (SPEC, Over 30 days). Each long rental's months run from its own pickup (phase-3-plan §6.3). Decision D:

- **24-hour periods:** months run date to date at the pickup's clock time, as now. **1 Jan 10:00 → 1 Feb 10:00 is exactly one month.** A return later than 10:00 on 1 Feb, past the grace, adds a day at the long-stay rate, or late hours at the hourly price (capped at that day) when hourly late charging is on.
- **Calendar days:** months run date to date **from 00:00 on the pickup date**: **a month is 1 Jan → 31 Jan, both dates counted.** 1 Jan → 1 Feb is one month plus one day. Picked up 11 Jan 18:00, month one is 11 Jan to 10 Feb, both counted; leftover days are the dates after that, at the long-stay daily rate.

| Rental (30-day total ฿5,500, long-stay ฿183.33) | 24-hour periods | Calendar days |
| --- | --- | --- |
| 1 Jan 10:00 → 1 Feb 10:00 | exactly 1 month, ฿5,500 | 1 month + 1 Feb, **฿5,683.33** |
| 1 Jan 10:00 → 1 Feb 13:00, booked to 1 Feb 10:00, grace 0 | + 1 day ฿183.33 = ฿5,683.33; hourly late on at ฿50: + 3 h ฿150 = ฿5,650 | (booked 1 Feb is already paid: + ฿0) |
| 1 Jan 10:00 → 1 Feb 10:45, booked to 1 Feb 10:00, grace 60 | + ฿0 (within the grace) | + ฿0 |
| 1 Jan 10:00 → 31 Jan 18:00 | 31 started days, first month not complete: ฿5,500 (`underOneMonth`) | 31 dates = 1 month: ฿5,500 |
| 1 Jan 10:00 → 3 Feb 09:00 | 1 month + 2 days, ฿5,866.66 | 1 month + 3 dates (1 to 3 Feb), ฿6,049.99 |

The grace and the hourly late charge apply to a long rental's end as to any other (§4.1, §4.5).

### 5.4 Seasons

Seasons stay as built: "each charged day belongs to the calendar day it starts on" and the adjustment is a piece's list price × percentage × its periods inside ÷ all its periods (`season.ts`). Mark's description (BSR splits days at a season boundary and prices each side at that season's rate) is what this gives for a per-day price. On calendar days each charged day **is** a date, so the split falls exactly at the season's first date. Two rules make the new cases right:

- **A capped amount's season periods are its calendar days** (or, on 24-hour periods, its one day), not its hours: a capped amount is priced as those days.
- **An hourly part-day is its own piece** (§4.1 step 3) with one period, belonging to the date its day starts on; it is never averaged with the whole late days beside it.

With a +20% season from Wednesday (and in the late rows, from Thursday as marked):

| Rental | 24-hour periods | Calendar days |
| --- | --- | --- |
| Tue 18:00 → Wed 09:00, no hourly price | 1 day starting Tue: ฿300 | Tue + Wed: ฿600 + ฿600 × 20% × ½ = ฿660 |
| Tue 18:00 → Wed 09:00, hourly ฿50 (15 h, capped) | capped at 1 day starting Tue: ฿300 | capped at 2 calendar days, Tue and Wed: ฿600 + ฿60 = ฿660 |
| Tue 22:00 → Wed 01:00, hourly ฿50 (3 h, not capped) | 3 hours, one starting Wed: ฿150 + ฿150 × 20% × ⅓ = ฿160 | the same: ฿160 (hours are the periods, as built today) |
| Mon 10:00 → Thu 10:00 | 3 days starting Mon, Tue, Wed: ฿900 + ฿60 = ฿960 | 4 dates, Wed and Thu in season: ฿1,200 + ฿120 = ฿1,320 |
| **Late, season from Thursday:** due Wed 10:00 (24-hour periods), returned Thu 13:00, hourly late on | the late day starting Wed 10:00 at its own rate, ฿300; the 3-hour part-day starting Thu 10:00 at Thursday's rate, ฿150 × 1.2 = ฿180; late charge **฿480** | (on calendar days Wednesday is paid; returned Fri 03:00: Thursday ฿300 × 1.2 = ฿360 + part-day 3 h ฿150 × 1.2 = ฿180, late charge ฿540) |
| **Late, season from Thursday**, same return, hourly late off | 2 late days, starting Wed and Thu: ฿600 + ฿600 × 20% × ½ = **฿660** (each side at its own rate: ฿300 + ฿360) | |

## 6. The hourly late charge

### 6.1 What exists

Hourly prices **already exist** in the pricing model: `price_templates.hourly bigint` (optional, `> 0`; `20261115000100_platform_product_pricing.sql`), on a product's own prices and on shared price lists, with an hourly multiplier for lists priced as a base × multipliers (`price-list.ts`). Today they price a rental under 24 hours: every started hour × the hourly price, never more than the 1-day total (`rental-price.ts` rule 1; products-redesign decision 25 (5)). The SPEC's data model has `hourly_rate (optional)` (SPEC, price_structures; change request 26). So D4 needs **no new price field**, as the brief asks.

### 6.2 The options, and the choice

| Option | What | Cost |
| --- | --- | --- |
| **A. Use the existing hourly price (chosen)** | `lateReturnPrice()` reads the list's `hourly`; a product with none is charged the full day | No schema change, no pricing screen change. **Side effect:** a shop that adds hourly prices to get hourly late charges also gets hourly pricing of bookings under a day (a 3-hour booking costs ฿150, not ฿300). The card says so (`lateHourlyShortBookings`) |
| B. A separate late hourly price | A `late_hourly` amount on each price list (and multiplier) | A migration on `price_templates`, `save_price_template()` and the multiplier lists; a field on the Pricing tab and Price lists; the snapshot; about one more build stage. Decouples late charges from short bookings |
| C. A derived rate | The day's price ÷ 24, or a shop-wide percentage of a day per hour | No per-product data, one setting. The rate is not one a shop quotes (฿300 ÷ 24 = ฿12.50 an hour), and rounding needs its own rule |

A is the brief's instruction ("if hourly prices already exist, use them") and the smallest. Mark accepted A's side effect with the card's warning (Q4, 5 Dec 2026); B stays the way out if BSR later wants hourly late charges without hourly bookings. C is not recommended.

### 6.3 Hourly prices and calendar days

**Decided (Mark, Q6, 5 Dec 2026):** a rental **under 24 hours** keeps using the hourly price in **both** counting modes. The cap is what the rental would cost by the shop's day count: on 24-hour periods that is the 1-day total (as today); on calendar days it is the price of the calendar days it touches (1 or 2). With no hourly price, the day count applies. So on calendar days Mon 22:00 → Tue 01:00 is 3 hours, **฿150**, with an hourly price of ฿50 (under the 2-day cap of ฿600), and 2 days, **฿600**, without one; Mon 18:00 → Tue 09:00 at ฿50/hour is 15 hours = ฿750, capped at **฿600** (two calendar days). **D3's ฿600 holds with no hourly price; with one it is the smaller of the hours and the 2-day price** (at ฿30/hour, 15 hours = ฿450). "Under 24 hours" is measured by `isUnderOneDay()` on the **unwidened** span: the real pickup and return on the location's clock, never 00:00-to-midnight.

In code: `tieredPrice()`'s hourly branch computes `cap = calendar ? list price for rentalDays(span, rules) : list.days[0]`, and the `hours` basis records which cap applied (`capDays: 1 | 2`, snapshot version 3). Seasons on a capped amount use its calendar days as its periods (§5.4).

### 6.4 Details

- **Started hours** of elapsed time, as `rentalHours()` counts them (a clock change does not add or remove an hour of charge).
- **The cap** is what charging that day in full would cost: the continuation price of that one day. For a list whose 3rd day adds ฿250, the cap is ฿250; after the first month it is the long-stay daily rate (decision C, confirmed from the code in §4.5: at ฿183.33, a month rental returned 3 hours late at ฿50 pays ฿150, 4 hours ฿183.33).
- **A return exactly at a day's end** is a full day, not 24 hours at the hourly price (§4.1 step 3).
- **The booking's discount** applies to the part-day as to the whole days (decision B, §4.5).
- **Fixed-price and free lines** are never late-charged (as today: their price does not depend on length). A flat fee per hour already charges by the hour (late hours × the fee, from the booked end: §4.3); a flat fee per day, week or month has no hourly price and is charged the full period.
- **Extras** priced by time follow the same rule with their own hourly price, as each line of a late charge is priced today; the class and the grace boundaries are their vehicle's (decision I, §4.1 step 1), and their part-day runs from the start of their own last charged day.
- **Quantity** (gear): the hourly amount × quantity, as any line.
- **The snapshot** gets a new basis for the part-day piece, `{ kind: "late_hours", hours, hourly, capped, dayPrice }`, beside today's `hours` basis, which gains `capDays` (snapshot version 3).

## 7. The order snapshot, the database checks and the late charge

### 7.1 Fixed when the order is created (decided, Q8)

**Each order keeps the shop's rules as they were when the order was made** (recommended in draft 1, decided by Mark, Q8), in `orders.charge_rules`, and every later pricing of that order uses them. A settings change re-prices nothing that exists. Reasons: a customer's late charge is worked out by the rules they booked under; a long rental's later month charges, extensions and a renter's date change (3M) stay consistent with the booking charge; and it matches how the order already keeps its tax, prices and the returning-customer decision (phase-3-plan §3.2; stage 12 part A's `returning_discount_at_booking`).

- **Written by the database, never by a caller**: a `before insert` trigger on `platform.orders` fills `charge_rules` from the shop's `pricing_settings` and `tenants` rows (no lock; a committed read). Orders are inserted only by the order functions, so no function body is re-created for it, and no caller can send rules.
- **Backfill**: every existing order gets the default rules (staging and local only; live has no orders table yet).
- **Never changed afterwards**: a `before update` trigger on `platform.orders` refuses any change to `charge_rules` (`charge_rules_fixed`, for the service role and the database's owner too), so no later function, backfill or hand edit can re-price an order's future charges by changing its rules.
- **Drafts are fixed when the draft is created, like any order** (Mark, Q8, 5 Dec 2026). **This deliberately differs from the returning-customer discount**, which a draft decides again at every re-price and fixes only at hold or reserve (Mark, 5 Dec 2026, PR 116; phase-3-plan §5.1). Why the two differ:
  - the discount depends on **the customer**, whose completed rentals can change while a draft waits, and the shop wants a returning customer to get the discount they have earned by the time they book; the charge rules depend on **the shop's own settings**, which only the shop changes, and a change is a policy for new business, not a correction to quotes already given;
  - a draft is often the price the customer was told: a draft quoted ฿300 on Thursday (24-hour periods, Mon 18:00 → Tue 09:00) should not become ฿600 at Reserve on Saturday because the shop switched to calendar days on Friday;
  - one rule for every order means one writer of `orders.charge_rules` (the insert trigger) and no re-price path that has to update it, which keeps the `store_charges()` check simple. Staff who want the new rules on a draft make a new draft.
- The alternatives were (b) read the shop's rules at every pricing (simplest, but a settings change silently re-prices a late return, an extension or a later month against what was booked) and (c) copy the rules only into each charge's snapshot (no column, but every later pricing would have to find "the booking charge's rules", which a re-price, a void or a swap can replace). (a) is one small column with one writer.

### 7.2 The snapshot

**The rules are stored once per charge**, at the top of its snapshot: `charge_rules` (snake case as the rest), and the snapshot version becomes **3**. `snapshotQuote()` takes the rules from the quote's lines and **refuses a quote whose lines carry different rules** (an order has one set), so per-line rules in the pricer and one copy per charge in the snapshot always agree. The old refusal of a line with rules is removed. A version 1 or 2 snapshot reads as `DEFAULT_RULES`, which is exactly how it was priced, through a step in `UPGRADES`.

### 7.3 What the database checks

`store_charges()` reads each new charge's snapshot `charge_rules` and compares it with `orders.charge_rules` (a `jsonb` equality); a difference is `charge_rules_changed` (P0001, nothing written). Callers answer it as they answer `price_changed`: re-read and price again.

**Which charges must carry the rules, and what "absent" means.** The check is closed, not opt-in:

| Charge | Rules in its snapshot |
| --- | --- |
| `booking`, `period`, `extension`, `addition`, `swap`, a priced `late_return`, `early_return` (its credit counts charged days), `difference` (built from a new quote by `chargeDifference()`) | **Required to equal the order's.** A snapshot without `charge_rules` is read as `DEFAULT_RULES` and compared like any other: on an order whose rules are not the default it is refused, so a caller cannot pass the check by leaving the rules out |
| A waived `late_return` (total 0, no lines, `waived: true` with a reason) | **Exempt**: it prices nothing. Recognised by its shape only; any line or any amount makes it a priced charge again |
| `cancellation_fee` | Not written before Phase 7 (decision 41); Phase 7 decides. Until then `store_charges()` refuses the kind as today |
| Deposits | Not a charge kind: a deposit is an amount on a priced charge (which carries the rules) or a payment, never priced by days |

This catches a quote made before a settings change that lands on a new order, and a caller that priced a later charge with the shop's current rules instead of the order's. As everywhere in the platform, the database does not redo the arithmetic: it checks shape, sums and inputs (phase-3-plan §6, "Every amount is worked out in `@mango/core` before the transaction").

The one rental-day count in SQL, `edit_charges()`'s "fewer rental days", moves to `platform_private.charged_days(starts, ends, zone, day_counting)` (revoked from `public` and `anon`, no grant: it is called only inside security-definer functions), with a test that runs it against `rentalDays()` on a generated set of spans in three zones, one with daylight saving. Since issue 142 both read the return as the latest time the clock has shown since the pickup (§5.2), with a shared table and minute-by-minute sweeps over nine nights (`apps/platform/tests/db/clock-change-days.test.ts`). The app's own copies of that count move to `rentalDays()` with the order's rules in CR3 (§2.2), so the dialog and the database always agree.

### 7.4 The late charge, the staff override and ฿0 (D5, decisions B and E)

- **Automatic**: Return and Edit return time already work the late charge out in the app and send it (`lateChargeFor()`, `lateChargeOf()`, `lateDifferenceOf()`); they switch to the `lateReturn` line with the order's rules, the boundaries per rental from the vehicle's line (decision I), **and carry the booking's discount exactly as `extensionFor()` does** (decision B, §4.1 step 4; today's `lateChargeFor()` carries none). A late time that prices at ฿0 (inside the grace, or inside a day already paid) is recorded late with no charge row, through the existing `no_late_charge` (migration 11, Mark, 3 Dec 2026).
- **A free booking stays free when late** (decision H). When the vehicle line carries a 100% staff price change in force, every late piece of it is ฿0 and the app sends `no_late_charge` with `free_booking: true`. `return_rental()` and `edit_return_time()` accept the flag only when, under the order's row, the rental's vehicle line has a 100% price change on a charge that is not void (the same read `set_price_change_rules()` makes, so it is a read of rows the functions already hold, no new lock); otherwise `invalid_request`. They record it on the return's event (`free_booking: true`) and History shows `OrderView.history.lateFreeBooking`. **No reason and no permission**: anyone who may record the return may send it, also staff with neither `staff_can_waive_late_charge` nor `staff_can_change_price`. It is not a waiver and writes no charge. The flag is for a late return whose whole late charge is ฿0 because of the carried change; if an extra on that rental without its own 100% change still prices above ฿0, the return sends an ordinary late charge instead (the vehicle line at ฿0 with the change marked carried, the extra priced: a total above 0, so no waiver and no flag, as `no_late_charge` is never sent beside a charge today).
- **Override**: the amount is a staff price change on the late charge's lines, through the price-change path `store_charges()` already has (`price_changed`, optional `override_reason`, `override_by`), allowed by `staff_may(…, 'change_price')`: owners and managers always, staff when `staff_can_change_price` is on, never the server. This is D5's "same shop permission setting that already governs price changes".
- **฿0 is always a waiver, with a reason** (decision E, replacing Q7's answer). Staff with the change-price permission may take a late charge to ฿0, and so may staff with the waive permission (`staff_can_waive_late_charge`, decision 8), as today. **Every path to ฿0 records a waiver** (a `late_return` charge of 0 with `waived: true` and the reason, shown in the order's history):
  - **the Return dialog**: a late charge changed to ฿0 is sent as `waive_reason`, never as a ฿0 charge; the dialog asks for the reason (`OrderChanges.return.zeroIsWaiver`);
  - **Edit return time**: the same, through its `waive_reason`;
  - **a price change on an existing late charge** to ฿0, by the replace path a price change takes (`platform_private.replace_charges()`):
    - **the late charge holds no money**: the old charge is voided and the waiver charge (a `late_return` of 0 with the snapshot's `waived: true` and `reason`) is written in its place;
    - **the late charge holds money**: it stays, and the `difference` charge beside it that brings the return's late charges (the `late_return` charge and every live `difference` beside it, as `edit_return_time()` already sums them) to a **total of ฿0** is the waiver. **The waiver and its reason are stored on that `difference` charge**: its snapshot carries `waived: true` and `reason` (1 to 500 characters), the same two keys as the waiver charge's, beside the price change's `override_reason` and `override_by` on its lines; History shows it as the late charge waived, with the reason;
  - **the database closes the gap for any caller, judged on totals, never on single lines**:
    - `store_charges()` takes a `late_return` charge whose **total** is 0 only in the waiver shape with a reason; a `late_return` charge with a total above 0 is ordinary whatever its lines hold. **A free line is not a waiver**: bike +฿300 with a helmet line at ฿0 (a free helmet) is an ordinary late charge of ฿300. **One line changed to ฿0 is an ordinary price change** while the total stays above 0: bike ฿300 → ฿0 with the helmet's ฿20 kept is a late charge of ฿20, no waiver, no reason beyond the price change's own;
    - **`store_charges()` refuses a `difference` that nets a rental's late charges to ฿0 without `waived: true` and a reason** (`waive_reason_needed`, nothing written), **but only when the waiver is what the ฿0 means**: it sums, under the order's row it already holds, the rental's live `late_return` charge and the live `difference` charges beside it, plus the new one, and asks for the waiver keys only when that total is 0 with money on the late charge, **the return is late by SQL's own test** (its recorded time after the booked end plus the order's grace) **and the call sends neither `no_late_charge` nor `free_booking`**. In every other case the keys are refused (`invalid_charge`). So Edit return time's ordinary corrections need no waiver: a paid ฿300 late charge, the return corrected from Wed 13:00 to Wed 09:50 (not late any more), sends a −฿300 difference that is accepted as it is; so is a −฿300 difference sent with `no_late_charge` (late, but inside a day already paid) and one sent with H's `free_booking`;
    - **a carried price change just under 100% never rounds a late amount to ฿0** (corrected in CR2): `priceChangeOff()`'s "never a free period" rule (Mark, 4 Dec 2026), which `store_charges()` checks, always leaves at least one minor unit. 99% off a ฿20 helmet hour is ฿0.20, and even 99.99% off ฿20 is ฿0.01, not ฿0. So such a late charge has a total above 0 and is an ordinary late charge: not H's flag (which needs exactly 100%), not a waiver and not `no_late_charge`. CR2's test: 99.99% of ฿20 carried as 1,999 off 2,000 is accepted, and 2,000 off is refused;
    - `return_rental()` and `edit_return_time()` accept a waiver from `staff_may(…, 'waive_late_charge')` **or** `staff_may(…, 'change_price')`, never from the server.

    "A changed amount must be above ฿0" is dropped, and no refusal of a 100% change is added: a 100% change reaches the database as a waiver (or, carried from a free booking, as decision H's flag).
- **As built in CR3b (issue 151, migration `20261215000100`, 7 Dec 2026): "a price change on an existing late charge" is `platform.change_late_charge()`**, at the same return time, sharing `edit_return_time()`'s core (`platform_private.edit_return()`), not `replace_charges()`. It needs the change-price permission (a waiver: the waive or the change-price permission), not the edit-return-time one. **The most that can be typed is what the late time comes to with the booking's own discount, ignoring any earlier staff change to that late charge** (Mark, 7 Dec 2026): ฿300 cut to ฿150 can go back to ฿300, and a waived one can be set to ฿200; Edit return time has the same ceiling, and with nothing typed still carries the earlier change. A waiver with money on the late charge whose late charges already net to ฿0 (N5) is recorded on a `difference` of total 0 with `waived`, `reason` and `waiver_of`; a difference whose lines all lack a period is not beside the late charge (N4).
- **SQL's "late"** stays "the recorded time is after the booked end plus the order's grace": it decides whether a charge, a waiver or `no_late_charge` is required, and the overdue state. The money is the app's figure, as today.

### 7.5 Moto Mangos (D6)

- **Quotes.** 3M's `search_offers` and `get_quote` return pricing inputs and the server runs `quote()` (3M plan §4.1, decided: "There is no second pricer and no SQL copy"). Those inputs gain the shop's charge rules, so search, the listing page, checkout and the renter's booking show the same days and price as the shop's desk. The marketplace's `perDay` (total ÷ days) uses the charged days. This is a 3M stage 3 task, recorded in the 3M plan by a pointer (§9).
- **Booking.** `create_booking` sits on `create_order`, so the trigger fixes the rules on the Moto Mangos order too; the fee is worked out from the same `quote()` (3M plan §3.3).
- **Late charge: no fee.** Already the 3M plan's rule: "Extension, addition, swap, late return, a price change at the counter: Unchanged; new charges carry no fee" (3M plan §3.6 table) and `store_charges()` refuses a fee line on a later charge (3M stage 4a). Nothing new to build.
- **Renter date change** (3M §4.8) prices with the order's rules.

## 8. Data, migration, RLS

**One migration**, `<timestamp>_platform_charge_rules.sql`, written once so it loads on both Supabase and Neon (neon-move-plan §8a item 11, option a: no `auth.` object, `app_uid()`/`app_role()` only):

1. `pricing_settings.day_counting`, `pricing_settings.late_hourly` with checks; `tenants.late_return_grace_minutes` default 0 and every row set to 0 (§3.1); `tenants.no_show_wait_minutes` (`integer not null default 60`, 0 to 1,440), also taken by `save_order_settings()`.
2. `orders.charge_rules jsonb`, backfilled with the default rules, then `not null` and a check on its shape (`version` 1, the three keys, their types and ranges).
3. The `before insert` trigger on `orders` that fills it, and a `before update` trigger that refuses any change to it (`charge_rules_fixed`); both `platform_private` trigger functions, `revoke all … from public, anon`.
4. `platform_private.charged_days()`.
5. Re-created behind the MD5 guard: `save_order_settings()` (three keys: day counting, hourly late, the no-show wait), `store_charges()` (the rules check, §7.3; **a `late_return` charge whose total is 0 only as a waiver, judged on the charge's total, never on single lines**, and a `difference` that nets a rental's late charges to 0 only with `waived: true` and a reason, `waive_reason_needed`, asked for only when the return is late by SQL's test and the call sends neither `no_late_charge` nor `free_booking`, and refused in every other case, §7.4), `edit_charges()` (calls `charged_days()`), `return_rental()` and `edit_return_time()` (the grace from the order; a waiver from the waive or the change-price permission; `no_late_charge` with `free_booking: true` accepted only when the rental's vehicle line carries a 100% price change in force, with no permission needed, decision H; `set_price_change_rules()` before storing the late charge, as `extend_rental()` does), `cancel_order()` (the no-show wait; latest body in `20261202000100`), `rentals_past_end()` (the order's grace; latest body in `20261206000100`), `today_board()` (each return item's order grace), `order_view()` (the rules and `no_show_wait_minutes`). No lock, lock order, lock timeout or grant changes: each change is a read of a column of a row the function already reads, or a call `extend_rental()` already makes in the same place. The charge-writers and lock-takers lists are unchanged.
6. **App code that ships with the migration in CR2**, because it reads what the migration changes: the order page's no-show time from `order_view()`'s `no_show_wait_minutes`; the board's grace per item from `today_board()`; the grace fallbacks of 60 in `order-settings.ts` (line 55) and `order-data.ts` (line 193) changed to 0.

**RLS.** No new table, so no new policy and no new grant; `default-grants.test.ts` is unaffected. The new columns follow their tables' policies: `pricing_settings` is hidden from mechanics and drivers as today; `orders.charge_rules` is readable wherever the order is, and holds nothing sensitive. The trigger runs as the inserting function's definer.

**Neon.** The migration is ordinary SQL with no Supabase feature. Landing it before the Neon baseline is made (move stage 2) keeps it out of the two-histories window entirely (§9).

## 9. Build stages

| Stage | What | Migration | Model | Tests |
| --- | --- | --- | --- | --- |
| CR0 | This plan; Mark's answers to §12; Fable design review and re-check | None | Opus (plan), **Fable review** | None (docs) |
| CR1 | **Core maths** in `@mango/core`: the `ChargeRules` type and `DEFAULT_RULES`; calendar widening in `span()`, `rentalDays()`, `isUnderOneDay()`, `rentalMonths()`; `lateReturnPrice()` (grace, counting, hourly with the cap); seasons' period starts; `extensionPeriods()` and the booking rules' minimum days take the rules; snapshot version 3 with the upgrade step (rules once per charge, a quote with mixed rules refused); **the `lateReturn` line flag in `quote.ts`** so `lateReturnPrice()` and its pieces reach `quote()`; `isUnderOneDay()` on the unwidened span | None | **Opus build + independent Fable review before merge** (money; Mark's 30 Nov rule) | Every row of §4.2, §4.3, §4.5, §5.3 and §5.4 as a unit test (the discount carried through `lateReturn` lines with a given last period; ฿83.33 on the month); **decision I's rows: the helmet added Tue 15:00 snapped with its bike at Thu 10:00 (and not snapped at its own Thu 15:00), the hourly helmet on calendar days (+฿0 with the grace when the bike has no hourly price), a fixed-price vehicle with a per-day extra**; the latest boundary winning at a grace of 1,440; the flat ฿80-per-hour fee past 24 hours (× 24 with the grace, × 25 without); the pinned fixtures unchanged with `DEFAULT_RULES`; properties: more time never costs less, the hourly part-day never above the day, calendar ≥ 24-hour periods for the same span, a late charge never negative; DST spring-forward and fall-back days in `Europe/London` and `America/New_York`, and **`America/Santiago`, where the clocks skip midnight** (the day starts at 01:00), for calendar days, month anchors and the grace; a return exactly at a day's end is a full day with hourly late on; under 24 hours with an hourly price on calendar days, capped at 1 or 2 calendar days (Q6); version 1 and 2 snapshots read as default rules; a version 3 round trip |
| CR2 | **The migration** (§8) | **One** | **Opus build + independent Fable review before merge** (migration, RLS, money; Mark's 30 Nov rule) | Settings saved, audited, refused outside their ranges and for staff, mechanics and drivers; default 0 on a new shop; the trigger fills an order's rules from the shop's and a caller can't set them; backfill; `store_charges()` refuses `charge_rules_changed`; `charged_days()` parity with `rentalDays()` over generated spans in three zones; `return_rental()` and `edit_return_time()` judge late by the order's grace after the shop's has changed, accept a waiver from the change-price permission and from the waive permission and refuse it from neither, and accept a carried staff price change on late lines; `store_charges()` refuses a `late_return` charge with a **total** of 0 that isn't the waiver shape with a reason, **accepts a late charge with a free line (bike +฿300, helmet ฿0) and one with a line changed to ฿0 and the total above 0 (bike ฿300 → ฿0, helmet ฿20: ฿20) as ordinary charges**, refuses a `difference` that nets a rental's late charges to ฿0 without `waived: true` and a reason (`waive_reason_needed`) when the return is late and neither flag is sent, and one that carries them at any other total or beside either flag; **accepts without a waiver, each against a late charge holding money (฿300 paid), the not-late correction (Edit return time from Wed 13:00 to Wed 09:50, a −฿300 difference) and the `no_late_charge` correction (a time inside a day already paid, a −฿300 difference), and refuses both if they carry the waiver keys**; and refuses a priced charge with no rules on an order with non-default rules; `free_booking` accepted with a 100% change in force and refused (`invalid_request`) without one; `orders.charge_rules` can't be updated (also as the service role); the no-show wait one minute either side of pickup + 60 on a Moto Mangos order (unchanged at 0 grace); every shop's grace 0 after the migration and the no-show wait 60; `rentals_past_end()` overdue at the booked end with grace 0 and at the order's grace, not the shop's, after a settings change; "1 day overdue" for a rental due Mon 23:30 reached at Tue 23:30; the board's "within the grace" by each order's grace; the order page's no-show time from `no_show_wait_minutes`; the fallbacks at 0; MD5 guards; default-grants unchanged |
| CR3 | **Callers**: shop rules for quotes and new bookings (`bookOnline()`, `bookAsStaff()`, New order, Check a price, booking page); the order's rules for draft re-price, extend, swap, change dates, add to order, early return, return and Edit return time; the hourly late line on the order page; the override as a price change; **late charges carrying the booking's discount** (decision B: `lateChargeFor()` sharing `extensionFor()`'s carry, the price change in force in place of the ratio, the ratio on the vehicle line only; `lastPeriodOf()` skipping late charges); **decision H's free-booking flag**; **decision I's boundaries per rental from the vehicle's line**; **every path to ฿0 as a waiver with a reason** (decision E); the app's own day counts (`order-changes.ts` lines 772, 1741, 1748; `order-view-read.ts` line 238), the long check and `extensionPeriods()` on `rentalDays()` with the order's rules | None | **Opus build + Fable review** (money) | End to end on the local stack: §4.3's and §4.5's rows through Return and through Edit return time (a late charge with money gets a `difference`); **decision B: ฿2,500 charged against ฿3,000 gives a ฿250 late day and a ฿125 part-day, ฿83.33 on the month; a staff price change in force carried onto the late lines; a booking with no discount unchanged**; override by an owner and by staff with and without `staff_can_change_price`; **decision E: ฿0 from the Return dialog, from Edit return time and from a price change on an existing late charge each stored as a waiver with its reason and shown in History, by staff with only the change-price permission and with only the waive permission, refused with neither and refused without a reason; a ฿0 price change on a late charge with money leaves a `difference` that carries `waived: true` and the reason, and the same `difference` sent without a reason is refused `waive_reason_needed`**; **decision H: a booking comped by a 100% staff price change, returned late (Return and Edit return time), recorded with no late charge and the free-booking note by staff who have neither the waive nor the change-price permission**; **the carry as `extensionFor()` (fix 3): a staff price change in force replaces the ratio (฿250, not ฿208.33), the ratio on the vehicle line only (helmet ฿20 stays ฿20), Edit return time's ratio from the last booked period and never from the earlier late charge, a ฿0 last period carrying nothing (full price)**; **decision I through Return: the later-added helmet snapped with its bike at Thu 10:00, the hourly helmet on calendar days at +฿0, a fixed-price vehicle with a per-day extra**; the change-dates dialog's "fewer days" equal to `edit_charges()`'s on calendar days; a settings change between quote and save answers `charge_rules_changed` and re-prices; an order made before a settings change keeps its rules for an extension and a late return; a long rental's later months priced with the order's rules |
| CR4 | **Screens**: the Charge rules card on Settings › Pricing and tax (grace moved from Settings › Orders), the products-without-hourly warning, the example line, History, the order page's rule line and late-hours wording; the no-show wait in Settings › Orders; English and Thai | None | **Opus** (UI) | Playwright at 375 and 1280 px, English and Thai; the warning count right on the seed; the example line equals `lateReturnPrice()` |
| CR5 | **Docs**: SPEC (Pricing rules in force, Still to come, decision 26's line), products-redesign §9.17 marked replaced, INTEGRATION §4.1 ("a rental day"), a help article, PROGRESS | None | **Sonnet** | None (docs) |

**Order and slot.** CR1 → CR2 → CR3 → CR4, CR5 beside CR4. After Phase 3 stage 12 part B, **before Neon move stage 2** (the baseline), so the baseline includes the migration; if the move starts first, the migration follows the move plan's option (a). Staging gets the migration on Mark's word, as every Phase 3 migration. 3M then picks the rules up in its stage 3 (`marketplace_api` pricing inputs) and stage 6b (renter date changes) with no further migration. Each of CR1 (money maths), CR2 (migration and money paths) and CR3 (late charge, override, snapshot check) is built on Opus and gets an independent Fable review before merge (Mark, 5 Dec 2026, under his 30 Nov rule for money and migration stages).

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
| 5 | **Grace 60 → 0** would have made the Moto Mangos no-show markable at pickup time, and makes BSR's overdue alert come at the booked end | Separate no-show wait at 60 (Q3); the alert timing is BSR's rule (§3.1) |
| 6 | Before 3M, the legacy marketplace (`public.rental_days()`, 24-hour) quotes a BSR listing differently from the platform if BSR switches to calendar days | The legacy marketplace already reads its own prices; 3M replaces it. The card could warn while a shop has a legacy listing *(only if Mark wants it)* |
| 7 | Availability changed by a charge rule | Never: blocks use real times and buffers; no rule touches `reservations` or `unit_blocks`. CR3 test: the block is identical with and without each rule |
| 8 | An hourly price added for late charges cheapens short bookings | The card's warning (accepted, Q4) |
| 9 | Old snapshots misread | The version 3 upgrade step reads 1 and 2 as default rules; tested |
| 10 | **`no_late_charge` stays app-trusted and becomes more common.** The database takes the app's word that a late return prices at ฿0 (as since migration 11); with the grace, days already paid, hourly bookings and the discount, more late returns end that way | Unchanged trust model: staff already set prices. The flag is audited on the return's event (`with_money: false`); CR3 tests that the app sends it only when `lateReturnPrice()` gives ฿0; a later check could compare it with a count of late days in SQL if Fable or Mark wants one |
| 11 | A ฿0 late charge with no reason on record | Every path sends a waiver with a reason; `store_charges()` takes a late charge with a total of 0 only in the waiver shape, and a `difference` netting a late charge to 0 only with the waiver keys (§7.4). The one exception is decision H's free booking, which the database checks against the 100% change in force |

## 12. Questions for Mark: all answered (5 Dec 2026)

Draft 1's eight questions, each with its example and Mark's answer. None is left open.

**Q1. Does the grace apply to booked times too?** 1-hour grace, a booking Mon 10:00 → Wed 10:45: return only gives a ฿900 quote; booked times too would give ฿600. **Mark: the actual return only.**

**Q2. Past the grace, are late hours counted from the due time or from the grace's end?** Due Wed 10:00, 1-hour grace, ฿50/hour, returned 13:00: ฿150 or ฿100. **Mark: from the due time (฿150).**

**Q3. Should the no-show wait and the overdue alert stay tied to the grace?** At grace 0, a Moto Mangos renter due 10:00 could be marked a no-show at 10:00 and lose a ฿90 fee on a ฿900 booking. **Mark: a separate "Wait before a no-show" setting, default 60 minutes; the overdue alert keeps following the grace.** The migration also sets every shop's grace to 0 (§3.1).

**Q4. A product with no hourly price when hourly late charging is on?** 3 hours late at ฿300/day: the full day ฿300, or ฿37.50 at the day ÷ 24. Adding ฿50/hour also makes a 3-hour booking ฿150. **Mark: the full day; accept the side effect, with the settings-card warning.**

**Q5. On calendar days the grace only helps returns just after midnight.** Due Wed: Thu 00:40 is ฿900, Thu 09:00 is ฿1,200. **Mark: leave it as is.** *(Draft 3 narrowed this by measuring the grace only from the booked end. Decision F (6 Dec 2026) restores it for day bookings: the grace applies at every midnight after the booked end, so Thu 00:40 is ฿900 again and Thu 09:00 ฿1,200, §4.3.)*

**Q6. The hourly price on calendar days.** Mon 22:00 → Tue 01:00 at ฿50/hour. **Mark: rentals under 24 hours keep using the hourly price in both counting modes, capped at what the calendar-day count would cost: ฿150 (cap ฿600). With no hourly price, calendar days apply: 2 days, ฿600.** (Draft 1 had recommended calendar days, ฿600, even with an hourly price.)

**Q7. Can a price change take a late charge to ฿0?** Mark first answered no (5 Dec). **Replaced by decision E (6 Dec 2026): yes, staff with the change-price permission may take a late charge to ฿0, and the app always records a ฿0 late charge as a waiver with a reason, so the order history shows why** (§7.4).

**Draft 4's two readings (asked 6 Dec 2026, answered the same day as decision G).** (1) A booking ending mid-day on 24-hour periods: picked up Mon 10:00, due Tue 16:00, 1-hour grace, back Wed 10:30. **Mark: as written: the boundaries are the booked end, then the charged-day boundaries (Tue 16:00, Wed 10:00, Thu 10:00, …), so +฿0.** (2) An hourly booking that runs past a day: booked Mon 10:00–13:00 (฿150), 1-hour grace, back Tue 10:30. **Mark: the other reading: past 24 hours from pickup it is charged in days, and the grace applies at each charged-day boundary after that, so +฿150 (1 day, ฿300).** On calendar days the same return is +฿450 (Mon and Tue, no boundary near Tue 10:30); back Wed 00:30 it is +฿450 with the grace and +฿750 (+฿500 with hourly late on) without (§4.3).

**Fable's re-check of draft 5 (6 Dec 2026), answered by Mark the same day as decisions H and I.** (H) A booking comped at ฿0 by a 100% staff price change and returned late: **Mark: an automatic "no late charge", noted as carried from the free booking, needing no reason and no permission.** (I) Extras on a rental: their own boundaries, or the vehicle's? **Mark: the vehicle's: the class and the boundaries come from the vehicle's line, every extra snaps with it, fixed and free lines are ignored, and an hourly extra never makes the rental hourly** (bike from Mon 10:00, helmet added Tue 15:00, both due Wed 10:00, 1-hour grace, back Thu 10:30: both snap to Thu 10:00). **Fable's re-check of draft 6 (6 Dec 2026)** settled draft 6's two proposals: (1) a fixed-price or free vehicle still gives the boundaries from its own pickup and booked end, and the class is always day (Fable's ruling, replacing the plan's "first time-priced extra"); (2) a free bike under H with an extra that still costs something sends an ordinary late charge, not the flag (confirmed).

**Q8. A draft made before a settings change.** A draft made Thursday for Mon 18:00 → Tue 09:00 (฿300), calendar days switched on Friday (฿600), reserved Saturday. **Mark: fixed when the order is created, drafts included (฿300), stated as a deliberate difference from the discount rule (§7.1).**

## 13. Doc edits this plan needs (owner keeps the spec)

- SPEC: Pricing rules in force gains the three settings; Still to come loses "Charge rules (pickup-day and return-day)"; "A rental day is every started 24 hours from pickup time" gains "unless the shop counts calendar days".
- products-redesign §9.17: marked replaced by this plan for now (D7).
- phase-3-plan §6.3 "Late return": the grace's default 0 and its new meaning; the hourly late charge.
- 3m-open-points point 3 and the 3M plan: the no-show wait is its own setting, default 60 (Q3); stage 3's pricing inputs carry the rules.
- INTEGRATION §4.1 at 3M.
- PROGRESS: the gate "charge rules (no plan yet)" points here.
- phase-3-plan §6.3 "Late return": late charges carry the booking's discount as Extend does (decision B); a ฿0 late charge is a waiver from the waive or the change-price permission (decision E).

## 14. Changes since draft 2

**Draft 3 (Fable's design review, FIX, and Mark's decisions A to E, 6 Dec 2026)**

| Finding or decision | Change | Where |
| --- | --- | --- |
| Fable 1: §4.1 step 2's definition | Late charge = `priceLate(P → R) − price(P → B)`, after the grace (step 1) and the hourly part-day (step 3); covers hourly bookings and flat per-hour fees. The grace is anchored on the booked end (decision A) | §4.1, §4.3 |
| Fable 2: which charges carry the rules | Rules stored once per charge (snapshot top level); a quote with mixed rules refused; a table of kinds; "absent" read as `DEFAULT_RULES` and compared, so omission can't pass on a non-default order; a waiver exempt by shape only | §7.2, §7.3 |
| Fable 3: seasons on capped amounts and part-days; D3's claim | A capped amount's periods are its calendar days; the part-day is its own piece; D3's ฿600 holds with no hourly price, else the smaller of hours and the 2-day price; late season example with each side at its own rate | §4.2, §5.4, §6.3 |
| Fable 4: the app's own day counts | `order-changes.ts` 772, 1741, 1748 and `order-view-read.ts` 238 move to `rentalDays()` with the order's rules in CR3 | §2.2, §7.3, §9 |
| Fable 5: the no-show reader | `order_view()` returns `no_show_wait_minutes`; the order page's reader ships in CR2; fallbacks of 60 → 0 in `order-settings.ts` and `order-data.ts` | §2.2, §2.3, §8, §9 |
| Fable 6: overdue days | 24-hour steps from `overdue_at`: due Mon 23:30 with grace 0 reaches "1 day overdue" at Tue 23:30 (was Wed 00:30); `rentals_past_end()` and the board read the order's grace | §2.3, §3.1, §8, §9 |
| Fable 7: a return exactly at a day's end | A full day, not hours | §4.1, §4.3, §6.4 |
| Fable 8: `isUnderOneDay()` | On the unwidened span | §2.1, §6.3, §9 |
| Fable 9: minor notes | `extensionPeriods()` moved to its real file (`apps/platform/lib/order-change-rules.ts`); `cancel_order()`'s latest body is in `20261202000100`; the 3M plan's pointer updated; the `lateReturn` line flag and the `quote.ts` change named; `orders.charge_rules` can't be updated; an `America/Santiago` test; risk 10 on `no_late_charge` | §2, §7.1, §8, §9, §11 |
| Decision A | The grace from the booked end for every booking; hourly-booking examples; Q5's effect narrowed (draft 3; for day bookings replaced by F in draft 4) | §1.2, §4.1, §4.3, §12 |
| Decision B | Late charges carry the booking's discount as Extend does; CR3 change with tests | §1.2, §4.1, §4.5, §7.4, §9 |
| Decision C | A late day past month one is the long-stay rate (฿100; ฿83.33 with the discount); confirmed from the code; the cap too | §1.2, §4.5, §6.4 |
| Decision D | Months in both counting modes, with examples | §1.2, §5.3 |
| Decision E | ฿0 by the change-price permission, always a waiver with a reason, on every path; database guard; CR3 tests | §1.2, §7.4, §9, §11, §12 |

**Draft 4 (Mark's decision F, 6 Dec 2026)**

| Decision | Change | Where |
| --- | --- | --- |
| F: the grace at every day boundary, for day bookings | §4.1 step 1 defines the grace boundaries: for a day booking the booked end, then every charged-day boundary after it (24-hour periods: the booked time each day; calendar days: each midnight); for an hourly booking the booked end only (A kept). The latest boundary at or before the return snaps it when within the grace; past the grace, late hours count from that boundary. Step 3 runs from that boundary and never applies to a snapped return | §1.2, §4.1 |
| F: the tables | 24-hour and calendar-day tables rebuilt for both graces with hourly late off and on: returns exactly on a boundary, just inside and just past each grace, Mark's four examples (Wed 10:00 ฿600, Wed 10:30 ฿600, Thu 10:30 ฿900, Thu 12:00 ฿1,200; ฿1,000 with hourly late on); the mid-period booking; the hourly-booking table with the grace's edges and a return past a day boundary (no second grace) | §4.3 |
| F: Q5 | Restored to draft 2's behaviour: on calendar days a return before 00:00 + the grace doesn't count the new day | §1.1, §12 |
| F: wording | `graceHelp` (English and Thai) says the grace applies each time a new day would start on a booking by the day | §3.3, Thai file |

**Draft 5 (Mark's decision G, 6 Dec 2026)**

| Decision | Change | Where |
| --- | --- | --- |
| G (1): a booking ending mid-day on 24-hour periods | Accepted as draft 4 wrote it: the booked end, then the charged-day boundaries | §1.2, §12 (no table change) |
| G (2): an hourly booking past 24 hours | §4.1 step 1: an hourly booking's grace boundaries are B, then the charged-day boundaries after P + 24 h (every 24 hours from pickup; each midnight after P + 24 h on calendar days); under 24 hours only B's grace, also on calendar days. Replaces draft 4's "B only" | §1.2, §4.1 |
| G (2): the tables | The hourly-booking table gains Mark's case (back Tue 10:30: +฿150 with the grace, +฿450 or +฿200 without) on 24-hour periods with hourly late off and on, exactly on Tuesday's boundary, at and just past its grace, and on calendar days (Tue 00:30 still priced by the hour; Tue 10:30 +฿450; Wed 00:30 +฿450 with the grace, +฿750 or +฿500 without) | §4.3 |

**Draft 6 (Fable's re-check of draft 5, FIX, and Mark's decisions H and I, 6 Dec 2026)**

| Finding or decision | Change | Where |
| --- | --- | --- |
| H: a free booking returned late | An automatic "no late charge" (`no_late_charge` with `free_booking: true`), checked by the database against a 100% staff price change in force on the vehicle line, noted in History, no reason, no permission; not a waiver. CR2 and CR3 tests, one with staff who have neither permission | §1.2, §3.3, §4.1, §4.5, §7.4, §8, §9, §11, §12 |
| I: extras follow their vehicle | §4.1 step 1 works out the class and the boundaries per rental from the vehicle's line; every extra snaps with it and is priced on its own span; fixed and free lines ignored; an hourly extra never makes the rental hourly; a fixed-price vehicle's rental takes its boundaries from the first time-priced extra (a proposal, replaced in draft 7 by Fable's ruling). A table: the helmet added Tue 15:00 (+฿320 with the grace, both snapped at Thu 10:00), the hourly helmet on calendar days (+฿0), a fixed-price vehicle with a per-day extra | §1.2, §2.2, §4.1, §4.3, §6.4, §9, §12 |
| Fable 1: ฿0 is about the total | The waiver rule applies to a charge's total, never to single lines: a free helmet line on a ฿300 late charge is ordinary; bike ฿300 → ฿0 with the helmet's ฿20 kept is an ordinary price change (฿20). CR2 test | §7.4, §8, §9 |
| Fable 2: a difference that nets to ฿0 | A price change taking a late charge that holds money to ฿0 is a waiver stored on the `difference` charge (`waived: true` and `reason` in its snapshot); `store_charges()` refuses such a difference without them (`waive_reason_needed`). CR2 and CR3 tests | §7.4, §8, §9, §11 |
| Fable 3: the carry exactly as `extensionFor()` | A price change in force replaces the last period's ratio (฿250, not ฿208.33); the ratio applies to the vehicle line only (helmet ฿20 stays ฿20); "last" is the last booked period, never a late charge, so `lastPeriodOf()` skips late charges' `period` lines (Edit return time); a ฿0 last period carries nothing. Rows in §4.5; CR3 tests | §2.2, §4.1, §4.5, §9 |
| Fable 4: per line or per rental | Per rental, from the vehicle's line (decision I) | §4.1 |
| Minor: where the part-day runs from | Step 3's L (the start of the charged day) governs, also when step 1's boundary is earlier (the hourly booking on calendar days, Tue 10:30, from Tue 00:00); step 1 only snaps. Step 3 needs P → R of 24 hours or more | §4.1 |
| Minor: the latest boundary wins | At a grace of 1,440 on 24-hour periods, a return exactly on the next boundary counts as at it (+฿300) | §4.1, §4.3 |
| Minor: a flat fee per hour past 24 hours | ฿80 × 24 = ฿1,920 with the grace (+฿1,680), × 25 without (+฿1,760) | §4.3 |
| Minor: "counts more days" | `rentalDays()` of P → R and P → B with the order's rules | §4.1 |

**Draft 7 (Fable's re-check of draft 6, FIX, 6 Dec 2026)**

| Finding | Change | Where |
| --- | --- | --- |
| 1: the difference guard too wide | `store_charges()` asks for `waived: true` and a reason on a difference netting the late charges to ฿0 only when the return is late by SQL's own test and the call sends neither `no_late_charge` nor `free_booking`; otherwise the keys are refused. Edit return time's corrections (a paid ฿300 late charge, the return moved from Wed 13:00 to Wed 09:50: a −฿300 difference) need no waiver. CR2 tests for the not-late and the `no_late_charge` corrections against a late charge holding money | §7.4, §8, §9 |
| 2: proposal 1, a fixed-price vehicle (Fable's ruling) | The boundaries come from the vehicle's own pickup and booked end, and the class is always day; "the first time-priced extra" removed. The fixed-price rows reworded (figures unchanged) and a row added: a helmet added Tue 10:30 to the fixed-price bike, back Thu 10:45, snaps at the bike's Thu 10:00 (+฿20; +฿40 without the grace) | §4.1, §4.3, §12 |
| Proposal 2 (confirmed) | A free bike under H with an extra that still costs something sends an ordinary late charge, not the flag: unchanged | §7.4, §12 |
| Minor: a change just under 100% | A carried change that rounds a small late amount to ฿0 is `no_late_charge`, not H's flag or a waiver. **Corrected in CR2:** such a change never rounds to ฿0 ("never a free period"; 99.99% off ฿20 leaves ฿0.01), so the late charge stays above 0 and is ordinary | §7.4 |
