# Phase 3M plan: Moto Mangos on the platform's orders

**Draft 2, 5 Dec 2026.** Draft 1 (`77bd0ee`, PR 115) was critiqued by Fable. This draft applies every finding of that critique; where a finding needs Mark's decision, it is asked in §12. §14 lists each change and where it went. This is a plan only: no code, no migration, nothing applied anywhere, and no local stack started. Written from `main` at `5d5babf`: 81 migrations, all 81 on staging and none of Phase 3's on live. PR 113 (stage 11, the Gantt) was still open, and stage 12 (customer coupons and wrap-up) had not been opened yet. **Nothing in it is decided** except what it quotes as decided, with who decided and when. Each choice it makes is a proposal for Mark.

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
5. **The negative fee line does not fit `store_charges()`'s checks as built** (F17). How the charge's totals, rate groups and payment VAT hold with it depends on Korn's K2, so **K2 is a gate for stage 4a** (§3.4, Q18).
6. **A charge holding a fee line can be voided only by a whole-order void, or replaced by a charge carrying the same fee lines, which a deferred check proves at commit** (`order_charges_guard`, §3.4). Edits that would re-price such a charge are refused on Moto Mangos orders for everyone, the server included. `restore_order` is refused on Moto Mangos orders (§5).
7. **`accept_request` and `decline_request` live in `platform`**, checked through `order_caller()`. **`marketplace_api` is the server's only**, with one grant test over the whole schema and a Data API test (§4.1, §5.1).
8. **Phase 3's as-built changes have made parts of phase-3-plan §7 out of date** (§2, F1 to F18).
9. **Fourteen stages (0 to 12, with stage 4 split into 4a and 4b) and nine migrations** (§8).
10. **Taking the fee's money is not in 3M.** The fee rails are payments-design §9 stage 10, after 3M. Bookings stay off in production until those rails and Phase 8's checkout exist (Q1).

## 0. Starting point and dependencies

| What | State on `main` at `5d5babf` | 3M |
| --- | --- | --- |
| Orders, rentals, charges, lines, ledger, status machine, edits, rental changes, reads, jobs (Phase 3 stages 1 to 10 and follow-ups) | Built; migrations 1 to 12 on staging, 81/81; none on live | Used as they are; re-created only where §2 says |
| Phase 3 stage 11 (Gantt) and stage 12 (customer coupons, wrap-up) | PR 113 open; stage 12 not opened | Needed first: stage 12 brings the demo seed in every status and the coupon form |
| Charge rules (pickup-day and return-day) | Not planned (SPEC: "after Phase 3, before 3M") | Needed first, or Mark moves them after 3M (Q2) |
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
- **Events to the marketplace**, reverts included, drained per order by an app-side job.
- **Channel pricing** (change request 54, decided 1 Dec 2026).
- **Markets**, one currency per listed shop and market, and the referral switch per market.
- **Minor units in the marketplace**, and its Bangkok hard-codes removed.
- **The per-shop booking link** (decided 18 and 26 Nov 2026).
- **Ranking hooks**: signals from orders and `shop_boosts`; no billing.
- **Platform screens**: badge, Requests tab, fee status, "collect", the Moto Mangos price table, the booking link.
- **Legacy tables**: counted, moved, dropped after the switch.

Accept line (SPEC): **search results identical before and after on a seeded dataset, apart from a written list of intended differences** (3m-open-points point 16); **two parallel marketplace bookings for the last bike give one success.**

### 1.2 Left to later

