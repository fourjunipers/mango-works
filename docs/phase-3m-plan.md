# Phase 3M plan: Moto Mangos on the platform's orders

**Draft 1, 5 Dec 2026.** This is a plan only: no code, no migration, nothing applied anywhere, and no local stack started. Written from `main` at `5d5babf`: 81 migrations, all 81 on staging and none of Phase 3's on live. PR 113 (stage 11, the Gantt) was still open, and stage 12 (customer coupons and wrap-up) had not been opened yet. **Nothing in it is decided** except what it quotes as decided, with who decided and when. Each choice it makes is a proposal for Mark. §12 asks the open points as questions.

**Read for this:** `docs/phase-3-plan.md`, with §7 as the base and §1.2, §2.3, §3.2, §3.3, §3.9, §4, §6.4 and §11; `docs/platform/SPEC.md` (Review decisions › 3M, the 3M pricing line, change request 54, build order); `docs/marketplace/SPEC.md`; `docs/marketplace/BUILD_PLAN.md` (Phases 4, 5 and 5b); `docs/INTEGRATION.md`; `docs/platform/3m-open-points.md` (all 21 points, with Mark's decisions on 3, 5, 10 and 11); `docs/platform/neon-move-plan.md` (decisions, §7.5, §8, §8a); `docs/platform/payments-design.md` §4 and §9; `docs/PROGRESS.md` (every stage entry of Phase 3 and every "3M" note in it). Also read, as built: `20261125000100_platform_order_core.sql` (`create_order`, `order_caller`, the cap under the listing row), `20261201000100_platform_order_status.sql` (`cancel_order` and the no-show rule by channel), `20261208000100_platform_order_follow_ups.sql` (`store_charges`), and `packages/booking/src/book-online.test.ts` (the static test of the booking entry point).

**Facts and inferences.** A statement with a file or section reference is documented fact. Anything marked *(inference)* is my own reading and has not been checked.

## Summary

1. **3M makes every Moto Mangos booking a platform order** (`channel = marketplace`) and moves the marketplace's reads onto the platform. It covers search, listings, availability and quotes through `marketplace_api`, request-to-book, the fee record, channel pricing, markets, minor units and the retirement of the old shop tables. Phase 3 already built most of the order side; 3M adds the marketplace's way in and the rules that differ for Moto Mangos.
2. **3M comes after the Neon move, which is not built yet** (neon-move-plan decision 1). Before 3M starts, three things must be done: Phase 3's last two stages, the charge rules (phase-3-plan §1.2 puts them "after Phase 3, before 3M"; no plan exists yet) and the Neon cutover. §0 lists what each one gives 3M.
3. **The fee follows Mark's rules** (decisions 23, 26 and 32, restated by Mark for this plan). It is 10% of everything booked through Moto Mangos, taken at booking. Extras and delivery count; the deposit never does. Extensions and later changes arranged with the shop carry no fee. The fee is rounded half up to a whole unit of the currency, and a standard receipt is issued for it (§3).
4. **The server works out the fee from one quote with the shared package; the database checks it** (Mark, 26 Nov 2026, 3m-open-points point 5). The fee record and the order are written in one transaction (§3.5, §4).
5. **Phase 3's as-built changes have made parts of phase-3-plan §7 out of date.** §2 lists 16 places, each with where this plan deals with it. The largest are these. The customer upsert inside the booking is not in the as-built lock order. Request mode has no state to count against. `store_charges()` refuses a `marketplace_fee` line. Long rentals and the fixed-coupon carry can leave the booking charge smaller than the fee. And shop members can already edit and re-price Moto Mangos orders freely.
6. **Thirteen stages (0 to 12) and eight migrations** (§8). Locks, money and request mode are Fable builds; the reads get Opus with a Fable review; screens get Opus with a Fable check.
7. **Taking the fee's money is not in 3M.** The fee rails (charging, scheduling, refunds and the receipt's issue) are payments-design §9 stage 10, which "needs 2, 4 and 6 and the 3M switch". 3M writes the fee record and works out the fee. Unless Mark says otherwise, online bookings stay switched off in production (`BOOKING_ENABLED`) until those rails exist (Q1).

## 0. Starting point and dependencies

| What | State on `main` at `5d5babf` | 3M |
| --- | --- | --- |
| Orders, rentals, charges, lines, ledger, status machine, edits, rental changes, reads, jobs (Phase 3 stages 1 to 10 and follow-ups) | Built; migrations 1 to 12 on staging, 81/81; none on live | Used as they are; re-created only where §2 says |
| Phase 3 stage 11 (Gantt) and stage 12 (customer coupons, wrap-up) | PR 113 open; stage 12 not opened | Needed first: stage 12 brings the demo seed in every status and the coupon form, which 3M's accept tests use |
| Charge rules (pickup-day and return-day) | Not planned (SPEC: "after Phase 3, before 3M") | Needed first, or Mark moves them after 3M (Q2). `quote()` changes shape again for channel pricing (§3.2, stage 2), and doing both at once would be two pricer changes in one PR |
| Neon move | Spike done, Go (23 Nov 2026); stage 4a (`exactlyOne()`/`atMostOne()`) done; stages 2 to 9 not started | **Cutover done first** (decision 1). 3M is written for Neon: no `auth` schema, the service path of neon-move-plan §8a point 7, our own users table (§8a point 4), and pg_cron on live only |
| `create_order` for `channel = marketplace` | Built: service role only; modes `instant` and `now`; listing rows `for no key update` after the product rows, with the cap counted by `marketplace_peaks()`; `request` refused as `invalid_request` ("3M") | `create_booking` sits on it (§4.3) |
| `bookOnline()` in `@mango/booking` (decision 15) | Built (stage 2b). Its static test covers both apps and refuses a marketplace file that calls `create_order()` directly (`book-online.test.ts`) | The marketplace books only through it; the test is extended to `create_booking` (stage 4) |
| `cancel_order` | Server: any order. Member: any order but a Moto Mangos one (`not_allowed`). No-show on a Moto Mangos order only from pickup plus grace (`too_early_for_no_show`, stage 4, decided 26 Nov 2026) | Shop cancel and decline rules (§5, stage 6) |
| `customers.marketplace_account_id` | Column and unique index per tenant (migration 2); nothing writes it | Written by the customer save of §4.4 |
| `orders.request_status` | Free text, no list ("its list at 3M") | List and writer in stage 5 |
| `orders.marketplace_fee_status` (SPEC › Data model) | Not built | Stage 6 (§4.2) |
| `product_listings` (enabled, `instant_units`, `request_units`) | Built (products stage C); the shop switches it on with `save_listing()`; catalog review no longer switches it on (migration 1) | Read by `marketplace_api`; `request_units` counted for requests (stage 5) |
| `locations.market_id` | Column, empty "until 3M" | Set in stage 1 |
| `locations.request_reply_minutes` (MAPPING §1) | No migration has created it | Stage 5 |
| Marketplace money and time | Whole baht and `Asia/Bangkok` in `apps/marketplace` (PROGRESS, "Hard-coded Thailand assumptions", target AS) | Minor units, market currency and time zone (stage 1, stage 8) |
| `apps/marketplace/lib/fees.ts`, `fee-lifecycle.ts` | Old base (rental after promotion only; "extras never count"); `feeRoundingUnit` | New base and rounding in stage 4 (§3); `feeWhenEnded` kept |
| Legacy `public` shop and booking tables | Read by the temporary adapter (INTEGRATION §7) | Counted, moved where they hold rows, dropped after the switch (stage 11) |

## 1. Scope

### 1.1 3M delivers

