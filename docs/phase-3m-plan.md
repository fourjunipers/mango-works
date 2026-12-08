# Phase 3M plan: Moto Mangos on the platform's orders

**Draft 4, 5 Dec 2026.** Draft 1 (`77bd0ee`, PR 115) was critiqued by Fable; draft 2 (`b4341fb`, `d6f4020`) applied every finding. **Draft 4 applies Fable's re-check of draft 3 (`c1dc028`)** and Mark's decisions on it (5 Dec 2026), listed in §14.2. Draft 3 (`c1dc028`, `1e204f5`) recorded Mark's answers to draft 2's §12 (5 Dec 2026)**: each answered question has moved into §1.3, the sections it touches are rewritten, and Mark's answers to the questions those answers raised (Q24, Q25 and decision 23's wording, also 5 Dec 2026) are in §1.3 too, Mark's answers to the three questions draft 4 raised (Q26 to Q28, 5 Dec 2026) are in §1.3 too, so §12 has no question left for Mark. §14 lists each change. This is a plan only: no code, no migration, nothing applied anywhere, and no local stack started. Written from `main` at `5d5babf`: 81 migrations, all 81 on staging and none of Phase 3's on live. PR 113 (stage 11, the Gantt) was still open, and stage 12 (customer coupons and wrap-up) had not been opened yet. **Nothing in it is decided** except what it quotes as decided, with who decided and when (§1.3 holds the decisions). Every other choice is a proposal for Mark.