| Where | Left there | Ready from 3M |
| --- | --- | --- |
| **Phase 7, stage 10** (payments-design §9) | Charging the fee (card saved, scheduled charge, PromptPay at booking, retries, the unpaid deadline's trigger, refunds, disputes), issuing the receipt and refund note | Fee record with `charge_at`, status, base, fee, receipt-number column; `feeWhenEnded`; `cancel_unpaid_booking` |
| **Phase 8** | The Moto Mangos checkout that takes the renter's card or PromptPay (with stage 10); delivery; the shop's own booking page | `create_booking` with `hold` and `confirm_order`; request mode for delivery |
| **Marketplace Phase 5b** | The referral program | `markets.referrals_enabled`, the code on the fee record (Q11) |
| **Phase 11 / vendor billing** | Featured placement billing, the quality threshold | `shop_boosts`, `get_shop_signals` |
| **Later, if asked** | A shop's cancel "at the customer's request" confirmed by the customer (point 3 (c)); full online payment to the shop | The cancel reasons |

### 1.3 Decided rules this plan carries in

| Rule | Decided | Where here |
| --- | --- | --- |
| Fee: 10% of everything booked through Moto Mangos at booking, for the whole booked length; extras and delivery count; never the deposit; later extensions and changes arranged with the shop carry no fee; half up to a whole unit; at least the currency's minimum (฿50 for THB); never more than its base; fixed at booking | Decisions 23 and 32 (19 Nov 2026); restated by Mark for this plan | §3 |
| A standard receipt from Mango Works for the fee, not a tax invoice | Decision 26; restated by Mark; Korn's confirmation still asked (K1) | §3.7, Q4 |
| A Moto Mangos order carries a negative `marketplace_fee` line, so it settles and auto-archives | Decision 38 (how the line meets VAT: K2, Q18) | §3.4 |
| The server works out the fee with the shared package; the database checks it | Mark, 26 Nov 2026 (point 5) | §3.3 |
| No-show on a Moto Mangos order only from pickup plus grace | Mark, 26 Nov 2026; built in stage 4 | §5 |
| Channel pricing; the renter pays the Moto Mangos price, also at the counter; no upward override at the counter | Mark, 1 Dec 2026 (point 10) | §3.2, §5 |
| Every Moto Mangos booking pays the fee, through the shop's own link too; a stable link per shop | Mark, 18 and 26 Nov 2026 (point 11) | Stage 8 |
| One fixed cancellation rule for Moto Mangos; a shop's cancellation-fee setting never applies | Payments-design decision 14 | §3.6 |
| Online hold runs out → `canceled`, reason `expired` | Decision 5 | §4.3 |

## 2. What phase-3-plan §7 says that the as-built has overtaken

phase-3-plan §7 was written on 19 Nov 2026, before Phase 3 was built. **None of these is fixed in §7 by this PR**; §13 proposes the edits.

| # | §7 says | As built, or decided since | Here |
| --- | --- | --- | --- |
| F1 | §7.2: "**customer upsert** by `(tenant, marketplace_account_id)`" at class 3.6, inside the booking | `create_order` takes an existing customer id and locks it **`for key share`** only; `save_customer()` takes its one row `for no key update`, "so the two never wait" (root `CLAUDE.md` lock order 3.6). An upsert inside the booking is a lock-order change | §4.4: saved in its own call first; Q5 |
| F2 | §7.2 lists one row order for every Moto Mangos write | It holds for a **new** order. An existing order (accepting a request) takes the order's row **inside each pick attempt, after that attempt's unit locks** (`reserve_existing`) | §7 |
| F3 | §7.2: requests "counted against `request_units` under the listing row" | `create_order` refuses `mode = request`; `marketplace_peaks()` counts reservations only, and a requested order has none; `reserve_existing` accepts only a `draft` or a run-out `new` | §4.2, §4.3, stage 5 |
| F4 | §7.2 and decision 38: the `booking` charge "with its negative `marketplace_fee` line" | `store_charges()` accepts the line kinds `period`, `extra`, `sale_item`, `fee`, `manual` and `credit` only; a `marketplace_fee` line is refused | §3.4, stage 4a |
| F5 | §7.3 assumes the fee line fits on the `booking` charge | Long rentals are split at booking into `booking` and `period` charges, and a fixed coupon is carried over them (Mark, 1 Dec 2026); the booking charge can be smaller than the fee | §3.4, Q6 |
| F6 | §7.3: the marketplace "**never passes a fee in**" | Replaced by Mark's decision of 26 Nov 2026 (point 5 (c)). INTEGRATION §3.12 still has the old wording | §3.3, stage 0 |
| F7 | §7.3: `fees.ts` changes are "Phase 8"; receipt to confirm with Korn "before Phase 8" | The fee rule moves into `@mango/core` in 3M; the fee is charged by payments-design stage 10, after 3M; Korn's K1 is needed before the first real fee | §3, stage 4a, Q4 |
| F8 | §7.1: `get_quote` knows one price | Channel pricing (Mark, 1 Dec 2026) | §3.2, stage 2 |
| F9 | §7.1 outbox; INTEGRATION §3.13: a **signed webhook** | Neon rules: no `pg_net`; jobs only queue. With one database there is no webhook | §4.6 |
| F10 | §7 has no rule for working a Moto Mangos order besides cancelling; phase-3-plan §3.9's last bullet: members call order functions "for `walk_in`, `phone` only" | **As built, members are refused on a Moto Mangos order** in `save_order`, `change_rental_dates` and `swap_order_coupon` (the `channel` rule), in `cancel_order`, `cancel_rental` and `restore_order` (the `cancel` rule) and in `unreserve_order` (its own online-channel refusal). **Members may** `pick_up`, `return_rental`, `add_to_order`, `extend_rental`, `swap_rental_unit`, `return_early` and `edit_return_time` on any channel (`status_caller` `work`), and the two reverts (members only, never the server, with `staff_can_revert`). **The server may call every one of them on a Moto Mangos order except the reverts**, `restore_order` included. **A staff price change cannot raise a price:** it is a ratio `price_change_num / price_change_den` with the numerator between 1 and the denominator (`order_lines_price_change_check`), so it only lowers a price or leaves it. **No function changes the price of a booked charge** (a change is made only when a charge is written). The staff screens call as the member, never as the service role (§0). Draft 1 had this wrong | §5, stage 6 |
| F11 | §7 says nothing on cancel reasons | `cancelled_by` is `customer`, `shop` or `system`; `orders_cancel_system_check` allows `system` **only with `expired`** | §4.2, stage 6 |
| F12 | §7.3 "never the deposit" | The deposit is its own column on the charge; only `booking` and `addition` charges carry one | §3.1 |
| F13 | `orders.marketplace_fee_status` (SPEC data model) | Not built | §4.2, stage 6 |
| F14 | §7 is written for Supabase | After the cutover `service_role` is our own role; a new exposed schema is set through Neon's API; `marketplace_account_id` is our own users table's id | §6, Q12 |
| F15 | §7 reads as if 3M follows Phase 3 directly | Phase 3 → charge rules → Neon move → 3M | §0 |
| F16 | §7.1: shops "listed and approved" | Since migration 1, approval no longer switches the listing on; listed and approved = enabled listing, approved catalog entry, active shop | §4.1 |
| F17 | §7.2 and decision 38 assume a negative line can sit in a charge | `store_charges()` requires the rate groups' gross plus `non_taxable` to equal the total, with `non_taxable` never below 0. With VAT on top (rental ฿1,000 + VAT ฿70, fee ฿100) the total is ฿970 against groups of ฿1,070, so the charge is refused. A VAT-inclusive shop is refused the same way | §3.4, Q18 |
| F18 | §7.3: the line is "voided with the charge on a cancellation" and nothing else touches it | `order_charges_guard` lets the edits void a charge without money and `replace_charges()` issue it again. Three paths would re-price a charge holding a fee line: `add_to_order` replacing charges before pickup; a swap on a long rental voiding and re-pricing later period charges (where a carried fee line sits); and draft 1's "downward price change before pickup", which no function does | §3.4, §5 |

Still true as written: §7.2's class order for a **new** order matches the as-built `create_order`; the line cap (200) and the idempotency key cover a Moto Mangos booking unchanged.

## 3. The fee

### 3.1 The rule

- **Base**: everything the booking makes at booking, before the fee: the rental after discounts and coupons, paid extras, and delivery (Phase 8), **for the whole booked length**. A 90-day booking's `booking` and `period` charges all count, with no 30-day cap. Items for sale bought with the booking count too *(inference: "everything booked"; Q7)*. **Never the deposit** (F12).
- **VAT:** the base is what the renter sees (decision 23):
  - **For a VAT-inclusive shop** it is the line amounts, which are the charges' totals.
  - **For a shop that adds VAT on top** it is **the line amounts before VAT**, not the charges' totals, which hold the VAT added.
  - A line not taxed is in the base as it is.
- **Fee** = 10% of the base, **rounded half up to a whole unit of the currency**. In minor units, with `u = 10^exponent` (ISO 4217) and `rate_bp = 1000`:

  `fee = floor((base × rate_bp + 5000 × u) ÷ (10000 × u)) × u`

  then `fee = max(fee, minimum)`, then **`fee = min(fee, floor(base ÷ u) × u)`**.
- **At least the market currency's minimum** (฿50 for THB).
- **Never more than its base.** The cap is the base **rounded down to a whole unit**, so the fee is always a whole unit and never above the base. This matters when the base is not a whole unit, which happens with VAT on top (lines before VAT can carry satang) or with a percentage discount. A base of ฿40.50 gives a fee of ฿40, not ฿40.50. A base under one whole unit gives a fee of 0 *(proposal; the rule as written does not say)*.
- **Fixed at booking.** Nothing done after the booking changes the fee or its lines (§3.4).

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
| JPY shop, ¥12,345 (exponent 0) | ¥12,345 | ¥1,234.5 | **¥1,235** (minimum: Q8) | ¥11,110 |
| USD shop, $45.50 | $45.50 | $4.55 | **$5** (half up to a whole dollar: Q19) | $40.50 |

### 3.2 Channel pricing feeds the base

The base is the **Moto Mangos price** (Mark, 1 Dec 2026). `quote()` takes the channel as an input; for `marketplace` it prices with the model's Moto Mangos price table when the shop has switched one on, else with the shop's own prices. There is no second pricer and no SQL copy.

**Proposed data shape (Q9):** a price list tied to the channel. `product_pricing` gains an optional `marketplace_price_list_id`, using the existing price-list structure (tiers, seasons), and `pricing_inputs()` takes the channel. The charge's snapshot records the channel and the list. An extension arranged with the shop is priced at the store price *(inference: "outside Moto Mangos"; Q10)*.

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

**How the line meets VAT is Korn's K2, and K2 is a gate for stage 4a** (Q18): no `store_charges()` change is built before the answer. Two ways, each written so the as-built checks still hold.

**Way A: the shop's sale is what the shop is paid** (decision 38 and payments-design §4.7's default). The fee lines reduce the shop's taxable sale.
- **Lines.** One `marketplace_fee` line per rate group (and one for the untaxed part, if any) on each charge the fee falls on. Each is negative, with no rental and no product. The fee is split over the charge's groups **in proportion to each group's gross**, the last group taking the rounding remainder. Each part's VAT is worked out as everywhere else, `gross × rate ÷ (10000 + rate)`, half up, and net = gross − VAT.
- **Rate groups.** Each group's gross, net and VAT are the sums of its lines, the negative fee part included. Because the fee is never above the base and is split in proportion, **every group stays 0 or above**, and `non_taxable` (after its own share of the fee) stays 0 or above. So "groups' gross + `non_taxable` = total" and "`non_taxable` ≥ 0" hold as built.
- **Total.** The charge's total is the sum of its lines: what the shop collects. Its tax total is the sum of the groups' VAT.
- **VAT on top**, rental ฿1,000 + ฿70 (7%), fee ฿100. The rental lines give a group of gross ฿1,070. The fee line's gross is −฿100: VAT −฿6.54 (100 × 700 ÷ 10700, half up) and net −฿93.46. The group becomes gross ฿970, net ฿906.54, VAT ฿63.46, and the total is ฿970.
- **VAT-inclusive**, rental ฿1,070, fee ฿107. The fee line has VAT −฿7.00 and net −฿100.00. The group becomes gross ฿963, net ฿900.00, VAT ฿63.00, and the total is ฿963.
- **Payment VAT.** The shop's payment of ฿970 (or ฿963) is allocated to the charge's groups by what each has open, as built. Its tax invoice (`paymentVat`, once on the payment's total per group) shows ฿63.46 (or ฿63.00). Nothing in the ledger changes.
- **`store_charges()` change** (stage 4a): it accepts `marketplace_fee` lines **only** on a `channel = marketplace` order, from the server, on charges written by `create_booking`, with negative amount and tax, no rental, no product and no price change. Booking and period lines stay 0 or above.
- **What Korn must confirm.** The renter's checkout shows ฿70 of VAT, while the shop's tax invoice shows ฿63.46. The fee itself carries no VAT, because Mango Works is not VAT-registered (K1).

**Way B: the shop's sale is the full amount, and the fee is a settlement** (the commission view payments-design §4.7 set aside). The charge keeps its full total (฿1,070) and has no fee line. The fee is a new ledger kind, `marketplace_fee`: source `system`, not money the shop received, allocated to the charge like a withholding, and in the balance like a payment. The shop's tax invoices then cover ฿1,070, of which it is paid ฿970 in money. This changes decision 38 and adds a ledger kind; it is shown so K2 can be answered either way.

**Placement on a long rental** (F5, Q6). Proposed: the fee goes on the booked charges **in due order, never taking a charge's group below 0**, the same carry rule Mark set for a fixed coupon on 1 Dec 2026. For a booking up to 30 days that is the `booking` charge alone.

**Fixed, and guarded in the database** (F18). `order_charges_guard` gains one rule. **A charge holding a `marketplace_fee` line can be voided only:**
- **under `platform.voiding_order`** (a whole-order void: a cancel, a decline, a request's expiry, an online hold run out), or
- **under `platform.carrying_fee`**, which only `replace_charges()` sets, and only when the same transaction inserts a replacement charge carrying **the same fee lines** (same total fee, split again over the new charge's groups by the rule above).

A **deferred constraint trigger** checks at commit that, for every Moto Mangos order not cancelled, the sum of its non-void `marketplace_fee` lines equals minus the fee record's `fee`. A cancelled order's must be 0.

Each path that would touch a fee-line charge:
- **`add_to_order` before pickup:** on a Moto Mangos order it only adds an `addition` charge; it never replaces a booked charge (refused for everyone, `marketplace_order`, if a call asks to replace).
- **A swap on a long rental** (`swap_rental_unit`, which re-issues later period charges): **the fee line is carried** onto the replacement charge unchanged in amount. A charge with money stays, with a difference beside it; the fee is untouched. The alternative, refusing a swap on a Moto Mangos long rental before its last booked month, is safer but strands a renter whose bike breaks down.
- **Price changes:** draft 1's "downward price change before pickup" is **dropped**: no function changes the price of a booked charge. A staff price change applies only to charges written after booking (extension, addition, swap), which carry no fee.
- **`cancel_rental`, `change_rental_dates`, `save_order`, `swap_order_coupon`, `unreserve_order`:** refused on a Moto Mangos order for everyone (§5).

**Early return** (Q10c). The rental is credited for its unused part (`unusedCharged`). The draft's reading: the fee stays fixed and the credit is worked out on the full price, so the shop bears the fee on unridden days. Fable recommends crediting **net of the fee's share** instead (the unused share of the period's amount less the same share of that period's fee lines).

### 3.5 The fee record (`public.marketplace_fees`)

Marketplace-owned (phase-3-plan §7.3; payments-design §4.3), **written by `create_booking` in the same transaction as the order** (point 6 (a)), as its last insert before the counter (class 3.9).

```text
marketplace_fees
  order_id        primary key; the order (same UUID; no cascade)
  tenant_id, market_id, currency
  base            bigint, minor units (§3.1)
  vat_included    boolean
  rate_bp, minimum                copied from the markets row the database read (§3.3)
  fee             bigint, minor units
  charge_at       3 calendar days before pickup at the pickup's clock time, shop's zone; at booking if sooner
  status          awaiting_shop | scheduled | due | paid | refunded | kept | not_charged   (fee-lifecycle.ts)
  referral_code, referral_partner_id   (Q11)
  receipt_number  empty until paid (Phase 7 stage 10)
  provider, provider_payment_ref, provider_refund_ref   (Phase 7 stage 10)
  created_at, updated_at
```

- **Ownership exception, recorded in INTEGRATION §1:** a platform function inserts into a marketplace-owned table; nothing else of the platform writes it.
- **Grants:** none to `anon` or `authenticated`; the service role reads; the marketplace's functions write. Isolation and `default-grants` tests (stage 4b).

### 3.6 The fee when a booking ends early

Unchanged from `feeWhenEnded` and payments-design §4.5. The platform reports and the marketplace decides: `booking.cancelled` carries `cancelled_by`, `cancel_reason`, `no_show` and the platform's cancel time.

| Event | Fee |
| --- | --- |
| Customer cancels more than 3 days (calendar, pickup's clock time) before pickup | Not charged, or refunded in full |
| Customer cancels within 3 days; no-show (after pickup plus grace) | Kept |
| Shop declines, request expires, shop cancels | Not charged, or refunded in full |
| Fee unpaid at the deadline (2 days before pickup) | `cancel_unpaid_booking` cancels it (`system`, `fee_unpaid`); nothing charged |

Every cancel voids the order's charges under `platform.voiding_order`, fee lines included.

### 3.7 The receipt

**A standard receipt from Mango Works (trading as Moto Mangos) for the fee, not a tax invoice** (decision 26, restated by Mark). Its content is payments-design §4.6's, with its own gapless number series. **3M builds** its data, the number column and the series (a marketplace-owned counter, taken last in the fee's payment transaction); **Phase 7 stage 10 issues it.** Korn (K1) confirms before the first real fee (Q4).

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
| `get_shop_signals(shops)` | Response rate, cancellation rate, counts, median reply minutes; `null` with no requests |
| `save_marketplace_customer(tenant, account, contact)` | §4.4 |
| `create_booking(…)` | §4.3 |
| `get_booking(order, account)`, `list_customer_bookings(account)` | **Take the account id** and answer only that account's orders; status by `booking_status()` (§4.5) |
| `cancel_booking(order, account, reason)` | Refuses another account's order |
| `cancel_unpaid_booking(order)` | The fee's deadline (Phase 7 stage 10's caller): `system`, `fee_unpaid` |
| `set_fee_status(order, status)` | The marketplace reports every fee change |

**Not in `marketplace_api`:** `accept_request` and `decline_request`. A member is `authenticated`, and so is a Moto Mangos customer, so any grant to members there would open the schema to customers. They are **`platform.accept_request(tenant, order)`** and **`platform.decline_request(tenant, order, reason)`**, checked through `order_caller()` with a new rule `request` (owner, manager, staff of the order's shop, or the server; the order must be `channel = marketplace` and `requested`).

### 4.2 Columns and tables

| Where | What | Stage |
| --- | --- | --- |
| `public.markets` (marketplace-owned) | id, slug, parent, name, country, currency, time zone, languages, `fee_rate_bp`, `fee_minimum`, area, `referrals_enabled` (nullable, inherited) | 1 |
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
| `platform.marketplace_events` | Outbox: id, order, kind, facts, `created_at`, `claimed_until`, `processed_at`; no grant to anyone signed in | 7 |
| `public.shop_boosts`, `public.shop_slug_history` (marketplace-owned) | §1.1; point 12 (a); point 11 item 3 | 3, 8 |

### 4.3 `create_booking`

`create_booking(tenant, booking)` is a wrapper around `create_order` with `channel = marketplace`, called only by `bookOnline()` (the static test is extended to it):

1. The order arrives with the **customer id and the account id**. `create_booking` checks that the customer row's `marketplace_account_id` equals the account id (`not_allowed` otherwise). It also carries the charges, fee lines and base of §3.3, an idempotency key, the referral code (Q11), and `action`: `hold` (a checkout that waits for the card or PromptPay), `reserve` ("ride today", paid at booking) or `request`.
2. **`hold` / `reserve`:** `create_order` as built, with the cap under the listing rows, the hold expiry (Q14), and `confirm_order` once paid. A hold that ran out answers `hold_expired`, settled and kept; a late PromptPay payment leads to a refund, not a booking. **"Ride today"** reads the listing's ready count under the listing row (already held, class 3.4) and lowers it in the same transaction; at 0 it answers `unavailable`.
3. **`request`:** `status = requested`, `request_status = pending`, `request_expires_at` worked out once at creation by a pure `@mango/core` function (opening hours and closures as they are then; never after the pickup; a request made while closed starts at the next opening). Rentals are `booked` and reservations `requested`, with no block, counted against `request_units` under the listing row.
4. Checks the fee against the market (§3.3), inserts the fee record (§3.5) and an event, and answers with `feeBase {amount, currency, vatIncluded}`, the fee, `requestExpiresAt` and `paymentDueAt`.
5. **Refusals:** `unavailable`, `price_changed` (with the new quote), `outside_hours`, `too_short`, `too_soon`, `cap_reached`, `not_listed`, plus `try_again` for `55P03`, `57014`, `40P01`.

**A request past its deadline** (finding 5 (a)) is judged by the clock everywhere, as a run-out hold is:
- `marketplace_peaks()` stops counting it at `request_expires_at`;
- `coupon_uses()` stops counting its coupon use then (as "a hold that has run out holds no use");
- `booking_status()` answers `expired`;
- `accept_request` refuses it (`request_expired`).

**The next order function that takes the order's row settles it** (`platform_private.settle_order_request()`, beside `settle_order_hold()`): reservations `expired`, order `canceled` (`system`, `expired`, `request_status = expired`), charges voided under `platform.voiding_order`, coupon use given back, event written. **The settlement is kept, whatever the call then answers.** The job only finishes what the clock already decided.

**Accept** (`platform.accept_request`) runs `reserve_core` on the existing order (the `reserve_existing` path widened from `draft` to `requested`). **Its cap check leaves the order's own requested reservations out** (finding 5 (c)), because accepting converts them; otherwise the last request unit would answer `cap_reached`. OK → `booked`, `request_status = accepted`, blocks written, `booking.accepted`. No unit → `unavailable`, nothing written, Decline offered. **Decline** → `canceled`, `shop`, `declined`, `request_status = declined`.

**`expire_requests()`** (finding 5 (b)): each run takes a batch of at most 50 orders whose deadline has passed. It takes **all their product-and-location locks first, sorted once** (class 1), then each order's row in id order `for no key update skip locked`, reads it again under the row, and calls `settle_order_request()`. It never takes a product lock after a row. An order that raises is undone on its own (a subtransaction), counted `failed` and skipped, as the close job does.

**"One unpaid booking for overlapping dates"**: checked in `bookOnline()` before `create_booking` and again after; a second booking found afterwards is cancelled at once with nothing charged, by the server as `system` with the reason `duplicate_unpaid` (Q15).

### 4.4 The customer per shop

**Saved in its own call, before the booking** (F1, Q5). `save_marketplace_customer(tenant, account, contact)` inserts or updates the shop's customer for `(tenant, marketplace_account_id)`. It refreshes name, phone, email, LINE id, nationality and language, and keeps the shop's notes. It takes that one row `for no key update`, with no other lock and the 6-second lock timeout. `create_booking` then names the customer and locks it `for key share`, as `create_order` does. **The lock order is unchanged.**

- **An archived customer.** `create_order` raises `customer_not_found` for an archived customer (`archived_at` set). Whether a new Moto Mangos booking un-archives the shop's customer or is refused cleanly is Q21, with Q22 (does archiving block the renter). Until decided, `save_marketplace_customer` answers `customer_archived` and `bookOnline()` answers the renter "this shop can't take your booking", so no raise reaches the renter.
- **A customer saved before a booking that is refused or abandoned** stays with no order. It is **not shown in the shop's customer list or search** until it has an order (a customer made by `save_marketplace_customer` with no order is filtered out). **A daily job deletes such a row after 24 hours** if it still has no order and the shop has not edited it, so a renter's contacts do not sit with a shop they never booked. The job deletes rows only, calls nothing outside, and is safe if it does not run.
- Email is optional; contacts never go into the audit.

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
| 5 | `platform_marketplace_booking` | 4b | `public.marketplace_fees`; `save_marketplace_customer`, `create_booking`; the ready count for "ride today"; the orphan-customer job |
| 6 | `platform_marketplace_requests` | 5 | `request_status`, `request_expires_at`, state `requested`; `marketplace_peaks()`, `coupon_uses()`, `free_units`, `shortage_demand`, the sweep, `reserve_core` (own rows out of the cap) re-created; `settle_order_request()`; `platform.accept_request`, `platform.decline_request`; `expire_requests()` and its schedule; `request_reply_minutes` |
| 7 | `platform_marketplace_order_rules` | 6 | Cancel reasons and the system check; the `marketplace_order` refusals (§5) for everyone; `restore_order` refused; `marketplace_fee_status`, `set_fee_status`, `cancel_booking`, `cancel_unpaid_booking` |
| 8 | `platform_marketplace_events` | 7 | The outbox, its triggers, the per-order claim and finish; `get_booking`, `list_customer_bookings`, `booking_status()` |
| 9 | `marketplace_retire_legacy` | 11 | Re-key `reviews`; drop the legacy tables and SQL functions, in its own PR after the switch is live |

## 5. RLS and who may do what

### 5.1 Who calls

- **`marketplace_api` is the server's only** (§4.1's grant test and Data API test). The marketplace server reaches it through `bookOnline()` and the `lib/data` adapter, on the service path of neon-move-plan §8a point 7.
- **A shop member's answer to a request** goes through `platform.accept_request` / `decline_request` as the member, checked by `order_caller()`'s `request` rule. A Moto Mangos customer, also `authenticated`, is refused there because they hold no role in the shop.
- **The renter acts only through Moto Mangos** (point 3 (b)).
- **Staff screens call as the member** (§0), so the refusals below that bind the service role do not change what staff see.

### 5.2 What may be done on a Moto Mangos order

| Function | As built: members / server | 3M | Fee |
| --- | --- | --- | --- |
| `accept_request`, `decline_request` | New | Members (`request` rule) and the server | Decline: not charged or refunded |
| `cancel_order` | Server only (members `not_allowed`) | Members too, with a reason from a list, **always recorded `cancelled_by = shop`**; the server for the customer (`cancel_booking`) and the system (`cancel_unpaid_booking`) | Per §3.6 |
| No-show | From pickup plus grace (built) | Unchanged | Kept |
| `save_order`, `change_rental_dates`, `swap_order_coupon` | Members refused (`channel`); server allowed | **Refused for everyone before pickup**, `marketplace_order`; the renter cancels and books again (Q10b) | — |
| `cancel_rental` | Members refused (`cancel`); server allowed | **Refused for everyone**, `marketplace_order` | — |
| `unreserve_order` | Members refused; server allowed | **Refused for everyone**, `marketplace_order` | — |
| `restore_order` | Members refused (`cancel`); server allowed | **Refused for everyone** (a restored Moto Mangos order would need its fee and fee record brought back): `marketplace_order` (Q20) | — |
| `add_to_order` | Members and server (`work`) | Allowed as an `addition` charge only; never replacing a booked charge | None on the addition |
| `assign_order_units` | Members | Unchanged | — |
| `pick_up`, `return_rental` | Members and server | Unchanged (the server's pick-up is the booking-code check of Phase 5) | Events |
| `extend_rental`, `swap_rental_unit`, `return_early`, `edit_return_time` | Members and server | Unchanged; a swap on a long rental carries the fee line (§3.4); an early return per Q10c | Untouched; new charges carry no fee |
| `revert_pickup`, `revert_return` | Members only, with `staff_can_revert` | Unchanged, each with its event (§4.6) (Q20) | Untouched |
| A staff price change | On charges written by a call; a ratio ≤ 100% (F10) | Unchanged: it cannot raise a price, and it never reaches a booked charge, so point 10's "no upward override" already holds. A test pins it on a Moto Mangos order | — |
| Payments, refunds, write-offs, archive | As any order | Unchanged | — |

The `marketplace_order` refusals bind **the service role too**, so no server code (a script, a future API) can re-price a fee-line charge. They are checked in each function before any lock, and again under the order's row.

### 5.3 Tables

| Table | Select | Write |
| --- | --- | --- |
| `markets`, `shop_boosts`, `shop_slug_history` | Public read where the marketplace needs it (as `stations`) | Marketplace admin functions |
| `marketplace_fees` | Service role only | `create_booking` (insert); marketplace functions (status) |
| `marketplace_events` | Service role only | Triggers (insert); the claim and finish functions |
| `orders.request_*`, `marketplace_fee_status` | As `orders` (owner, manager, staff) | Functions only |

Mechanics and drivers see a Moto Mangos booking on the board and timeline with no customer and no money. Whether the shop sees a renter's contacts on a **pending** request is Q23.

## 6. Neon

- **The service path.** `marketplace_api` is either an exposed schema on the Data API, set through Neon's API, or reached over the direct pooled connection with `set local role service_role` (neon-move-plan §8a point 7; Q12). Either way, §4.1's Data API test proves `anon` and `authenticated` are refused.
- **Schema cache** refreshed after every migration run.
- **Users.** `marketplace_account_id` is our own users table's id, a plain id with no foreign key.
- **Jobs.** `expire_requests()` and the orphan-customer job run on live's pg_cron and on no schedule on staging, and are safe when they do not run: a request past its deadline is already judged by the clock (§4.3).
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
| `expire_requests()` | **All the batch's products, sorted once** | None | per order: the order's row `skip locked`, read again, `settle_order_request()`: coupon, rentals, reservations, charges (void), outbox |
| Any order function on a Moto Mangos order | As built | As built | the order's row, then `settle_order_request()` if the request is past its deadline, before anything else under the row |
| `set_fee_status` | None | None | the order's row `for no key update` only |
| `claim_marketplace_events`, `finish_marketplace_event` | None | None | outbox rows only, `for update skip locked` |
| Orphan-customer job | None | None | customer rows `for update skip locked`, deleted if still orderless |
| `save_listing()`, a vehicle leaving | As built | | product's row, then its listing's row |

### 7.2 Notes

- **The request cap is counted under the listing row**, as the instant cap is; two requests for the last request unit take turns there.
- **Settling a request past its deadline takes no lock beyond what the calling function holds:** it releases no block (a requested reservation has none) and gives the coupon use back under the coupon row, which the order functions take in class 3.5 after the order's row. A function that does not take the coupon row (the sweep) never settles a request.
- **The fee record and events are inserts of new rows**: they add no wait.
- **The deferred fee-sum check** reads the order's lines at commit and takes no lock.
- **`lock_timeout = '6s'`** on every new function that waits; callers answer `try_again` for `55P03`, `57014`, `40P01`.
- The static lock-strength and reviewed-writers tests gain every new function; `create_booking`, `accept_request`, `decline_request`, `cancel_unpaid_booking` and the settlement join `charge-writers.test.ts`.

## 8. Build stages

One PR each. Migrations stay local until Mark says otherwise; staging as each merges, on his word; live only from `main`, after the cutover. Model terms as in phase-3-plan §8.

| # | Stage | Migration | Model | Accept tests |
| --- | --- | --- | --- | --- |
| 0 | **The contract** | None | Opus + Fable check | `lib/data/types.ts` corrected (`NewBooking.payment` without `fee` and `"THB"`; `Booking` with `feeBase`, `fee`, `requestExpiresAt`; minor units); INTEGRATION §1, §2, §3.12, §3.13, §5; marketplace `CLAUDE.md`'s fee; BUILD_PLAN Phases 4 and 5 marked replaced; **the list of intended search differences** agreed with Mark before stage 3 |
| 1 | **Markets and minor units** | 1 | Opus + Fable check | A THB shop in a JPY market can't be listed; `market_id` for every seeded location; the referral pass-down as a pure function; the marketplace's money in minor units, PROGRESS's AS list gone from customer code; search prices on the seed = today's × 100; isolation and default-grants for `markets` |
| 2 | **Channel pricing** | 2 | Fable build | `quote()` store price for `walk_in`/`booking_page`, Moto Mangos price for `marketplace`; no Moto Mangos list → same total; snapshot names channel and list; Phase 2's pricer properties hold for the Moto Mangos list; the price table screen at 375 and 1280 px, English and Thai |
| 3 | **`marketplace_api` reads** | 3 | Opus build + Fable review | **The schema grant test** (every function, `service_role` only) and **the Data API test** (`anon`, a customer, a member refused); unlisted, unapproved or suspended shops invisible; search on the seed equal to legacy **except the agreed list**; search sorted by price after `quote()` per candidate equals a sort of individually quoted listings; **response time: a Bangkok search over the seed (50 listings, 3 shops) answers within 800 ms at the 95th percentile, measured from the server, `quote()` and sort included**; signals per INTEGRATION §3.10, `null` with no requests; isolation and default-grants for `shop_boosts` |
| 4a | **The fee rule and the fee lines** (gate: **K2 answered**) | 4 | Fable build | `bookingFee` as a pure function: every row of §3.1's table, a JPY and a USD shop, the cap at the base rounded down, VAT on top with a non-whole base; never above the base, never below the minimum unless the base is; **way A:** `store_charges()` takes the fee lines on a Moto Mangos booking charge (VAT on top ฿1,000 + ฿70 → total ฿970, group ฿970/฿906.54/฿63.46; inclusive ฿1,070 → ฿963/฿900.00/฿63.00), a payment's `paymentVat` then equals the group's VAT, refuses a fee line on another channel, from a member, with a rental, product or price change, or on a later charge; **or way B's** ledger kind tests; **the guard:** voiding a fee-line charge outside `platform.voiding_order` and `platform.carrying_fee` refused, a replacement with different fee lines refused at commit, the deferred fee-sum check refuses an order whose fee lines don't equal its record |
| 4b | **`create_booking`** | 5 | Fable build | The database reads the rule from the location's market (a caller's different rule ignored; a location with no market `not_listed`); a fee that doesn't match refused; booking total = what the shop collects; a 90-day booking's fee over all booked months, placed per §3.4, no group below 0; refused booking writes neither order nor fee record; idempotent repeat; **two parallel bookings for the last bike, one success** (3 shops × 30 rounds, 0 deadlocks); hold, confirm, confirm after expiry; "ride today" lowers the ready count, two at once for the last ready unit give one; account id not matching the customer refused; static entry test extended; customer: one per account and shop, two at once give one row, archived → `customer_archived` with no raise, an orphan hidden and deleted after 24 hours, not deleted once it has an order or was edited by the shop; contacts not in audit; isolation and default-grants for `marketplace_fees` |
| 5 | **Request-to-book** | 6 | Fable build (Q16) | Deadline as a pure function (DST, made while closed, capped at pickup); two requests for the last request unit: one `cap_reached`; **accepting the last request unit succeeds** (own rows out of the cap); a request doesn't lower the free count, and the sweep, `free_units`, `shortage_demand` ignore it; **a request past its deadline not yet swept: not counted by `marketplace_peaks()`, its coupon use not counted, `booking_status()` `expired`, accept refused, and the next order function settles it and keeps the settlement**; accept vs an instant booking of the last unit; accept vs `expire_requests()` at the same instant; `expire_requests()` over a batch takes all product locks before any row (lock-order test) and two runs at once give no deadlock |
| 6 | **Moto Mangos order rules** | 7 | Opus build + Fable review and re-check (Q16; Fable agrees) | Every row of §5.2's table for members **and the server**; `restore_order` refused for everyone; a member's cancel only with a listed reason, recorded `shop`; `fee_unpaid` only through `cancel_unpaid_booking`, `duplicate_unpaid` only by the system's after-check, `declined` only by the shop; `cancel_booking` and `get_booking` with another account's id refused; customer's cancel vs the shop's pick-up at the same instant; a staff price change on a Moto Mangos order never raises a price; `set_fee_status` refuses a non-Moto Mangos order and an unknown value; the fee record unchanged after every allowed edit; a swap on a long rental carries the fee line and the fee-sum check holds |
| 7 | **Events and the renter's status** | 8 | **Opus build + Fable review and re-check** (triggers on `orders`, `rentals`, `reservations`) | One test per arrow of INTEGRATION §5; each transition, reverts included, gives its one event with who, reason and the platform's time; an event processed twice acts once; **two drainers at once keep each order's events in order** and never both hold one order; a failed event leaves its order's later events unprocessed until the lease ends; a cancel one minute either side of the 72-hour cut-off in a DST zone gives the right outcome; isolation and default-grants for `marketplace_events` |
| 8 | **The adapter switch and the booking link** | None | Opus + Fable check | Every `lib/data` function reads `marketplace_api`, nothing reads a legacy table (revoke test); checkout and My bookings end to end **with the fee simulated**: the fee record is written as in production with status `scheduled` (or `due` inside 3 days), no provider is called, and a preview-only server action (behind an environment flag that production never sets) moves it to `paid` through `set_fee_status`; `BOOKING_ENABLED` on in previews only; `/shops/<slug>` and its redirect; the off state; the link's fee as through search; a slug change per Q13; Playwright 375 and 1280 px |
| 9 | **Platform screens** | None | Opus + Fable check | Badge; Requests tab with countdown, Accept and Decline (staff yes, mechanic no); fee status and "collect" on the order page; the booking link card for owners and managers of a listed shop; actions hidden per §5.2 with the database's refusal in words; contacts on a pending request per Q23; 375 and 1280 px, English and Thai |
| 10 | **Abuse guard and the checkout hold** | None, or small | Opus + Fable check | Two overlapping bookings at two shops at once: at most one stays, the other cancelled `system`/`duplicate_unpaid` with nothing charged; the hold length (Q14) |
| 11 | **Legacy tables** | 9 | Opus build + Fable check; Mark runs the counts on live | Counts on live (read-only); reviews re-keyed keep their shop and booking; vendor screens, `current-db.ts`, legacy SQL functions removed |
| 12 | **Wrap-up** | None | Opus + Fable check | SPEC accept lines named in the suite; demo seed with Moto Mangos orders in every status; help articles (Fable checks fee and cancellation wording); doc edits (§13); PROGRESS |

Order: 0 → 1 → 2 → 3 → 4a (after K2) → 4b → 5 and 6 (either first) → 7 → 8 and 9 (either first) → 10 → 11 → 12. Stage 11's drop lands only after stage 8 is live and Mark says so.

## 9. Screens

| Screen | App | Who | What |
| --- | --- | --- | --- |
| **Checkout** | Marketplace | Signed-in customer | Breakdown: rental (Moto Mangos price), extras, delivery, discounts, "You pay ฿X to Moto Mangos now / at [date]. You pay ฿Y to [shop] at pickup", deposit apart; policies; request mode's "the shop answers by [time]" |
| **Booking page, My bookings** | Marketplace | Customer | Status from `booking_status()`, code, map, contacts once confirmed, Cancel with what happens to the fee |
| **Shop page via the booking link** | Marketplace | Anyone | From `marketplace_api`; the off state |
| **Today board › Requests** | Platform | Owner, manager, staff | Pending requests, countdown, customer (contacts per Q23), Accept / Decline with a reason |
| **Order page** | Platform | Owner, manager, staff | Badge; fee status; the fee line(s) as "Moto Mangos booking fee (paid online)"; actions per §5.2 |
| **Product › Moto Mangos tab** | Platform | Owner, manager | "Use my store prices" or "Own Moto Mangos prices" with the price-list editor |
| **Settings › Moto Mangos** | Platform | Owner, manager | The booking link with a copy button |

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
12. Phase 3's races re-run with Moto Mangos orders in the mix.

Not truly testable: real fee charges and refunds (Phase 7 stage 10); a real Google Business Profile button (by hand once).

## 11. Risks

| Risk | Mitigation |
| --- | --- |
| 3M waits on Phase 3's end, the charge rules, the Neon move and now K2 | §0 gates; stage 0 can start before the cutover; K2 asked now (Q18) |
| The fee lines break settling, VAT or auto-archive | Built only once K2 is answered; way A keeps every as-built check; the guard and the deferred fee-sum check; the ledger invariants after every race round with Moto Mangos orders |
| A path re-prices a fee-line charge that nobody listed | The rule is in `order_charges_guard`, not in each function; the deferred check catches any write that leaves the fee lines wrong |
| A request past its deadline counted somewhere | Judged by the clock in `marketplace_peaks()`, `coupon_uses()` and `booking_status()`; every reader of `reservations` listed in stage 5 |
| `marketplace_api` opened to customers by a later grant | The schema-wide grant test fails on any grant but `service_role` |
| Search slower once prices are worked out per listing | Stage 3's response-time line, with `quote()` and the sort inside it |
| Events out of order or lost | Per-order claim with a lease; idempotent handling; reverts have their own events |
| A renter's contacts kept by a shop they never booked | Orphans hidden and deleted after 24 hours |
| Legacy rows lost at the drop | Count first, move what has rows, drop in its own PR after the switch |

## 12. Open points: questions for Mark

Each has a recommendation. Where Fable's critique gave one, it is shown beside the draft's. Nothing is decided until Mark says so.

1. **When do bookings turn on in production?** *Draft 1:* keep `BOOKING_ENABLED` off until payments-design stage 10 (the fee rails). *Fable:* off until **both** stage 10 **and Phase 8's checkout** exist. *This draft:* Fable's, which is stricter: a booking without a checkout that takes the card has no way to pay the fee.
2. **Charge rules before 3M, as the SPEC says, or after?** Recommended: before, so the pricer changes once at a time.
3. **Does 3M start the day the cutover is done?** Recommended: stage 0 before it, the rest after.
4. **The fee receipt:** you restated "a standard receipt". Still ask Korn (K1) before the first real fee, and what changes once Mango Works is VAT-registered? Recommended: yes.
5. **The customer record: saved in its own call before the booking (§4.4), or upserted inside it?** Recommended: its own call; the lock order stays as built.
6. **Where the fee lines sit on a long rental:** *Draft:* carried over the booked charges in due order, never taking a group below 0 (§3.4). The alternative is all on the `booking` charge as decision 38 says, which can make it a credit charge and, under way A, a group below 0, which `store_charges()` refuses. *Fable:* carried, but only once High 2 is settled. High 2 is now settled: `order_charges_guard` lets a fee-line charge go only in a whole-order void or a replacement that carries the same fee lines, and a swap carries the fee line (§3.4). Fable's finding 1 also rules out the alternative as written, because the as-built checks refuse a group below 0.
7. **Items for sale bought with a Moto Mangos booking**: in the fee base? Recommended: yes.
8. **The fee minimum per currency** beyond THB's ฿50? Recommended: set per market when created, never a default.
9. **The Moto Mangos price table:** a channel price list (§3.2) or a separate table per model? Recommended: a price list. Also: should ranking or a "best deal" sort favour shops whose Moto Mangos price is not above their store price?
10. **After booking:** (a) is an extension arranged with the shop priced at the store price? Recommended: yes. (b) May a renter ask the shop to move dates before pickup, or always cancel and rebook? Recommended: cancel and rebook (§5.2 refuses date changes for everyone). (c) **Early return:** *Draft:* the fee is fixed and the credit is on the full price, so the shop bears the fee on unridden days. *Fable:* credit **net of the fee's share** (the unused share of the period's amount less the same share of its fee lines), so the shop gives back only what it was paid for those days.
11. **Referral attribution:** on the fee record, with `referralCode` dropped from the platform's booking, or on the order as INTEGRATION says? Recommended: the fee record.
12. **How the marketplace server reaches `marketplace_api` on Neon** (Data API with a service-role token, or the direct pooled connection)? Recommended: whatever neon-move-plan §8a point 7 settles, for both apps.
13. **A listed shop's slug:** fixed, or changeable with a redirect? Recommended: changeable with a redirect.
14. **The checkout hold:** the shop's `hold_minutes`, or one Moto Mangos hold? Recommended: one Moto Mangos hold (for example 15 minutes).
15. **"One unpaid booking for overlapping dates":** *Draft:* checked before and after the booking, with no new lock (a race leaves a second booking for seconds, then cancels it). The alternative is exact, with a new account-wide lock at the top of the lock order. *Fable:* agrees with before and after, but the automatic cancel needs its own reason, because today the system may record only `expired` (`orders_cancel_system_check`). *This draft:* adds the reason `duplicate_unpaid` (`cancelled_by = system`), written only by the check after the booking. The system check becomes "`system` only with `expired`, `fee_unpaid` or `duplicate_unpaid`" (§4.2, §4.3). The marketplace treats it as "not charged".
16. **Build model for stages 5 and 6.** *Draft:* Fable build for stage 5 (a new reservation state and lock path); Opus with an independent Fable review and re-check for stage 6, as you set for Phase 3's stages 4 to 6 on 30 Nov 2026. *Fable:* agrees with stage 6 as an Opus build with an independent Fable review and re-check, and gives **stage 7** (triggers on `orders`, `rentals`, `reservations`) the same, which this draft adopts (§8).
17. **A shop's cancel at the customer's request:** always counted as the shop's, with the confirm flow left for later? Recommended: yes.
18. **Korn K2, the fee line's VAT treatment: way A or way B (§3.4)?** *Draft 1:* "before the first real booking on a shop that adds VAT on top". *Fable:* **a gate for stage 4**, since neither `store_charges()` nor the ledger can be built without the answer and the as-built checks refuse the naive line. *This draft:* Fable's; stage 4a waits for it. Recommended way, if Korn sees no tax reason against it: A.
19. **Rounding the fee to a whole unit in USD or EUR:** a $45.50 booking's 10% is $4.55, which becomes $5. Right for decimal currencies, or round to the minor unit (cents) where a market chooses? Recommended: keep whole units for THB, JPY and VND, and let a market set "whole unit" or "minor unit" when created, with whole unit as the default only where the minor unit is small change.
20. **Reverts and `restore_order` on a Moto Mangos order.** *This draft:* `revert_pickup` and `revert_return` stay allowed (they fix a staff mistake), each sending an event so the marketplace can take back a review request or referral earning. `restore_order` is refused for everyone, because restoring would need the fee, its record and the renter's consent back. Agree?
21. **A new Moto Mangos booking for a customer the shop has archived:** un-archive the customer, or refuse cleanly (`customer_archived`, "this shop can't take your booking")? Recommended: refuse cleanly, if Q22 is yes.
22. **Does archiving a customer block that renter from booking the shop through Moto Mangos?** Recommended: yes. Archiving is the shop's only tool until Phase 4's blacklist, and the renter can still book other shops.
23. **May the shop see a renter's phone and email on a pending request?** INTEGRATION §3.4 shows contacts to the customer only after confirmation; the shop may need them to answer questions before accepting. Recommended: name and nationality only until accepted, with a "message via Moto Mangos" later; or contacts shown if you prefer the shop to call.

## 13. Doc edits this plan will need (owner keeps the spec)

- `docs/phase-3-plan.md` §7: a pointer here, with F1 to F18 marked; decision 38's wording per Q6 and Q18.
- `docs/INTEGRATION.md`: §1 (fee record exception, `markets`, `shop_boosts`), §2, §3.12 (point 5; the database reads the rule from `markets`; `referralCode` per Q11), §3.13 (outbox, reverts' events, `getBooking` with the account), §5. Stage 0.
- `docs/platform/SPEC.md`: Data model (`marketplace_fee_status`, `request_expires_at`, reservation state `requested`), build order (Q2), the 3M accept line with "except the listed differences".
- `docs/marketplace/SPEC.md`: request reply window, PromptPay at booking, the fee breakdown with delivery, the fee's cap and rounding.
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