- **`marketplace_api`**: reads for search, shops, listings, availability, quotes and signals, plus the booking calls (`create_booking`, `get_booking`, `list_customer_bookings`, `cancel_booking`, the request answers). Each is `security definer`, executable by the server only, and returns listed, approved shops only (decision 15; phase-3-plan §7.1).
- **Bookings as orders**: instant, "ride today" (`now`) and request mode, with the checkout hold, the customer record per shop, and idempotent repeats.
- **The fee**: the rule in `@mango/core`, worked out on the server (§3); the negative `marketplace_fee` line on the order (decision 38, adjusted in §3.4); the fee record (`public.marketplace_fees`) written with the order; the receipt's data and number series (issued by Phase 7's rails, §3.7).
- **Request-to-book**: `request_status`, the reply deadline in opening hours, accept and decline, and expiry by a job.
- **Cancellation and edits on Moto Mangos orders**: the customer's cancel, the shop's cancel and decline with reasons, no-show (already built), and which shop edits are allowed (§5).
- **Events to the marketplace**: a `marketplace_events` outbox, drained by an app-side job.
- **Channel pricing** (change request 54, decided 1 Dec 2026): `quote()` takes the channel, and a shop may give a model its own Moto Mangos price table.
- **Markets**: a marketplace-owned `markets` table, `locations.market_id`, one currency per listed shop and market, and the referral switch per market (the switch only).
- **Minor units in the marketplace**, and the marketplace's Bangkok hard-codes removed (PROGRESS target AS).
- **The per-shop booking link** (decided 18 and 26 Nov 2026).
- **Ranking hooks**: signals from orders and a `shop_boosts` table; no billing.
- **Platform screens**: the Moto Mangos badge, a Requests tab, the fee status, the "collect" amount, the Moto Mangos price table and the booking link.
- **Legacy tables**: counted, moved where they hold real rows, then dropped after the switch.

Accept line (SPEC): **search results identical before and after on a seeded dataset, apart from a written list of intended differences** (3m-open-points point 16); **two parallel marketplace bookings for the last bike give one success.** §8 adds each stage's own tests.

### 1.2 Left to later

| Where | Left there | Ready from 3M |
| --- | --- | --- |
| **Phase 7, stage 10** (payments-design §9) | Charging the fee: the card saved at booking, the scheduled charge 3 days before pickup, PromptPay at booking, retries, the unpaid deadline, refunds, disputes, and issuing the receipt and refund note | The fee record with its plan (`charge_at`), status, base, fee and receipt-number column; `feeWhenEnded`; `fee_unpaid` as a cancel reason |
| **Marketplace Phase 5b** | The referral program: partner QR codes, earnings, payouts | `markets.referrals_enabled` and the referral code kept on the fee record (Q11) |
| **Phase 8** | Delivery ("always needs vendor acceptance", INTEGRATION §6.6), the shop's own booking page | Request mode exists; a delivery request is a request |
| **Phase 11 / vendor billing** | Featured placement billing, the quality threshold, the reason log | `shop_boosts`, `get_shop_signals` |
| **Later, if asked** | A shop recording a cancel "at the customer's request" that the customer confirms (3m-open-points point 3 (c)); full online payment to the shop (INTEGRATION §3.12 "later possibly") | The cancel reasons |

### 1.3 Decided rules this plan carries in

| Rule | Decided | Where here |
| --- | --- | --- |
| Fee: 10% of everything booked through Moto Mangos at booking, for the whole booked length; extras and delivery count; never the deposit; later extensions and changes arranged with the shop carry no fee; half up to a whole unit; at least the currency's minimum (฿50 for THB); never more than its base; fixed at booking | Decisions 23 and 32 (19 Nov 2026); restated by Mark for this plan | §3 |
| A standard receipt from Mango Works for the fee, not a tax invoice | Decision 26; restated by Mark for this plan; Korn's confirmation still asked (K1) | §3.7, Q4 |
| A Moto Mangos order carries a negative `marketplace_fee` line, so it settles and auto-archives | Decision 38 | §3.4 (placement adjusted) |
| The server works out the fee from one quote with the shared package; never from the browser and never chosen by the caller; the database checks the line against the rule | Mark, 26 Nov 2026 (point 5) | §3.5 |
| A no-show on a Moto Mangos order only from the pickup time plus the shop's grace | Mark, 26 Nov 2026 (point 3); built in stage 4 | §5 |
| Channel pricing: the shop's own prices by default; per model its own Moto Mangos price table (higher, equal or lower); the renter pays the Moto Mangos price, also at the counter; `quote()` takes the channel; an upward override at the counter on a Moto Mangos order is refused | Mark, 1 Dec 2026 (point 10) | §3.2, §5 |
| Every Moto Mangos booking pays the fee, through the shop's own link too; a stable link per shop for its Google Business Profile | Mark, 18 and 26 Nov 2026 (point 11) | Stage 8 |
| One fixed platform-wide cancellation rule for Moto Mangos; a shop's cancellation-fee setting never applies | Payments-design decision 14 | §3.6 |
| Online hold runs out → order `canceled`, reason `expired` | Decision 5 | §4.3 |

## 2. What phase-3-plan §7 says that the as-built has overtaken

phase-3-plan §7 was written on 19 Nov 2026, before Phase 3 was built. These are the places where the as-built (or a decision taken since) makes it wrong or incomplete. **None is fixed in §7 by this PR**; §13 proposes the edits. Each row says where this plan deals with it.