**Read for this:** `docs/phase-3-plan.md`, with §7 as the base and §1.2, §2.3, §3.2, §3.3, §3.9, §4, §6.4 and §11; `docs/platform/SPEC.md` (Review decisions › 3M, the 3M pricing line, change request 54, build order); `docs/marketplace/SPEC.md`; `docs/marketplace/BUILD_PLAN.md` (Phases 4, 5 and 5b); `docs/INTEGRATION.md`; `docs/platform/3m-open-points.md` (all 21 points, with Mark's decisions on 3, 5, 10 and 11); `docs/platform/neon-move-plan.md` (decisions, §7.5, §8, §8a); `docs/platform/payments-design.md` §4 and §9; `docs/PROGRESS.md` (every stage entry of Phase 3 and every "3M" note in it). Also read, as built:
- `20261125000100_platform_order_core.sql`: `create_order`, `order_caller`, the cap under the listing row, the archived-customer refusal;
- `20261201000100_platform_order_status.sql`: `cancel_order`, the no-show rule by channel, `status_caller`;
- `20261202000100_platform_order_edits.sql`: who may call each edit, and `order_charges_guard`;
- `20261203000100_platform_rental_changes.sql`;
- `20261208000100_platform_order_follow_ups.sql`: `store_charges`'s total and rate-group checks, `order_lines_price_change_check`;
- the platform app's database client imports;
- `packages/booking/src/book-online.test.ts`: the static test of the booking entry point.

**Facts and inferences.** A statement with a file or section reference is documented fact. Anything marked *(inference)* is my own reading and has not been checked.

## Summary

1. **3M makes every Moto Mangos booking a platform order** (`channel = marketplace`) and moves the marketplace's reads onto the platform. It covers search, listings, availability and quotes through `marketplace_api`, request-to-book, the fee record, channel pricing, markets, minor units, the "ride today" ready count and the retirement of the old shop tables.
2. **3M comes after the Neon move, which is not built yet** (neon-move-plan decision 1). Phase 3's last two stages, the charge rules and the Neon cutover come first (§0).
3. **The fee follows Mark's rules** (decisions 23, 26 and 32, restated by Mark for this plan). It is 10% of everything booked through Moto Mangos, taken at booking. Extras and delivery count; the deposit never does. Extensions and later changes arranged with the shop carry no fee. The fee is rounded half up to a whole unit of the currency, and a standard receipt is issued for it (§3).
4. **The server works out the fee from one quote with the shared package** (Mark, 26 Nov 2026, point 5). **The database checks it against the rule it reads itself from the location's `markets` row**, not against a rule the caller sends (§3.3).
5. **The negative fee line does not fit `store_charges()`'s checks as built** (F17). How the charge's totals, rate groups and payment VAT hold with it depends on Korn's K2, so **K2 is a gate for stage 4a**. Way A is decided unless Korn sees a tax reason against it (Mark, 5 Dec 2026; §3.4).
6. **A charge holding a fee line can be voided only by a whole-order void, by a renter's date change, or replaced by a charge onto which the database itself copies the same fee lines (no caller ever sends a fee amount on a replacement), which a deferred check proves at commit** (`order_charges_guard`, §3.4). Edits that would re-price such a charge are refused on Moto Mangos orders for everyone, the server included. `restore_order` is refused on Moto Mangos orders (§5).
7. **`accept_request` and `decline_request` live in `platform`**, checked through `order_caller()`. **`marketplace_api` is the server's only**, with one grant test over the whole schema and a Data API test (§4.1, §5.1).
8. **Phase 3's as-built changes have made parts of phase-3-plan §7 out of date** (§2, F1 to F18).
9. **Fifteen stages (0 to 12, with 4a, 4b and 6b) and ten migrations** (§8).
10. **Taking the fee's money is not in 3M.** The fee rails are payments-design §9 stage 10, after 3M. Bookings stay off in production until those rails and Phase 8's checkout exist (Mark, 5 Dec 2026).
11. **The renter may change dates from their Moto Mangos account** (Mark, 5 Dec 2026). The change is made at once when the same product is free for the new dates; otherwise it becomes a date-change request that the shop accepts or declines. Until the fee is charged it is worked out on the booking as it then stands. A change is refused once the fee is charged, once the cancel cut-off has passed, or while any booked charge holds money. A pending change writes no reservation. Shop members still cannot change a Moto Mangos order's dates (§4.8).
12. **An early return never changes or refunds the fee.** Any refund for unridden days is between the renter and the shop, through the shop's own Return early (Mark, 5 Dec 2026; §3.6).
13. **The shop sees a renter's phone and email only once the fee is paid and the cancel cut-off has passed**; before that, name and nationality only. Built in 3M (§4.4).

## 0. Starting point and dependencies

| What | State on `main` at `5d5babf` | 3M |
| --- | --- | --- |
| Orders, rentals, charges, lines, ledger, status machine, edits, rental changes, reads, jobs (Phase 3 stages 1 to 10 and follow-ups) | Built; migrations 1 to 12 on staging, 81/81; none on live | Used as they are; re-created only where §2 says |
| Phase 3 stage 11 (Gantt) and stage 12 (customer coupons, wrap-up) | PR 113 open; stage 12 not opened | Needed first: stage 12 brings the demo seed in every status and the coupon form |
| Charge rules (pickup-day and return-day) | **Built** (CR1 to CR4; docs in CR5). Planned in [`docs/platform/charge-rules-plan.md`](platform/charge-rules-plan.md) (Mark's decisions A to I): day counting, grace on return at the booked end and each later day boundary, hourly late charge, late charges carrying the booking's discount; fixed on each order | **Needed first** (Mark, 5 Dec 2026), now done. 3M stage 3's pricing inputs carry the shop's rules and stage 6b prices with the order's (charge-rules plan §7.5) |
| Neon move | Spike done, Go (23 Nov 2026); stage 4a (`exactlyOne()`/`atMostOne()`) done; stages 2 to 9 not started | **Cutover done first** (decision 1). 3M is written for Neon (§6) |
| `create_order` for `channel = marketplace` | Service role only; modes `instant` and `now`; listing rows `for no key update` after the product rows, with the cap counted by `marketplace_peaks()`; `request` refused as `invalid_request` ("3M"); an archived customer raises `customer_not_found` | `create_booking` sits on it (§4.3) |
| `bookOnline()` in `@mango/booking` (decision 15) | Built (stage 2b). Its static test covers both apps and refuses a marketplace file that calls `create_order()` directly | The marketplace books only through it; the test is extended to `create_booking` (stage 4b) |
| `store_charges()` | Booking and period lines 0 or above; the rate groups' gross plus the snapshot's `non_taxable` must equal the total; `non_taxable` never below 0 (for a booking charge); line kinds `period`, `extra`, `sale_item`, `fee`, `manual`, `credit` | Re-created for the fee line (§3.4, stage 4a) |
| `order_charges_guard` | A charge's amounts never change; void allowed to the order functions; a refunded credit charge voided only under `platform.voiding_order` | Gains the fee-line rule (§3.4) |
| Who may work an online order | See F10 (§2) | §5 |
| Staff screens' database client | Every order screen and action calls as the signed-in member (`@mango/db/platform-server`, 43 imports); the admin client is imported only by `lib/outbox/store.ts` (the email sender). Staff never act as the service role on any order | A refusal that binds the service role does not touch the staff screens (§5) |
| `customers.marketplace_account_id` | Column and unique index per tenant (migration 2); nothing writes it | Written by §4.4 |
| `orders.request_status`; `orders.marketplace_fee_status` | Free text, no list; not built | Stages 5 and 6 |
| `product_listings` (enabled, `instant_units`, `request_units`, the ready count) | Built (products stage C); "ride today" does not read or lower the ready count (PROGRESS, Phase 2 stage 3: "(3M)") | Read by `marketplace_api`; `request_units` counted for requests; the ready count read and lowered by "ride today" (stage 4b) |
| `locations.market_id`; `locations.request_reply_minutes` | Column empty "until 3M"; not created | Stages 1 and 5 |
| Marketplace money and time | Whole baht and `Asia/Bangkok` (PROGRESS target AS) | Minor units, market currency and time zone (stages 1, 8) |
| `apps/marketplace/lib/fees.ts`, `fee-lifecycle.ts` | Old base; `feeRoundingUnit` | New base and rounding (stage 4a); `feeWhenEnded` kept |
| Legacy `public` shop and booking tables | Read by the temporary adapter (INTEGRATION §7) | Counted, moved where they hold rows, dropped after the switch (stage 11) |

## 1. Scope

### 1.1 3M delivers

- **`marketplace_api`**: reads for search, shops, listings, availability, quotes and signals, plus the renter's booking calls (`create_booking`, `get_booking`, `list_customer_bookings`, `cancel_booking`). It is server only and returns listed, approved shops only (decision 15).
- **Bookings as orders**: instant, "ride today" (`now`, which reads and lowers the listing's ready count in the booking's transaction) and request mode, with the checkout hold, the customer record per shop and idempotent repeats.
- **The fee**: the rule in `@mango/core`, worked out on the server and checked by the database against the market's rule (§3); the negative `marketplace_fee` lines on the order, built per K2 (§3.4); the fee record written with the order; the receipt's data and number series.
- **Request-to-book**: `request_status`, the reply deadline in opening hours, accept and decline (in `platform`), a request past its deadline judged by the clock everywhere and settled by the next order function, and expiry by a job.
- **Cancellation and edits on Moto Mangos orders**: the customer's cancel, the shop's cancel and decline with reasons, the system's `fee_unpaid` cancel (`cancel_unpaid_booking`), no-show (already built), what edits are refused for everyone, and `restore_order` refused.
- **Renter-initiated date changes** (§4.8): automatic when the same product is free, otherwise a date-change request the shop answers; the fee re-worked while it is not yet charged.
- **The renter's contacts released to the shop** only once the fee is paid and the cancel cut-off has passed (§4.4).
- **Events to the marketplace**, reverts and date changes included, drained per order by an app-side job.
- **Channel pricing** (change request 54, decided 1 Dec 2026).
- **Markets**, one currency per listed shop and market, and the referral switch per market.
- **Minor units in the marketplace**, and its Bangkok hard-codes removed.
- **The per-shop booking link** (decided 18 and 26 Nov 2026).
- **Ranking hooks**: signals from orders (with price parity: whether a listing's Moto Mangos price is above its store price) and `shop_boosts`; no billing.
- **Platform screens**: badge, Requests tab, fee status, "collect", the Moto Mangos price table, the booking link.
- **Legacy tables**: counted, moved, dropped after the switch.

Accept line (SPEC): **search results identical before and after on a seeded dataset, apart from a written list of intended differences** (3m-open-points point 16); **two parallel marketplace bookings for the last bike give one success.**

### 1.2 Left to later

| Where | Left there | Ready from 3M |
| --- | --- | --- |
| **Phase 7, stage 10** (payments-design §9) | Charging the fee (card saved, scheduled charge, PromptPay at booking, retries, the unpaid deadline's trigger, refunds, disputes), issuing the receipt and refund note | Fee record with `charge_at`, status, base, fee, receipt-number column; `feeWhenEnded`; `cancel_unpaid_booking` |
| **Phase 8** | The Moto Mangos checkout that takes the renter's card or PromptPay (with stage 10); delivery; the shop's own booking page | `create_booking` with `hold` and `confirm_order`; request mode for delivery |
| **Marketplace Phase 5b** | The referral program | `markets.referrals_enabled`, the code on the fee record (decided) |
| **Phase 11 / vendor billing** | Featured placement billing, the quality threshold | `shop_boosts`, `get_shop_signals` |
| **Later, if asked** | A shop's cancel "at the customer's request" confirmed by the customer (point 3 (c)); full online payment to the shop | The cancel reasons |

### 1.3 Decided rules this plan carries in

| Rule | Decided | Where here |
| --- | --- | --- |
| Fee: 10% of everything booked through Moto Mangos at booking, for the whole booked length; extras and delivery count; never the deposit; later extensions and changes arranged with the shop carry no fee; half up to a whole unit; at least the currency's minimum (฿50 for THB); never more than its base; fixed at booking, except for a renter's date change made before the fee is charged | Decisions 23 and 32 (19 Nov 2026); restated by Mark for this plan; decision 23's exception accepted by Mark (5 Dec 2026) | §3, §4.8 |
| A standard receipt from Mango Works for the fee, not a tax invoice | Decision 26; restated by Mark; Korn (K1) to confirm before the first real fee (Mark, 5 Dec 2026) | §3.7 |
| A Moto Mangos order carries a negative `marketplace_fee` line, so it settles and auto-archives | Decision 38; way A of §3.4 unless Korn (K2) sees a tax reason against it; K2 a gate for stage 4a (Mark, 5 Dec 2026) | §3.4 |
| The server works out the fee with the shared package; the database checks it | Mark, 26 Nov 2026 (point 5) | §3.3 |
| No-show on a Moto Mangos order only from pickup plus the no-show wait (`tenants.no_show_wait_minutes`, 60 by default) | Mark, 26 Nov 2026; built in stage 4 | §5 |
| Channel pricing; the renter pays the Moto Mangos price, also at the counter; no upward override at the counter | Mark, 1 Dec 2026 (point 10) | §3.2, §5 |
| Every Moto Mangos booking pays the fee, through the shop's own link too; a stable link per shop | Mark, 18 and 26 Nov 2026 (point 11) | Stage 8 |
| One fixed cancellation rule for Moto Mangos; a shop's cancellation-fee setting never applies | Payments-design decision 14 | §3.6 |
| Online hold runs out → `canceled`, reason `expired` | Decision 5 | §4.3 |

**Mark's answers to draft 2's §12, 5 Dec 2026.** Each was an open question in draft 2 (its number is kept so earlier references can be followed).

| Was | Decided, 5 Dec 2026 | Where here |
| --- | --- | --- |
| Q1 | **Bookings stay off in production** (`BOOKING_ENABLED`) until payments-design §9 stage 10 (the fee rails) **and** Phase 8's checkout both exist (Fable's version) | §1.2, §8 stage 8 |
| Q2 | **The charge rules come before 3M**, as the SPEC says | §0 |
| Q3 | **Stage 0 may start before the Neon cutover; the rest of 3M starts after it** | §8 |
| Q4 | **Ask Korn (K1)** before the first real fee whether a plain receipt is right, and what changes once Mango Works is VAT-registered | §3.7 |
| Q5 | **The customer is saved in its own call before the booking**; the lock order stays as built | §4.4 |
| Q6 | **The fee lines are carried over the booked charges in due order**, never taking a rate group below 0 | §3.4 |
| Q7 | **Items for sale bought with a Moto Mangos booking are in the fee base** | §3.1 |
| Q8 | **The fee minimum is set per market when the market is created**, never a default | §3.1, §4.2 |
| Q9a | **The Moto Mangos price table is a channel price list** in the existing price-list tables | §3.2 |
| Q9b | **Ranking and any "best deal" sort favour shops whose Moto Mangos price is not above their store price** | §4.1, §8 stage 3 |
| Q10a | **An extension arranged with the shop is priced at the store price** | §3.2 |
| Q10b | **Date changes are the renter's, from their Moto Mangos account.** If the same product is free for the new dates, the change is made at once at the Moto Mangos price; if not, it becomes a request the shop accepts or declines, like a booking request. The fee is worked out on the booking as it stands when it is charged. Shop members still cannot change a Moto Mangos order's dates directly. **Replaces "cancel and rebook"** | §3.1, §4.8, §5.2 |
| Q10c | **The fee is fixed by what the customer booked, when they booked. An early return never changes or refunds it**, and Moto Mangos takes no part. Any refund for unridden days is between the customer and the shop, through the shop's normal Return early with its own settings and no fee adjustment. **Replaces both the draft's and Fable's versions** | §3.4, §3.6 |
| Q11 | **Referral attribution is kept on the fee record**; `referralCode` is dropped from the platform's booking | §3.5, §13 |
| Q12 | **The marketplace server reaches `marketplace_api` the way neon-move-plan §8a point 7 settles**, the same for both apps | §6 |
| Q13 | **A listed shop's slug may change; the old one redirects** (`shop_slug_history`) | §4.2, §8 stage 8 |
| Q14 | **One Moto Mangos checkout hold for every shop** (15 minutes to start, per market) instead of each shop's `hold_minutes` | §4.2, §4.3 |
| Q15 | **"One unpaid booking for overlapping dates" is checked before and after the booking**; the automatic cancel is `system` with its own reason, `duplicate_unpaid` | §4.2, §4.3 |
| Q16 | **Stage 5 is a Fable build; stages 6, 6b and 7 are Opus builds with an independent Fable review and re-check** | §8 |
| Q17 | **A shop's cancel is always counted as the shop's**; a confirm flow "at the customer's request" is left for later | §5.2 |
| Q18 | **Way A** (the fee lines reduce the shop's taxable sale) **unless Korn sees a tax reason against it; K2 stays a gate for stage 4a** | §3.4 |
| Q19 | **Each market sets whether the fee rounds to a whole unit or to the minor unit**, with whole unit for THB, JPY and VND | §3.1, §4.2 |
| Q20 | **`revert_pickup` and `revert_return` stay allowed on a Moto Mangos order, each with an event; `restore_order` is refused for everyone** | §4.6, §5.2 |
| Q21 | **A new Moto Mangos booking for a customer the shop has archived is refused cleanly** (`customer_archived`, "this shop can't take your booking") | §4.4 |
| Q22 | **Archiving a customer blocks that renter from booking the shop through Moto Mangos** | §4.4 |
| Q23 | **On a pending request and before the fee is paid, the shop sees name and nationality only. Once the fee is paid and the cancel cut-off has passed, it may also see phone and email.** Built in 3M (§4.4 says why) | §4.4, §9 |
| Q24 | **A renter's date change is refused once the fee is charged or the cancel cut-off has passed** (`fee_charged`, `past_cutoff`); the renter asks the shop instead. A pending change ends as `expired` at the earlier of the two | §3.6, §4.8 |
| Q25 | **"Automatic when free" is a shop setting, on by default**; off makes every change a request | §4.2, §4.8, §7.1 |
| Decision 23 | **The fee is fixed at booking, except for a renter's date change made before the fee is charged** (the wording §13 proposed) | §3.1, §3.6, §13 |

**Mark's decisions on Fable's re-check of draft 3, 5 Dec 2026.**

| Was | Decided, 5 Dec 2026 | Where here |
| --- | --- | --- |
| Re-check High 1 | **On a swap, the database copies the fee lines onto the replacement charge itself**; no caller ever sends a fee amount. A remainder the new charge can't take carries forward to later booked charges, never taking a group below 0 | §3.4, §8 stage 4a |
| Re-check High 2 | **A renter's date change is refused while any booked charge on the order holds money** (a payment, a deposit or applied credit), with its own refusal (`booking_has_money`) and plain words: cancel the booking, or arrange the change with the shop | §4.8, §8 stage 6b |
| Re-check Medium 4 | **Accepting a date change checks only the total cap** (`instant_units + request_units`), not the instant cap: the shop has approved it | §4.8, §7.1 |
| Re-check Medium 6 | **A pending date change writes no reservation.** It is counted against the request cap from `order_date_changes` (its per-rental rows, `order_date_change_rentals`), so no existing reader of rentals and reservations changes | §4.2, §4.8, §8 stage 6b |
| Q26 | **A swap whose carried fee no later booked charge can take is refused** (`fee_not_carried`): the shop is told to pick a bike priced at least that much, or to ask Moto Mangos. The fee stays fixed and the fee-sum check strict | §3.4, §8 stage 4a |
| Q27 | **A date change is refused with `booking_has_money` when any charge it would replace holds money**, an addition charge included | §4.8, §8 stage 6b |
| Q28 | **Release fills only empty contact fields and never overwrites what the shop typed. Contacts released for an earlier booking stay on the shop's customer row and show on a new booking at once** | §4.4, §8 stage 4b |

## 2. What phase-3-plan §7 says that the as-built has overtaken

phase-3-plan §7 was written on 19 Nov 2026, before Phase 3 was built. **None of these is fixed in §7 by this PR**; §13 proposes the edits.

| # | §7 says | As built, or decided since | Here |
| --- | --- | --- | --- |
| F1 | §7.2: "**customer upsert** by `(tenant, marketplace_account_id)`" at class 3.6, inside the booking | `create_order` takes an existing customer id and locks it **`for key share`** only; `save_customer()` takes its one row `for no key update`, "so the two never wait" (root `CLAUDE.md` lock order 3.6). An upsert inside the booking is a lock-order change | §4.4: saved in its own call first (decided 5 Dec 2026) |
| F2 | §7.2 lists one row order for every Moto Mangos write | It holds for a **new** order. An existing order (accepting a request) takes the order's row **inside each pick attempt, after that attempt's unit locks** (`reserve_existing`) | §7 |
| F3 | §7.2: requests "counted against `request_units` under the listing row" | `create_order` refuses `mode = request`; `marketplace_peaks()` counts reservations only, and a requested order has none; `reserve_existing` accepts only a `draft` or a run-out `new` | §4.2, §4.3, stage 5 |
| F4 | §7.2 and decision 38: the `booking` charge "with its negative `marketplace_fee` line" | `store_charges()` accepts the line kinds `period`, `extra`, `sale_item`, `fee`, `manual` and `credit` only; a `marketplace_fee` line is refused | §3.4, stage 4a |
| F5 | §7.3 assumes the fee line fits on the `booking` charge | Long rentals are split at booking into `booking` and `period` charges, and a fixed coupon is carried over them (Mark, 1 Dec 2026); the booking charge can be smaller than the fee | §3.4 |
| F6 | §7.3: the marketplace "**never passes a fee in**" | Replaced by Mark's decision of 26 Nov 2026 (point 5 (c)). INTEGRATION §3.12 still has the old wording | §3.3, stage 0 |
| F7 | §7.3: `fees.ts` changes are "Phase 8"; receipt to confirm with Korn "before Phase 8" | The fee rule moves into `@mango/core` in 3M; the fee is charged by payments-design stage 10, after 3M; Korn's K1 is needed before the first real fee | §3, stage 4a |
| F8 | §7.1: `get_quote` knows one price | Channel pricing (Mark, 1 Dec 2026) | §3.2, stage 2 |
| F9 | §7.1 outbox; INTEGRATION §3.13: a **signed webhook** | Neon rules: no `pg_net`; jobs only queue. With one database there is no webhook | §4.6 |
| F10 | §7 has no rule for working a Moto Mangos order besides cancelling; phase-3-plan §3.9's last bullet: members call order functions "for `walk_in`, `phone` only" | **As built, members are refused on a Moto Mangos order** in `save_order`, `change_rental_dates` and `swap_order_coupon` (the `channel` rule), in `cancel_order`, `cancel_rental` and `restore_order` (the `cancel` rule) and in `unreserve_order` (its own online-channel refusal). **Members may** `pick_up`, `return_rental`, `add_to_order`, `extend_rental`, `swap_rental_unit`, `return_early` and `edit_return_time` on any channel (`status_caller` `work`), and the two reverts (members only, never the server, with `staff_can_revert`). **The server may call every one of them on a Moto Mangos order except the reverts**, `restore_order` included. **A staff price change cannot raise a price:** it is a ratio `price_change_num / price_change_den` with the numerator between 1 and the denominator (`order_lines_price_change_check`), so it only lowers a price or leaves it. **No function changes the price of a booked charge** (a change is made only when a charge is written). The staff screens call as the member, never as the service role (§0). Draft 1 had this wrong | §5, stage 6 |
| F11 | §7 says nothing on cancel reasons | `cancelled_by` is `customer`, `shop` or `system`; `orders_cancel_system_check` allows `system` **only with `expired`** | §4.2, stage 6 |
| F12 | §7.3 "never the deposit" | The deposit is its own column on the charge; only `booking` and `addition` charges carry one | §3.1 |
| F13 | `orders.marketplace_fee_status` (SPEC data model) | Not built | §4.2, stage 6 |
| F14 | §7 is written for Supabase | After the cutover `service_role` is our own role; a new exposed schema is set through Neon's API; `marketplace_account_id` is our own users table's id | §6 |
| F15 | §7 reads as if 3M follows Phase 3 directly | Phase 3 → charge rules → Neon move → 3M | §0 |
| F16 | §7.1: shops "listed and approved" | Since migration 1, approval no longer switches the listing on; listed and approved = enabled listing, approved catalog entry, active shop | §4.1 |
| F17 | §7.2 and decision 38 assume a negative line can sit in a charge | `store_charges()` requires the rate groups' gross plus `non_taxable` to equal the total, with `non_taxable` never below 0. With VAT on top (rental ฿1,000 + VAT ฿70, fee ฿100) the total is ฿970 against groups of ฿1,070, so the charge is refused. A VAT-inclusive shop is refused the same way | §3.4 |
| F18 | §7.3: the line is "voided with the charge on a cancellation" and nothing else touches it | `order_charges_guard` lets the edits void a charge without money and `replace_charges()` issue it again. Three paths would re-price a charge holding a fee line: `add_to_order` replacing charges before pickup; a swap on a long rental voiding and re-pricing later period charges (where a carried fee line sits); and draft 1's "downward price change before pickup", which no function does | §3.4, §5 |

Still true as written: §7.2's class order for a **new** order matches the as-built `create_order`; the line cap (200) and the idempotency key cover a Moto Mangos booking unchanged.

## 3. The fee

### 3.1 The rule

- **Base**: everything the booking makes at booking, before the fee: the rental after discounts and coupons, paid extras, and delivery (Phase 8), **for the whole booked length**. A 90-day booking's `booking` and `period` charges all count, with no 30-day cap. Items for sale bought with the booking count too (Mark, 5 Dec 2026). **Never the deposit** (F12).
- **VAT:** the base is what the renter sees (decision 23):
  - **For a VAT-inclusive shop** it is the line amounts, which are the charges' totals.
  - **For a shop that adds VAT on top** it is **the line amounts before VAT**, not the charges' totals, which hold the VAT added.
  - A line not taxed is in the base as it is.
- **Fee** = 10% of the base, **rounded half up to the market's rounding unit**: a whole unit of the currency by default (THB, JPY, VND), or the minor unit where the market says so (Mark, 5 Dec 2026). In minor units, with `u = 10^exponent` (ISO 4217) for a whole-unit market or `u = 1` for a minor-unit market, and `rate_bp = 1000`:

  `fee = floor((base × rate_bp + 5000 × u) ÷ (10000 × u)) × u`

  then `fee = max(fee, minimum)`, then **`fee = min(fee, floor(base ÷ u) × u)`**.
- **At least the market's minimum** (฿50 for THB), set per market when it is created, never a default (Mark, 5 Dec 2026).
- **Never more than its base.** The cap is the base **rounded down to a whole unit**, so the fee is always a whole unit and never above the base. This matters when the base is not a whole unit, which happens with VAT on top (lines before VAT can carry satang) or with a percentage discount. A base of ฿40.50 gives a fee of ฿40, not ฿40.50. A base under one rounding unit gives a fee of 0 *(proposal; the rule as written does not say)*.
- **Fixed by what the customer booked, when they booked**, with one exception (Mark, 5 Dec 2026): **a date change the renter makes from their Moto Mangos account before the fee is charged** re-works the base and the fee on the booking as changed, because the fee is worked out on the booking as it stands when it is charged (§4.8). **It uses the rule copied into the fee record at booking** (`rate_bp`, `minimum`, `rounding`), never the market's rule as it is now. Nothing else changes the fee or its lines: no extension, addition, swap, early or late return, or price change at the counter (§3.4, §3.6).

Worked examples (THB, exponent 2, minimum ฿50; "shop collects" assumes K2 way A of §3.4):

| Booking | Base | 10% | Fee | Shop collects |
| --- | --- | --- | --- | --- |
| 3 days, ฿2,880 | ฿2,880 | ฿288.00 | **฿288** | ฿2,592 |
| ฿2,885 (half up) | ฿2,885 | ฿288.50 | **฿289** | ฿2,596 |
| ฿2,884 | ฿2,884 | ฿288.40 | **฿288** | ฿2,596 |
| 1 day ฿250 | ฿250 | ฿25 | **฿50** (minimum) | ฿200 |
| ฿40.50 after a coupon | ฿40.50 | ฿4.05 | **฿40** (minimum, capped at the base rounded down) | ฿0.50 |
| 100% coupon | ฿0 | ฿0 | **฿0** | ฿0 |
| ฿900 + phone holder ฿60 + cover ฿240 | ฿1,200 | ฿120 | **฿120** | ฿1,080 |
| 90 days: ฿5,500 + ฿5,200 + ฿5,200, deposit ฿3,000 | ฿15,900 | ฿1,590 | **฿1,590** | ฿14,310 (deposit apart) |
| VAT 7% on top: rental ฿1,000 + VAT ฿70 | ฿1,000 | ฿100 | **฿100** | ฿970 |
| VAT 7% inclusive: rental ฿1,070 | ฿1,070 | ฿107 | **฿107** | ฿963 |
| JPY shop, ¥12,345 (exponent 0) | ¥12,345 | ¥1,234.5 | **¥1,235** (minimum set by the market) | ¥11,110 |
| USD shop, $45.50, whole-unit market | $45.50 | $4.55 | **$5** | $40.50 |
| USD shop, $45.50, minor-unit market | $45.50 | $4.55 | **$4.55** | $40.95 |

### 3.2 Channel pricing feeds the base

The base is the **Moto Mangos price** (Mark, 1 Dec 2026). `quote()` takes the channel as an input; for `marketplace` it prices with the model's Moto Mangos price table when the shop has switched one on, else with the shop's own prices. There is no second pricer and no SQL copy.

**Data shape (decided, Mark, 5 Dec 2026):** a price list tied to the channel. `product_pricing` gains an optional `marketplace_price_list_id`, using the existing price-list structure (tiers, seasons), and `pricing_inputs()` takes the channel. The charge's snapshot records the channel and the list. An extension arranged with the shop is priced at the store price (Mark, 5 Dec 2026). A renter's date change (§4.8) is priced at the Moto Mangos price.

### 3.3 Where the fee is worked out, and what the database checks

`bookOnline()` in `@mango/booking`, for `channel = marketplace`:

1. Builds the booked charges with `planBookedCharges()` from one `quote()` (channel `marketplace`).
2. Works out the base (§3.1) and the fee with `bookingFee()`, **moved from `apps/marketplace/lib/fees.ts` into `@mango/core`** with the new base, the VAT input, half-up rounding to a whole unit and the cap of §3.1 (`feeRoundingUnit` dropped). It reads the market's rule from `markets` for display and for building the lines.
3. Builds the fee lines (§3.4) and passes the charges, the base and the fee to `create_booking`.

**The database does not trust the caller's rule (decided in this draft, replacing a circular check).** `create_booking` reads `fee_rate_bp`, `fee_minimum` and the currency **itself**, from the `markets` row of the booking's location (`locations.market_id`). It refuses a location with no market (`not_listed`). Then, by addition and comparison only, it checks four things:
- the base equals the booked lines' amounts before VAT (VAT on top) or the lines' amounts (VAT-inclusive), deposit left out;
- the fee equals the rule applied to that base;
- the fee lines add up to minus the fee;
- each fee line's rate-group parts follow §3.4.

A mismatch is `invalid_charge`, with nothing written. The rule applied is copied into the fee record, so a later change to the market moves nothing. `fees.ts` keeps `priceBreakdown` for display, reading the fee from the order's answer: due at the shop = base − fee (plus delivery when paid at handover), with a delivery line.

### 3.4 The fee lines on the order

**How the line meets VAT is Korn's K2, and K2 is a gate for stage 4a**: no `store_charges()` change is built before the answer. **Mark decided way A unless Korn sees a tax reason against it (5 Dec 2026).** Both ways are kept below so the gate can be passed either way.

**Way A: the shop's sale is what the shop is paid** (decision 38 and payments-design §4.7's default). The fee lines reduce the shop's taxable sale.
- **Lines.** One `marketplace_fee` line per rate group (and one for the untaxed part, if any) on each charge the fee falls on. Each is negative, with no rental and no product. The fee is split over the charge's groups **in proportion to each group's gross**, **the largest group taking the rounding remainder** (on a tie, the first in the charge's group order). Each part's VAT is worked out as everywhere else, `gross × rate ÷ (10000 + rate)`, half up, and net = gross − VAT.
- **A fee line is stored gross, on a VAT-on-top charge too.** The charge's other lines there are before VAT, but the fee is taken from what the renter pays, so a `marketplace_fee` line's amount always has its VAT inside and `store_charges()` treats it as VAT-inclusive whatever the charge's mode. **The deferred fee-sum check compares the fee lines' gross amounts** with minus the record's `fee`.
- **Rate groups.** Each group's gross, net and VAT are the sums of its lines, the negative fee part included. Because the fee is never above the base and is split in proportion, **every group stays 0 or above**, and `non_taxable` (after its own share of the fee) stays 0 or above. So "groups' gross + `non_taxable` = total" and "`non_taxable` ≥ 0" hold as built.
- **Total.** The charge's total is the sum of its lines: what the shop collects. Its tax total is the sum of the groups' VAT.
- **VAT on top**, rental ฿1,000 + ฿70 (7%), fee ฿100. The rental lines give a group of gross ฿1,070. The fee line's gross is −฿100: VAT −฿6.54 (100 × 700 ÷ 10700, half up) and net −฿93.46. The group becomes gross ฿970, net ฿906.54, VAT ฿63.46, and the total is ฿970.
- **VAT-inclusive**, rental ฿1,070, fee ฿107. The fee line has VAT −฿7.00 and net −฿100.00. The group becomes gross ฿963, net ฿900.00, VAT ฿63.00, and the total is ฿963.
- **Payment VAT.** The shop's payment of ฿970 (or ฿963) is allocated to the charge's groups by what each has open, as built. Its tax invoice (`paymentVat`, once on the payment's total per group) shows ฿63.46 (or ฿63.00). Nothing in the ledger changes. **The rule when they differ:** the group's VAT is the sum of its lines' VAT, rounded line by line, and `paymentVat` is worked once on the amount paid, so the two can differ by one minor unit per group. The tax invoice shows `paymentVat`, as built; stage 4a's test allows at most one minor unit per group and checks that `paymentVat` is the figure printed.
- **`store_charges()` change** (stage 4a): it accepts `marketplace_fee` lines **only** on a `channel = marketplace` order, with negative amount and tax, no rental, no product and no price change, in two cases and no other:
  1. on charges written by `create_booking` or a renter's date change (§4.8), from the server, checked against the fee record's rule;
  2. **on a replacement charge, copied by the database itself**: `store_charges()` writes them when the replacement is inserted, under `platform.carrying_fee` (below). A caller never sends a fee line here: `swap_rental_unit` is called by members and writes its replacement charges itself, so a `marketplace_fee` line in any caller's input on a replacement is refused (`invalid_charge`) (decided 5 Dec 2026).

  Booking and period lines stay 0 or above.
- **What Korn must confirm.** The renter's checkout shows ฿70 of VAT, while the shop's tax invoice shows ฿63.46. The fee itself carries no VAT, because Mango Works is not VAT-registered (K1).

**Way B: the shop's sale is the full amount, and the fee is a settlement** (the commission view payments-design §4.7 set aside). The charge keeps its full total (฿1,070) and has no fee line. The fee is a new ledger kind, `marketplace_fee`: source `system`, not money the shop received, allocated to the charge like a withholding, and in the balance like a payment. The shop's tax invoices then cover ฿1,070, of which it is paid ฿970 in money. This changes decision 38 and adds a ledger kind; it is shown so K2 can be answered either way.

**Placement on a long rental** (F5; decided, Mark, 5 Dec 2026): the fee goes on the booked charges **in due order, never taking a charge's group below 0**, the same carry rule Mark set for a fixed coupon on 1 Dec 2026. For a booking up to 30 days that is the `booking` charge alone.

**Fixed, and guarded in the database** (F18). `order_charges_guard` gains one rule. **A charge holding a `marketplace_fee` line can be voided only:**
- **under `platform.voiding_order`** (a whole-order void: a cancel, a decline, a request's expiry, an online hold run out), or
- **under `platform.carrying_fee`**, which only `replace_charges()` sets. `replace_charges()` voids the old charge first, and a charge's amounts can't change after insert (`order_charges_guard`), so **the copy happens in `store_charges()` as each replacement is inserted**: it reads the voided charge's fee lines and writes them onto the replacement, split again over the new charge's groups by the rule above. If the new charge's groups can't take the whole carried fee (the new bike is cheaper), **the remainder carries forward, in due order, only onto later booked charges replaced in the same call**, as the carry rule above places it, never taking a group below 0 (decided 5 Dec 2026). A later charge holding money is not replaced and stays as it is, so it takes no remainder. **A remainder that no charge replaced in the call can take refuses the swap** (`fee_not_carried`, nothing written; decided 5 Dec 2026, Q26), including when the only later charges hold money: the shop is told to pick a bike priced at least that much, or to ask Moto Mangos. Or
- **under `platform.changing_dates`**, which only the renter's date change sets (§4.8), when the same transaction writes the re-priced booked charges with **new fee lines** and updates the fee record's base and fee to match. The fee must not have been charged yet (the fee record's status is read under the order's row).

A **deferred constraint trigger** checks at commit that, for every Moto Mangos order not cancelled, the sum of its non-void `marketplace_fee` lines equals minus the fee record's `fee`. A cancelled order's must be 0. The record's `fee` itself changes only under `platform.changing_dates`.

Each path that would touch a fee-line charge:
- **`add_to_order` before pickup:** on a Moto Mangos order it only adds an `addition` charge; it never replaces a booked charge (refused for everyone, `marketplace_order`, if a call asks to replace).
- **A swap on a long rental** (`swap_rental_unit`, which re-issues later period charges): **the database copies the fee lines** onto the replacement charge, the same total fee, with any remainder carried forward as above (decided 5 Dec 2026). The caller sends no fee amount. A charge with money stays, with a difference beside it; its fee lines are untouched.
- **Price changes:** draft 1's "downward price change before pickup" is **dropped**: no function changes the price of a booked charge. A staff price change applies only to charges written after booking (extension, addition, swap), which carry no fee.
- **`cancel_rental`, `change_rental_dates`, `save_order`, `swap_order_coupon`, `unreserve_order`:** refused on a Moto Mangos order for everyone (§5). Dates change only through the renter's path (§4.8).

**Early return** (decided, Mark, 5 Dec 2026; §3.6): `return_early` never touches a fee line or the fee record. Whatever it credits or refunds comes from the shop's own Return early settings, with no fee adjustment.

### 3.5 The fee record (`public.marketplace_fees`)

Marketplace-owned (phase-3-plan §7.3; payments-design §4.3), **written by `create_booking` in the same transaction as the order** (point 6 (a)), as its last insert before the counter (class 3.9).

```text
marketplace_fees
  order_id        primary key; the order (same UUID; no cascade)
  tenant_id, market_id, currency
  base            bigint, minor units (§3.1); re-worked only by a renter's date change before the fee is charged (§4.8)
  vat_included    boolean
  rate_bp, minimum, rounding      copied from the markets row the database read (§3.3); a date change re-works the fee with these
  fee             bigint, minor units
  charge_at       3 calendar days before pickup at the pickup's clock time, shop's zone; at booking if sooner
  status          awaiting_shop | scheduled | due | paid | refunded | kept | not_charged   (fee-lifecycle.ts)
  referral_code, referral_partner_id   (attribution, decided 5 Dec 2026)
  receipt_number  empty until paid (Phase 7 stage 10)
  provider, provider_payment_ref, provider_refund_ref   (Phase 7 stage 10)
  created_at, updated_at
```

- **Ownership exception, recorded in INTEGRATION §1:** a platform function inserts into a marketplace-owned table; nothing else of the platform writes it.
- **Grants:** none to `anon` or `authenticated`; the service role reads; the marketplace's functions write. Isolation and `default-grants` tests (stage 4b).

### 3.6 The fee when a booking ends early, or changes

The fee is fixed by what the customer booked, when they booked (Mark, 5 Dec 2026). The platform reports and the marketplace decides on cancellations (`feeWhenEnded`, payments-design §4.5): `booking.cancelled` carries `cancelled_by`, `cancel_reason`, `no_show` and the platform's cancel time.

| Event | Fee |
| --- | --- |
| Customer cancels more than 3 days (calendar, pickup's clock time) before pickup | Not charged, or refunded in full |
| Customer cancels within 3 days; no-show (after pickup plus the no-show wait) | Kept |
| Shop declines, request expires, shop cancels | Not charged, or refunded in full |
| Fee unpaid at the deadline (2 days before pickup) | `cancel_unpaid_booking` cancels it (`system`, `fee_unpaid`); nothing charged |
| A second unpaid booking for overlapping dates, found after the booking | Cancelled by the system (`duplicate_unpaid`); nothing charged |
| **The renter changes dates before the fee is charged** (§4.8) | **Re-worked** on the booking as changed: new base, new fee, new charge time |
| A date change after the fee is charged, or after the cancel cut-off | **Refused** (decided 5 Dec 2026): the renter asks the shop, which may extend after pickup or cancel. The fee is unchanged |
| **Early return** | **Unchanged and never refunded.** Moto Mangos takes no part: any refund for unridden days is between the customer and the shop, through the shop's normal Return early with its own settings (credit, refund or nothing) and no fee adjustment. The fee lines and the fee record are not touched |
| Extension, addition, swap, late return, a price change at the counter | Unchanged; new charges carry no fee |

Every cancel voids the order's charges under `platform.voiding_order`, fee lines included.

**What the shop gives back on an early return.** `return_early` credits the unused part from the full price of the period (`unusedCharged`), while the shop collected that price less the fee. With credit or refund switched on, the shop therefore gives back more than it received for those days. That is the shop's own setting to choose, and the shop's help article says so in plain words.

### 3.7 The receipt

**A standard receipt from Mango Works (trading as Moto Mangos) for the fee, not a tax invoice** (decision 26, restated by Mark). Its content is payments-design §4.6's, with its own gapless number series. **3M builds** its data, the number column and the series (a marketplace-owned counter, taken last in the fee's payment transaction); **Phase 7 stage 10 issues it.** Korn (K1) confirms before the first real fee (decided 5 Dec 2026, §1.3).

## 4. Data model and migrations

Every platform table follows phase-3-plan §3's rules: `tenant_id`, RLS through the `my_tenant_ids()` helpers, grants on purpose (`service_role` too), a fixture row per tenant, **an isolation test (5 roles × 2 shops, stranger, Moto Mangos customer, anon) and `default-grants.test.ts` for each new table**, marketplace-owned ones included. Every function starts with `revoke all … from public, anon` and reads the caller through `app_uid()` / `app_role()`.

### 4.1 `marketplace_api`

A schema of `security definer` functions, **executable by the service role only** (decision 15). Each returns only shops that are active, have an enabled listing and an approved catalog entry (F16), in one market. Money is in minor units with its currency. **One grant test reads every function in the schema** (`pg_proc` by namespace) and fails on any `execute` held by anything but `service_role`, including a function added later. **A Data API test** calls one read as `anon` and as a signed-in Moto Mangos customer and a member, each refused.

| Function | Notes |
| --- | --- |
| `get_shop(slug or id)`, `list_featured_shops(market)` | Contacts only after a confirmed booking (INTEGRATION §3.4) |
| `get_catalog_model(slug)`, `get_listing(shop, catalog)` | |
| `search_offers(query)` | Returns the **candidates** (available listings in the market and dates, with their pricing inputs for `marketplace`), not prices. The server runs `quote()` on each candidate, then sorts by price and pages (a market search is bounded, about 200 candidates; `quote()` is pure). Assigned-unit availability, the stricter notice, month-to-month over 30 days: the intended differences |
| `get_availability(listing, start, end)` | `instant`, `request`, `now` or none |
| `get_quote(listing, start, end, extras)` | Inputs only; the price is `quote()`'s on the server |
| `get_shop_signals(shops)` | Response rate, cancellation rate, counts, median reply minutes; `null` with no requests. **Price parity per listing**: whether its Moto Mangos price for a reference booking (the market's 1-day and 7-day prices on the shop's current season) is above its store price. Ranking and any "best deal" sort favour shops whose Moto Mangos price is not above their store price (Mark, 5 Dec 2026); the weights stay the marketplace's |
| `save_marketplace_customer(tenant, account, contact)` | §4.4 |
| `create_booking(…)` | §4.3 |
| `get_booking(order, account)`, `list_customer_bookings(account)` | **Take the account id** and answer only that account's orders; status by `booking_status()` (§4.5) |
| `cancel_booking(order, account, reason)` | Refuses another account's order |
| `change_booking_dates(tenant, order, account, dates, charges)`, `withdraw_date_change(tenant, order, account)` | The renter's date change (§4.8) |
| `cancel_unpaid_booking(order)` | The fee's deadline (Phase 7 stage 10's caller): `system`, `fee_unpaid` |
| `set_fee_status(order, status)` | The marketplace reports every fee change |

**Not in `marketplace_api`:** `accept_request` and `decline_request`. A member is `authenticated`, and so is a Moto Mangos customer, so any grant to members there would open the schema to customers. They are **`platform.accept_request(tenant, order)`** and **`platform.decline_request(tenant, order, reason)`**, with **`platform.accept_date_change`** and **`platform.decline_date_change`** beside them (§4.8), all checked through `order_caller()` with a new rule `request` (owner, manager, staff of the order's shop, or the server; the order must be `channel = marketplace` and `requested`).

### 4.2 Columns and tables

| Where | What | Stage |
| --- | --- | --- |
| `public.markets` (marketplace-owned) | id, slug, parent, name, country, currency, time zone, languages, `fee_rate_bp`, `fee_rate_bp` (0 to 10000), `fee_minimum` (required, no default, ≥ 0, and a whole unit of the currency when `fee_rounding = unit`), `fee_rounding` (`unit` or `minor`), `checkout_hold_minutes` (15 to start; between 5 and 60, checked), area, `referrals_enabled` (nullable, inherited) | 1 |
| `platform.locations` | `market_id` from the address; a shop is listed only where its currency equals its market's | 1 |
| Price lists | The Moto Mangos price list per model (§3.2) | 2 |
| `platform.order_charges` snapshot | Channel and price list | 2 |
| `platform.order_lines` | `marketplace_fee` accepted per §3.4 (way A) or the ledger kind (way B) | 4a |
| `order_charges_guard`; a deferred check | The fee-line void rule and the fee-sum invariant (§3.4) | 4a |
| `public.marketplace_fees` | §3.5 | 4b |
| `platform.orders` | `request_status` (`pending`, `accepted`, `declined`, `expired`; functions only); `request_expires_at`; `requested_at`, `answered_at`; `marketplace_fee_status` (`set_fee_status` only) | 5, 6 |
| `platform.reservations` | State `requested`: no block; counted by `marketplace_peaks()` **only while `request_expires_at > clock_timestamp()`**; ignored by `free_units`, `shortage_demand`, `availability()`'s free count and the hold sweep | 5 |
| `platform.locations` | `request_reply_minutes` (≤ 240, in opening hours) | 5 |
| `platform.orders` checks | `cancel_reason` gains `declined` (shop), `fee_unpaid` and `duplicate_unpaid` (system); `orders_cancel_system_check` becomes "`system` only with `expired`, `fee_unpaid` or `duplicate_unpaid`" | 6 |
| `platform.order_date_changes` | A renter's pending or answered date change (§4.8): order, status (`pending`, `accepted`, `declined`, `withdrawn`, `expired`, `cancelled`), the planned charges, base and fee, the order's fingerprint when asked, `expires_at`, `answered_at`; at most one pending per order; no grant to anyone signed in (read through `order_view` and the board) | 6b |
| `platform.order_date_change_rentals` | Per rental of a change: product, place and the new period. **Counted against the listing's request cap while its change is `pending` and `expires_at > clock_timestamp()`** (decided 5 Dec 2026). No reservation is written for a pending change; same grants (none to anyone signed in). **`marketplace_peaks()` becomes `security definer` with an empty search path** (migration 8), because it runs as the caller and members reach it through `availability()`: without that, a member's availability read would fail on this table | 6b |
| `tenants.marketplace_auto_date_changes` | `boolean not null default true` (decided 5 Dec 2026): a renter's date change is made at once when the same product is free; off, every change is a request. Written in Settings › Moto Mangos by the owner or a manager; read by `change_booking_dates` under the order's row | 6b |
| `public.marketplace_booking_contacts` (marketplace-owned) | The renter's phone, email and LINE id per order, until released to the shop (§4.4); service role only | 4b |
| `platform.marketplace_events` | Outbox: id, order, kind, facts, `created_at`, `claimed_until`, `processed_at`; no grant to anyone signed in | 7 |
| `public.shop_boosts`, `public.shop_slug_history` (marketplace-owned) | §1.1; point 12 (a); point 11 item 3 | 3, 8 |

### 4.3 `create_booking`

`create_booking(tenant, booking)` is a wrapper around `create_order` with `channel = marketplace`, called only by `bookOnline()` (the static test is extended to it):

1. The order arrives with the **customer id and the account id**. `create_booking` checks that the customer row's `marketplace_account_id` equals the account id (`not_allowed` otherwise). It also carries the charges, fee lines and base of §3.3, an idempotency key, the referral code (decided 5 Dec 2026, §1.3), and `action`: `hold` (a checkout that waits for the card or PromptPay), `reserve` ("ride today", paid at booking) or `request`.
2. **`hold` / `reserve`:** `create_order` as built, with the cap under the listing rows, the hold expiry from the market's `checkout_hold_minutes` (one Moto Mangos hold for every shop, decided 5 Dec 2026), and `confirm_order` once paid. A hold that ran out answers `hold_expired`, settled and kept; a late PromptPay payment leads to a refund, not a booking. **"Ride today"** reads the listing's ready count under the listing row (already held, class 3.4) and lowers it in the same transaction; at 0 it answers `unavailable`.
3. **`request`:** `status = requested`, `request_status = pending`, `request_expires_at` worked out once at creation by a pure `@mango/core` function (opening hours and closures as they are then; never after the pickup; a request made while closed starts at the next opening). Rentals are `booked` and reservations `requested`, with no block, counted against `request_units` under the listing row.
4. Checks the fee against the market (§3.3), inserts the fee record (§3.5) and an event, and answers with `feeBase {amount, currency, vatIncluded}`, the fee, `requestExpiresAt` and `paymentDueAt`.
5. **Refusals:** `unavailable`, `price_changed` (with the new quote), `outside_hours`, `too_short`, `too_soon`, `cap_reached`, `not_listed`, plus `try_again` for `55P03`, `57014`, `40P01`.

**A request past its deadline** (finding 5 (a)) is judged by the clock everywhere, as a run-out hold is:
- `marketplace_peaks()` stops counting it at `request_expires_at`;
- `coupon_uses()` stops counting its coupon use then (as "a hold that has run out holds no use");
- both read `clock_timestamp()`, so **both become `volatile`** (they were `stable`), re-created in migration 6;
- `booking_status()` answers `expired`;
- `accept_request` refuses it (`request_expired`).

**The next order function that takes the order's row settles it** (`platform_private.settle_order_request()`, beside `settle_order_hold()`): reservations `expired`, order `canceled` (`system`, `expired`, `request_status = expired`), charges voided under `platform.voiding_order`, event written. **It takes no coupon row**, as `settle_order_hold()` takes none: the coupon use is given back by `release_coupon_use()` only, without the coupon's lock (a use given back without it can only make a count read high for a moment, and `coupon_uses()` stopped counting it at the deadline anyway). **The settlement is kept, whatever the call then answers.** The job only finishes what the clock already decided.

**Accept** (`platform.accept_request`) runs `reserve_core` on the existing order (the `reserve_existing` path widened from `draft` to `requested`). **Its cap check leaves the order's own requested reservations out** (finding 5 (c)), because accepting converts them; otherwise the last request unit would answer `cap_reached`. OK → `booked`, `request_status = accepted`, blocks written, `booking.accepted`. No unit → `unavailable`, nothing written, Decline offered. **Decline** → `canceled`, `shop`, `declined`, `request_status = declined`.

**`expire_requests()`** (finding 5 (b)): each run takes a batch of at most 50 orders whose deadline has passed. It takes **all their product-and-location locks first, sorted once** (class 1), then each order's row in id order `for no key update skip locked`, reads it again under the row, and calls `settle_order_request()`. It never takes a product lock after a row. An order that raises is undone on its own (a subtransaction), counted `failed` and skipped, as the close job does.

**"One unpaid booking for overlapping dates"**: checked in `bookOnline()` before `create_booking` and again after; a second booking found afterwards is cancelled at once with nothing charged, by the server as `system` with the reason `duplicate_unpaid` (decided 5 Dec 2026).

### 4.4 The customer per shop

**Saved in its own call, before the booking** (F1; decided 5 Dec 2026). `save_marketplace_customer(tenant, account, contact)` inserts or updates the shop's customer for `(tenant, marketplace_account_id)`. It refreshes **name, nationality and language only**, and keeps the shop's notes. Phone, email and LINE id are not written to the shop's customer until released (below). It takes that one row `for no key update`, with no other lock and the 6-second lock timeout. `create_booking` then names the customer and locks it `for key share`, as `create_order` does. **The lock order is unchanged.**

- **An archived customer** (decided 5 Dec 2026): archiving a customer blocks that renter from booking the shop through Moto Mangos, and the refusal is clean. `save_marketplace_customer` answers `customer_archived` and `bookOnline()` answers the renter "this shop can't take your booking", so `create_order`'s `customer_not_found` raise never reaches the renter. The renter can still book other shops.
- **Contacts, released late** (decided 5 Dec 2026). On a pending request, and on any booking before the fee is paid, the shop sees the renter's **name and nationality only**. **Once the fee is paid and the cancel cut-off has passed** (3 calendar days before pickup at the pickup's clock time), the shop may also see **phone and email** (and the LINE id with them). Built this way:
  - `create_booking` writes phone, email and LINE id to **`public.marketplace_booking_contacts`** (marketplace-owned, keyed by order, service role only) in the booking's transaction, as an insert in class 3.9. The shop's customer row never holds them before release, so no read, RLS policy or direct `select` on `platform.customers` can show them early. Hiding them in the screens alone would not do that: members can select `customers` directly.
  - **Release** copies them onto the shop's customer row when both conditions hold. It happens in `set_fee_status` when the fee becomes `paid` after the cut-off, and in a job, `release_marketplace_contacts()`, every 15 minutes, for fees paid before the cut-off. Each takes the order's row, then the customer's row `for no key update`, then (for `set_fee_status`) the fee record; it writes rows only, and is safe if it does not run (the shop sees contacts later). On staging it is run by hand.
  - **Release never overwrites what the shop typed** (decided 5 Dec 2026, Q28): it fills only a phone, email or LINE id that is empty on the shop's customer row. A field the shop filled is kept.
  - **A repeat renter** (decided 5 Dec 2026, Q28): contacts released for an earlier booking are on the shop's customer row, which is the shop's record, so they show on a new booking before its fee is paid. The hold-apart rule covers contacts the shop has never had.
  - A booking cancelled before release never releases them. **`purge_marketplace_contacts()`**, a daily job, deletes the contacts row once it is released, once the fee ends without release (refunded, not charged), or a day after the order ends; it deletes rows only and is safe if it does not run.
  - **Why in 3M, not later.** The rule is helpful, not required, but its first half is required: from 3M's first booking the renter's phone and email arrive with the order, and they must not reach the shop before the fee is paid. Holding them apart is the same design that releases them, so building the release now costs one job and one call in `set_fee_status`; leaving it for later would mean either showing contacts at once (against the rule) or never. In production it first fires once Phase 7 stage 10 charges fees; until then it is tested with `set_fee_status`.
- **A customer saved before a booking that is refused or abandoned** stays with no order. It is **not shown in the shop's customer list or search** until it has an order (a customer made by `save_marketplace_customer` with no order is filtered out). **A daily job deletes such a row after 24 hours** if it still has no order and the shop has not edited it, so a renter's name does not sit with a shop they never booked. The job deletes rows only, calls nothing outside, and is safe if it does not run.
- Email is optional; contacts never go into the audit, before or after release.

### 4.5 The status the renter sees

`marketplace_api.booking_status(order)`: one SQL function mapping the stored status, `request_status`, `request_expires_at` against the clock, `cancelled_by`, `cancel_reason`, `no_show`, `order_state()` and `marketplace_fee_status` to INTEGRATION §5's eleven values, tested against every arrow of §5. Nothing stores the marketplace's status.

### 4.6 Events

`platform.marketplace_events` rows are written by **statement-level triggers** on `orders`, `rentals` and `reservations` for `channel = marketplace` orders:
- `booking.accepted`, `.declined`, `.expired`, `.cancelled`, `.picked_up`, `.returned`, `.no_show`;
- **`booking.pickup_reverted`** (from `revert_pickup`) and **`booking.return_reverted`** (from `revert_return`), because the review request and the referral earning will already have gone out on the pickup or return, and the marketplace must take back what it can.

A test lists every transition and the one event it gives. Inserts only, class 3.9.

**The drain claims per order** (finding: `skip locked` in id order does not keep one order's events in order with two drainers). `claim_marketplace_events(limit)` picks orders whose oldest unprocessed event is not claimed (`claimed_until` empty or past), locking that **oldest event's row** `for update skip locked`. It then marks **all** of that order's unprocessed events claimed (`claimed_until` = now + a lease) and returns them in id order. A second drainer skips the order while the lease holds. `finish_marketplace_event` marks one processed. The drainer handles one order's events in order and stops at the first failure, which leaves the rest claimed until the lease runs out. An event handled twice acts once (idempotent by event id). No `pg_net`, no webhook; on staging the drain is run by hand.

### 4.7 Migrations, in order

Names follow the repo rule; timestamps when written. Re-created functions are read behind an MD5 guard (on Neon the baseline holds the final bodies).

| # | Name | Stage | What |
| --- | --- | --- | --- |
| 1 | `marketplace_markets` | 1 | `public.markets`, the Thailand and Bangkok rows; `locations.market_id`; the currency check on listing |
| 2 | `platform_channel_pricing` | 2 | The Moto Mangos price list per model; `pricing_inputs()` by channel; snapshot fields |
| 3 | `platform_marketplace_api_reads` | 3 | `marketplace_api` and its reads; `public.shop_boosts` |
| 4 | `platform_marketplace_fee_lines` | 4a | `store_charges()` re-created for the fee lines (way A) or the ledger kind (way B), per K2; `order_charges_guard` re-created; the deferred fee-sum check |
| 5 | `platform_marketplace_booking` | 4b | `public.marketplace_fees`; `public.marketplace_booking_contacts`; `save_marketplace_customer`, `create_booking`; the ready count for "ride today"; the orphan-customer job, `release_marketplace_contacts()`, `purge_marketplace_contacts()` |
| 6 | `platform_marketplace_requests` | 5 | `request_status`, `request_expires_at`, state `requested`; `marketplace_peaks()` and `coupon_uses()` (now `volatile`), `free_units`, `shortage_demand`, the sweep, `reserve_core` (own rows out of the cap) re-created; `settle_order_request()`; `platform.accept_request`, `platform.decline_request`; `expire_requests()` and its schedule; `request_reply_minutes` |
| 7 | `platform_marketplace_order_rules` | 6 | Cancel reasons and the system check; the `marketplace_order` refusals (§5) for everyone; `restore_order` refused; `marketplace_fee_status`, `set_fee_status`, `cancel_booking`, `cancel_unpaid_booking` |
| 8 | `platform_marketplace_date_changes` | 6b | `marketplace_peaks()` re-created `security definer` with an empty search path; `order_date_changes`; `tenants.marketplace_auto_date_changes`; `change_booking_dates`, `withdraw_date_change`, `platform.accept_date_change`, `platform.decline_date_change`; `order_charges_guard` (the `platform.changing_dates` path); `order_date_change_rentals`; `settle_order_request()` and `expire_requests()` extended to date-change requests; the cancel core ending a pending change; `marketplace_peaks()` counting pending changes from `order_date_change_rentals` |
| 9 | `platform_marketplace_events` | 7 | The outbox, its triggers, the per-order claim and finish; `get_booking`, `list_customer_bookings`, `booking_status()` |
| 10 | `marketplace_retire_legacy` | 11 | Re-key `reviews`; drop the legacy tables and SQL functions, in its own PR after the switch is live |

### 4.8 Renter date changes (decided 5 Dec 2026)

Mark's rule: the renter asks for new dates from their Moto Mangos account. If the same product is free for the new dates, the change is made at once at the Moto Mangos price. If not, it becomes a request the shop accepts or declines, like a booking request. The fee is worked out on the booking as it stands when it is charged. Shop members cannot change a Moto Mangos order's dates directly; only this path can.

**Where it lives.**
- **`marketplace_api.change_booking_dates(tenant, order, account, dates, charges)`**, server only, like the rest of the schema. It is called only by `changeBookingDates()` in `@mango/booking`, which works like `bookOnline()`. It reads availability and pricing for the new dates, prices them with `quote()` on the `marketplace` channel and re-decides the coupon. It plans the booked charges and the fee lines (§3.3, §3.4) with **the rule copied into the fee record** (§3.1), and the addition charges below. It shows the renter the new total and fee before the call. The static entry test covers it.
- **`marketplace_api.withdraw_date_change(tenant, order, account)`**: the renter takes back a pending change.
- **`platform.accept_date_change(tenant, order)`** and **`platform.decline_date_change(tenant, order, reason)`**: the shop's answers, through `order_caller()`'s `request` rule, beside `accept_request`.

**Checks**, each made before any lock and again under the order's row:
- the account owns the order (`not_allowed`); the order is a Moto Mangos order, `booked` (a booking request can't change dates) and with nothing picked up (`not_changeable`);
- **the fee has not been charged**: the fee record's status is `awaiting_shop` or `scheduled`; **`due` or any later status answers `fee_charged`**;
- **the cancel cut-off has not passed** (3 calendar days before the booking's pickup as it stands, at the pickup's clock time, by `clock_timestamp()`; else `past_cutoff`);
- **no charge the change would replace holds money** (decided 5 Dec 2026, with Q27): a payment, a deposit or applied credit allocated to any booked charge, or to a per-day addition charge, answers **`booking_has_money`**. The renter is told in plain words: "This booking already has a payment on it, so its dates can't be changed here. Cancel it and book again, or ask the shop to change it.";
- the new dates are the same product at the same place (a different product or place is a cancel and a new booking), and pass the booking rules (`outside_hours`, `too_short`, `too_soon`, as `create_booking`).

The `fee_charged` and `past_cutoff` refusals tell the renter to ask the shop, which may extend after pickup or cancel (Mark, 5 Dec 2026).

**Addition charges for per-day extras.** A per-day extra the shop added (`add_to_order`, an `addition` charge) is re-worked for the new length. It keeps the per-day price in its snapshot: the store price, with any staff price change it carried. `changeBookingDates()` plans it, `store_charges()` checks it as any staff charge, and it carries no fee. An addition priced once per booking is untouched.

**Automatic, when the same product is free and the shop allows it.** The shop's `marketplace_auto_date_changes` (default on, decided 5 Dec 2026) is read under the order's row; off, the call goes straight to a request (below), even when the product is free. One transaction, in the order functions' pattern (the as-built `change_rental_dates` core, with the Moto Mangos refusal lifted only under the transaction-local marker `platform.changing_dates`):
1. **Units are chosen before any lock, in one pass**, as `change_rental_dates` does: each rental keeps its own unit when it is free for the new dates, otherwise a free unit of the same product and place is picked.
2. Product-and-location locks from the order's live reservations, plus the same product's for the new dates, sorted once. Unit locks for the chosen units. **Each chosen unit is checked again under its lock**: still free, still the product and place its reservation names, and not on the order at an overlapping or touching time (`try_again` if not).
3. The order's row, after the unit locks. Settle a run-out hold or a request past its deadline (kept). Read again (`try_again` if anything moved). The checks above are made again under the row.
4. Unit rows, product rows, **listing rows** (the cap for the new dates, leaving out the order's own reservations, which the change replaces), the coupon row (uses counted again under it).
5. Rentals (new dates), reservations (the same rows moved to the new dates), blocks (moved; `unit_blocks_no_overlap` has the last word).
6. Charges: the booked charges voided under `platform.changing_dates` and written again for the new dates, with new fee lines; per-day addition charges replaced as above. Then the fee record row: base, fee, and `charge_at` worked again from the new pickup, with the record's own `rate_bp`, `minimum` and `rounding`. Then the outbox (`booking.dates_changed`). The deferred fee-sum check holds at commit.

If the change can't be made at once only for want of a unit or room under the instant cap, it becomes a request (below) in the same call. Any other refusal answers with nothing written, and the booking stands.

**A request, when it isn't free.**
- **What is written.**
  - An `order_date_changes` row with status `pending`, holding:
    - the planned charges, base and fee (the price the renter agreed to);
    - **the order's fingerprint** (see Accept, below);
    - `expires_at`, worked out as a booking request's deadline: within opening hours, and never after the earliest of the original pickup, the new pickup, **the booking's cancel cut-off and the fee record's `charge_at`**. So a pending change can't outlive either (decided 5 Dec 2026).
  - One `order_date_change_rentals` row per rental: product, place, new period.
  - **No reservation** (decided 5 Dec 2026).
- **Units and the cap.**
  - The original reservations keep their blocks: **the booking as it stands holds its units until the change is accepted.** The pending change **holds no unit**.
  - Its `order_date_change_rentals` rows **count against the listing's `request_units` for the new dates, under the listing row**, the same count as booking requests. `marketplace_peaks()` reads them from that table while the change is `pending` and `expires_at > clock_timestamp()`.
  - **The request's check of the total cap leaves out the order's own original reservations**, as accept does: the change replaces them. Otherwise a one-day shift on a full listing would be refused because of its own booking.
  - If the request units for the new dates are full, the renter is told the new dates aren't available and nothing is written.
  - **A listing with `request_units = 0` refuses every change that isn't free** (`unavailable`). With the shop's setting off, it refuses every change.
  - One pending change per order: a second call is answered `change_pending` (withdraw first).
- **No existing reader changes.** A pending change writes no reservation and no rental, so everything that reads them today reads exactly the same: the board, the Gantt, the order page, the close job, `free_units`, `shortage_demand`, `availability()` and the hold sweep. Only `marketplace_peaks()` (the request cap) and the change's own screens read `order_date_change_rentals`.
- **Accept** (`platform.accept_date_change`).
  - **The fingerprint comes first**, under the order's row. It is a hash of the order's live rentals (product, place, dates), its non-void charges and their lines, worked by one `platform_private` function. Accept compares it with the one stored at request.
  - **Any difference answers `try_again`**, with nothing written. That covers an `add_to_order`, an extension, a coupon swap, or anything else that changed the order's rentals, charges or lines since the renter asked. A unit assignment alone does not count: accept chooses units again.
  - **A payment is not in the fingerprint** (it holds no allocations). A payment, deposit or credit applied since the request is caught by the checks accept runs again under the order's row, and answers **`booking_has_money`**, not `try_again`.
  - The screen then says the booking changed since the renter asked. The shop may decline, and the renter may withdraw and ask again at the new price.
  - With the fingerprint unchanged, accept runs as the automatic path, using the stored planned charges and fee.
  - **Its cap check counts only the total cap** (`instant_units + request_units`), not the instant cap, because the shop has approved it (decided 5 Dec 2026). The count leaves out the order's own original reservations and its own pending change.
  - The original reservations move to the new dates with blocks, and the change is set `accepted`. Event: `booking.date_change_accepted`.
  - If no unit is free at accept: `unavailable`, nothing written, Decline offered.
- **Decline, withdraw or expiry.** The change is set `declined`, `withdrawn` or `expired`. **The original booking stands, unchanged**: its dates, units, charges, fee lines and fee record are untouched. Event: `booking.date_change_declined` / `withdrawn` / `expired`. Each takes the order's row and the change's row only: there is nothing to release but a count.
- **A cancel ends it.** These all set any pending change `cancelled`: `cancel_booking`, a shop cancel, `cancel_unpaid_booking`, a `duplicate_unpaid` cancel and a no-show. The cancel core does it under the order's row, before the order's charges are voided. The `booking.cancelled` event covers it; it has no event of its own.
- **Past its deadline, by the clock.**
  - Judged by the clock: `marketplace_peaks()` stops counting it at `expires_at`, `booking_status()` shows the booking unchanged, and `accept_date_change` refuses it.
  - The next order function that takes the order's row settles it. `settle_order_request()` covers both kinds; it takes no coupon row, and here nothing but the change's row. `expire_requests()` also settles it, under the order's row.
  - **The fee rails** settle a pending change as `expired` under the order's row before they charge, in case the fee is charged before `charge_at`.

**Lock order.** No new class: every step above is in the global order. The fee record row is taken after the charges (class 3.9) and **always after the order's row**. That is the rule for every writer of `marketplace_fees`: `create_booking` (insert), the date change, `set_fee_status`, and Phase 7 stage 10's fee rails, which take the order's row `for no key update` before they read the fee to charge it. So a fee charge and a date change take turns at the order's row: whichever comes second sees the other's result (`fee_charged`, or the new fee).

**What the shop sees.** On the board and the order page: "Date change requested: [old] → [new], answer by [time]", Accept / Decline. An automatic change is shown in History with its new fee and "changed by the renter". Shop members have no date-change control on a Moto Mangos order (§5.2).

## 5. RLS and who may do what

### 5.1 Who calls

- **`marketplace_api` is the server's only** (§4.1's grant test and Data API test). The marketplace server reaches it through `bookOnline()` and the `lib/data` adapter, on the service path of neon-move-plan §8a point 7.
- **A shop member's answer to a request** goes through `platform.accept_request` / `decline_request` as the member, checked by `order_caller()`'s `request` rule. A Moto Mangos customer, also `authenticated`, is refused there because they hold no role in the shop.
- **The renter acts only through Moto Mangos** (point 3 (b)).
- **Staff screens call as the member** (§0), so the refusals below that bind the service role do not change what staff see.

### 5.2 What may be done on a Moto Mangos order

| Function | As built: members / server | 3M | Fee |
| --- | --- | --- | --- |
| `accept_request`, `decline_request`, `accept_date_change`, `decline_date_change` | New | Members (`request` rule) and the server | Request declined: not charged or refunded; date change declined: unchanged |
| `cancel_order` | Server only (members `not_allowed`) | Members too, with a reason from a list, **always recorded `cancelled_by = shop`**; the server for the customer (`cancel_booking`) and the system (`cancel_unpaid_booking`) | Per §3.6 |
| No-show | From pickup plus the no-show wait (built) | Unchanged | Kept |
| `save_order`, `change_rental_dates`, `swap_order_coupon` | Members refused (`channel`); server allowed | **Refused for everyone**, `marketplace_order`. **Dates change only through the renter's path** (§4.8): `change_booking_dates`, and the shop's `accept_date_change` / `decline_date_change` for a date-change request | A renter's date change before the fee is charged re-works it |
| `cancel_rental` | Members refused (`cancel`); server allowed | **Refused for everyone**, `marketplace_order` | — |
| `unreserve_order` | Members refused; server allowed | **Refused for everyone**, `marketplace_order` | — |
| `restore_order` | Members refused (`cancel`); server allowed | **Refused for everyone** (a restored Moto Mangos order would need its fee and fee record brought back): `marketplace_order` (decided 5 Dec 2026) | — |
| `add_to_order` | Members and server (`work`) | Allowed as an `addition` charge only; never replacing a booked charge | None on the addition |
| `assign_order_units` | Members | Unchanged | — |
| `pick_up`, `return_rental` | Members and server | Unchanged (the server's pick-up is the booking-code check of Phase 5) | Events |
| `extend_rental`, `swap_rental_unit`, `return_early`, `edit_return_time` | Members and server | Unchanged; a swap on a long rental carries the fee line (§3.4); an early return refunds per the shop's own settings, with no fee adjustment (§3.6) | Untouched; new charges carry no fee |
| `revert_pickup`, `revert_return` | Members only, with `staff_can_revert` | Unchanged, each with its event (§4.6) (decided 5 Dec 2026) | Untouched |
| A staff price change | On charges written by a call; a ratio ≤ 100% (F10) | Unchanged: it cannot raise a price, and it never reaches a booked charge, so point 10's "no upward override" already holds. A test pins it on a Moto Mangos order | — |
| Payments, refunds, write-offs, archive | As any order | Unchanged | — |

The `marketplace_order` refusals bind **the service role too**, so no server code (a script, a future API) can re-price a fee-line charge. They are checked in each function before any lock, and again under the order's row.

### 5.3 Tables

| Table | Select | Write |
| --- | --- | --- |
| `markets`, `shop_boosts`, `shop_slug_history` | Public read where the marketplace needs it (as `stations`) | Marketplace admin functions |
| `marketplace_fees` | Service role only | `create_booking` (insert); marketplace functions (status) |
| `marketplace_events` | Service role only | Triggers (insert); the claim and finish functions |
| `marketplace_booking_contacts` | Service role only | `create_booking` (insert); the release (read); `purge_marketplace_contacts()` (delete) |
| `order_date_changes`, `order_date_change_rentals` | Nobody signed in directly; shown through `order_view` and the board to owner, manager, staff | The date-change functions; the cancel core (`cancelled`) |
| `orders.request_*`, `marketplace_fee_status` | As `orders` (owner, manager, staff) | Functions only |

Mechanics and drivers see a Moto Mangos booking on the board and timeline with no customer and no money. The shop sees a renter's name and nationality on a pending request and before the fee is paid; phone and email only once the fee is paid and the cancel cut-off has passed (§4.4).

## 6. Neon

- **The service path.** `marketplace_api` is either an exposed schema on the Data API, set through Neon's API, or reached over the direct pooled connection with `set local role service_role` (neon-move-plan §8a point 7; decided 5 Dec 2026, §1.3). Either way, §4.1's Data API test proves `anon` and `authenticated` are refused.
- **Schema cache** refreshed after every migration run.
- **Users.** `marketplace_account_id` is our own users table's id, a plain id with no foreign key.
- **Jobs.** `expire_requests()`, the orphan-customer job, `release_marketplace_contacts()` (every 15 minutes) and `purge_marketplace_contacts()` (daily) run SQL on live's pg_cron and on no schedule on staging, and are safe when they do not run: a request or date change past its deadline is already judged by the clock (§4.3, §4.8), contacts are released later, and a purge only waits.
- **Price trust.** After the move, functions that write prices are callable only through the server's login (neon-move-plan §8); Moto Mangos bookings are always the server's.
- **No new extension**, no Realtime, no `pg_net`, no Edge Functions, no `auth` schema.

## 7. Lock order

No new lock class. Every write below follows root `CLAUDE.md`'s global order, each class sorted, never going back.

### 7.1 Who takes what

| Writer | 1 | 2 | 3 (rows, in order) |
| --- | --- | --- | --- |
| `save_marketplace_customer` | None | None | the customer's row (insert, or `for no key update`) only; its own transaction |
| `create_booking` (`hold`, `reserve`) | All its products, sorted | Picked units | units `for key share`, products `for share`, listings `for no key update` (the cap; the ready count for "ride today"), coupon, customer `for key share`, order insert, rentals, reservations, blocks, charges and lines (fee lines among them), redemption, fee record insert, outbox, counter |
| `create_booking` (`request`) | All its products, sorted | None | products `for share`, listings `for no key update`, coupon, customer `for key share`, order insert, rentals, reservations `requested`, charges and lines, redemption, fee record, outbox, counter |
| `platform.accept_request` | From the order's reservations | Units picked, per attempt | the order's row **inside the attempt, after its unit locks**; settle a request past its deadline (kept); units, products, listings (cap without the order's own rows), coupon, rentals, reservations, blocks, outbox |
| `platform.decline_request`, `cancel_booking`, `cancel_unpaid_booking`, shop cancel | From the order's reservations | Its units | As `cancel_order`, plus the outbox |
| `expire_requests()` | **All the batch's products, sorted once** (booking requests; a date change needs none) | None | per order: the order's row `skip locked`, read again, `settle_order_request()`: rentals, reservations, charges (void), the date change's row, outbox. **No coupon row**: the use is given back by `release_coupon_use()` |
| Any order function on a Moto Mangos order | As built | As built | the order's row, then `settle_order_request()` if the request is past its deadline, before anything else under the row |
| `set_fee_status` | None | None | the order's row `for no key update`; on release, the customer's row `for no key update` (class 3.6); then the fee record (class 3.9); then the contacts row |
| `change_booking_dates` (automatic), `platform.accept_date_change` | From the order's reservations + the new dates' product and place | **Chosen before the locks in one pass**, checked again under them | the order's row after the unit locks; settle; (accept: the fingerprint); units, products, listings (automatic: the instant cap; accept: **the total cap only**; both without the order's own rows), coupon, rentals, reservations, blocks, charges (void under `platform.changing_dates`, then new), fee record, the change's row, outbox |
| `change_booking_dates` (as a request) | The new dates' product and place | None | the order's row, products `for share`, listings (request cap), `order_date_changes` and `order_date_change_rentals` inserts, outbox. No reservation |
| `decline_date_change`, `withdraw_date_change` | None | None | the order's row, the change's row, outbox |
| `release_marketplace_contacts()` | None | None | per order: the order's row `skip locked`, then the customer's row `for no key update` |
| Phase 7 stage 10's fee rails (recorded here for them) | None | None | the order's row `for no key update` first; a pending date change settled `expired`; then the fee record |
| `purge_marketplace_contacts()` | None | None | contacts rows only, deleted `skip locked` |
| `claim_marketplace_events`, `finish_marketplace_event` | None | None | outbox rows only, `for update skip locked` |
| Orphan-customer job | None | None | customer rows `for update skip locked`, deleted if still orderless |
| `save_listing()`, a vehicle leaving | As built | | product's row, then its listing's row |

### 7.2 Notes

- **The request cap is counted under the listing row**, as the instant cap is; two requests for the last request unit take turns there.
- **Settling a request or date change past its deadline takes no lock beyond the order's row the calling function holds:** it releases no block (a requested reservation has none; a pending date change has no reservation) and **takes no coupon row**, as `settle_order_hold()` takes none: the use is given back by `release_coupon_use()` only. A coupon row there could not be taken in id order beside the caller's own, and none is needed: `coupon_uses()` stopped counting the use at the deadline.
- **Events are inserts of new rows** and add no wait. **The fee record is not insert-only:** `create_booking` inserts it, and `set_fee_status`, a renter's date change and the fee rails update it, each after the order's row (class 3.9). `set_fee_status` takes the customer's row (class 3.6) before the fee record when it releases contacts.
- **The deferred fee-sum check** reads the order's lines at commit and takes no lock.
- **`lock_timeout = '6s'`** on every new function that waits; callers answer `try_again` for `55P03`, `57014`, `40P01`.
- The static lock-strength and reviewed-writers tests gain every new function; `create_booking`, `accept_request`, `decline_request`, `cancel_unpaid_booking`, `change_booking_dates`, `accept_date_change` and the settlement join `charge-writers.test.ts`.

## 8. Build stages

One PR each. Migrations stay local until Mark says otherwise; staging as each merges, on his word; live only from `main`, after the cutover. Model terms as in phase-3-plan §8.

| # | Stage | Migration | Model | Accept tests |
| --- | --- | --- | --- | --- |
| 0 | **The contract** | None | Opus + Fable check | `lib/data/types.ts` corrected (`NewBooking.payment` without `fee` and `"THB"`; `Booking` with `feeBase`, `fee`, `requestExpiresAt`; minor units); INTEGRATION §1, §2, §3.12, §3.13, §5; marketplace `CLAUDE.md`'s fee; BUILD_PLAN Phases 4 and 5 marked replaced; **the list of intended search differences** agreed with Mark before stage 3 |
| 1 | **Markets and minor units** | 1 | Opus + Fable check | A THB shop in a JPY market can't be listed; `market_id` for every seeded location; the referral pass-down as a pure function; the marketplace's money in minor units, PROGRESS's AS list gone from customer code; search prices on the seed = today's × 100; the markets checks (`fee_minimum` below 0, or not a whole unit with `fee_rounding = unit`, refused; `checkout_hold_minutes` outside 5 to 60 refused); isolation and default-grants for `markets` |
| 2 | **Channel pricing** | 2 | Fable build | `quote()` store price for `walk_in`/`booking_page`, Moto Mangos price for `marketplace`; no Moto Mangos list → same total; snapshot names channel and list; Phase 2's pricer properties hold for the Moto Mangos list; the price table screen at 375 and 1280 px, English and Thai |
| 3 | **`marketplace_api` reads** | 3 | Opus build + Fable review | **The schema grant test** (every function, `service_role` only) and **the Data API test** (`anon`, a customer, a member refused); unlisted, unapproved or suspended shops invisible; search on the seed equal to legacy **except the agreed list**; search sorted by price after `quote()` per candidate equals a sort of individually quoted listings; **response time: a Bangkok search over the seed (50 listings, 3 shops) answers within 800 ms at the 95th percentile, measured from the server, `quote()` and sort included**; signals per INTEGRATION §3.10, `null` with no requests; **price parity** per listing right on seeded Moto Mangos and store lists, and a "best deal" sort over the seed puts a parity shop ahead of an equal one priced above its store price; isolation and default-grants for `shop_boosts` |
| 4a | **The fee rule and the fee lines** (gate: **K2 answered**) | 4 | Fable build | `bookingFee` as a pure function: every row of §3.1's table, a JPY and a USD shop, the cap at the base rounded down, VAT on top with a non-whole base; never above the base, never below the minimum unless the base is; **way A:** `store_charges()` takes the fee lines on a Moto Mangos booking charge (VAT on top ฿1,000 + ฿70 → total ฿970, group ฿970/฿906.54/฿63.46; inclusive ฿1,070 → ฿963/฿900.00/฿63.00), a payment's `paymentVat` within one minor unit of the group's VAT per group and the figure printed; **a fee line stored gross on a VAT-on-top charge**, the fee-sum check on gross; the rounding remainder on the largest group; refuses a fee line on another channel, from a member, with a rental, product or price change, or on a later charge; **the swap copy:** `swap_rental_unit` on a long Moto Mangos rental, called as a member, gets its fee lines copied onto the replacement by the database with the same total fee; a fee line in the caller's input on a replacement refused; the copy made by `store_charges()` at insert, after the void; a cheaper bike's replacement takes what its groups can and the remainder lands only on later booked charges replaced in the same call, in due order, no group below 0, the fee-sum check holding; a later charge holding money left exactly as it was; a remainder no replaced charge can take (also when the only later charges hold money) refuses the swap (`fee_not_carried`, nothing written); **or way B's** ledger kind tests; **the guard:** voiding a fee-line charge outside `platform.voiding_order` and `platform.carrying_fee` refused, a replacement with different fee lines refused at commit, the deferred fee-sum check refuses an order whose fee lines don't equal its record |
| 4b | **`create_booking`** | 5 | Fable build | The database reads the rule from the location's market (a caller's different rule ignored; a location with no market `not_listed`); a fee that doesn't match refused; booking total = what the shop collects; a 90-day booking's fee over all booked months, placed per §3.4, no group below 0; refused booking writes neither order nor fee record; idempotent repeat; **two parallel bookings for the last bike, one success** (3 shops × 30 rounds, 0 deadlocks); hold, confirm, confirm after expiry; "ride today" lowers the ready count, two at once for the last ready unit give one; account id not matching the customer refused; static entry test extended; customer: one per account and shop, two at once give one row, archived → `customer_archived` with no raise, an orphan hidden and deleted after 24 hours, not deleted once it has an order or was edited by the shop; contacts not in audit; **contacts held apart**: after a booking the shop's customer row has no phone, email or LINE id and a member's direct `select` on `customers` shows none; `set_fee_status('paid')` after the cut-off releases them, before the cut-off the job releases them once it passes, a booking cancelled first never releases them, release fills only empty fields and keeps what the shop typed, a repeat renter's earlier-released contacts shown at once, `purge_marketplace_contacts()` deletes the row after release, after the fee ends, or a day after the order ends; `set_fee_status`'s lock order (order, customer, fee record) pinned; isolation and default-grants for `marketplace_fees` and `marketplace_booking_contacts` |
| 5 | **Request-to-book** | 6 | Fable build (decided) | Deadline as a pure function (DST, made while closed, capped at pickup); two requests for the last request unit: one `cap_reached`; **accepting the last request unit succeeds** (own rows out of the cap); a request doesn't lower the free count, and the sweep, `free_units`, `shortage_demand` ignore it; **a request past its deadline not yet swept: not counted by `marketplace_peaks()`, its coupon use not counted, `booking_status()` `expired`, accept refused, and the next order function settles it and keeps the settlement**; **`settle_order_request()` takes no coupon row** (lock test) and the use is given back; `marketplace_peaks()` and `coupon_uses()` are `volatile`; accept vs an instant booking of the last unit; accept vs `expire_requests()` at the same instant; `expire_requests()` over a batch takes all product locks before any row (lock-order test) and two runs at once give no deadlock |
| 6 | **Moto Mangos order rules** | 7 | Opus build + Fable review and re-check (decided) | Every row of §5.2's table for members **and the server**; `restore_order` refused for everyone; a member's cancel only with a listed reason, recorded `shop`; `fee_unpaid` only through `cancel_unpaid_booking`, `duplicate_unpaid` only by the system's after-check, `declined` only by the shop; `cancel_booking` and `get_booking` with another account's id refused; customer's cancel vs the shop's pick-up at the same instant; a staff price change on a Moto Mangos order never raises a price; `set_fee_status` refuses a non-Moto Mangos order and an unknown value; the fee record unchanged after every allowed edit; a swap on a long rental carries the fee line and the fee-sum check holds |
| 6b | **Renter date changes** | 8 | Opus build + Fable review and re-check (decided) | Automatic change when the same product is free: dates, units (own unit kept when free), charges and fee lines re-worked at the Moto Mangos price, fee record's base, fee and `charge_at` updated, the deferred fee-sum check holds; **not free → a request** holding no unit, counted against `request_units` for the new dates; request units full → refused, nothing written; **decline, withdraw and expiry leave the original booking exactly as it was** (dates, units, charges, fee lines, fee record, byte for byte); accept moves the booking, its own rows left out of the cap; a change past its deadline not counted and refused, settled by the next order function; refused for another account, a different product or place, after pickup, with a change already pending, once the fee is charged (`fee_charged`) and once the cancel cut-off has passed (`past_cutoff`, at the boundary minute); a pending change expiring at the cut-off or at `charge_at`, whichever is sooner, and settled by the fee rails before a charge; the shop setting off: a free product still becomes a request; the setting changed while a change is in flight (read under the order's row); a member's direct date change still `marketplace_order`; **fee status `due` answers `fee_charged`**; **a booked charge or a per-day addition charge holding money (a payment, a deposit, applied credit) answers `booking_has_money` with the plain words**, and the booking is untouched; **accept counts only the total cap**: instant units full with room in the total accepted, the total full refused; **a cancel, shop cancel, `cancel_unpaid_booking` and no-show each set a pending change `cancelled`**; **accept after an `add_to_order` or an extension since the request answers `try_again`**, after a unit assignment alone does not; **accept after a payment since the request answers `booking_has_money`** (the fingerprint unchanged); **a request for a one-day shift on a full listing is accepted as a request**, its own original reservations left out of the total cap; **a member's availability read works while a date change is pending** (`marketplace_peaks()` `security definer`); a per-day extra's addition charge re-worked for the new length, a once-per-booking extra untouched; the fee re-worked with the record's rate, minimum and rounding after the market's rule has changed; a listing with `request_units = 0` refuses every non-free change; **a pending change writes no reservation and no rental**: the board, the Gantt, the order page and the close job give the same output with and without it (no existing reader of rentals or reservations changes; only `marketplace_peaks()` reads `order_date_change_rentals`); **races:** an automatic change against another booking of the new dates (one wins, the loser's answer clean); a change freeing its old dates against a booking of those dates (the booking gets them only after the change commits; never both); accept against another booking of the new dates; accept against `expire_requests()` and against withdraw; a change against the fee rails charging the fee (one waits at the order's row; the second sees `fee_charged` or the new fee); a change against `cancel_booking`; a pending change against a shop cancel and a no-show; accept against `add_to_order`; two changes at once on one order (one `change_pending` or `try_again`) |
| 7 | **Events and the renter's status** | 9 | **Opus build + Fable review and re-check** (triggers on `orders`, `rentals`, `reservations`) | One test per arrow of INTEGRATION §5; each transition, reverts included, gives its one event with who, reason and the platform's time; an event processed twice acts once; **two drainers at once keep each order's events in order** and never both hold one order; a failed event leaves its order's later events unprocessed until the lease ends; a cancel one minute either side of the 72-hour cut-off in a DST zone gives the right outcome; isolation and default-grants for `marketplace_events` |
| 8 | **The adapter switch and the booking link** | None | Opus + Fable check | Every `lib/data` function reads `marketplace_api`, nothing reads a legacy table (revoke test); checkout and My bookings end to end **with the fee simulated**: the fee record is written as in production with status `scheduled` (or `due` inside 3 days), no provider is called, and a preview-only server action (behind an environment flag that production never sets) moves it to `paid` through `set_fee_status`; `BOOKING_ENABLED` on in previews only; `/shops/<slug>` and its redirect; the off state; the link's fee as through search; a slug change as decided (§1.3); Playwright 375 and 1280 px |
| 9 | **Platform screens** | None | Opus + Fable check | Badge; Requests tab with countdown, Accept and Decline (staff yes, mechanic no); fee status and "collect" on the order page; the booking link card for owners and managers of a listed shop; actions hidden per §5.2 with the database's refusal in words; contacts on a pending request as decided (§1.3); 375 and 1280 px, English and Thai |
| 10 | **Abuse guard and the checkout hold** | None, or small | Opus + Fable check | Two overlapping bookings at two shops at once: at most one stays, the other cancelled `system`/`duplicate_unpaid` with nothing charged; the hold length (decided 5 Dec 2026, §1.3) |
| 11 | **Legacy tables** | 10 | Opus build + Fable check; Mark runs the counts on live | Counts on live (read-only); reviews re-keyed keep their shop and booking; vendor screens, `current-db.ts`, legacy SQL functions removed |
| 12 | **Wrap-up** | None | Opus + Fable check | SPEC accept lines named in the suite; demo seed with Moto Mangos orders in every status; help articles (Fable checks fee and cancellation wording); doc edits (§13); PROGRESS |

Order: 0 (may start before the Neon cutover) → 1 → 2 → 3 → 4a (after K2) → 4b → 5 and 6 (either first) → 6b → 7 → 8 and 9 (either first) → 10 → 11 → 12. Stage 11's drop lands only after stage 8 is live and Mark says so.

## 9. Screens

| Screen | App | Who | What |
| --- | --- | --- | --- |
| **Checkout** | Marketplace | Signed-in customer | Breakdown: rental (Moto Mangos price), extras, delivery, discounts, "You pay ฿X to Moto Mangos now / at [date]. You pay ฿Y to [shop] at pickup", deposit apart; policies; request mode's "the shop answers by [time]" |
| **Booking page, My bookings** | Marketplace | Customer | Status from `booking_status()`, code, map, contacts once confirmed, Cancel with what happens to the fee |
| **Shop page via the booking link** | Marketplace | Anyone | From `marketplace_api`; the off state |
| **Today board › Requests** | Platform | Owner, manager, staff | Pending booking requests and date-change requests, countdown, customer (name and nationality; contacts only after release), Accept / Decline with a reason |
| **Order page** | Platform | Owner, manager, staff | Badge; fee status; the fee line(s) as "Moto Mangos booking fee (paid online)"; actions per §5.2 |
| **Product › Moto Mangos tab** | Platform | Owner, manager | "Use my store prices" or "Own Moto Mangos prices" with the price-list editor |
| **Settings › Moto Mangos** | Platform | Owner, manager | The booking link with a copy button; the switch "Make a renter's date change at once when the vehicle is free" (on by default) |

375 px for every staff screen; English and Thai together; Thai lines on Korn's list.

## 10. Tests with true concurrency

On gates (never `pg_sleep`), in THB (Bangkok), USD (New York, DST) and VND (Saigon), many rounds, exact outcomes, nothing half-written, deadlock count unchanged:

1. Two Moto Mangos bookings for the last instant unit; a Moto Mangos and a walk-in for the last unit.
2. Two requests for the last request unit; accept of the last request unit against a new request.
3. `accept_request` against an instant booking of the last unit; against `expire_requests()`; against `cancel_booking`; at the deadline instant.
4. Two `expire_requests()` runs over overlapping batches.
5. `cancel_booking` against `pick_up`.
6. Two bookings of one product at two places; `save_listing()` lowering the cap against a booking.
7. Two "ride today" bookings for the last ready unit.
8. `save_marketplace_customer` twice at once; against the orphan-customer job.
9. A Moto Mangos hold against the sweep at the expiry instant.
10. A swap on a Moto Mangos long rental against a payment on its later charge (the carried fee line and the credit routine).
11. Two event drainers.
12. A renter's date change against a booking of its new dates, against a booking of the dates it frees, against the fee being charged, against the cancel cut-off passing, accept against `add_to_order` and against a cancel, and two at once on one order (stage 6b).
13. `release_marketplace_contacts()` against `set_fee_status` for the same order.
14. Phase 3's races re-run with Moto Mangos orders in the mix.

Not truly testable: real fee charges and refunds (Phase 7 stage 10); a real Google Business Profile button (by hand once).

## 11. Risks

| Risk | Mitigation |
| --- | --- |
| 3M waits on Phase 3's end, the charge rules, the Neon move and now K2 | §0 gates; stage 0 starts before the cutover (decided); K2 asked now |
| The fee lines break settling, VAT or auto-archive | Built only once K2 is answered; way A keeps every as-built check; the guard and the deferred fee-sum check; the ledger invariants after every race round with Moto Mangos orders |
| A path re-prices a fee-line charge that nobody listed | The rule is in `order_charges_guard`, not in each function; the deferred check catches any write that leaves the fee lines wrong |
| A request past its deadline counted somewhere | Judged by the clock in `marketplace_peaks()`, `coupon_uses()` and `booking_status()`; every reader of `reservations` listed in stage 5 |
| `marketplace_api` opened to customers by a later grant | The schema-wide grant test fails on any grant but `service_role` |
| Search slower once prices are worked out per listing | Stage 3's response-time line, with `quote()` and the sort inside it |
| Events out of order or lost | Per-order claim with a lease; idempotent handling; reverts have their own events |
| A renter's contacts reach a shop too early | Held apart in a marketplace-owned table until the fee is paid and the cut-off has passed; never on the customer row before release |
| A date change and a fee charge cross | Both take the order's row first; the change refuses `fee_charged`; the deferred check holds the fee lines to the record |
| A declined date change disturbs the booking | The pending change holds no unit and writes no reservation or rental; tested byte for byte, and the board, Gantt, order page and close job tested unaffected |
| A swap leaves the fee lines wrong | The database copies them itself; no caller sends a fee amount; the deferred fee-sum check |
| Legacy rows lost at the drop | Count first, move what has rows, drop in its own PR after the switch |

## 12. Open points: questions for Mark

None. Mark answered draft 2's 23 questions, Q24 and Q25, and draft 4's Q26 to Q28 on 5 Dec 2026. They are in §1.3, with decision 23's new wording and his decisions on Fable's re-check.

Still with Korn, not with Mark: **K1** (the fee receipt) and **K2** (way A's VAT treatment, a gate for stage 4a).

## 13. Doc edits this plan will need (owner keeps the spec)

- `docs/phase-3-plan.md` §7: a pointer here, with F1 to F18 marked; decision 38's wording (fee lines carried over the booked charges, way A); **decision 23's "fixed at booking" amended**, in the wording Mark accepted on 5 Dec 2026: the fee is fixed at booking, except for a renter's date change made before the fee is charged.
- `docs/INTEGRATION.md`: §1 (fee record exception, `markets`, `shop_boosts`), §2, §3.12 (point 5; the database reads the rule from `markets`; `referralCode` on the fee record, decided 5 Dec 2026), §3.13 (outbox, reverts' events, `getBooking` with the account), §5. Stage 0.
- `docs/platform/SPEC.md`: Data model (`marketplace_fee_status`, `request_expires_at`, reservation state `requested`), build order (decided 5 Dec 2026, §1.3), the 3M accept line with "except the listed differences".
- `docs/marketplace/SPEC.md`: request reply window, PromptPay at booking, the fee breakdown with delivery, the fee's cap and rounding per market; **date changes from My bookings** (automatic when free, else a request); **early return: the fee is never refunded; unridden days are between renter and shop**; the shop sees contacts only after the fee is paid and the cut-off has passed (vendor booking detail).
- `docs/marketplace/BUILD_PLAN.md`: Phases 4 and 5 replaced by this plan and payments-design §9 stage 10.
- `apps/marketplace/CLAUDE.md`: the fee description.
- Root `CLAUDE.md`: lock-order lines for `create_booking`, `accept_request`, `expire_requests()`, the request cap and `settle_order_request()`; the fee-line guard beside `platform.voiding_order`.
- `docs/PROGRESS.md`: an entry per stage.

## 14. Changes since draft 1

| Fable finding | Change | Where |
| --- | --- | --- |
| **High 1:** the negative fee line breaks `store_charges()` (groups + `non_taxable` = total; `non_taxable` ≥ 0) for VAT shops | F17 added. §3.4 rewritten: way A (fee lines split over rate groups, every check holding, worked VAT-on-top and inclusive examples, payment VAT unchanged) and way B (a ledger kind). K2 made a gate for stage 4a | §2, §3.4, §8 (4a), Q18 |
| **High 2:** three paths re-price a fee-line charge | F18 added. The rule moved into `order_charges_guard` (void only under `platform.voiding_order`, or `platform.carrying_fee` with a replacement carrying the same fee lines), plus a deferred fee-sum check. A swap carries the fee line. `add_to_order` never replaces a booked charge. "Downward price change before pickup" dropped | §3.4, §5.2, §8 (4a, 6) |
| **High 3:** `accept_request`/`decline_request` can't be in `marketplace_api` and called as a member | Moved to `platform`, checked by `order_caller()`'s new `request` rule. `marketplace_api` server only, with a schema-wide grant test and a Data API test | §4.1, §5.1, §8 (3) |
| **High 4:** F10 wrong | F10 rewritten from the as-built callers. The `marketplace_order` refusals bind the service role. `restore_order` refused for everyone. A staff price change is a ratio ≤ 100% and never reaches a booked charge. The staff screens call as the member (checked: 43 session-client imports; the admin client only in `lib/outbox/store.ts`) | §0, §2, §5.2 |
| **High 5a:** a request past its deadline still counts and holds its coupon use | Judged by the clock in `marketplace_peaks()`, `coupon_uses()`, `booking_status()`, `accept_request`; settled by the next order function (`settle_order_request()`), kept | §4.2, §4.3, §7, §8 (5) |
| **High 5b:** `expire_requests()` goes back to product locks | All the batch's product locks sorted first, then rows `skip locked` | §4.3, §7.1 |
| **High 5c:** accept counts the order's own requested rows | The cap check leaves them out | §4.3, §8 (5) |
| Early return | Fable's "net of the fee share" beside the draft's | §3.4, Q10c |
| The fee check is circular | `create_booking` reads `rate_bp`, the minimum and the currency from the location's `markets` row. Settled, not asked | §3.3, §8 (4b) |
| VAT on top base; non-whole base at the cap | The base is the line amounts before VAT; the cap is the base rounded down to a whole unit | §3.1 |
| Events: reverts; ordering with two drainers | `booking.pickup_reverted`, `booking.return_reverted`; the drain claims per order with a lease | §4.6, §8 (7) |
| Customer: archived; account check; orphans | `customer_archived` with no raise; the account id checked against the row; orphans hidden and deleted after 24 hours; Q21, Q22 | §4.3, §4.4, §12 |
| Q1's gate; "fee simulated" | Bookings on after stage 10 and Phase 8's checkout; stage 8 defines the simulation | §1.2, §8 (8), Q1 |
| Missing scope | "Ride today" ready count; `cancel_unpaid_booking`; `get_booking` with the account id | §1.1, §4.1, §4.3, §8 (4b, 6) |
| Tests and stages | Isolation and default-grants per new table; the Data API test; stage 3's response-time line and price sort; stage 4 split into 4a and 4b; stage 7 to Opus build + Fable review and re-check | §4, §4.1, §8 |
| §12 | Fable's recommendations shown for Q1, Q6, Q10c, Q15, Q16, Q18 (Q6, Q15 and Q16 added after Mark relayed Fable's table: carried once High 2 is settled; a reason of its own for the automatic cancel, `duplicate_unpaid`; stages 6 and 7 Opus build + Fable review and re-check). New Q19 (whole-unit rounding in USD/EUR), Q20 (reverts and `restore_order`), Q21 (archived customer), Q22 (archiving blocks the renter), Q23 (contacts on a pending request). The fee rule read from `markets`: settled (§3.3) | §12 |

### 14.1 Changes in draft 3 (Mark's answers, 5 Dec 2026)

| Answer | Change | Where |
| --- | --- | --- |
| Q1 to Q9a, Q10a, Q11 to Q22 agreed as recommended (Q1 in Fable's version, Q15 with `duplicate_unpaid`, Q18 way A unless Korn objects, K2 still a gate) | Moved into §1.3 with the date; the sections they touched no longer say "proposed". Q19 adds `markets.fee_rounding` (`unit` or `minor`) and a minor-unit example; Q14 adds `markets.checkout_hold_minutes`; Q8 makes `fee_minimum` required with no default; Q21 and Q22 make the archived-customer refusal the rule | §1.3, §3.1, §3.2, §3.4, §4.2, §4.3, §4.4, §5.2, §8 |
| Q9b: ranking and "best deal" favour price parity | `get_shop_signals` gains price parity per listing; stage 3 tests it | §1.1, §4.1, §8 stage 3 |
| Q10b: date changes by the renter | Replaces "cancel and rebook". New §4.8: `marketplace_api.change_booking_dates` (automatic when the same product is free, at the Moto Mangos price), the date-change request (`order_date_changes`, requested reservations counted against `request_units`, no unit held, the booking holding its units meanwhile), `platform.accept_date_change` / `decline_date_change` (decline leaves the booking as it was), expiry by the clock; `order_charges_guard`'s `platform.changing_dates` path; the fee record re-worked before the fee is charged; every writer of `marketplace_fees` takes the order's row first; new stage 6b and migration 8 (events and legacy renumbered 9 and 10); races; new Q24 and Q25 | Summary, §1.1, §3.1, §3.4, §3.6, §4.2, §4.7, §4.8, §5.2, §7.1, §8, §10, §12 |
| Q10c: early return never changes or refunds the fee | Replaces both the draft's and Fable's versions. §3.6 rewritten (a table row and a paragraph on what the shop gives back under its own settings); §3.4's early-return paragraph cut down to "never touches a fee line" | §3.4, §3.6, §5.2 |
| Q23: contacts | Name and nationality until the fee is paid and the cut-off has passed; phone, email and LINE id held apart in `public.marketplace_booking_contacts` and released onto the customer row by `set_fee_status` or a 15-minute job. **Built in 3M**: the hiding half is required from the first booking, and the release is the same design | §1.1, §4.2, §4.4, §5.3, §7.1, §8 stage 4b, §9 |
| §12 | First held only Q24 (a date change after the fee is charged or the cut-off) and Q25 ("automatic when free" as a shop setting); both answered the same day (below), so §12 now has no question for Mark | §12 |
| §13 | Decision 23's "fixed at booking" amended for the renter's date change; marketplace SPEC lines for date changes, early return and contacts | §13 |
| Q24: refuse once the fee is charged or the cut-off has passed | In §1.3. §4.8 adds `past_cutoff` beside `fee_charged` (both read under the order's row); a pending change's `expires_at` is never after the cut-off or the fee's `charge_at`; the fee rails settle a pending change before they charge; `accept_date_change` checks both again; §3.6's row says "refused"; stage 6b and race 12 test it | §1.3, §3.6, §4.8, §8 stage 6b, §10 |
| Q25: "automatic when free" is a shop setting, on by default | In §1.3. `tenants.marketplace_auto_date_changes` (default true) in migration 8, read under the order's row; off makes every change a request; the switch in Settings › Moto Mangos (owner, manager); stage 6b tests it | §1.3, §4.2, §4.7, §4.8, §7.1, §8 stage 6b |
| Decision 23's wording accepted | In §1.3 and the fee rule's row: fixed at booking, except for a renter's date change made before the fee is charged; §13 gives the wording as accepted | §1.3, §13 |

### 14.2 Changes in draft 4 (Fable's re-check of draft 3, 5 Dec 2026)

Q24, Q25 and decision 23's wording were already recorded in `1e204f5` (§14.1); draft 4 keeps them.

| Re-check finding | Change | Where |
| --- | --- | --- |
| **High 1:** a swap can't carry the fee line under §3.4's rule, because members call `swap_rental_unit` and it writes the replacement charges itself | `replace_charges()` under `platform.carrying_fee` copies the voided charge's fee lines onto the replacement itself; a fee line in any caller's input on a replacement is refused. This is `store_charges()`'s second accepted case. A remainder the new charge can't take carries forward to later booked charges in due order, never taking a group below 0 (Mark). A remainder no later charge can take is new Q26. Stage 4a tests it | §1.3, §3.4, §8 stage 4a, §11, §12 |
| **High 2:** a date change on a booking with money on a booked charge | Refused, `booking_has_money`, with plain words (cancel, or arrange it with the shop) (Mark). An addition charge with money is new Q27. Stage 6b tests it | §1.3, §4.8, §8 stage 6b, §12 |
| **High 3:** `settle_order_request()` took a coupon row | It takes none, as `settle_order_hold()` takes none; the use is given back by `release_coupon_use()` only | §4.3, §7.1 (`expire_requests()`), §7.2, §8 stage 5 |
| **Medium 4:** which cap accept counts | The total cap only (`instant_units + request_units`) (Mark) | §1.3, §4.8, §7.1, §8 stage 6b |
| **Medium 5:** cancels, a changed order, per-day extras | A cancel, shop cancel, `cancel_unpaid_booking`, `duplicate_unpaid` and no-show set a pending change `cancelled` (new status). Accept compares the order's fingerprint and answers `try_again` if the order changed, `add_to_order` included. A per-day extra's addition charge is re-worked for the new length at its snapshot's price, with no fee | §4.2, §4.8, §5.3, §8 stage 6b, §10 |
| **Medium 6:** requested reservations for a pending change | None is written. New `order_date_change_rentals`, counted against the request cap by `marketplace_peaks()` while pending and not expired (Mark). No existing reader of rentals and reservations changes; stage 6b tests that the board, Gantt, order page and close job are unaffected. Decline and withdraw take no product lock | §1.3, §4.2, §4.7, §4.8, §7.1, §8 stage 6b, §11 |
| **Medium 7:** `set_fee_status`'s lock order; "the fee record is insert-only" | `set_fee_status` takes the customer's row (class 3.6) before the fee record (3.9). §7.2 now says that the fee record is updated by `set_fee_status`, the date change and the fee rails, each after the order's row | §4.4, §7.1, §7.2, §8 stage 4b |
| Low: VAT-on-top fee line | Stored gross (VAT inside) on every charge; the fee-sum check is on gross | §3.4, §8 stage 4a |
| Low: group VAT and `paymentVat` | They can differ by one minor unit per group; the invoice shows `paymentVat`; the test allows one minor unit | §3.4, §8 stage 4a |
| Low: rounding remainder | To the largest group (tie: first in group order), not the last | §3.4, §8 stage 4a |
| Low: the date change's fee rule | Re-worked with the record's copied `rate_bp`, `minimum` and new `rounding` column | §3.1, §3.5, §4.8 |
| Low: contacts | Release fills only empty fields; a repeat renter's earlier-released contacts show at once (both proposals, Q28); `purge_marketplace_contacts()` named; both contact jobs in §6 and migration 5 | §4.4, §4.7, §5.3, §6, §7.1, §8 stage 4b, §12 |
| Low: markets bounds | `fee_rate_bp` 0 to 10000; `fee_minimum` ≥ 0 and a whole unit with `fee_rounding = unit`; `checkout_hold_minutes` 5 to 60. Stage 1 tests them | §4.2, §8 stage 1 |
| Low: wording | `change_rental_dates` chooses units before the locks in one pass, checked again under them; `marketplace_peaks()` and `coupon_uses()` become `volatile`; `change_booking_dates` and `withdraw_date_change` take the tenant in §4.1; fee status `due` answers `fee_charged`; a listing with `request_units = 0` refuses every non-free change | §4.1, §4.3, §4.7, §4.8, §7.1, §8 |
| §12 | New Q26 (a swap remainder with nowhere to go), Q27 (an addition charge with money), Q28 (contacts: the shop's entries, repeat renters); all three answered the same day (below), so §12 has no question for Mark | §12 |
| Q26: refuse the swap (Mark, 5 Dec 2026) | In §1.3. §3.4: a remainder no later booked charge can take refuses the swap, `fee_not_carried`, nothing written; stage 4a tests it | §1.3, §3.4, §8 stage 4a |
| Q27: refuse with `booking_has_money` (Mark, 5 Dec 2026) | In §1.3. §4.8's money check covers a per-day addition charge too; stage 6b tests it | §1.3, §4.8, §8 stage 6b |
| Q28: release fills only empty fields; earlier-released contacts stay visible (Mark, 5 Dec 2026) | In §1.3. §4.4's two rules no longer say "proposal"; stage 4b tests both | §1.3, §4.4, §8 stage 4b |

**Fable's final pass on draft 4 (MERGE, with four wording fixes), 5 Dec 2026:**

| Fix | Change | Where |
| --- | --- | --- |
| `marketplace_peaks()` runs as the caller; members reach it through `availability()`; `order_date_change_rentals` has no grant to signed-in users | `marketplace_peaks()` re-created `security definer` with an empty search path in migration 8; stage 6b tests a member's availability read while a date change is pending | §4.2, §4.7, §8 stage 6b |
| The fingerprint holds no allocations | Kept as it is; accept after a payment answers `booking_has_money` from the re-run checks, not `try_again` | §4.8, §8 stage 6b |
| Where the swap's fee copy happens | In `store_charges()` as each replacement is inserted (`replace_charges()` voids first; amounts can't change after insert). A remainder lands only on charges replaced in the same call; a later charge with money stays as it is and the case falls to Q26's `fee_not_carried` | §3.4, §8 stage 4a |
| A date-change request counted its own booking in the total cap | The request's total-cap check leaves out the order's own original reservations, as accept does; stage 6b tests a one-day shift on a full listing | §4.8, §8 stage 6b |