| # | §7 says | As built, or decided since | Here |
| --- | --- | --- | --- |
| F1 | §7.2: `create_order` does a "**customer upsert** by `(tenant, marketplace_account_id)`" at class 3.6, inside the booking | `create_order` takes an existing customer id and locks that row **`for key share`** only; `save_customer()` takes its one row `for no key update`, "so the two never wait" (root `CLAUDE.md` lock order 3.6; PR 79 §14: making a customer inside the call "is left to the stage that needs it"). An upsert inside the booking would take the row for update and is a lock-order change | §4.4, §7: the customer is saved in its own call first; Q5 |
| F2 | §7.2 lists one row order for every Moto Mangos write | It holds for a **new** order. Accepting a request works on an existing order, which as built takes the order's row **inside each pick attempt, after that attempt's unit locks** (`reserve_core()`'s `reserve_existing` path; root `CLAUDE.md`) | §7.2 |
| F3 | §7.2: "Request mode: `status = requested`, no unit held, counted against `request_units` under the listing row" | `create_order` refuses `mode = request`. `marketplace_peaks()` counts **reservations** only, and a requested order has none, so a request would count against nothing. `reserve_existing` accepts only a `draft` (or a run-out `new`): `not_draft` | §4.2, stage 5 (3m-open-points points 1 and 2) |
| F4 | §7.2 and decision 38: "the `booking` charge with its negative `marketplace_fee` line" | `store_charges()` accepts the line kinds `period`, `extra`, `sale_item`, `fee`, `manual` and `credit` only (`20261208000100`, around line 433); a `marketplace_fee` line is refused. The kind exists only in the table's check (migration 2) | §3.4, stage 4 |
| F5 | §7.3 assumes the fee line fits on the `booking` charge | A rental over 30 days is split at booking into a `booking` charge and `period` charges (`planBookedCharges`), and a fixed coupon not used up on the first charge is **carried to the next ones** (Mark, 1 Dec 2026). The booking charge can then be smaller than a fee worked out on all the booked months, and the negative line would make it a credit charge | §3.4, Q6 |
| F6 | §7.3: "`create_booking` returns the base it used; the marketplace works the fee out … **The marketplace never passes a fee in**" | Replaced by Mark's decision of 26 Nov 2026 (point 5 (c)): the server works out base and fee with the shared package and passes the line and the rule; the database checks the line. INTEGRATION §3.12 still has the old wording | §3.5, stage 0 |
| F7 | §7.3: `fees.ts` changes are "Phase 8 code changes"; the receipt is to be "confirmed with Korn before Phase 8" | The fee rule moves into `@mango/core` in 3M (point 5 (c)), so the base, rounding and breakdown changes are 3M's. The fee is charged by payments-design stage 10, which comes after 3M, so Korn's answer (K1) is needed before the first real fee, whichever phase that falls in | §3, stage 4, Q4 |
| F8 | §7.1: `get_quote` (inputs; the price from `quote()`) | Channel pricing (Mark, 1 Dec 2026): `quote()` takes the channel, and a model may have a Moto Mangos price table. §7.1 knows one price | §3.2, stage 2 |
| F9 | §7.1: a `marketplace_events` outbox; INTEGRATION §3.13: a **signed webhook** | Neon rules (root `CLAUDE.md`): no `pg_net`, and database jobs only queue. With one database there is no webhook between the apps | §4.6 (point 20 (a)) |
| F10 | §7 has no rule for who may work a Moto Mangos order besides cancelling; phase-3-plan §3.9's last bullet says members call order functions "for `walk_in`, `phone` only" | `order_caller()` answers `ok` to members for every rule except `channel` (create, hold, confirm) and `cancel`, so a member **may pick up, return, extend, swap, return early, change dates, add to and re-price** a Moto Mangos order. Stage 4 recorded this as "wider than plan §3.9's last bullet; settle at 3M". Migration 12's staff price change has no direction rule, so an **upward** change on a Moto Mangos order is not refused | §5, stage 6 (point 9) |
| F11 | §7 says nothing on cancel reasons | As built (`20261201000100`): `cancelled_by` is `customer`, `shop` or `system`, and `orders_cancel_system_check` allows `system` **only with `expired`**. The reasons `fee_unpaid` (system) and `declined` (shop), proposed in point 4, need that check and the reason list changed | §4.2, stage 6 |
| F12 | §7.3 "never the deposit" | As built, the deposit is its own column on the charge (`order_charges.deposit`; only `booking` and `addition` charges may carry one), kept per vehicle by `planBookedCharges`. The base is the charges' totals, which hold no deposit *(inference from §6.4; checked again in stage 4)* | §3.1 |
| F13 | §7 assumes `orders.marketplace_fee_status` is there (it is in the SPEC's data model) | Not built in stage 2a | §4.2, stage 6 (point 7 (b)) |
| F14 | §7 is written for Supabase: `service_role` "only", `public.marketplace_fees` | After the cutover `service_role` is our own role (Neon bootstrap, `nologin bypassrls`); a new exposed schema (`marketplace_api`) must be set through Neon's API, or reached over the direct service path (neon-move-plan §8a point 7); `marketplace_account_id` points at our own users table, as a plain id (§8a point 4) | §6, Q12 |
| F15 | phase-3-plan §1.2's 3M row and §7 read as if 3M follows Phase 3 directly | Build order: Phase 3 → charge rules → **Neon move** → 3M (SPEC; neon-move-plan decision 1) | §0 |
| F16 | §7.1: shops "listed and approved" | Since migration 1, approving a catalog request no longer switches the listing on: the shop switches it on with `save_listing()`. "Listed and approved" therefore means three things: the listing is enabled, the catalog entry is approved, and the shop is active | §4.1 |

Two notes on §7 that still hold as written: §7.2's class order for a new order (product-and-location locks, unit locks, unit rows, products, listing rows, coupon, order insert, rentals, reservations, blocks, charges and lines, outbox, counter) matches the as-built `create_order`; and the line cap (200) and idempotency key cover a Moto Mangos booking unchanged.

## 3. The fee

### 3.1 The rule

- **Base** = the total of every charge the booking makes at booking, before the fee line. That is the rental after discounts and coupons, plus paid extras, plus delivery (Phase 8), **for the whole booked length**: a 90-day booking's `booking` charge and its `period` charges all count, with no 30-day cap. Items for sale bought with the booking count too, being "booked through Moto Mangos" *(inference: the rule says "everything booked"; confirm, Q7)*.
- **Never the deposit.** The deposit is not part of a charge's total (F12).
- **VAT:** the base is what the renter sees. That means including VAT for a shop whose prices include it, and before VAT for a shop that adds it on top (decision 23). In charge terms: the line amounts before VAT is added (inclusive shops: the line amounts as they are) *(to confirm against `store_charges()`'s `tax_inclusive` in stage 4)*.
- **Fee** = 10% of the base, **rounded half up to a whole unit of the currency**. In minor units, with `u = 10^exponent` (ISO 4217) and the rate in basis points (`rate_bp = 1000`):

  `fee = floor((base × rate_bp + 5000 × u) ÷ (10000 × u)) × u`

  then `fee = max(fee, minimum)` and `fee = min(fee, base)`.
- **At least the market currency's minimum** (฿50 for THB); **never more than its base** (decision 32).
- **Fixed at booking.** Nothing done after the booking changes the fee or its line: extensions, additions, swaps, early or late returns, price changes at the counter, months arranged with the shop. "Charges created after booking are outside the fee" (§7.3).

Worked examples (THB, exponent 2, minimum ฿50):

| Booking | Base | 10% | Fee | Shop collects |
| --- | --- | --- | --- | --- |
| 3 days, ฿2,880 | ฿2,880 | ฿288.00 | **฿288** | ฿2,592 |
| ฿2,885 (half up) | ฿2,885 | ฿288.50 | **฿289** | ฿2,596 |
| ฿2,884 | ฿2,884 | ฿288.40 | **฿288** | ฿2,596 |
| 1 day ฿250 | ฿250 | ฿25 | **฿50** (minimum) | ฿200 |
| ฿40 after a coupon | ฿40 | ฿4 | **฿40** (never above the base) | ฿0 |
| 100% coupon | ฿0 | ฿0 | **฿0** | ฿0 |
| ฿900 + phone holder ฿60 + cover ฿240 | ฿1,200 | ฿120 | **฿120** | ฿1,080 |
| 90 days: ฿5,500 + ฿5,200 + ฿5,200, deposit ฿3,000 | ฿15,900 | ฿1,590 | **฿1,590** | ฿14,310 (deposit apart) |
| Shop adds 7% VAT on top: rental ฿1,000 + VAT ฿70 | ฿1,000 | ฿100 | **฿100** | ฿970 (VAT treatment: K2) |
| JPY shop, ¥12,345 (exponent 0) | ¥12,345 | ¥1,234.5 | **¥1,235** (minimum: Q8) | ¥11,110 |

### 3.2 Channel pricing feeds the base

The base is the **Moto Mangos price** (Mark, 1 Dec 2026). `quote()` takes the channel as an input; for `marketplace` it prices with the model's Moto Mangos price table when the shop has switched one on, else with the shop's own prices. There is no second pricer and no SQL copy (SPEC › Pricing).

**Proposed data shape (Q9):** a price list tied to the channel. `product_pricing` gains an optional `marketplace_price_list_id` (and the same structure of tiers and seasons as the store list), and `pricing_inputs()` takes the channel and returns that list for `marketplace`. This reuses the price-list tables, their screens and their tests. The other option, a separate table per model, would duplicate the structure the redesign built. The charge's snapshot records the channel and which list priced it, so a re-price after booking (an extension at the counter) can be traced. **An extension arranged with the shop is priced at the store price** *(inference: it is "outside Moto Mangos" (§7.3); Q10)*.

### 3.3 Where the fee is worked out

`bookOnline()` in `@mango/booking`, for `channel = marketplace`:

1. Builds the booked charges with `planBookedCharges()` from one `quote()` (channel `marketplace`), as for any online booking.
2. Works out the base from those charges (§3.1), then the fee with `bookingFee()`, **moved from `apps/marketplace/lib/fees.ts` into `@mango/core`** with the new base, VAT input and half-up rounding to a whole unit (`feeRoundingUnit` dropped). The market's rule (`rate_bp`, `minimum`, currency) is read from `markets` on the server.
3. Places the negative `marketplace_fee` line (§3.4) and passes the charges, the base and the rule to `create_booking`.

The database then checks, **by addition and comparison only**, that the base equals the booked charges' totals before the fee line, and that the fee equals the rule applied to the base. A mismatch is refused as `invalid_charge` with nothing written. `fees.ts` keeps `priceBreakdown` for display, reading the fee from the order's answer: due at the shop = base − fee, plus delivery when it is paid at handover; the breakdown gains a delivery line.

### 3.4 The fee line on the order (decision 38, placement adjusted)

- **One `marketplace_fee` line per charge it falls on, negative, with no VAT of its own until Korn answers K2.** It names no rental and no product. `store_charges()` accepts the kind only for `channel = marketplace`, only from the server, only on charges made at booking, and only as the checked fee (F4).
- **Placement (F5, Q6).** Proposed: the fee goes on the booked charges **in due order, never taking a charge below 0**, the same carry rule Mark set for a fixed coupon on 1 Dec 2026. For a booking up to 30 days this is the `booking` charge alone, as decision 38 says. For a long rental whose first charge is smaller than the fee, the rest goes on the next `period` charge, so no credit charge appears. The alternative is to keep decision 38 as written: the whole line on the `booking` charge, which then becomes a credit charge, and the credit design applies it to the period charges by itself. The rows would come out right, but the shop's first charge would read negative.
- **Fixed like the fee.** A charge never changes after insert (`order_charges_guard`). The fee lines are voided with their charges when the whole order is cancelled, as decision 38 says. **No edit re-prices a charge that holds a fee line** (§5 refuses date changes and part cancels before pickup), so `replace_charges()` never has to carry one. A test pins that every path which voids a charge holding a fee line is a whole-order void.
- **Early return and the fee.** A Moto Mangos rental returned early gets the unused part credited from the full price of the period (`unusedCharged`), while the fee stays fixed. The shop therefore bears the fee on days that were not ridden *(inference from the rules as written; Q10)*.

### 3.5 The fee record (`public.marketplace_fees`)

Marketplace-owned (phase-3-plan §7.3; payments-design §4.3), **written by `create_booking` in the same transaction as the order** (point 6 (a)), as its last insert before the order counter (class 3.9). A refused booking writes neither; an idempotent repeat answers the same record.

```text
marketplace_fees
  order_id        primary key; the order (same UUID, no cascade: an order is never deleted)
  tenant_id, market_id, currency
  base            bigint, minor units (the booked charges' totals before the fee line)
  vat_included    boolean (decision 23's base: true for a VAT-inclusive shop)
  rate_bp, minimum                the rule applied (copied, so a later market change moves nothing)
  fee             bigint, minor units
  charge_at       the planned charge time (fee-lifecycle: 3 calendar days before pickup at the pickup's clock time, shop's zone; at booking if sooner)
  status          awaiting_shop | scheduled | due | paid | refunded | kept | not_charged   (fee-lifecycle.ts)
  referral_code, referral_partner_id   (Q11)
  receipt_number  empty until the fee is paid (Phase 7 stage 10)
  provider, provider_payment_ref, provider_refund_ref   (Phase 7 stage 10)
  created_at, updated_at
```

- **Ownership exception, to record in INTEGRATION §1:** a platform function (`create_booking`) inserts into a marketplace-owned table. Nothing else of the platform writes it; the marketplace's own functions change its status.
- **Grants:** no signed-in role, `anon` or `authenticated`, has any grant on it. The service role reads it and the marketplace's functions write it (default-grants rule).

### 3.6 The fee when a booking ends early

Unchanged from `feeWhenEnded` and payments-design §4.5. The platform reports and the marketplace decides (point 4 (a)): the order records `cancelled_by`, `cancel_reason`, `no_show` and the cancel time, and `booking.cancelled` carries all four.

| Event | Fee |
| --- | --- |
| Customer cancels more than 3 days (calendar, pickup's clock time) before pickup | Not charged (card) or refunded in full (paid) |
| Customer cancels within 3 days; no-show (only after pickup plus grace) | Kept |
| Shop declines, request expires, shop cancels | Not charged or refunded in full |
| Fee unpaid at the deadline (2 days before pickup) | Booking cancelled (`fee_unpaid`), nothing charged |

The order's charges, fee lines included, are voided on every cancel, so nothing is owed to the shop. The fee's money is the marketplace's alone.

### 3.7 The receipt

**A standard receipt from Mango Works (trading as Moto Mangos) for the fee, not a tax invoice** (decision 26, restated by Mark for this plan). Its content is fixed by payments-design §4.6: seller with address and tax ID, the receipt number from its **own gapless series** (§6.2 there), date, customer's name, "Booking fee, booking `CODE`, shop, dates", amount and currency, method and last four digits, and a line that the rental itself is paid to the shop. A refund sends a refund note that names the receipt.

**3M builds** the receipt's data, its number column and the gapless series (a marketplace-owned counter, taken last in the fee's own payment transaction). **Phase 7 stage 10 issues it** when the fee is paid. **Korn (K1)** must confirm before the first real fee that a plain receipt is right, and say what changes once Mango Works is VAT-registered (Q4).

## 4. Data model and migrations

All platform tables follow phase-3-plan §3's rules: `tenant_id`, RLS through the `my_tenant_ids()` helpers, grants on purpose (to `service_role` too), a fixture row per tenant, and `default-grants.test.ts`. Every function starts with `revoke all … from public, anon`. Every new or re-created function reads the caller through `app_uid()` / `app_role()` (decision 43); the pinned count of direct `auth.*` uses can only go down (on Neon it is 0).

### 4.1 `marketplace_api`

A schema of `security definer` functions, **executable by the service role only** (decision 15). Each returns only shops that are active, have an enabled listing and an approved catalog entry (F16), in one market. Prices and money are minor units with the currency.

| Function | Reads | Notes |
| --- | --- | --- |
| `get_shop(slug or id)`, `list_featured_shops(market)` | tenants, default location, hours, closures, policies, `shop_boosts` | Contacts only after a booking is confirmed (INTEGRATION §3.4) |
| `get_catalog_model(slug)`, `get_listing(shop, catalog)` | catalog, products, listings, extras | |
| `search_offers(query)` | `availability()` per listing; `pricing_inputs()` for `marketplace` | Assigned-unit availability; the stricter of the listing's lead time and the shop's notice; month-to-month over 30 days. These are the intended differences of §8 stage 3 |
| `get_availability(listing, start, end)` | `availability()`, listing cap | Answers `instant`, `request`, `now` or none |
| `get_quote(listing, start, end, extras)` | `pricing_inputs()` for `marketplace` | Inputs only; the price is `quote()`'s, on the server (§3.2) |
| `get_shop_signals(shops)` | orders with `channel = marketplace` | Response rate, cancellation rate, counts, median reply minutes; `null` with no requests (point 12) |
| `save_marketplace_customer(tenant, account, contact)` | `customers` | §4.4 |
| `create_booking(…)` | `create_order` | §4.3 |
| `get_booking(order)`, `list_customer_bookings(account)` | orders, `order_state()`, fee status | Status mapped by `marketplace_api.booking_status()` (§4.5) |
| `cancel_booking(order, account, reason)` | `cancel_order` | Refuses another account's order |
| `accept_request(order)`, `decline_request(order, reason)` | `reserve_core` existing-order path | Called by the platform's server for a member (§6) |
| `set_fee_status(order, status)` | orders | The marketplace reports every fee change (point 7 (b)) |

### 4.2 Columns and tables

| Where | What | Stage |
| --- | --- | --- |
| `public.markets` (marketplace-owned) | id, slug, parent, name, country, currency, time zone, languages, `fee_rate_bp` (1000), `fee_minimum` (minor units), area, `referrals_enabled` (nullable, inherited from the parent) | 1 |
| `platform.locations` | `market_id` set from the address; **a shop is listed only where its currency equals its market's** (point 14 (a)), checked when the listing is switched on and when `market_id` is set | 1 |
| `platform.product_pricing` (and price lists) | The Moto Mangos price list per model, off by default (§3.2) | 2 |
| `platform.order_charges` snapshot | The channel and the price list that priced it | 2 |
| `platform.order_lines` | `marketplace_fee` accepted by `store_charges()` under §3.4's rules; a check that a fee line has no rental, no product and no tax | 4 |
| `public.marketplace_fees` | §3.5 | 4 |
| `platform.orders` | `request_status` list `pending`, `accepted`, `declined`, `expired` (set only by functions); `request_expires_at`; `requested_at`, `answered_at` (for the reply-time signal); `marketplace_fee_status` (the fee-lifecycle list, set only by `set_fee_status`) | 5, 6 |
| `platform.reservations` | State `requested`: no block, counted by `marketplace_peaks()` for the cap, ignored by `free_units`, `shortage_demand`, `availability()`'s free count and the hold sweep (point 2 (a)) | 5 |
| `platform.locations` | `request_reply_minutes` (MAPPING §1; at most 240, counted in opening hours) | 5 |
| `platform.orders` checks | `cancel_reason` gains `declined` (shop) and `fee_unpaid` (system); `orders_cancel_system_check` becomes "`system` only with `expired` or `fee_unpaid`" (F11) | 6 |
| `platform.marketplace_events` | Outbox: id, order, kind (`booking.accepted`, `.declined`, `.expired`, `.cancelled`, `.picked_up`, `.returned`, `.no_show`), facts (who, reason, times), `created_at`, `processed_at`; no grant to anyone signed in | 7 |
| `public.shop_boosts` (marketplace-owned) | tenant, market or area, start, end, label; replaces `boost_level` (point 12 (a)) | 3 |
| `public.shop_slug_history` (marketplace-owned) | old slug → tenant, for the booking link's redirect (point 11, item 3; Q13) | 8 |

### 4.3 `create_booking`

`create_booking(tenant, booking)` is a wrapper around `create_order` with `channel = marketplace`, called only by `bookOnline()` (the static test is extended to it):

1. The order arrives with the customer id saved by §4.4, the charges, fee lines, base and rule of §3.3, an **idempotency key**, the referral code (Q11), and `action`: `hold` for a checkout that waits for the card or a PromptPay payment (point 17 (a)), `reserve` for "ride today" paid at booking, or `request`.
2. **`hold` / `reserve`:** `create_order` as built (cap under the listing rows, the hold expiry from the shop's `hold_minutes` unless Mark fixes one Moto Mangos hold, Q14). `confirm_order` runs when the card is saved or the payment is confirmed; a hold that ran out answers `hold_expired`, settled and kept. A late PromptPay payment leads to a refund, not a booking.
3. **`request`:** an order `status = requested`, `request_status = pending`, with `request_expires_at` worked out once at creation by a pure `@mango/core` function from the location's opening hours and closures as they are then. It is never after the pickup time. A request made while closed starts counting at the next opening. Rentals are `booked` and reservations `requested`, with no block, counted against `request_units` under the listing row.
4. Checks the fee (§3.3), inserts the fee record (§3.5) and an event, and answers the order with `feeBase {amount, currency, vatIncluded}`, the fee, `requestExpiresAt` and `paymentDueAt`.
5. **Refusals** (INTEGRATION §3.12): `unavailable`, `price_changed` (with the new quote), `outside_hours`, `too_short`, `too_soon`, `cap_reached`, `not_listed`, plus Phase 3's own (`try_again` for `55P03`, `57014`, `40P01` through `packages/booking/src/try-again.ts`).

**Accept** runs `reserve_core` on the existing `requested` order (the `reserve_existing` path widened from `draft` to `requested`). OK → `booked`, `request_status = accepted`, blocks written, `booking.accepted`. No unit → `unavailable` with nothing written, and the shop is offered Decline. **Decline** → `canceled`, `cancelled_by = shop`, `cancel_reason = declined`, `request_status = declined`. **Expiry** (a job, `expire_requests()`) → `canceled`, `system`, `expired`, `request_status = expired`.

**"One unpaid booking for overlapping dates"** (marketplace SPEC abuse guard): checked in `bookOnline()` before `create_booking` and again after it; a second booking found afterwards is cancelled at once with nothing charged. No new lock (point 18 (b); Q15).

### 4.4 The customer per shop

**Proposed (F1, Q5): saved in its own call, before the booking, not inside it.** `save_marketplace_customer(tenant, account, contact)` inserts or updates the shop's customer for `(tenant, marketplace_account_id)`. It refreshes name, phone, email, LINE id, nationality and language from the latest booking, and keeps the shop's notes and archive flag (point 19 (a)). It takes that one row `for no key update`, as `save_customer()` does, with no other lock and the 6-second lock timeout. `create_booking` then names the customer by id and locks it `for key share`, exactly as `create_order` does today. **The lock order is unchanged.** A customer saved for a booking that is then refused stays as a customer with no order, which is harmless and is what a phone enquiry leaves too. Email is optional (a LINE-only account may have none); contacts never go into the audit (§3.1 of phase-3-plan).

The other option is §7.2's in-transaction upsert at class 3.6. It is safe by the class order (nothing after 3.6 waits for a product, listing or coupon row) but changes root `CLAUDE.md`'s rule that a booking only ever takes a customer row `for key share`. It needs Mark's approval and its own gate test.

### 4.5 The status the renter sees

`marketplace_api.booking_status(order)` is one SQL function. It maps the stored status, `request_status`, `cancelled_by`, `cancel_reason`, `no_show`, `order_state()` and `marketplace_fee_status` to INTEGRATION §5's eleven values. `get_booking` and `list_customer_bookings` use it, and it is tested against every arrow of §5 (point 8 (a)). Nothing stores the marketplace's status.

### 4.6 Events

`platform.marketplace_events` rows are written by **statement-level triggers** on `orders`, `rentals` and `reservations` for `channel = marketplace` orders (status changes, request answers, pickup, return, no-show). Every order function that changes a Moto Mangos order is then covered without each being re-created *(inference: fewer re-created functions than writing the event in each; a test lists every transition and the event it gives)*. The outbox is **drained by an app-side job** in the marketplace (a Netlify scheduled function): it claims rows `for update skip locked` in id order per order, acts (fee schedule, customer message, review request), and marks them processed. An event handled twice acts once. No `pg_net`, no webhook (point 20 (a); F9). On staging, which has no schedule, the job is run by hand.

### 4.7 Migrations, in order

Names follow the repo rule; timestamps are set when each is written. Functions that are re-created are read from the database behind an MD5 guard, as Phase 3's were (on Neon the baseline holds the final bodies, neon-move-plan stage 2).

| # | Name | Stage | What |
| --- | --- | --- | --- |
| 1 | `marketplace_markets` | 1 | `public.markets`, the Thailand and Bangkok rows; `locations.market_id` filled from the address; the currency check on listing |
| 2 | `platform_channel_pricing` | 2 | The Moto Mangos price list per model; `pricing_inputs()` by channel; snapshot fields |
| 3 | `platform_marketplace_api_reads` | 3 | The `marketplace_api` schema and its reads; `public.shop_boosts` (or a separate `marketplace_` migration, since the table is marketplace-owned) |
| 4 | `platform_marketplace_booking` | 4 | `save_marketplace_customer`, `create_booking`; `store_charges()` re-created to accept and check `marketplace_fee`; `public.marketplace_fees` with its grants (owned by the marketplace, created here for the transaction: §3.5) |
| 5 | `platform_marketplace_requests` | 5 | `request_status` list, `request_expires_at`, reservation state `requested`; `marketplace_peaks()`, `free_units`, `shortage_demand`, the sweep and `reserve_core` re-created; `accept_request`, `decline_request`, `expire_requests()` and its schedule; `locations.request_reply_minutes` |
| 6 | `platform_marketplace_order_rules` | 6 | Cancel reasons and the system check; `order_caller()` and the order functions' Moto Mangos rules (§5); the upward-price refusal in `store_charges()`; `marketplace_fee_status` and `set_fee_status`; `cancel_booking` |
| 7 | `platform_marketplace_events` | 7 | The outbox, its triggers, `claim_marketplace_events`, `finish_marketplace_event`; `get_booking`, `list_customer_bookings`, `booking_status()` |
| 8 | `marketplace_retire_legacy` | 11 | Re-key `reviews` to `tenants.id` and `orders.id`; drop the legacy shop and booking tables and SQL functions (point 15 (b)), in its own PR after the switch is live |

## 5. RLS and who may do what

### 5.1 Who calls

- **`marketplace_api` is the server's only.** The marketplace's server reaches it through `bookOnline()` (bookings) and the `lib/data` adapter (reads), with the service role on the service path of neon-move-plan §8a point 7. A signed-in Moto Mangos customer and `anon` have no grant on any of it.
- **A shop member's answer to a request** goes through the platform's server action. It checks the member's role with `booking_roles('orders')` and calls `accept_request` / `decline_request` as the member. The functions check the role again, so a member can answer only for their own shop (phase-3-plan §3.9 pattern).
- **The renter acts only through Moto Mangos.** A customer who phones the shop to cancel is sent to My bookings (point 3 (b)).

### 5.2 What a shop may do on a Moto Mangos order (proposed: point 9 (a), with F10)

| Action | Before pickup | After pickup | Fee |
| --- | --- | --- | --- |
| See order, rentals, customer (owner, manager, staff) | Yes, contacts included on a pending request (point 7) | Yes | — |
| Accept or decline a request | Yes, until it expires | — | Decline: refunded or not charged |
| Cancel | Yes, with a reason from a list; **always recorded `cancelled_by = shop`** (point 3 (b)) | No (return it) | Refunded or not charged |
| No-show | From pickup plus grace only (built) | — | Kept |
| Assign or change the unit | Yes | Swap | Untouched |
| **Change dates, cancel one rental, unreserve, save as draft** | **Refused** (`marketplace_order`): the renter cancels and books again | Not offered (extend or return early) | — |
| Add to the order, extend, swap, return early, late return | Add: yes; extend, swap, return early: after pickup | Yes, as for any order | Untouched; new charges carry no fee |
| **Change a price** | **Downward only, with a reason** (`staff_can_change_price`); upward refused (`price_above_quoted`) | Downward on booked charges; any price on new charges (outside Moto Mangos) | Untouched |
| Take payment, refund, write off | As any order | As any order | Untouched |
| Archive, unarchive | As any order (settles because of the fee line) | | |

The renter's mind changes ("can I move my dates?") are answered by cancel and rebook, inside the free-cancellation window (Q10).

### 5.3 Tables

| Table | Select | Write |
| --- | --- | --- |
| `markets`, `shop_boosts`, `shop_slug_history` | Public read where the marketplace needs it today (as `stations`); admin writes through the marketplace's admin | Marketplace admin functions |
| `marketplace_fees` | Service role only | `create_booking` (insert); marketplace functions (status) |
| `marketplace_events` | Service role only | Triggers (insert); the drain functions (processed) |
| `orders.request_*`, `marketplace_fee_status` | As `orders` (owner, manager, staff) | Functions only |

Mechanics and drivers see a Moto Mangos booking on the board and timeline as any booking: dates and unit, no customer and no money (phase-3-plan §3.9).

## 6. Neon

3M is the first phase built on Neon after the cutover. What that means here:

- **The service path.** `marketplace_api` is either an exposed schema on the Data API, set through Neon's API (the Console's list can be stale), or reached over the direct pooled connection with `set local role service_role` inside a transaction (neon-move-plan §8a point 7). The choice follows whatever §8a point 7 settles; this plan needs only that the schema is not reachable by `anon` or `authenticated` (Q12).
- **Schema cache.** Every migration run ends with the Data API schema-cache refresh (neon-move-plan stage 2).
- **Users.** `customers.marketplace_account_id` holds the id from our own users table (§8a point 4), as a plain id with no foreign key, like the "who" columns of stage 2a.
- **Jobs.** `expire_requests()` runs on live's pg_cron and on no schedule on staging, so it must be safe when it does not run. A request past its deadline is refused by `accept_request` under its row whatever the job did (root `CLAUDE.md`: jobs only queue; a job must be safe when it does not run). The events drain is app-side.
- **Price trust.** After the move the functions that write prices are callable only through the server's login (neon-move-plan §8). Moto Mangos bookings are always the server's, so `create_booking` already fits; the upward-price refusal of §5.2 is enforced in the database either way.
- **No new extension**, no Realtime, no `pg_net`, no Edge Functions, no `auth` schema (root `CLAUDE.md`).

## 7. Lock order

No new lock class. Every write below takes its locks in the global order of root `CLAUDE.md`, each class sorted, never going back.

### 7.1 Who takes what

| Writer | 1 | 2 | 3 (rows, in order) |
| --- | --- | --- | --- |
| `save_marketplace_customer` | None | None | the customer's row (insert, or `for no key update`) only. Its own transaction, before the booking (§4.4) |
| `create_booking` (`hold`, `reserve`) | All its products, sorted | Picked units | units `for key share`, products `for share`, **listings `for no key update` in product-id order** (the cap), coupon, customer `for key share`, order insert, rentals, reservations, blocks, charges and lines (fee lines among them), redemption, **fee record insert**, outbox (event), counter. As built for `create_order`, plus the two inserts in class 3.9 |
| `create_booking` (`request`) | All its products, sorted | None (no unit held) | products `for share`, listings `for no key update` (the request cap), coupon, customer `for key share`, order insert, rentals, **reservations in state `requested`** (no block), charges and lines, redemption, fee record, outbox, counter |
| `accept_request` | From the order's reservations | Units picked, **per attempt** | the order's row **inside the attempt, after its unit locks** (as `reserve_existing`), units, products, listings, coupon, rentals, reservations (`requested` → reserved), blocks, outbox. Re-reads under the row: `try_again` if anything moved; `request_expired` past the deadline by `clock_timestamp()` |
| `decline_request`, `expire_requests()` | From the order's reservations | None | the order's row (`skip locked` for the job), coupon (use given back), rentals, reservations (→ cancelled / expired), charges (void), outbox |
| `cancel_booking`, shop cancel | As `cancel_order` | | As `cancel_order`, plus the outbox |
| `set_fee_status` | None | None | the order's row `for no key update`, then nothing else (the ledger's pattern) |
| `claim_marketplace_events`, `finish_marketplace_event` | None | None | outbox rows only, `for update skip locked` |
| `save_listing()`, a vehicle leaving | As built | | product's row, then its listing's row: the same two rows in the same order as a booking, so they only take turns |

### 7.2 Notes

- **The request cap is counted under the listing row, as the instant cap is.** Two requests for the last request unit take turns there: one is answered `cap_reached` (gate test).
- **Accepting a request is the one existing-order path that adds blocks to a Moto Mangos order.** It follows the as-built rule for existing orders (F2): the order's row is never held while waiting for a unit lock.
- **The fee record and the event are inserts of new rows** in class 3.9: nobody can be waiting on them, so they add no wait.
- **The customer row** stays `for key share` inside the booking (§4.4). If Mark prefers §7.2's upsert inside the booking (Q5), it becomes class 3.6 `for no key update`, and root `CLAUDE.md`'s 3.6 line changes with it.
- **`lock_timeout = '6s'`** on every new function that waits for these locks. Callers go through `bookOnline()` or the platform's staff path and answer `try_again` for `55P03`, `57014`, `40P01`.
- The static lock-strength and reviewed-writers tests (phase-3-plan §4.4) gain every new function. `create_booking` and `accept_request` join `charge-writers.test.ts`: both hold the order's row (or have just inserted the order) before writing a charge.

## 8. Build stages

One PR each. Migrations stay local until Mark says otherwise; staging as each merges, on his word; live only from `main`, after the cutover. **Fable build** covers locks, RLS, money, availability and job SQL. **Opus + Fable review** is used for security-definer reads (as decision 31). **Opus + Fable check** is used for screens and docs. Mark set "Opus build + Fable review and re-check" for Phase 3's later order stages (30 Nov 2026); whether 3M's order stages (5, 6) follow that or stay Fable builds is Q16.

| # | Stage | Migration | Model | Accept tests |
| --- | --- | --- | --- | --- |
| 0 | **The contract** | None | Opus + Fable check | `lib/data/types.ts` corrected (`NewBooking.payment` without `fee` and the `"THB"` literal; `Booking` with `feeBase`, `fee`, `requestExpiresAt`; minor units and currency) and the adapter typechecks against it; INTEGRATION §1 (fee record exception), §2 (minor units, market time zone), §3.12 (point 5's wording), §3.13 (outbox, not webhook), §5 (mapping); the marketplace `CLAUDE.md`'s fee description; BUILD_PLAN Phases 4 and 5 marked as replaced by this plan and payments-design §9 stage 10. **The list of intended search differences** (point 16 (a)), agreed with Mark before stage 3 |
| 1 | **Markets and minor units** | 1 | Opus + Fable check (Fable reads the listing check) | A THB shop in a JPY market can't be listed; `market_id` set for every seeded location; the pass-down of `referrals_enabled` as a pure function (Thailand on, Bangkok unset → on; Vietnam off); the marketplace's money helpers in minor units with the market's currency, every `formatBaht` and `Asia/Bangkok` of PROGRESS's AS list gone from customer code; search prices on the seed equal today's whole-baht prices × 100 |
| 2 | **Channel pricing** | 2 | Fable build (money) | `quote()` for one product, dates and extras gives the store price for `walk_in` and `booking_page` and the Moto Mangos price for `marketplace`; a model with no Moto Mangos list gives the same total on both; the snapshot names channel and list; all of Phase 2's pricer properties ("never more for fewer days", totals never fall) hold for the Moto Mangos list; the Moto Mangos price table screen (§9) at 375 and 1280 px, English and Thai |
| 3 | **`marketplace_api` reads** | 3 | Opus build + Fable review (role leakage, listed-only) | Every read refused to `anon`, a signed-in customer and a member; an unlisted, unapproved or suspended shop is invisible in every read; search on the seed equal to the legacy search **except the agreed list**, each difference with its seeded example (assigned units, stricter notice, month-to-month over 30 days, minor units); `get_shop_signals` equal to INTEGRATION §3.10's definitions on seeded orders and `null` with no requests; response times recorded |
| 4 | **Bookings and the fee** | 4 | Fable build | The fee as a pure function: every row of §3.1's table, plus a JPY shop and VAT on top; `bookingFee` property: never above the base, never below the minimum unless the base is; `create_booking` refuses a fee line that does not match the rule, a fee line on a non-Moto Mangos order, from a member, or on a charge made after booking; the booking charge total equals what the shop collects; a 90-day booking's fee is on all booked months and placed per §3.4 with no charge below 0; refused booking writes neither order nor fee record; idempotent repeat answers the same order and fee record; **two parallel bookings for the last bike, one success** (3 shops × 30 rounds, 0 deadlocks); hold, confirm, and confirm after expiry (`hold_expired`, settled and kept); the static entry test catches a marketplace file calling `create_booking` or `create_order` outside `bookOnline()`; the customer: two bookings at one shop by one account give one customer, a second shop gives a second, two at once give one row; contacts not in audit |
| 5 | **Request-to-book** | 5 | Fable build | The deadline as a pure function: a DST location, a request made while closed, a deadline capped at pickup; two requests for the last request unit at once: one `cap_reached`; a request does not lower `availability()`'s free count and the sweep, `free_units` and `shortage_demand` ignore it; `accept_request` against an instant booking of the last unit (one wins, the other answers cleanly, 0 deadlocks); accept after expiry refused; the expiry job and an accept at the same instant (one wins); decline gives the coupon use back; staging with no job: an accept past the deadline is still refused |
| 6 | **Moto Mangos order rules** | 6 | Fable build, or Opus + Fable review and re-check (Q16) | Every row of §5.2's table, by role and before and after pickup; a member's cancel succeeds only with a listed reason and records `shop`; `fee_unpaid` only by the system, `declined` only by the shop; `cancel_booking` by another account refused; the customer's cancel and the shop's pick-up at the same instant (one wins, `try_again` or clean); an upward price change on a booked Moto Mangos charge refused, downward taken with a reason; `set_fee_status` refuses a non-Moto Mangos order and an unknown value; the fee record unchanged after every allowed edit; every path that voids a charge holding a fee line is a whole-order void |
| 7 | **Events and the renter's status** | 7 | Opus build + Fable review | One test per arrow of INTEGRATION §5 through `booking_status()`; each transition gives its one event with who, reason and the platform's time; an event processed twice acts once; one order's events handled in order; a cancel one minute either side of the 72-hour cut-off in a DST zone gives the right `feeWhenEnded` outcome from the event's time |
| 8 | **The adapter switch and the booking link** | None | Opus + Fable check | Every `lib/data` function reads `marketplace_api` and nothing reads a legacy table (a revoke test); checkout and My bookings work end to end with the fee simulated (`BOOKING_ENABLED` on in previews only, Q1); `/shops/<slug>` answers the shop page today and redirects to the market path once markets exist, in every language prefix; a shop that is not listed shows the "not taking bookings" page, not a 404; a booking through the link carries the same fee as one through search; a slug change on a listed shop refused or redirected (Q13); Playwright 375 and 1280 px, the marketplace's languages |
| 9 | **Platform screens** | None | Opus + Fable check | The Moto Mangos badge; a Requests tab on the Today board with a countdown, Accept and Decline (staff yes, mechanic no); fee status and "collect ฿X" on the order page; the booking link card for owners and managers of a listed, approved shop only, with a copy button; actions hidden per §5.2 with the database's refusal in words if reached; 375 and 1280 px, English and Thai, new strings on Korn's list |
| 10 | **Abuse guard and the checkout hold** | None, or a small one | Opus + Fable check | Two bookings for overlapping dates at two shops at once: at most one stays, the other cancelled with nothing charged; the checkout hold's length (Q14) shown and kept |
| 11 | **Legacy tables** | 8 | Opus build + Fable check; Mark runs the counts on live | Row counts of every legacy table on live (read-only, Mark at the keyboard); reviews re-keyed keep their shop and booking; vendor screens, `current-db.ts` and the legacy SQL functions removed; the photo buckets already on R2 (Neon stage 6) |
| 12 | **Wrap-up** | None | Opus + Fable check | The SPEC accept lines named in the suite; demo seed with Moto Mangos orders in every status (instant, request pending, accepted, declined, expired, cancelled each way, no-show, returned); help articles (Fable checks fee and cancellation wording); doc edits (§13); PROGRESS |

Order: 0 → 1 → 2 → 3 → 4 → 5 and 6 (either first) → 7 → 8 and 9 (either first) → 10 → 11 → 12. Stage 11's drop lands only after stage 8 is live and Mark says so.

## 9. Screens

| Screen | App | Who | What |
| --- | --- | --- | --- |
| **Checkout** | Marketplace | Signed-in customer | Dates and times within hours; price breakdown: rental (Moto Mangos price), extras, delivery, discounts, **"You pay ฿X to Moto Mangos now / at [date]. You pay ฿Y to [shop] at pickup"** (payments-design §4.1), deposit apart; deposit and cancellation policy; request mode shows "the shop answers by [time]" |
| **Booking page, My bookings** | Marketplace | Customer | Status from `booking_status()`, code, map, contacts only once confirmed, Cancel with what happens to the fee |
| **Shop page via the booking link** | Marketplace | Anyone | As today, from `marketplace_api`; the off state |
| **Today board › Requests** | Platform | Owner, manager, staff | Pending requests with a countdown, customer and contacts, Accept / Decline (reason list) |
| **Order page** | Platform | Owner, manager, staff | Moto Mangos badge; fee status ("confirmed, fee due [date]" / "paid, collect ฿X at pickup"); the fee line shown as "Moto Mangos booking fee (paid online)"; actions per §5.2 |
| **Product › Moto Mangos tab** | Platform | Owner, manager | "Use my store prices" (default) or "Own Moto Mangos prices", with the price-list editor; the store price beside it |
| **Settings › Moto Mangos** | Platform | Owner, manager | The booking link with a copy button: "Use this as the booking button on your Google Business Profile" |

375 px for every staff screen; English and Thai together; Thai lines on Korn's review list.

## 10. Tests with true concurrency

On gates (never `pg_sleep`), in THB (Bangkok), USD (New York, DST) and VND (Saigon), many rounds, exact outcomes, nothing half-written, deadlock count unchanged:

1. Two Moto Mangos bookings for the last instant unit; one Moto Mangos and one walk-in for the last unit.
2. Two requests for the last request unit.
3. `accept_request` against an instant booking of the last unit; against `expire_requests()`; against the renter's `cancel_booking`.
4. `cancel_booking` against the shop's `pick_up`.
5. Two bookings of one product at two places (they take turns at the listing row).
6. `save_listing()` lowering the cap against a booking.
7. `save_marketplace_customer` twice at once for one account and shop.
8. A Moto Mangos booking's hold against the sweep at the expiry instant.
9. Phase 3's races re-run with Moto Mangos orders in the mix (the stage 2b port's list).

Not truly testable: real fee charges and refunds (Phase 7 stage 10); a real Google Business Profile button (checked by hand once); poor connections at checkout.

## 11. Risks

| Risk | Mitigation |
| --- | --- |
| 3M waits on Phase 3's end, the charge rules and the whole Neon move | §0 makes them gates; stage 0 (docs and types) can start before the cutover |
| The fee line breaks settling or auto-archive in a case nobody tried | The fee lines are written once and voided only with the whole order (§3.4); the invariants of phase-3-plan §6.4 checked after every race round with Moto Mangos orders in it |
| A shop changes a Moto Mangos booking so the fee no longer fits it | §5.2 refuses date changes, part cancels and upward prices before pickup |
| The request state leaks into a reader that counts it as stock | Every reader of `reservations` is listed in stage 5 and tested to ignore `requested` |
| Search changes on purpose and the "identical" test hides it | The written list of intended differences, agreed before stage 3 |
| Moving `bookingFee` changes amounts on the marketplace side | The old tests' cases kept where the rule did not change; every change listed in §3.1's table |
| A marketplace-owned table written by a platform function | One exception, recorded in INTEGRATION §1, with a grant test |
| Shops find a phone cancel counting against them | Recorded as the shop's by rule; (c) of point 3 kept for later |
| Legacy rows lost at the drop | Count first, move what has rows, drop in its own PR after the switch is live |

## 12. Open points: questions for Mark

Each has a recommendation; nothing is decided until Mark says so.

1. **Bookings on before the fee can be charged?** The fee rails are payments-design stage 10, after 3M. **Recommended:** 3M ships with `BOOKING_ENABLED` off in production (search and shop pages switch to the platform), and bookings turn on with Phase 7 stage 10. The other option is to take bookings with the fee unpaid for a time, which breaks "fee charged 3 days before pickup".
2. **Charge rules before 3M, as the SPEC says, or after?** Recommended: before, as written, so the pricer changes once at a time (charge rules, then channel pricing).
3. **This plan's place in the order: does 3M start the day the cutover is done?** Stage 0 can start before it. Recommended: yes for stage 0, and the rest after the cutover.
4. **The fee receipt:** you restated "a standard receipt". **Should we still ask Korn (K1)** before the first real fee, and say what changes once Mango Works is VAT-registered? Recommended: yes.
5. **The customer record: saved in its own call before the booking (§4.4), or upserted inside it as §7.2 says?** Recommended: its own call. The lock order stays as built.
6. **Where the fee line sits on a long rental:** carried over the booked charges in due order, never below 0 (§3.4), or all on the `booking` charge as decision 38 says, which can make it a credit charge? Recommended: carried.
7. **Items for sale bought with a Moto Mangos booking**: in the fee base? Recommended: yes ("everything booked through Moto Mangos").
8. **The fee minimum per currency** beyond THB's ฿50: JPY, VND, USD? Recommended: set per market when each market is created, never a default.
9. **The Moto Mangos price table:** a channel price list in the existing price-list tables (§3.2), or a separate table per model? Recommended: a price list. **Also (from point 10):** should ranking or a "best deal" sort favour shops whose Moto Mangos price is not above their store price?
10. **After booking:** (a) is an extension arranged with the shop priced at the store price? (b) May a renter ask the shop to move dates before pickup, or always cancel and rebook (§5.2)? (c) On an early return, does the shop bear the fee on the unridden days (the fee is fixed)? Recommended: (a) store price; (b) cancel and rebook; (c) yes, said in the shop's help.
11. **Referral attribution:** kept on the fee record with `referralCode` dropped from the platform's booking (point 13 (a)), or stored on the order as INTEGRATION says? Recommended: the fee record.
12. **How the marketplace server reaches `marketplace_api` on Neon:** an exposed schema on the Data API with a service-role token, or the direct pooled connection? This follows neon-move-plan §8a point 7. Recommended: whatever that point settles, applied to both apps the same way.
13. **A listed shop's slug:** fixed once listed, or changeable with the old one redirecting? Recommended: changeable with a redirect (`shop_slug_history`), since shops rename.
14. **The checkout hold:** the shop's `hold_minutes`, or one Moto Mangos hold for every shop? Recommended: one Moto Mangos hold (for example 15 minutes), so renters see the same at every shop.
15. **"One unpaid booking for overlapping dates":** checked before and after the booking (a race leaves a second booking for seconds), or exact with a new account-wide lock at the top of the lock order? Recommended: before and after.
16. **Build model for stages 5 and 6:** Fable builds, or Opus builds with an independent Fable review and re-check, as you set for Phase 3's stages 4 to 6 on 30 Nov 2026? Recommended: Fable build for stage 5 (a new reservation state and a new lock path), and Opus with review and re-check for stage 6.
17. **A shop's cancel at the customer's request:** always counted as the shop's (point 3 (b)), with the confirm flow (c) left for later? Recommended: yes.
18. **Korn K2**, the VAT treatment of the `marketplace_fee` line: needed before the first real booking on a shop that adds VAT on top. Recommended: ask with K1.

## 13. Doc edits this plan will need (owner keeps the spec)

- `docs/phase-3-plan.md` §7: a pointer to this plan, and F1 to F16 marked where they apply (or §7 left as history with a note). Decision 38's "on the `booking` charge" if Q6 is answered "carried".
- `docs/INTEGRATION.md`: §1 (the fee record exception, `markets`, `shop_boosts`), §2 (minor units, market time zone), §3.12 (point 5's wording; `referralCode` per Q11), §3.13 (outbox), §5 (the mapping function). Stage 0.
- `docs/platform/SPEC.md`: Data model (`marketplace_fee_status`, `request_expires_at`, reservation state `requested`), build order (charge rules per Q2), the 3M accept line with "except the listed differences".
- `docs/marketplace/SPEC.md`: request reply window ("default 2 hours" against "at most 4 hours in opening hours"), PromptPay at booking (payments-design §12), the fee breakdown with delivery.
- `docs/marketplace/BUILD_PLAN.md`: Phases 4 and 5 replaced by this plan and payments-design §9 stage 10.
- `apps/marketplace/CLAUDE.md`: the fee description (payments-design §4.2 replaced the application fee).
- Root `CLAUDE.md`: the lock-order lines for `create_booking`, `accept_request` and the request cap; class 3.6 only if Q5 is answered "inside".
- `docs/PROGRESS.md`: an entry per stage.
