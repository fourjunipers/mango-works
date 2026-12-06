# Progress

What's done, open decisions and known issues, across both apps. Update this at the end of every session so the next one starts clean.

## Status (12 Nov 2026)

| Track | Where it stands |
| --- | --- |
| Repo | **Step R** merged to `main` (PR #5). GitHub repo renamed to `fourjunipers/mango-works`; Netlify site `bike-booking-th` relinked to it |
| Marketplace (Moto Mangos, `apps/marketplace`) | Customer search and pages live on the `lib/data` adapter (Phase 3). Booking fee, fee lifecycle and the `BOOKING_ENABLED` flag merged to `main` (step 2, PR #6). Nothing uses them yet |
| Platform (`apps/platform`) | **Phase 0** (foundations) merged to `main` (PR #7, 10 Nov 2026) and deployed on the Netlify site `mango-works-platform` (staging data): auth, tenants, memberships, roles, RLS, app shell, staff app with its 4 tabs (placeholders), demo seed, CI. **Phase 1a** (fleet core) is built on `platform/phase-1a-fleet-core`, PR open |
| Database | 53 migrations on `main`, **all 53 on live since 12 Nov 2026** (see below). Platform tables live in the `platform` schema from Phase 1a. Live = today's Bike-Booking project (migrations only from `main`). Staging = Supabase project `mango-works-staging` (Singapore), with all 48 and the demo seed |

Build order after the 10 Nov 2026 review (docs/platform/SPEC.md › Review decisions): 0 → 1a → 2 → 3 → **Neon move** → 3M → 1b → 4 onward → **go-live preparation** (Netlify Pro, functions to Singapore). The Neon move was decided on 19 Nov 2026: spike first, live always on (next section).

## Platform: Phase 3 stage 12 part B, wrap-up (branch `platform/phase-3-stage-12-wrapup`, 5 Dec 2026)

Plan §8 row 12, part B: the demo seed in every status, the accept suite named per spec line, the help articles, the §13 doc edits, and issues 114 and 120. From `origin/main` at `5e7ab6b` (PR 116 merged). **No migration.** Tests first wherever a behaviour changed, each seen red.

1. **Issue 120 (the lock-order set-up could come back empty).** The cause that is not chance: `sql()` in `tests/db/helpers.ts` answers `out: ""` when psql fails, and the set-up read the pair from `out` without looking at `failed`, so any SQL error looked like "no pair". New `sqlValue()` throws with psql's message (`tests/db/sql-helpers.test.ts`, seen red first). The test in `reservations.test.ts` reads through it and, when the shop's units really give no pair of the kind it needs, adds a unit and asks again (at most 8), so it always tests something.
2. **Issue 114 (browser tests sharing demo bikes).**
   - `e2e/fleet-claims.ts` says which spec may book or read which BSR demo bike; `tests/fleet-claims.test.ts` (a unit test, red first at `2482d0e`) fails on a bike booked by two specs, a demo bike used by a spec that hasn't claimed it, or any spec booking the Wave (the seed's own).
   - `e2e/own-fleet.ts`: `ownVehicle()` makes a product and units of the test's own (as BSR's owner, priced through `save_product_pricing`) and `retireOwned()` deletes or retires them after the test. Every booking "from now" and every timeline drag in `calendar.spec`, `orders.spec`, `stage-12.spec` and `order-follow-ups.spec` uses one: no more Click collision, no Fazzio lock, no reliance on a free slot.
   - The timeline's drag tests waited on a fixed time and passed only on a retry; the Gantt now carries `data-read-at` (the read's time) and `confirmAndRead()` waits for it to change after each confirm. The old out-rental test failed on the second run in the same half hour (reproduced locally); the new one passed `--repeat-each=3`.
   - The same-kind swap tests in `tests/db/order-changes.test.ts` used to hit `unit_taken` in the full suite: they now use a vehicle of their own with two units (comment in the file). **The exact cause was not reproduced** (it needs the full suite): `swapUnitsFor()` judges a unit free over `[at, ends_at]` and leaves the buffers to the database, so a unit free by that test can still clash once buffers are added. Worth a look in a later stage.
   - CI's `retries: 2` is left as it is; nothing should need it now.
3. **Demo seed in every status** (`scripts/seed.mts` › `seedBsrOrderStatuses()`): six Honda Wave 125i (`DEMO-021` to `026`, added to `scripts/demo/bsr-fleet.csv`) carry eleven orders made through `bookAsStaff()` and the order functions: reserved with WELCOME10, draft, held, out, overdue, returned, a second booking with the returning-customer discount, archived after payment, cancelled, mixed, and one with a cancelled rental re-priced. Safe to run again (made once; Chai's hold is held again when it has run out). Documented in `docs/platform/demo-seed.md`; checked by `e2e/demo-seed.spec.ts`. `scripts/ts-resolve.mjs` lets the seed import the app's booking code (`server-only` resolves to the tests' stub). **Not seeded:** `requested` (3M) and an online hold cancelled as `expired`.
4. **Accept suite named per spec line.** The tests carry the line they prove ("Phase 3 accept: …", "Stage 12 accept: …"); `tests/db/phase-3-accept.test.ts` adds the database half (selling or retiring a unit with a real booking ahead refused, a past one allowed; an overlap refused with `unit_taken`, nothing written, and the words naming the order in the way). `tests/phase-3-accept-suites.test.ts` reads SPEC's Phase 3 accept line and plan row 12 and fails if a clause has no named test. **The one line with no test: "staging on Mark's word"** (an owner's step).
5. **Help articles**, English and Thai (`docs/help/th/`, the first Thai articles): the vehicle timeline, the month calendar, uses per customer, the returning-customer discount from real orders (rewritten), retiring a service on orders; and, **for Fable's check before merge**, `orders/take-a-payment.md` and `orders/refund-or-write-off-credit.md`. `create-a-coupon.md` and `delete-or-restore-a-product.md` updated. Checked by `tests/help-articles.test.ts` (front matter, Thai twin, README index, every quoted message found in `en.json` or `th.json`). **Still without articles:** New order, the order page's other actions, the today board, the order list and Settings › Orders (stages 9 and 10).
6. **§13 doc edits.** SPEC: the data model's order tables as built (enums read from the database; `allocations` and `downtime` replaced by `reservations` and `unit_blocks`), the order statuses of §2.3, the accept line's note, "Remove for good" under Phase 1b. Root and platform CLAUDE.md already had theirs. **`docs/INTEGRATION.md` §7 stays for 3M.** Checked by `phase-3-accept-suites.test.ts` › "doc edits (§13)".
7. **Thai:** no new `th.json` strings; the Thai articles and five wording questions (write off, return early, back to draft, ออเดอร์ or คำสั่งซื้อ, two meanings of เปลี่ยนรถ) are on `docs/platform/thai-review-products.md`.

## Platform: Phase 3 stage 12 part A, customer coupons (branch `platform/phase-3-stage-12-coupons`, 5 Dec 2026)

Plan §8 row 12 and §5.1, the customer-coupon part only. From `origin/main` at `5d5babf`. **Part B is left for later**: the demo seed in every status, the accept suite named per spec line, the help articles and the §13 doc edits. **An independent Fable review comes before merge** (Mark, 5 Dec 2026). Every behaviour had its test written first and seen red.

**One migration, `20261209000100_platform_customer_completed_rentals`** (Mark, 5 Dec 2026). **On staging since 5 Dec 2026, 83/83 (applied out of order; see "On staging" below); not on live.** The plan gave stage 12 no migration. One was needed because the returning-customer discount counts `platform_private.completed_rentals()`, which neither a signed-in user nor the server may call. Until now that count reached the app only inside `order_view()`, which needs an order. New order, a re-price and `bookOnline()` all need it for a customer before any order (or apart from one). The migration adds `platform.customer_completed_rentals(tenant, customer)`, a read-only wrapper: stable, security definer, empty search path, no lock, revoked from `public` and `anon`, executable by `authenticated` and `service_role`. It answers `{ok: true, completed_rentals}` to owners, managers and staff of that shop and to the server. Everyone else gets `not_allowed`: mechanics, drivers, other shops' members, a signed-in stranger and a Moto Mangos customer. A signed-out visitor has no grant at all (42501). A customer of another shop, one that doesn't exist and a null id all answer `not_found` alike, so the call can't be used to probe. Tests: `tests/db/customer-completed-rentals.test.ts` (each role across two shops plus a stranger, a Moto Mangos customer and anon; the cross-shop customer; the count equals `order_view()`'s and follows a second return; stable, security definer, empty search path), and `default-grants.test.ts` › "stage 12". **Since case 5 (Mark, 5 Dec 2026, option A)** the same migration also adds `platform_private.took_returning_discount(tenant, order)` (stable, security definer, empty search path, reads only, revoked from `public`, `anon` and `authenticated`) and re-creates `platform.swap_order_coupon()` as stage 5 left it, with one refusal added (10 below). Its locks are unchanged.

1. **The returning-customer discount comes from the customer's real orders.**
   - `@mango/booking` adds `completedRentalsOf()`, which calls the new function. It returns 0 with no customer and throws on any refusal.
   - **`bookOnline()` looks the count up itself** from the customer it is given, and no longer accepts one from the caller (Mark, 5 Dec 2026).
   - Staff booking (`lib/staff-booking.ts`) reads it the same way.
   - New order says "Includes the returning-customer discount" under its totals when the discount applies (already in the total, so not taken off again).
   - Tests:
     - `book-online.test.ts`: the count is read for the customer; a caller's count is ignored; no customer means no read and no discount; `not_found` throws with nothing reserved.
     - `lib/coupons.test.ts`.
     - `lib/order-stage9.test.ts`: the New order total.
     - `tests/db/coupons.test.ts` › "stage 12": a returning customer pays 48,000 and a new customer or none 60,000, both staff and online. Seen red against the old caller-given count.
2. **A re-price keeps the returning discount exactly as the stored booking charge had it, and never adds it afterwards** (Mark, 5 Dec 2026).
   - `repriceBooking()` (`lib/order-changes.ts`) passes the count needed when the booking took the returning discount (`tookReturningDiscountAtBooking()`, read from the booking charge's snapshot: see 7 below), and 0 otherwise. It never reads the customer's count now, and it carries the same flag unchanged onto the charges it issues.
   - Tests (`tests/db/order-changes.test.ts` › "the returning-customer discount on a re-price (stage 12)"):
     - Booked as a returning customer: the discount stays. Seen red against the hard-coded 0.
     - The customer returns another rental between booking and re-price: nothing is added.
     - This order's own rental is returned, then the order is re-priced: nothing is added.
     - The last two were seen red against a version that read the fresh count.
   - Also `lib/returning-reprice.test.ts`.
3. **"Uses per customer" on the coupon form.**
   - Settings › Coupons gains the field `max_uses_per_customer`, a whole number from 1, or empty for no limit. The help line says a booking with no customer can't use the coupon.
   - It is saved through `save_coupon()` (the column and its rules are stage 6's) and said in History ("set the uses per customer of … to N / to no limit").
   - Tests: `lib/coupon-screens.test.ts`.
4. **Retire offered for a reserved service.**
   - Deleting a service that is on an order (23503) now answers "This service is on orders, so it can't be deleted" and offers "Retire instead" (the ActionForm `offers` pattern).
   - A retired service shows a Retired panel with "Bring back". Deleting a retired service gives the refusal with no offer.
   - Gear and items for sale keep "has stock"; vehicles keep "has vehicles".
   - `lib/product-delete.ts` and its tests.
5. **Browser test** (`e2e/stage-12.spec.ts`): all three, at 375 px and 1280 px, in English and Thai.
   - The returning test's completed rental is made through the order functions as BSR's owner (create, pick up, return), timed to the second: from now, or from just after the bike's last block on the Honda ADV 160 (one plate per width). A returned booking keeps its block up to the return, and New order's picker moves in 15-minute steps, so booking "now" on the screens could not be re-run straight away. Picking up and returning on the screens is `orders.spec`'s.
   - New order then checks the amounts: ฿600 for a new customer, and for the returning customer "Includes the returning-customer discount −฿60" with the total ฿540, in English and Thai.
6. **New Thai strings** are on `docs/platform/thai-review-products.md` (stage 12 part A section).
7. **The stored quote snapshot moved to version 2** (review of PR 116, Mark 5 Dec 2026). No migration.
   - Why: the review found that additions never got the returning discount and that a re-price read whether a returning-discount line happened to be stored. Mark's rule (5 Dec 2026): the bigger discount wins at booking and that result is fixed for the life of the order, so whether the booking took the returning discount is recorded on the booking charge's snapshot. The snapshot reader refuses any unknown field, so the flag needed a new version.
   - `packages/core/src/quote-snapshot.ts`: `SNAPSHOT_VERSION` 2, an invoice-level `returningDiscountAtBooking` (stored `returning_discount_at_booking`): this booking took the returning discount. New snapshots are always written as version 2; the flag comes from `SnapshotContext.returningDiscountAtBooking` (false when not given).
   - The step from 1 to 2 (`UPGRADES[1]`) sets it to true when the version 1 snapshot already holds a returning-customer discount entry, and false otherwise, so a booking stored before keeps what it had. Lines only take the new version. Tested both ways in `quote-snapshot.test.ts`; the tests that were tied to version 1 now start from a real version 1 or use `SNAPSHOT_VERSION`.
   - Written at booking by `bookOnline()` and `bookAsStaff()` from the booking's own decision (`tookReturningDiscount()` in `@mango/booking/coupons`: the returning discount is among the discounts decided; false when a coupon that can't be combined with it took more). Carried forward unchanged by every re-price. Read by `tookReturningDiscountAtBooking()` through the upgrade, so version 1 bookings read correctly. No separate "was returning" flag is kept.
8. **Additions follow the booking** (Mark's rule, 5 Dec 2026): `additionFor()` gives the returning discount only when the booking took it, so a later re-price of the added rental changes nothing. When a coupon beat it at booking, an addition is charged in full, and removing the coupon later does not bring the returning discount in.
   - Mark's four worked cases (`tests/db/order-changes.test.ts`, "the returning-customer discount on a re-price (stage 12)"), committed on their own before the code change: (1) a returning customer books ฿600 with a ฿100 coupon: the coupon wins (฿500) and a ฿200 addition is charged in full (฿700); (2) the same order, the coupon removed and re-priced: ฿800, no returning discount; (3) a returning customer books ฿600 with no coupon (−฿60): a ฿200 addition gets 10% off (฿180) and a later re-price keeps both; (4) a new customer: no returning discount on the booking or additions, before or after a re-price. They replace this branch's earlier review tests, which followed a "was returning at booking" rule Mark did not choose. Seen red at the test commit: cases 1 and 2 failed (the ฿200 addition got 10% off, ฿180, so the order was ฿680); cases 3 and 4 passed on the old code, which already gave an addition the discount for a returning customer with no coupon and none for a new customer. Case 5 failed at its test commit (the re-price applied the ฿100 coupon).
   - `returnedOnce()` books a one-bike vehicle of its own (own commit): at the commit before it, `order-changes.test.ts` alone failed 2 of 88 (the two L1 tests of "a price change kept through a re-price (S1)", their booking of the shared 40-unit `bike` from an hour ago answered `unavailable`). The stage 12 cases' six returned rentals were on that `bike`, and a returned rental keeps its block up to the return, so they used up units the later cases book around now. With the helper alone, 88/88.
9. **A retired service can't be booked** (`tests/db/retired-service.test.ts`): `create_order()`, `add_to_order()` and `save_order()` each answer `product_not_found` with nothing written. Seen red with the service left unretired (`RETIRED_SERVICE_RED=1`).
10. **A coupon that can't be combined is refused once the booking took the returning discount** (Mark, 5 Dec 2026, option A: case 5). This keeps "decided at booking, fixed for the life of the order" true in every case.
   - `swap_order_coupon()`, the one way a coupon is put on an order after its booking, answers `coupon_not_combinable_with_returning` when the new coupon has `with_returning_discount` off and an open booking or month charge's snapshot says the booking took the discount (`took_returning_discount()`: version 2 by `returning_discount_at_booking`, version 1 by a returning-customer entry, as the app's upgrade reads it). The check runs under the order's row and the coupon rows, inside the sub-transaction, so the old use given back is undone and nothing is written. It is raised with its own SQLSTATE, `RSV05`, and caught by that code, not by the message text (CLAUDE.md); stage 5's other refusals there still pass `sqlerrm` on, left for later ([issue 118](https://github.com/fourjunipers/mango-works/issues/118): every order function that answers `sqlerrm` as the reason, and `refusalOfError()`). The app reads `RSV05` by its code too (`refusalOfError()` in `lib/order-calls.ts`; `lib/order-recheck.test.ts`, seen red first), and the re-price's own refusal reads the coupon's `with_returning_discount` flag, never a message.
   - `repriceBooking()` refuses the same before any call, whichever discount would be bigger, so the coupon dialog's Check names it. English and Thai words under `OrderActions.refusal` (on the Thai review list).
   - Unchanged: a coupon that combines with the discount, removing a coupon, and coupons on orders whose booking took no returning discount.
   - Drafts becoming bookings (`order-changes.test.ts`, three tests after case 5): a draft with a coupon for a returning customer, reserved as the order page does it (`reserve_order()`). (1) ฿100 coupon, customer already returning: the coupon wins (฿500), flag false. (2) ฿50 coupon, customer already returning: the returning discount wins (฿540), flag true. (3) Known limit (Mark, 5 Dec 2026, plan §5.1): a draft's discount is decided when it is saved and Reserve keeps it; saved with a ฿50 coupon for a new customer (฿550), the customer returns a rental, Reserve: still ฿550, flag false ([issue 119](https://github.com/fourjunipers/mango-works/issues/119) proposes deciding again at Reserve). A confirmation only: no draft code or Reserve changed. All three pass.
   - Not on a draft (Mark, 5 Dec 2026): a draft is not a booking yet, so the refusal is for held orders only, in the database and in the re-price. Since item 11, a draft's re-price decides the discounts again.
   - Test (`tests/db/order-changes.test.ts`, case 5), committed before the change: a returning customer holds ฿600 with no coupon (฿540); the re-price with a ฿100 coupon is refused; `swap_order_coupon()` sent the coupon with a valid re-price is refused with the code, and the order's coupon, its uses and its charges are as before; a later re-price still gives −฿60 (฿540).
11. **Fable's re-check of PR 116 (CHANGES), three findings fixed** (Mark, 5 Dec 2026). Each had its tests committed and seen red before the change (commits below).
   - **Drafts are re-decided on every re-price** (finding 1, Mark chose option 2). While an order is a draft, `repriceBooking()` re-prices the whole order (all its charges, so one decision stands on each), counts the customer's completed rentals at that moment (`order_view()`'s count), decides the bigger discount and stores `returning_discount_at_booking` from that decision (`tookReturningDiscount()`). Held or booked: unchanged, the flag is carried. Tests (`order-changes.test.ts`, "draft re-decided"): (a) a returning customer's draft with no coupon (฿540, flag true); a ฿100 non-combinable coupon put on the draft wins (฿500, flag false); after Reserve a ฿200 addition is charged in full, removing the coupon re-prices to ฿800 with no returning discount, a second non-combinable coupon is not refused for the returning discount (฿700), and `took_returning_discount()` answers false. (b) A draft with the ฿100 coupon (฿500), the coupon taken off on the draft: −฿60 comes back (฿540, flag true), kept at Reserve. (c) A new customer's ฿600 draft; the customer returns a rental; the draft's dates change: −฿60 (฿540, flag true), kept at Reserve. Red at `2b72eb9` (a: flag stayed true after the coupon; b and c: no returning discount taken). **(c) was first written with a ฿50 coupon** and the date change was refused `coupon_not_valid`: stage 5's rule that a date change leaving the coupon applying to nothing is refused (here the returning discount now beats it). Rewritten with Mark's other variant (฿600, no coupon) at `d57f27e`, seen red on the old code, then green. Draft tests 1 to 3 still pass; test 3 (no re-price between the save and Reserve) documents what remains of the limit (plan §5.1; issue 119, commented).
   - **The flag is read from open addition charges too** (finding 2): `tookReturningDiscountAtBooking()` and `platform_private.took_returning_discount()` (in `20261209000100`, still local only; the stack was reset) read `booking`, `period` and `addition`. Test: a returning customer's booking took −฿60 and a ฿200 addition got 10% (฿180); the booking's one rental cancelled (its charge voided, only the addition open); the SQL reader still answers true, and the added rental's date change keeps ฿180 with −฿20. Red at `50a5287` (the SQL reader answered false; the unit test in `returning-reprice.test.ts` too).
   - **A coupon's own validity before case 5** (finding 3): the re-price's refusals are one pure function, `couponChangeRefusal()` (refactor at `a4a66d1`, same order), and `coupon_not_valid` (switched off, expired, any rule of the coupon's own) now comes before `coupon_not_combinable_with_returning`, as `swap_order_coupon()` already orders them. Unit tests in `returning-reprice.test.ts`, red at `4a501c5`. A good coupon that loses to the returning discount is "decided", not refused, so this can't hide case 5.

**Checks (6362x).**
- After the re-check fixes (item 11; a local reset for the edited migration; touched files one at a time, no local full suite): `order-changes` 96/96, `coupons` 64/64, `order-edits` 38/38, `customer-completed-rentals` 6/6, `default-grants` 46/46, `charge-writers` 9/9, `lock-takers` 2/2, `order-core` 38/38. Platform unit tests 1017/1017. Typecheck and lint clean. CI runs the full suite.
- Before the re-check: DB tests (touched files, one at a time, after a local reset): `order-changes` 92/92, `coupons` 64/64, `order-core` 38/38, `product-extras` 30/30, `retired-service` 3/3, `customer-completed-rentals` 6/6, `default-grants` 46/46; and for the re-created `swap_order_coupon()`, `order-edits` 38/38, `lock-takers` 2/2, `charge-writers` 9/9.
- Unit tests: platform 1013/1013, core 771/771, booking 59/59, db 11/11, marketplace 370/370.
- Typecheck and lint: clean.
- Browser: `stage-12.spec.ts` 6/6, and again on the same database.
- Full database suite, locally (5 Dec 2026, after a local reset): platform **1,392 passed, 3 failed** of 1,395 (59 of 61 files clean). The failures: the two "swap to another bike of the same kind costs nothing more" tests in `order-changes.test.ts` (`unit_taken` on a bike the swap options offered as free, on the shared 40-unit `bike`; noted on [issue 114](https://github.com/fourjunipers/mango-works/issues/114)), and the lock-order setup in `reservations.test.ts` ("no such pair among 8 units"; [issue 120](https://github.com/fourjunipers/mango-works/issues/120)). Each file passes alone (92/92 and 68/68, run again straight after). Neither test changed in this PR. The marketplace database suite was not run locally (this worktree has no `apps/marketplace/.env.local`, so its guard stopped every file before any test); left to CI.

**Local set-up.**
- Worktree `C:\dev\mango-works-stage-12-coupons`.
- Its own stack `Bike_Booking_phase3_s12`, started with CI's service list. Ports: API 63621, database 63622, shadow 63620, Studio 63623, mail 63624, analytics 63627, pooler 63629.
- `supabase/config.toml` stays local only (`--skip-worktree`).
- Playwright port 3312.
- The stage 11 stack (6352x) was left alone.

**On staging (5 Dec 2026, 19:59 Bangkok):** migration `20261209000100_platform_customer_completed_rentals` pushed to staging (`qafhmdxsodeqkeznafaq`) via `--db-url` from `origin/main` at `5e7ab6b` (PR 116 squash-merged), on the owner's word ("push to staging", this migration only), with `supabase db push --db-url --include-all` (CLI 2.121.0; never `--linked`). **Applied out of order:** `20261210000100_platform_timeline_overdue` was already on staging, so the CLI needed `--include-all`; the dry run listed this migration alone (no seeds, no roles). **Overlap check: no shared objects.** This migration creates `platform.customer_completed_rentals()` and `platform_private.took_returning_discount()` and re-creates `platform.swap_order_coupon()`; `20261210000100` re-creates `platform.timeline()` only. Before the push, staging's history held every local migration but this one, and nothing the repo lacks (82 against 83). Verified after: the version is in staging's history (83/83); the three bodies' md5s equal the ones worked out from the migration file (`customer_completed_rentals` `ba6c7aa1…`, `took_returning_discount` `9233a7cc…`, `swap_order_coupon` `4deb5c48…`, which carries the `RSV05` `coupon_not_combinable_with_returning` refusal; it was `d18bec78…` before), with their grants and settings as the migration states (`lock_timeout=6s` kept on `swap_order_coupon`); `timeline()` body md5 still `80c16f7990fc344bce87a03c113dcd4c`. The connection string was read from `apps/platform/.env.local` into each command's own environment, checked to name `postgres.qafhmdxsodeqkeznafaq` and not live's ref, and never printed; the checks were read-only queries through `pg` from a scratch script. Live untouched. No test suite was run; no local stack was started.

## Platform: the timeline shows a rental overdue since before its window (branch `platform/timeline-overdue-before-window`, 5 Dec 2026)

The follow-up recorded under stage 11's Known (Fable review of PR 113). From `origin/main` at `e9aa497` (PR 113 merged). Built on Opus; **an independent Fable review comes before merge**. **One migration, local only (not on staging, not on live):** `20261210000100_platform_timeline_overdue.sql`. (`20261209000100` is taken by stage 12's branch, still unmerged.)

**What changed.** `platform.timeline()` is re-created behind the MD5 guard (the body 20261204000100 left, `4461eacab99c162e803b20307d02a309`). A unit's blocks were only those that overlap the window; they now also include the block of every rental on that unit that is picked up and not returned (its reservation `out`) and was booked to end at or before the window's start (`ends_at <= p_from`: with no after-buffer such a block ends exactly at the start of the half-open window). Such a block is like any other in the answer (`"overdue": true`), and the calendar draws it from its start, or the window's start, to now, as `gantt.tsx` already did for an overdue bar (`drawnEnd()`). **How it reads them (Fable review of PR 117):** once, before the vehicles: the reservations through `reservations_out_end_idx` (`state = 'out'`, by end), their blocks through `unit_blocks_reservation_idx`, keeping only blocks not in the window (the window's read already has the others, so each block comes once). Each vehicle's blocks are then the window's, read as on `main` (`unit_blocks_no_overlap`), plus its own of those few from memory (`unnest`). The first version of the review fix read them per vehicle (`unit_blocks_reservation_idx` with `loops=200` on the 10,000-order shop, 4,014 of the vehicle loop's 6,848 buffer hits) and was measurably slower than `main`; this one costs 57 buffer hits in one read (0.16 ms) and 2,834 for the vehicle loop. Nothing else in the function changes: arguments, answer, callers (`lib/calendar-data.ts`), who may read it, what mechanics and drivers see (no customer), the tenant filter on every table, the unassigned lane (a reservation that is out has all its units), the grants. No app code changed. A window that starts after now gets such a rental too and does not draw it (the bar ends at now); the month view's pickup and return of one land on days before the month and are not shown, as before.

**Tests (written first, each seen red on `main`'s function):**

- `tests/db/order-reads.test.ts` › "timeline: a rental still out, overdue since before the window": due back yesterday (six hours before today's view starts, in the shop's zone) and still out, on today's default view (`todaysView()` in `tests/db/order-reads.ts`, worked out as the calendar page does) once, flagged overdue, with its order, rental and customer, also with the place given; due back exactly at the window's start (00:00 today, no buffer) is there (added in the review, seen red on the first version's `<`); due back at the window's start with an after-buffer into the window is there once, not twice; a returned rental, a cancelled order and a missed pickup, all booked before the window, never added (a window after the return's block, beside a rental still out that is); a window over before the rental began does not get it (added after the migration, for the "no end rule" mutant below; `main` never returned it).
- `tests/db/order-reads-access.test.ts` › "timeline: a rental overdue since before the window, each caller": two more shops, each with such a rental; owner, manager and staff see it with the customer, mechanic and driver see it with no customer, phone or money key, B's owner and a signed-in stranger `not_allowed`, anon `42501`; nothing of the other shop's rental in any answer; A's owner, mechanic and driver sending B's id `not_allowed`; the server sees each shop's own only.
- `e2e/calendar.spec.ts` › "a rental due back yesterday and still out is on today's view, drawn from the window's start to now", at 375 and 1280 px: the bar is there, `out`, says "overdue", keeps its booked end, and runs from the track's left edge to the now line. The bar is found by its test id and the now line by `data-testid="gantt-now-line"` (added to `gantt.tsx`, review). The test makes its own vehicle (named `Zz …`; rows sort by `sort_position` first, so the name is only a tie-break and the Fazzio lock is the real protection) and order as BSR's owner through the API, under the Fazzio lock, and puts them back (revert pickup, cancel, the vehicle retired since a cancelled booking keeps its block, the product retired); a clean-up that leaves anything behind (`revert_pickup` or `cancel_order` not `ok`) fails the test when the test itself passed (review). **Found on the way:** run beside the out-rental test without the lock and the sort, its row coming and going moved that test's drag of the Fazzio (twice; that test passed alone and with the fix).

**Mutations (local database only, `mutate.py` in the session's scratchpad, run on the final body, the function put back after each and its MD5 checked):** 9 of 10 killed: `<` for `<=`; no end rule; any state; out or returned; out or reserved; out or cancelled; no second branch; the second branch for any vehicle; no not-in-window filter (a block twice). **The survivor, `ends_at < p_to` for `ends_at <= p_from`, is an equivalent mutant:** it adds only rentals that are out and booked to end inside the window; such a block starts before that end and ends at or after it, so it overlaps the window, and the not-in-window filter drops it (the window's read already returns it). No test can tell the two apart; the reviewer judges it in the re-check.

**Same answer as before, on the 10,000-order shop** (one transaction, so `now()` is the same for each body): the final body against the first review version, row for row equal in five windows (next 7 days, today plus 14 days, by place, 30–60 days ago, 30–60 days ahead), vehicles and the unassigned lane included; against `main`, the only difference is 14 added blocks in each window from now on, all from the shop's 14 rentals out and overdue, and nothing of `main`'s answer missing or changed.

**Speed, interleaved against `main`** (`order-reads-speed.test.ts`, 10,000 orders, median of 5 each, the two bodies swapped by hand on the local database; each run only after `docker stats` showed no container busy and no other vitest or Playwright process on the PC; `today_board`, which this does not change, alongside as the control):

| Pair | Body | timeline, 7 days (ms) | runs | today_board (ms) |
| --- | --- | --- | --- | --- |
| 1 | this branch | 28.7 | 28, 29, 65, 30, 29 | 38.8 |
| 1 | `main` | 24.8 | 25, 25, 25, 24, 25 | 43.0 |
| 2 | this branch | 27.4 | 27, 26, 28, 27, 30 | 46.4 |
| 2 | `main` | 28.7 | 29, 28, 30, 29, 27 | 43.9 |
| 3 | this branch | 27.0 | 28, 27, 27, 26, 27 | 65.5 |
| 3 | `main` | 28.1 | 28, 28, 29, 28, 28 | 44.0 |
| 4 | this branch | 29.0 | 29, 30, 29, 29, 29 | 42.9 |
| 4 | `main` | 29.9 | 32, 30, 34, 28, 28 | 44.9 |

Within noise of `main` (medians 27.0–29.0 against 24.8–29.9 ms) and far under the 300 ms target. The first review version, timed the same way, was 36–58 ms against `main`'s 29–36.

**Checks** (this PC, stack on 637xx, Next on 3370): typecheck and lint clean at the root; unit suites green (platform 1000); `order-reads.test.ts` and `order-reads-access.test.ts` 51 of 51 after a fresh replay of every migration (the MD5 guard passes); `order-reads-speed.test.ts` (timeline, 7 days, under its 300 ms) and `default-grants.test.ts` 47 of 47; `e2e/calendar.spec.ts` on a freshly reset and seeded database 9 of 9 at their widths (7 skipped are the other width's), on the final body. `origin/main` merged in (`5419516`, docs only). The full database suite is CI's.

**Local set-up.** Worktree `C:\dev\mango-works-timeline-overdue`, its own stack `Bike_Booking_timeline_overdue` on ports 637xx (API 63721, database 63722, shadow 63720, Studio 63723, mail 63724, analytics 63727, pooler 63729, inspector 63783), CI's service list; `supabase/config.toml` local only (`--skip-worktree`); `apps/platform/.env.local` names the same stack. Playwright's Next server on **port 3370** (`E2E_PORT=3370`). Stage 12's stack on 636xx was running and left alone.

**On staging (5 Dec 2026, 15:19 Bangkok):** migration `20261210000100_platform_timeline_overdue` pushed to staging (`qafhmdxsodeqkeznafaq`) via `--db-url` from `origin/main` at `fcbb108`; `timeline()` body md5 `80c16f7990fc344bce87a03c113dcd4c` verified. Live untouched.

## Phase 3M: plan draft 4 (branch `docs/phase-3m-plan`, 5 Dec 2026)

Fable's re-check of draft 3 (`c1dc028`) applied, with Mark's decisions on it; §14.2 of `docs/phase-3m-plan.md` lists each change. Docs only, as before.

- **A swap's fee lines are copied by the database** (`replace_charges()` under `platform.carrying_fee`); no caller sends a fee amount. A remainder carries forward to later booked charges, never taking a group below 0.
- **A date change is refused while a booked charge holds money** (`booking_has_money`). **Accept checks the total cap only**, and answers `try_again` if the order changed since the request. **A pending change writes no reservation**: it is counted from `order_date_change_rentals`, so no reader of rentals or reservations changes. A cancel ends a pending change.
- **`settle_order_request()` takes no coupon row** (`release_coupon_use()` only). `set_fee_status` takes the customer's row before the fee record.
- Low items: the fee line stored gross; `paymentVat` within one minor unit; the remainder on the largest group; the record's rule (with a new `rounding`) for a re-worked fee; `purge_marketplace_contacts()`; markets bounds; `volatile` clock readers.
- **Q26 to Q28 answered by Mark the same day, as recommended:** a swap whose fee remainder no later charge can take is refused (`fee_not_carried`); a date change with a paid addition charge is refused (`booking_has_money`); contact release fills only empty fields, and contacts released for an earlier booking stay visible. §12 has no question left for Mark; K1 and K2 are still with Korn.
- **Fable's final pass: MERGE, with four wording fixes, applied:** `marketplace_peaks()` becomes `security definer` (empty search path) in migration 8; accept after a payment answers `booking_has_money`; the swap's fee copy is made by `store_charges()` at insert, a remainder only onto charges replaced in the same call (otherwise `fee_not_carried`); a date-change request leaves its own reservations out of the total cap.

## Phase 3M: plan draft 3 (branch `docs/phase-3m-plan`, 5 Dec 2026)

Mark's answers to draft 2's §12 recorded; each moved into §1.3 of `docs/phase-3m-plan.md` (dated 5 Dec 2026), and §14.1 lists the changes. Docs only, as before.

- **Agreed as recommended:** Q1 (Fable's version), Q2 to Q8, Q9a, Q10a, Q11 to Q17, Q15 with `duplicate_unpaid`, Q18 (way A unless Korn sees a tax reason against it; K2 stays a gate for stage 4a), Q19 to Q22. Q9b: ranking favours price parity (`get_shop_signals`).
- **Renter date changes (Q10b), new §4.8 and stage 6b:** automatic when the same product is free (the `change_rental_dates` core under `platform.changing_dates`, charges and fee re-worked); otherwise a request (`platform.order_date_changes`, requested reservations counted against `request_units`, no unit held) that the shop accepts or declines, the original booking standing on decline. Shop members still can't change dates directly. Migration 8. **This amends decision 23:** the fee is fixed at booking except for a renter's date change before the fee is charged.
- **Early return (Q10c), §3.6 rewritten:** the fee never changes and is never refunded; the refund for unridden days is between renter and shop through the shop's normal Return early.
- **Contacts (Q23), built in 3M:** name and nationality only until the fee is paid and the cut-off has passed; phone and email are held in `public.marketplace_booking_contacts` and released then, never written to `platform.customers` before (RLS can't hide columns).
- **Markets** gain `fee_minimum`, `fee_rounding` and `checkout_hold_minutes`. Mark then answered the two questions this raised, the same day: **Q24**, a renter's date change is refused once the fee is charged or the cancel cut-off has passed (`fee_charged`, `past_cutoff`; a pending change expires at the earlier of the two); **Q25**, "automatic when free" is a shop setting, on by default (`tenants.marketplace_auto_date_changes`, Settings › Moto Mangos). He accepted decision 23's new wording: the fee is fixed at booking, except for a renter's date change made before the fee is charged. §12 has no question left for Mark; K1 and K2 are still with Korn.

## Phase 3M: plan draft 2 (branch `docs/phase-3m-plan`, 5 Dec 2026)

Fable's critique of draft 1 (PR 115) applied in full; §14 of `docs/phase-3m-plan.md` lists each change. Docs only, as before.

- **K2 is now a gate for stage 4a.** A negative fee line fails `store_charges()`'s checks as built (groups + `non_taxable` = total, `non_taxable` ≥ 0) for VAT shops. §3.4 shows two ways that keep every check: way A, fee lines split over the rate groups; way B, a ledger kind.
- **The fee-line rule sits in `order_charges_guard`:** a charge holding one is voided only under `platform.voiding_order`, or replaced carrying the same fee lines. A deferred check holds the order's fee lines equal to its fee record.
- **F10 corrected from the as-built callers.** Members are already refused on Moto Mangos orders in `save_order`, `change_rental_dates`, `swap_order_coupon`, `cancel_rental`, `restore_order` and `unreserve_order`; the server is not. A staff price change is a ratio ≤ 100%. Checked: the staff screens call as the member (43 session-client imports); the admin client is used only by `lib/outbox/store.ts`. 3M refuses those edits for the server too, and `restore_order` for everyone.
- **Other changes:** `accept_request`/`decline_request` moved to `platform`, with `marketplace_api` server only (schema-wide grant test). A request past its deadline is judged by the clock and settled by the next order function. `create_booking` reads the fee rule from `markets`. Stage 4 is split into 4a and 4b. §12 now has 23 questions.

## Phase 3M: plan draft 1 (branch `docs/phase-3m-plan`, 5 Dec 2026)

From `origin/main` at `5d5babf`. **Docs only:** no code, no migration, no local stack, nothing run against staging or live. New `docs/phase-3m-plan.md`: scope, the fee (Mark's rules restated for this plan: 10% of everything booked through Moto Mangos at booking, extras included, deposit never, later extensions arranged with the shop carry no fee, half-up to a whole unit, a standard receipt), data model and eight migrations, RLS and what a shop may do on a Moto Mangos order, Neon, lock order (no new class), thirteen stages with model and accept tests, screens, races, risks, and 18 questions for Mark.

- **§2 lists 16 places where phase-3-plan §7 is out of date** against Phase 3 as built. Among them: the customer upsert inside the booking is not in the as-built lock order (a booking takes the customer row `for key share` only); request mode has no reservation state to count against the cap; `store_charges()` refuses a `marketplace_fee` line; long rentals and the fixed-coupon carry can make the booking charge smaller than the fee; members may already edit and re-price Moto Mangos orders (`order_caller()`); `orders_cancel_system_check` allows `system` only with `expired`; and the "fee not passed in" wording is superseded by Mark's 26 Nov 2026 decision. §7 itself is not edited (§13 of the new plan proposes the edits).
- **Gates before 3M:** Phase 3 stages 11 and 12, the charge rules (SPEC: after Phase 3, before 3M; no plan yet) and the Neon cutover. Charging the fee is payments-design §9 stage 10, after 3M: the plan recommends keeping `BOOKING_ENABLED` off in production until then (question 1).

## Phase 3, stage 11: the unit timeline (Gantt) and the month calendar (branch `platform/phase-3-stage-11-gantt`, 4 Dec 2026)

From `origin/main` at `65eb536` (after PR 110). Built on Opus; **an independent Fable check comes before merge**. **No migration, no RLS change**: the calendar reads stage 7's `platform.timeline()` and the reservations' own times (every member reads `reservations`), and every change goes through a path the order page already uses.

**What is built**

- **`/[tenant]/calendar?view=timeline`** (`app/[tenant]/calendar/`): a row per vehicle (gear left out), two weeks across from `from` (today by default; Previous week, Today, Next week), the bookings short of a vehicle in a lane above, a red "now" line, downtime as dashed grey "Off the road". Each booking says its order number, customer (owners, managers and staff only: the read leaves it out for others) and where it stands (held, reserved, out, overdue, returned) in words; colour is never the only sign. A place picker when the shop has more than one.
- **`?view=month`**: pickups and returns per day in the shop's time zone, each said as "Pickup 10:00 #12" with the plate and model; a Monday-first grid from 768 px and a list of the days with something on them below that. It only reads, at every width.
- **Drags (desktop, owners, managers and staff)**, each opening **the order page's own dialog** (`ChangeDialogs`, which now takes the dropped value as its start: `ChangeOpen.initial`), loaded with the order as the order page reads it (`orderForChange()`: `order_view()` through `orderViewFrom()`). No price is worked out on the calendar; the dialog's server preview is the confirmation, and nothing moves on screen until the database took it. Back leaves the booking as it was.
  - a booking moved to another vehicle **before pickup** → **Change bike** (`assignUnit()` → `assign_order_units()`), the vehicle dropped on chosen; same model at the same place only, nothing re-priced;
  - a rental that is **out** moved → **Swap** (`swapRental()` → `swap_rental_unit()`), the vehicle dropped on chosen; a same-price bike only changes the vehicle, another price is re-priced with the % carried (PR 110's rules, unchanged);
  - the end of a rental that is **out** dragged later → **Extend** (`extendRental()` → `extend_rental()`), priced in the dialog, the rental's own special price carried;
  - the end of a booking **before pickup** dragged either way → **Change dates** (`changeDates()` → `change_rental_dates()` through `repriceBooking()`): longer carries the same % without asking; shorter shows the three-choice special-price dialog (recalculate, the default; keep; new price for members who may change a price).
- **Refused before any call, in words, the bar staying where it was** (`lib/gantt.ts`, checked against what the screen shows; the database checks again under its locks and its refusal is shown in the dialog): a slot taken ("This vehicle is booked from … to … (order #…)", the order page's words, or "off the road from … to …" for downtime; blocks with their buffers, half-open as the database's ranges); another model before pickup; a vehicle in repair or marked lost; another place; not a vehicle; an overdue rental (returned first); a rental that is out made shorter (that is Return early, a return, on the order page); an end at or before the pickup; a returned or cancelled booking.
- **Read-only** below 768 px (no handles, nothing draggable, a tap opens the order) and for mechanics and drivers at every width (no order links: the order page is not theirs). The timeline starts read-only until the screen is known to be wider, so a phone never shows a handle.
- **Where it is**: "Calendar" in the desktop sidebar after the four tabs, and a "Calendar" link on the Dashboard (phones). Not a fifth tab: the staff app keeps four (SPEC › Staff app). `canSeeTab()` lets every role open it.

**Decisions made here (for the Fable check and Mark)** (also in plan §14)

1. The calendar is no tab (above).
2. Rows are vehicles only.
3. The month calendar only reads; changes are made on the timeline or the order page.
4. Not offered by drag, said in words: another model before pickup, an out rental made shorter, a returned rental (Edit return time stays on the order page).
5. A drag never prices: it opens the order page's dialog started from the drop.
6. One hour is about 2.4 px on two weeks across, under the 4 px a drag needs: dragging is for days and hours; the dialog's picker sets any time on the shop's step.

**Tests**

- Unit: `lib/gantt.test.ts` (30: layout and snapping to the step; each move and resize plan and each refusal (an out rental dragged back, however far, is a return: `out_shorter`), the half-open edges, a swap judged from now, the buffer counted on an extension; an overdue rental drawn to now, and its end dragged from now; the month's days in the shop's zone, each booking once; the address), `app/[tenant]/calendar/gantt.test.tsx` (6: phone width read-only, an overdue rental due back 09:00 and still out at 15:00 drawn to 15:00, desktop handles only on held, reserved and out bookings, mechanics and drivers read-only with no order links, states in words, Thai).
- Playwright (`e2e/calendar.spec.ts`): **reassign by drag, same price** (another model refused in words; Change bike opened with the bike dropped on chosen and "nothing charged"; Back leaves it; confirm moves it); **a taken slot** (a move onto a bike booked over the dates and an end dragged into the next booking, each refused naming that order, no dialog, the bar where it was); **extend by drag before pickup with a special price** (฿700 changed to ฿500: one more day previewed ฿500 → ฿750 with no question, Back leaves it, confirmed, the order page shows ฿750); **shorten by drag** (the special-price dialog's three choices, recalculate checked first, ฿700 previewed; Back leaves it); **an out rental** (shorter refused in words; Extend by drag priced and confirmed; a swap by drag from the Fazzio to a free Click, a different price, Back first then confirmed); **phone** (no handles, nothing draggable, a drag does nothing, the month as a day list, a tap opens the order); **the month grid on a desktop**. BSR's one Fazzio booked from now: a shared lock file (`FAZZIO_NOW_LOCK`) taken by this spec and by `orders.spec.ts`'s phone test that books it too.

**Checks** (this PC, stack on 635xx, Next on 3341): typecheck and lint clean at the root; unit suites all green (platform 1000); `lib/gantt.test.ts` and `gantt.test.tsx` 36 of 36; `e2e/calendar.spec.ts` on a freshly reset and seeded database: 7 of 7 at their widths (7 skipped are the other width's), in one run with `orders.spec.ts`'s permissions test (2 of 2); `e2e/foundations.spec.ts`'s mechanic and driver menus (they now list Calendar) 4 of 4; `e2e/order-follow-ups.spec.ts` and `e2e/orders.spec.ts` (the dialogs changed) 29 passed, 4 skipped, 1 failed earlier on local Fazzio data (below, Known). No SQL changed: the database suite is CI's (1373 of 1373 on this branch). **Fixed after the first CI runs:** an out rental dragged back past its pickup was refused as `end_before_start` rather than as a return; the reservation states the timeline sends are `cancelled` and `expired` (the app had `canceled` and `released`: a missing string); the mechanic's and driver's menu tests now list Calendar; **a booking of a few hours could not be moved** (a few pixels on two weeks, all of it under the 10 px end handle): every bar is now at least 1.75 rem wide, its body grabbable beside the handle; the out-rental test swaps onto a Honda ADV 160 it prices at ฿400 a day (not a Click: `orders.spec.ts` books every Click from now, and the two ran into each other in CI), and extends by a whole day before the swap (a few hours inside the rental's charged day add nothing, and a swap inside the last charged day is "same price", as on the order page). **Fixed after the Fable review (5 Dec 2026), each test seen red first:** an overdue rental is drawn from its start to now, not to its booked end, and a drag of its end starts from now (`drawnEnd()`; plan §9); the end handle's move and release stop at the handle, so one release asks for the order once (it asked twice: a test in `calendar.spec.ts` counts the `orderForChange()` requests); the out-rental test's swap never skips (a busy ADV fails it) and logs `calendar out-rental: swapped …` when it has run.

**Screenshots** (375 and 1280 px): `calendar-timeline-{phone,desktop}.png`, `calendar-month-{phone,desktop}.png`, written by `SHOTS_DIR=… npx playwright test e2e/calendar.spec.ts` (not committed; in the PR).

**Thai:** 52 new strings on `docs/platform/thai-review-products.md` ("Phase 3, stage 11") for Korn. The dialogs a drag opens are the order page's, already on the list.

**Known:** re-running the out-rental browser test on the same database within the same half hour finds the Fazzio held by the previous run's return (a booking from now starts at the current half hour, and pickup before the start is refused): run it again after the next half hour, or reset the local database and seed it. CI starts from a fresh database.

**Known (Fable review of PR 113, 5 Dec 2026):**

- **The 1.75 rem minimum bar width** draws anything shorter than about half a day on the two-week view as about half a day. So: a short booking followed closely on the same vehicle can be covered by the later one, and pressing there grabs the later booking; the right edge of a short bar is not its return time (the tooltip has the true times); and a short bar near the right edge can spill past the track. Every drop still opens a dialog naming the order, so nothing is written wrongly.
- **`monthWeeks()` starts every week on Monday** (hard-coded), not on the locale's first day of the week.

**Local set-up.** This worktree (`.claude/worktrees/phase-3-stage-11`) has its own stack, `Bike_Booking_phase3_s11`, on ports 635xx (API 63521, database 63522, shadow 63520, Studio 63523, mail 63524, analytics 63527, pooler 63529, inspector 63583), started with CI's service list; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. Playwright's Next server on **port 3341** (`E2E_PORT=3341`). No other stack was running when it started.

## Platform: test gaps from the last review of PR 110, and the PR 102 flake (branch `test/pr110-review-gaps`, 4 Dec 2026)

From `origin/main` at `65eb536` (PR 110 merged). **No migration.** Tests and notes only; no app or database code changed.

1. **`revert_return()` takes back only this return's difference** (`tests/db/order-changes.test.ts` › "revert_return takes back only THIS return's difference", two cases). Two rentals on one order, each ฿22,500 changed to ฿5,000 and each returned early with recalculate: reverting the first voids its own difference and leaves the second's (row, lines, allocations) and the second return's charge exactly as they were; no credit is written; the audit names the first's difference only. Then the same rental returned early, paid, reverted (its difference kept, a credit beside it), returned early again and reverted: the later difference is voided, the earlier paid difference and its credit are untouched and not credited a second time, and the order is back at ฿5,000.
2. **A paid difference stays a paid charge** (`order-changes.test.ts` › "revert_return with a paid difference"): after the revert the paid difference is the same row in every column (status `open`, total, VAT, snapshot), with the same lines and the same allocations and money on it; one credit charge beside it has its total and VAT negated and mirrors its lines (rental, period, amount negated).
3. **A credit line is never a price line** (`lib/price-change-carry.test.ts`, three cases): a later partial credit on a rental leaves its change in force in `changesToCarry()`; a credit line with a ratio on it carries nothing; `markCarried()` leaves a credit line unmarked. **The code already ignored credit lines: no code change.**
4. **The charge-writers note for `revert_return()`** (`tests/db/charge-writers.test.ts`) said it voids the return's late charge (stage 4). It now says what it does since `20261208000100`: voids the return's own charge (late or early-return, only without money), and takes back that return's difference charge (voided without money, otherwise a credit charge beside it with its lines mirrored by a direct insert).
5. **`revert_return()`'s credit lines stay a direct insert, not routed through `store_charges()`** (recorded, not changed; plan §14). Routing would turn rows `store_charges()` already checked back into request JSON and check them again as caller input. Today that would give the same rows, but it would tie a write that prices nothing to the price-change rules (`platform.price_change_rules`, the markers, `staff_may()`), so a later change to those rules could refuse a revert that works now. Its `invalid_charge` (22023) would also not be caught by `revert_return()`'s handler (only P0001 and `exclusion_violation` are), so a revert would fail with an error instead of an answer. And it would mean re-creating `revert_return()` in a new migration with no change in behaviour.
6. **The PR 102 flake** (`rental-changes.test.ts:221` as PR 102 had it): the test read the clock twice for one instant, once for the end sent and once for the charge's end, so the two could fall either side of a millisecond and the database answered `invalid_charge`. Fixed in all four places in the file that did this: the mechanic and lost-unit extend cases (`minutes(900)`), the `unit_taken` extend case (`day(4)`, which failed exactly so in this branch's first run) and the `not_out` swap case (`day(21)`). Each now reads the clock once.

**Mutations (local database only, the function put back after each run, its MD5 checked):** `revert_return()` with no same-transaction tie: killed (the earlier-return case); with no same-transaction tie and no rental tie: killed (both "this return" cases); a paid difference voided instead of credited: killed (2 red); a paid difference voided beside its credit: killed (2 red). The rental tie removed on its own is not a separate mutation to kill: the same-transaction tie already limits the charge to this return. `changesToCarry()` and `markCarried()` counting credit lines: killed (3 red).

**Checks (636xx):** `order-changes.test.ts` and `rental-changes.test.ts` together 104 of 105 on the first run; the one failure was the `unit_taken` double read above, fixed; `rental-changes.test.ts` then 23 of 23, three times. `charge-writers.test.ts` 9 of 9. `price-change-carry.test.ts` 8 of 8. Typecheck and lint clean. The full database suite is CI's.

**Local set-up.** Worktree `C:\dev\mw-test-gaps`, its own stack `Bike_Booking_test_gaps` on ports 636xx (API 63621, database 63622, shadow 63620, Studio 63623, mail 63624, analytics 63627, pooler 63629, inspector 63683), CI's service list; `supabase/config.toml` local only (`--skip-worktree`); `apps/platform/.env.local` names the same stack. Playwright port 3342 reserved (no browser test was needed). No other stack was running when it started.

## Platform: order follow-ups (staff price change, assign bike, review leftovers) (branch `platform/order-follow-ups`, 4 Dec 2026)

Follow-ups after stage 9 (PR 106) and the deposit follow-ups (PR 107), with the Fable review of PR 107 (Mark's decisions of 3 Dec 2026) and two leftovers from the review of PR 106. From `origin/main` at `b0c171d`. Money and lock code: built on Opus; **an independent Fable review comes before merge**. **One migration, `20261208000100_platform_order_follow_ups`** (**on staging since 4 Dec 2026, 81/81**, see "On staging" below; not on live), nine functions re-created behind the MD5 guard (`store_charges`, `edit_return_time`, `swap_rental_unit`, `order_history`, `order_view`, `edit_charges`, `extend_rental`, `return_early`, `revert_return`), three new (`price_change_rules_for`, `set_price_change_rules`, `price_change_rules_moved`, all in `platform_private`; `check_price_changes` of an earlier round was replaced by `set_price_change_rules` before merge), three columns and a check on `order_lines`. Every fix had its test written first and seen red.

**On staging since 4 Dec 2026; not on live.** Migrations 20261206000100 (the deposit follow-ups, PR 107), 20261207000100 (stage 9's return-time rule, PR 106) and 20261208000100 (this section, PR 110) pushed to staging together, **81/81**. They were pushed to staging (`mango-works-staging`, `qafhmdxsodeqkeznafaq`) at 12:37 UTC on 4 Dec 2026 (19:37 in Bangkok), on the owner's word ("push to staging", these three migrations only), from `main` at `65eb536` (PR 110 squash-merged), with `supabase db push --db-url` (CLI 2.121.0; never `--linked`). The connection string was read from `apps/platform/.env.local` into each command's own environment, checked before each use to have the user name `postgres.qafhmdxsodeqkeznafaq` on a `*.pooler.supabase.com` host and to name live's ref nowhere (Mark's rule, 4 Dec 2026: on the shared pooler the user name, not the host, names the project), and never printed. Live (`mfaqydyoweerlqsgwnay`) was not touched. The demo seed was not re-run; no setting was changed; no test suite was run; no local stack was started.

- **Checks before** (12:34 UTC: the migration list, the dry run, and `docs/runbook/pr106-107-110-staging-checks.sql` in a read-only session), every value as expected:
  1. 78 migrations on record, newest `20261205000100`, each matching the repo; exactly the three pending, all after it; nothing on staging that is not in the repo.
  2. **Dry run:** exactly the three, in order, no seed.
  3. **All 14 guarded functions matched their guards ("ok")**, `swap_rental_unit` against 20261206000100's guard; one function per re-created name.
  4. None of the 4 new names taken (`deposits_required`; `price_change_rules_for`, `set_price_change_rules`, `price_change_rules_moved`). The baseline: 268 functions in `platform` (91) and `platform_private` (177); for the 254 that none of the migrations touches, one md5 over their oids, signatures and body md5s `cfb362f6…` and one over their settings and ACLs `2c561434…`.
  5. Nothing in the way: no other session held a lock on `order_lines`, `order_charges`, `orders`, `rentals`, `reservations`, `units` or `unit_blocks`; no advisory lock; no other session in a transaction.
  6. **`order_lines` empty** (so no row with `override_by` or `override_reason`): the replaced and the new check could refuse nothing. 32 columns; the old `order_lines_override_check` asked a reason of every `override_by`.
  7. Baseline: tenants 3; members 10; locations 4; products 34; units 215 (195 active, 14 maintenance, 5 retired, 1 lost); unit blocks 21, all downtime; coupons 2; orders, reservations, rentals, order charges, order lines and payments 0; **audit events 3,463, highest id 3976**; outbox 9 rows, highest id 1487. RLS on for all 38 tables in `platform`; the five pg_cron jobs (md5 `d3c42771…`).
- **Push** (12:37:42 to 12:37:46 UTC): all three applied at the first attempt. No guard failure, no lock timeout, no error.
- **Checks after** (12:37 UTC: the migration list, and the same file with `-v post=1`): the before-and-after diff held only the file's expected differences.
  1. 81 on record, newest `20261208000100`, none pending, every one matching the repo.
  2. **The 14 re-created as on `main`:** every guard now "differs" and every body's md5 equals the one worked out from the migration files; same oids, settings and ACLs (`edit_return_time` and `revert_return` were already executable by `authenticated` only).
  3. **No other function re-created:** the 254 others have the same count and the same two aggregate md5s; 272 in all (the 4 new ones, in `platform_private`, their bodies as on `main`). None of the 18 new or re-created reads `auth.uid()` or `auth.role()` directly, none is executable by `anon` or `PUBLIC`, all 18 have an empty `search_path`, and the six order functions (`return_rental`, `edit_return_time`, `swap_rental_unit`, `extend_rental`, `return_early`, `revert_return`) keep `lock_timeout=6s`. The grants the migrations state all hold (26 of 26): the private helpers not executable by `authenticated`; `swap_rental_unit`, `return_rental`, `extend_rental`, `return_early`, `order_history` and `order_view` by `authenticated` and `service_role`; `edit_return_time` and `revert_return` by `authenticated` only.
  4. **The new rules are in the bodies:** `edit_return_time` and `return_rental` take `no_late_charge` (signatures unchanged, `(uuid, uuid, uuid, jsonb)`), and `return_rental` answers `back_dated_not_allowed` and `reason_needed`; `store_charges` takes `price_changed` with an optional `override_reason` and refuses `price_change_not_allowed`; `swap_rental_unit` refuses a manual price without the permission; `order_money_core` reads `deposits_required`.
  5. **`order_lines`:** `price_change_num` and `price_change_den` (bigint, nullable) and `price_change_carried` (boolean, not null, default false), 32 → 35 columns; `order_lines_override_check` now asks a reason (1 to 500 characters) only to come with `override_by`; `order_lines_price_change_check` added. Triggers, indexes and grants as before.
  6. **Nothing deleted or changed:** every count of the baseline the same, audit events still 3,463 (highest id 3976), the outbox still 9; the cron jobs the same (same md5).
- **Not checked here:** nothing in a browser against staging; no order function was called (each would write).

1. **A staff price change on New order, its reason optional** (plan §9.2 answer 8, recorded 2 Dec 2026; **Mark's decision of 4 Dec 2026: the reason is optional**, typed, no list). `store_charges()` takes a line marked `price_changed: true` only when `staff_may(…, 'change_price')` answers yes (owners and managers always, staff with `staff_can_change_price`, never the server); it keeps `override_by` = `app_uid()` (the mark of a change) and `override_reason` when a reason is given (1 to 500 characters, trimmed; blank is stored as null). Otherwise `price_change_not_allowed` (P0001) or `invalid_charge` (a reason over 500 characters or not text, a reason with no change, `price_changed` anything but true, a change on a credit line), in the dry run every caller makes before its first lock. `order_lines_override_check` now asks only that a reason come with who gave it; `order_history()` and `order_view()` (re-created, MD5-guarded) know a change by `override_by`, so History shows it with or without a reason. On New order a "Change price" link per line opens a price field and an optional reason field, shown only when `mayChangePrice()` (the page passes it); the server action refuses a price change from anyone else (`price_change_not_allowed`) and a reason over 500 characters; `planStaffBooking()` brings the line to the typed price with a staff discount, as a swap's manual figure (`quote()` takes no surcharge: a higher price is `price_too_high`; the same price is no change), spread over a long rental's months by `planBookedCharges()`, and marks every stored line the discount took something from (with the reason when given). Tests: `tests/db/order-follow-ups.test.ts` §1 (a permitted change with no reason, or a blank one: taken, `override_reason` null, `override_by` set, History and `order_view` show the change; with a reason: kept; 501 characters, not text, a reason with no change, `price_changed` not true: refused; staff without the permission: `price_change_not_allowed`, nothing written; owners and managers whatever the setting; the server refused; an extension line changed by staff without, so every charge writer goes through it; a change on a credit line), `tests/db/order-changes.test.ts` › "a staff price change on New order" (with a reason, with none, a line of two bikes, a 45-day rental across its months, above the price, the same price, the database refusing staff past the screen), `app/[tenant]/new-order/actions.test.ts` (4), `lib/order-view-read.test.ts` (a change with no reason in the totals), `e2e/order-follow-ups.spec.ts` (booked with a reason on the phone and none on the desktop, in History; the fields hidden from staff without the permission).
2. **Change bike before pickup** (`assign_order_units()`; no migration). "Change bike" on a held or reserved vehicle rental opens a dialog of the free bikes of the same model at its place (`lib/order-assign.ts`: active, no block over the reservation's whole block), or "the best free one" for a rental short of one; nothing is re-priced (the same model costs the same). Refused in words otherwise: a bike taken meanwhile with the booking in the way ("This vehicle is booked from … (order #…)", the booking holding that bike), `unit_not_found` (another model), `unit_twice`, `not_assignable` (out: a swap's job). A change of product before pickup is not offered. Tests: `tests/db/order-changes.test.ts` › "assign or change the bike before pickup" (2), `lib/order-view-read.test.ts` (offered only on held or reserved vehicles of an open order), `change-actions.test.ts` › "assigning a bike" (2), the e2e spec.
3. **`edit_return_time()` takes `no_late_charge`** (Mark, 4 Dec 2026), with `return_rental()`'s guards (true only, never beside a charge or a waiver, `not_late` on a time in time); against a late charge with money it is a new amount of 0, so a difference credits it. Edit return time (`editReturnFor()`) sends it when the late time prices at 0 and the dialog then offers no waiver. Tests: `order-follow-ups.test.ts` §2 (3), `order-changes.test.ts` › "edit return time from late with nothing to pay …".
4. **From the review of PR 107** (Mark's decisions of 3 Dec 2026):
   - **S1** `holdJobsOff()` answers `{ restore, idle }` at once; files use `holdJobsOffForFile()` (its beforeAll limit 150 s, above the 120 s wait; the afterAll restores even after a timed-out or failed beforeAll); `scheduled-jobs-held.test.ts` › S1 runs those very hooks against a run in flight with the limit cut to 2 s.
   - **S2** more deposit held than is asked now shows "… to hand back" on the remaining entry (`DepositView.toHandBack`), never owed; with nothing asked, everything held. **M1** once anything is taken, the order's own deposit is shown with the rentals' as one entry, never owed (it was listed apart with no events, so it showed as owed). **M2** an order with no rental shows its own deposit (as the order's: no product, no pickup). Tests: `lib/order-view-read.test.ts` (5) and `order-follow-ups.test.ts` §4, the reviewer's probes B, C and D from the database through the mapper (two bikes at 20,000, 40,000 taken, one cancelled: 20,000 asked, 20,000 to hand back).
   - **M3, M4, M6** `swap_rental_unit()`'s new-bike stale view is now "the unit was on the named product at some moment since the charge's `priced_at` less two minutes" (an audited unit update in that window whose before-image names it): a unit moved twice after pricing is `try_again` (M3); a product it left long before is `invalid_charge` (M4); the header comment says what the stale views are (M6). **M5** `charges_changed` is accepted only from the swap-against-extension race (`settled(raced, SWAP_AFTER_EXTENSION)`), not from the shared CLEAN set.
   - **Survivors killed:** the lookup's "product changed" filter and "latest move, not first" (s5, s6: the lookup is replaced; tests for a non-product update after the move, two moves, and the latest-only mutant); holdJobsOff's wait for a run in flight (h2), the archive job among those held, read from `cron.job`'s commands (h3), the settle pause (h5).
   - Recorded in plan §14: a percentage deposit stays fixed at booking (not recomputed on cancel); option-priced swaps by direct call accepted under the price-trust limit.
5. **From the review of PR 106:** a VAT-on-top paid re-price test (฿300.50 a day: half a satang of VAT in every odd-length month) that kills "compare to one whole quote"; a swap test at the action level (`change-actions.test.ts` › "a swap's time") that kills "swap uses the server's clock".

**Mutations** (`mutate.mjs` in the session's scratchpad, one change at a time, the named tests, the file put back; SQL re-created in the local database and restored after each): **39 of 39 killed** (after Mark's decision of 4 Dec 2026 on the optional reason: the reason mutations rewritten for it, 1f to 1j, 4e and 7g added).

| # | Mutation | Result |
| --- | --- | --- |
| 1a | store_charges: the change-price permission not checked | killed (3 red) |
| 1b | store_charges: override_by not written | killed (4 red) |
| 1c | store_charges: the reason not kept | killed (1 red) |
| 1d | store_charges: a reason up to 5000 characters | killed (1 red) |
| 1e | store_charges: a change on a credit line allowed | killed (1 red) |
| 1f | store_charges: a reason with no change taken | killed (1 red) |
| 1g | store_charges: price_changed of any value | killed (1 red) |
| 1h | store_charges: a blank reason kept as blank | killed (1 red) |
| 1i | order_history: a change known by its reason again | killed (1 red) |
| 1j | order_view: price_changed never set | killed (1 red) |
| 2a | edit_return_time: no_late_charge not taken (late_charge_needed) | killed (2 red) |
| 2b | edit_return_time: no_late_charge on a time in time taken | killed (1 red) |
| 2c | edit_return_time: no_late_charge beside a waiver taken | killed (1 red) |
| 2d | edit_return_time: no_late_charge of any truthy value | killed (1 red) |
| 3a | swap: no window (any product the unit ever left is stale) | killed (1 red) |
| 3b | swap: the window opens at priced_at (no two minutes) | killed (1 red) |
| 3c | swap: the after-image instead of the before-image | killed (1 red) |
| 3d | swap: the latest unit update only (the lookup it replaced) | killed (2 red) |
| 4a | mapper: nothing to hand back (S2) | killed (2 red) |
| 4b | mapper: the order's own apart once taken (M1) | killed (1 red) |
| 4c | mapper: no entry for an order with no rental (M2) | killed (1 red) |
| 4d | mapper: Change bike offered on an out rental | killed (1 red) |
| 4e | mapper: a price change known by its reason again | killed (1 red) |
| 5a | S1: the hook keeps restore only after the wait | killed (1 red) |
| 5b | h2: no wait for a run in flight | killed (1 red) |
| 5c | h3: the archive job not held | killed (1 red) |
| 5d | h5: no pause for pg_cron to read its list | killed (1 red) |
| 6a | editReturnFor: no_late_charge never sent | killed (1 red) |
| 7a | planStaffBooking: the lines not marked as changed | killed (5 red) |
| 7b | planStaffBooking: a price above the line taken (priced as now) | killed (1 red) |
| 7c | planStaffBooking: the price change ignored | killed (5 red) |
| 7d | New order action: who may change a price not checked | killed (1 red) |
| 7e | mayChangePrice: staff always | killed (1 red) |
| 7f | draftProblem: a reason of any length | killed (1 red) |
| 7g | planStaffBooking: the reason dropped | killed (1 red) |
| 8a | assignUnit: the overlap names the first booking, not the bike's | killed (1 red) |
| 8b | assignOptionsFor: busy bikes offered | killed (1 red) |
| 9a | swap: priced at the bare clock (the server's now) | killed (2 red) |
| 9b | re-price: a paid booking compared with one whole quote | killed (1 red) |

**Checks (local stack, 4 Dec 2026).** Unit suites platform 884, `@mango/booking` 53; typecheck and lint clean. After the optional-reason change, on a fresh reset: `order-follow-ups`, `order-changes`, `order-reads`, `order-reads-review`, `deposit-follow-ups`, `charge-writers`, `lock-takers`, `default-grants` 166 of 166; `e2e/order-follow-ups.spec.ts` 6 of 6. The database files this PR touches (20 files: the new one, `order-changes`, `scheduled-jobs-held`, the eight that hold the jobs off, `deposit-follow-ups`, `swap-manual-price`, `return-time-rule`, `charge-writers`, `lock-takers`, `order-reads`, `rental-changes`, `rental-changes-money`, `default-grants`): 552 of 553 in one run, the one an S1 test edited while the run was going, then the two changed files 22 of 22. `e2e/order-follow-ups.spec.ts` 6 of 6; `e2e/orders.spec.ts` with `e2e/price-check.spec.ts` 36 passed, 4 skipped (phone-only or desktop-only cases). `rental-changes-races.test.ts` (M5) 22 of 22, once. The full database suite is CI's.

**After the Fable review of PR 110** (head `134da2e`: fix first, one blocker and one money finding; Mark's decisions of 4 Dec 2026, plan §14). Each fix had its test written first and seen red; migration 12 edited in place (local only).

- **B1 (CI red):** `tests/db/orders.test.ts` still expected the table to refuse `override_by` without a reason. A change is now who made it **and its ratio**, so the accepted set has `override_by` with `price_change_num`/`price_change_den` (with or without a reason, and carried); refused: `override_by` alone, a ratio without who, a ratio above 1 or at 0, a blank reason, a reason without who, carried without who.
- **S1, a price change survives a re-price as the same percentage off** (Mark: ฿600 → ฿450 is 25% off; after a date change or another rental's cancel the line gets 25% off its new list price, still marked, History says it was kept and at what percentage). A change keeps its ratio on its lines (`order_lines.price_change_num`/`price_change_den`: the staff discount over the rental's price before it; `price_change_carried` marks a carried line). **How the database tells a carried change from a new one** (migration header, item 1c): the change carried is the rental's own latest change, read from its lines (charges are never edited), never from the request; a carried line's staff discount (`price_change_off`) must be that ratio of the line's price before it, rounded half up, so the percentage can't be raised or lowered (`invalid_charge`); carrying needs no `staff_can_change_price` only in a re-price of the charges that hold the change: `edit_charges()` (every re-price's dry run, before its locks) now calls the new `check_price_changes()`, which names those rentals in a transaction-local setting (`platform.price_change_carry`) that `store_charges()` reads, and refuses a new line of such a rental that carries nothing (dropping the change) without the permission (`price_change_not_allowed`). Elsewhere (an extension, a new order) carrying is a new change and needs the permission. A carried line keeps the source's `override_by`, `override_reason` and ratio; `order_history()` lists it as `price_change_kept` with `percent_bp`, and History says "Price change kept (25% off)". **The app:** New order sends each change's ratio; `repriceBooking()` (change dates, cancel a rental, the coupon) and a swap's re-issued later months carry each change through `lib/price-change-carry.ts` (the ratio off each new line's price after every other discount, a staff discount of its own); the rounding is `@mango/core`'s `priceChangeOff()` (the app does no money arithmetic). Tests (`tests/db/order-changes.test.ts` › "a price change kept through a re-price (S1)"): **Proof 1** (one bike, two days, ฿600 → ฿450 by the owner; staff without the permission move it a day: ฿450, carried, the owner and reason kept, History "kept" at 2500 bp), **Proof 2** (two bikes, one changed; staff cancel the other: the changed one stays 25% off), a longer date change (four days: ฿900), a 45-day rental (every month carried, the months adding up), staff can't drop, raise or lower it (no marker, a new change, a discount off by one satang, a carried change forged on a rental with none), a coupon under the change, VAT on top and included; `packages/core/src/price-change.test.ts` (3); `components/order/order-page.test.tsx` (History's words, English and Thai).
- **S2:** the order's own deposit sits on the first live rental (never a cancelled one), so the Pick up dialog offers it (`lib/order-view-read.test.ts`: rentals cancelled then reserved, an order deposit of 5,000: on the reserved one, required at pickup). A deposit still held when nothing is asked sits on the live rental too.
- **Minor:** Change bike's "booked from …" lookup uses the reservation's current product (`change-actions.test.ts`); `order_view`'s `may.change_price` is false for the server, as `store_charges()` has it (`order-follow-ups.test.ts`); this section said three functions; the deposit card's test id is unique when the order's own deposit sits beside its rental's (`order-page.test.tsx`). **A whitespace-only reason from a direct database call is accepted as none** (stored null; the app trims): recorded as known, no change (Mark).
- **Survivors:** `no_late_charge: null` is not taken as absent (`return-time-rule.test.ts` and `order-follow-ups.test.ts` §2: `invalid_request`); the combined deposit entry names each product once and takes the first entry's stage (`order-view-read.test.ts`).

**Mutations after the review of PR 110: 57 of 57 killed** (the earlier set re-run on this code, the reason and credit-line ones rewritten for the ratio, and s1a to s1l, s2, m1 to m5 for this round; five first survived and were killed by tightening their tests: a credit line and a `price_changed` that is not true sent with a ratio, so nothing else refuses them; exactly one "Price changed" in History after a kept change).

| # | Mutation | Result |
| --- | --- | --- |
| 1a | store_charges: the change-price permission not checked | killed (3 red) |
| 1b | store_charges: override_by not written for a new change | killed (5 red) |
| 1c | store_charges: the reason not kept | killed (1 red) |
| 1d | store_charges: a reason up to 5000 characters | killed (1 red) |
| 1e | store_charges: a change on a credit line allowed | killed (1 red) |
| 1f | store_charges: a reason with no change taken | killed (1 red) |
| 1g | store_charges: price_changed of any value | killed (1 red) |
| 1h | store_charges: a blank reason kept as blank | killed (1 red) |
| 1i | order_history: a change known by its reason again | killed (1 red) |
| 1j | order_view: price_changed never set | killed (1 red) |
| 2a | edit_return_time: no_late_charge not taken (late_charge_needed) | killed (2 red) |
| 2b | edit_return_time: no_late_charge on a time in time taken | killed (1 red) |
| 2c | edit_return_time: no_late_charge beside a waiver taken | killed (1 red) |
| 2d | edit_return_time: no_late_charge of any truthy value | killed (1 red) |
| 3a | swap: no window (any product the unit ever left is stale) | killed (1 red) |
| 3b | swap: the window opens at priced_at (no two minutes) | killed (1 red) |
| 3c | swap: the after-image instead of the before-image | killed (1 red) |
| 3d | swap: the latest unit update only (the lookup it replaced) | killed (2 red) |
| 4a | mapper: nothing to hand back (S2) | killed (2 red) |
| 4b | mapper: the order's own apart once taken (M1) | killed (1 red) |
| 4c | mapper: no entry for an order with no rental (M2) | killed (1 red) |
| 4d | mapper: Change bike offered on an out rental | killed (1 red) |
| 4e | mapper: a price change known by its reason again | killed (1 red) |
| 5a | S1: the hook keeps restore only after the wait | killed (1 red) |
| 5b | h2: no wait for a run in flight | killed (1 red) |
| 5c | h3: the archive job not held | killed (1 red) |
| 5d | h5: no pause for pg_cron to read its list | killed (1 red) |
| 6a | editReturnFor: no_late_charge never sent | killed (1 red) |
| 7a | planStaffBooking: the lines not marked as changed | killed (5 red) |
| 7b | planStaffBooking: a price above the line taken (priced as now) | killed (1 red) |
| 7c | planStaffBooking: the price change ignored | killed (5 red) |
| 7d | New order action: who may change a price not checked | killed (1 red) |
| 7e | mayChangePrice: staff always | killed (1 red) |
| 7f | draftProblem: a reason of any length | killed (1 red) |
| 7g | planStaffBooking: the reason dropped | killed (2 red) |
| 8a | assignUnit: the overlap names the first booking, not the bike's | killed (1 red) |
| 8b | assignOptionsFor: busy bikes offered | killed (1 red) |
| 9a | swap: priced at the bare clock (the server's now) | killed (2 red) |
| 9b | re-price: a paid booking compared with one whole quote | killed (1 red) |
| s1a | carry: the ratio not checked | killed (1 red) |
| s1b | carry: any rental may carry without the permission | killed (1 red) |
| s1c | re-price: a change may be dropped without the permission | killed (1 red) |
| s1d | carry: the carrying member kept as who changed it | killed (1 red) |
| s1e | carry: the reason not carried | killed (1 red) |
| s1f | History: no 'price change kept' entry | killed (1 red) |
| s1g | History: a kept change listed as a new one too | killed (1 red) |
| m2 | order_view: may.change_price true for the server again | killed (1 red) |
| s1h | re-price: nothing carried | killed (1 red) |
| s1i | re-price: carried lines not marked | killed (1 red) |
| s1j | re-price: the swap's later months not carried | killed (1 red) |
| s1k | New order: no ratio sent with a change | killed (5 red) |
| s1l | core: the ratio rounded down | killed (1 red) |
| s2 | mapper: the order's own deposit on the first rental, cancelled or not | killed (1 red) |
| m1 | assign: the lookup on the rental's product as booked | killed (1 red) |
| m3 | deposit card: the id repeats | killed (1 red) |
| m4 | mapper: the combined entry's names not de-duplicated | killed (1 red) |
| m5 | edit_return_time: no_late_charge null taken as absent | killed (1 red) |

**Checks after the review of PR 110** (this PC, 636xx, Next on 3360, fresh reset and seed): unit suites platform 888, `@mango/core` +3 (`price-change.test.ts`), `@mango/booking` 53; typecheck and lint clean; the database files this round touches (`order-follow-ups`, `order-changes`, `orders`, `return-time-rule`, `order-reads`, `order-reads-review`, `deposit-follow-ups`, `charge-writers`, `lock-takers`, `default-grants`, `order-edits`, `rental-changes`, `rental-changes-money`, `swap-manual-price`): 297 of 298 in one run, the one (`order-reads` › who did what, a change written by hand with no ratio) fixed and green; `e2e/order-follow-ups.spec.ts` with `e2e/orders.spec.ts`: 30 passed, 4 skipped. The full database suite is CI's.

**After PR 109 (stage 10) merged** (`main` at `116531c`, merged into this branch, 4 Dec 2026; no rebase). Conflicts:
- `lib/order-changes.ts`: the import block only. Stage 10's `defaultOrderSettings` (the swap and leftover defaults in `readChangeSettings()`) and this branch's carry helpers are both kept. Stage 10's swap choices filtered by `may.change_price` (`swapChoicesFor()`, in `change-actions.ts` and the Swap dialog, merged cleanly), so "Manual amount" is still offered only with `change_price`. The carry is untouched on every re-price path (`repriceBooking()` and a swap's re-issued months).
- `new-order/actions.test.ts`: both settings in the stand-in (`lateReturnGraceMinutes` and `staffCanChangePrice`).
- **Found in the merge:** stage 10 had dropped `staffCanChangePrice` from `readShopOrderSettings()` (unused on its side), which git merged away without a conflict; New order's `mayChangePrice()` needs it, so it is back beside `lateReturnGraceMinutes`.
- Docs and the Thai list: both kept, this section above stage 10's here; in the plan's §14 and the Thai list, which run oldest first, stage 10's entries come first.
- No migration came with stage 10, so `database.types.ts` is unchanged.

Two tests left from the review of PR 109:
- **The board's lateness uses the shop's grace** (`lib/today-board.test.ts`: two hours' grace, 30 and 90 minutes late within it, 150 late; no grace, late at once).
- **The order list says the year only outside this year:** the page's choice moved into `listWhen()` in `lib/order-list.ts` (`lib/order-list.test.ts`: this year with no year, last and next year with it, the year's turn in Bangkok).
- Each was checked against its mutation (a fixed 60 minutes; the year format swapped): 2 red each.

Checks after the merge (636xx, Next on 3360): unit suites platform 950 (plus the 4 above), `@mango/core` 764, `@mango/booking` 53; typecheck and lint clean. Database files `order-changes`, `order-follow-ups`, `board-wording`, `swap-manual-price` and `orders`: 106 of 106. `e2e/orders.spec.ts`, `e2e/board.spec.ts` and `e2e/order-follow-ups.spec.ts` on a fresh reset and seed: 42 passed, 10 skipped. A first run on the old data had 6 "already booked" failures from the earlier run's bikes, the known limit of the "now" tests.

**After the Fable re-check of PR 110** (head `3bfad06`: fix first on one money point; Mark's decisions of 4 Dec 2026, plan §14). Migration 12 edited in place (local only).

- **One rule for every call that prices a changed rental** (migration header, item 1c): `set_price_change_rules()` replaces `check_price_changes()` and the carry list. Before its first lock each call names, for each rental it prices, the change in force (read from the database: the replaced charges' latest changed line, or else the one on charges not void) and whether the call makes it shorter, in a transaction-local setting `store_charges()` reads. Each period or extra line of such a rental is then **kept** (`price_change_carried`, its discount checked against the ratio, never a free period), **dropped** (`price_change_dropped`, without the permission only when the call makes the rental shorter) or **a new change** (`price_changed`, the permission); anything else needs the permission. A marker on a rental with no change in force is `invalid_charge` for anyone (the owner can't "keep" a change dropped earlier). Callers: `edit_charges()` (every re-price; a date change to fewer days is shorter), `extend_rental()` (re-created: longer, the change carries on), `return_early()` (re-created: shorter, the choice `price_change` keep / recalculate / new, with one difference charge for the last two; `price_change_choice_needed` without a choice), `swap_rental_unit()` (its own charge carries the change; `same_price` swaps write no charge at all). History: `price_change_kept` (with `percent_bp`) and `price_change_dropped` from the audit, once per rental per call, by whoever made it; a new change once per rental, not per month line.
- **Decision 1:** `planStaffBooking()` spreads a change as the same percentage off every month (`spreadPriceChange()` in `@mango/core`: the last month takes the rounding; `priceChangeOff()` never makes a period free); the order page shows a changed long rental as one line (`orderViewFrom()`), billing still monthly.
- **Decision 2:** Change dates and Return early ask "This rental has a special price (฿X for N days, P% off)" when the rental gets shorter: recalculate (default), keep, or a new price (members with change_price; reason optional). `repriceBooking()` takes `priceChoice` and answers `special`; `earlyReturnFor()` takes the choice and builds the difference charge (the days used taken back and billed again at list or at the new price). Extend carries the change (`extensionFor()`, in place of the last period's discount).
- **Decisions 3 and 4:** `swapFor()` sends `same_price` when both bikes cost the same for the rest of the rental (nothing re-billed); otherwise the change is carried onto the swap charge (keep-discount ignored) and every re-issued month.
- **Tests** (`tests/db/order-changes.test.ts` › "a price change kept through a re-price (S1)", 22): decision 1 (the reviewer's rental: three months each at 2/9 of list, the last taking the rounding, none free, one line on the page); returned early after a month by staff (recalculate: the days used at list; keep: 77.78% off them; History by the staff member); a new price by the owner, refused for staff, and `price_change_choice_needed` without a choice; a shortening date change with the same three; an extension carrying ฿225 on ฿300, and an extension dropping it refused; same-price swaps on day 1 and mid-rental leaving every charge and ฿5,000; dearer and cheaper swaps with keep-discount on and off carrying the % on the swap charge and later months, no period free; minors (a dropped change can't be "kept"; two changes, the latest carried; a carried line with its own ratio, or new and carried, refused). `packages/core/src/price-change.test.ts` (6), `lib/order-view-read.test.ts` (the one line).

**Mutations after the re-check of PR 110: 69 of 69 killed.** The earlier set was re-run on this code, with its entries brought up to date where the text moved. r1 to r8 and a1 to a7 are new for the rules and decisions. Five first survived or missed their text: two were stale entries (7c, s1l); one hit the extension's copy of a line instead of the swap's (s1j). Two had no killing test: a short changed rental swapped to a dearer bike (r5), and two changes on the replaced charges (r8). Each now has its test.

| # | Mutation | Result |
| --- | --- | --- |
| 1a | store_charges: the change-price permission not checked | killed (3 red) |
| 1b | store_charges: override_by not written for a new change | killed (5 red) |
| 1c | store_charges: the reason not kept | killed (1 red) |
| 1d | store_charges: a reason up to 5000 characters | killed (1 red) |
| 1e | store_charges: a change on a credit line allowed | killed (1 red) |
| 1f | store_charges: a reason with no change taken | killed (1 red) |
| 1g | store_charges: price_changed of any value | killed (1 red) |
| 1h | store_charges: a blank reason kept as blank | killed (1 red) |
| 1i | order_history: a change known by its reason again | killed (1 red) |
| 1j | order_view: price_changed never set | killed (1 red) |
| 2a | edit_return_time: no_late_charge not taken (late_charge_needed) | killed (2 red) |
| 2b | edit_return_time: no_late_charge on a time in time taken | killed (1 red) |
| 2c | edit_return_time: no_late_charge beside a waiver taken | killed (1 red) |
| 2d | edit_return_time: no_late_charge of any truthy value | killed (1 red) |
| 3a | swap: no window (any product the unit ever left is stale) | killed (1 red) |
| 3b | swap: the window opens at priced_at (no two minutes) | killed (1 red) |
| 3c | swap: the after-image instead of the before-image | killed (1 red) |
| 3d | swap: the latest unit update only (the lookup it replaced) | killed (2 red) |
| 4a | mapper: nothing to hand back (S2) | killed (2 red) |
| 4b | mapper: the order's own apart once taken (M1) | killed (1 red) |
| 4c | mapper: no entry for an order with no rental (M2) | killed (1 red) |
| 4d | mapper: Change bike offered on an out rental | killed (1 red) |
| 4e | mapper: a price change known by its reason again | killed (1 red) |
| 5a | S1: the hook keeps restore only after the wait | killed (1 red) |
| 5b | h2: no wait for a run in flight | killed (1 red) |
| 5c | h3: the archive job not held | killed (1 red) |
| 5d | h5: no pause for pg_cron to read its list | killed (1 red) |
| 6a | editReturnFor: no_late_charge never sent | killed (1 red) |
| 7a | planStaffBooking: the lines not marked as changed | killed (5 red) |
| 7b | planStaffBooking: a price above the line taken (priced as now) | killed (1 red) |
| 7c | planStaffBooking: the price change ignored | killed (5 red) |
| 7d | New order action: who may change a price not checked | killed (1 red) |
| 7e | mayChangePrice: staff always | killed (1 red) |
| 7f | draftProblem: a reason of any length | killed (1 red) |
| 7g | planStaffBooking: the reason dropped | killed (2 red) |
| 8a | assignUnit: the overlap names the first booking, not the bike's | killed (1 red) |
| 8b | assignOptionsFor: busy bikes offered | killed (1 red) |
| 9a | swap: priced at the bare clock (the server's now) | killed (2 red) |
| 9b | re-price: a paid booking compared with one whole quote | killed (1 red) |
| s1a | carry: the ratio not checked | killed (1 red) |
| s1d | carry: the carrying member kept as who changed it | killed (1 red) |
| s1e | carry: the reason not carried | killed (1 red) |
| m2 | order_view: may.change_price true for the server again | killed (1 red) |
| s1g | History: a kept change listed as a new one too | killed (1 red) |
| r1 | rules: a change dropped where the rental is not shorter | killed (1 red) |
| r2 | rules: a date change to fewer days not seen as shorter | killed (1 red) |
| r3 | rules: an early return not shorter | killed (1 red) |
| r4 | rules: an extension carries nothing (no rules) | killed (1 red) |
| r5 | rules: the swap charge carries nothing (no rules) | killed (1 red) |
| r6 | History: no 'kept' entry for a re-price | killed (1 red) |
| r7 | return_early: no choice needed | killed (1 red) |
| r8 | rules: the latest change not the one in force (oldest first) | killed (1 red) |
| a1 | New order: the change front-loaded (all off the first charge) | killed (1 red) |
| a2 | re-price: shorter defaults to keep | killed (1 red) |
| a3 | swap: never the same price | killed (2 red) |
| a4 | extension: the change not carried | killed (1 red) |
| a5 | page: a changed long rental shown by month | killed (1 red) |
| a6 | core: the spread's last month not taking the rounding | killed (1 red) |
| a7 | core: a period made free by rounding | killed (1 red) |
| s1h | re-price: nothing carried | killed (1 red) |
| s1i | re-price: carried lines not marked | killed (1 red) |
| s1j | re-price: the swap's later months not carried | killed (1 red) |
| s1k | New order: no ratio sent with a change | killed (5 red) |
| s1l | core: the ratio rounded down | killed (1 red) |
| s2 | mapper: the order's own deposit on the first rental, cancelled or not | killed (1 red) |
| m1 | assign: the lookup on the rental's product as booked | killed (1 red) |
| m3 | deposit card: the id repeats | killed (1 red) |
| m4 | mapper: the combined entry's names not de-duplicated | killed (1 red) |
| m5 | edit_return_time: no_late_charge null taken as absent | killed (1 red) |

**Checks after the re-check of PR 110** (636xx, Next on 3360, fresh reset and seed):
- Unit tests: platform 956 plus 2 (one line), `@mango/core` 767, `@mango/booking` 53. Typecheck and lint clean.
- The database files this round touches: 335, with 3 older swap tests updated for decision 3. A same-model swap is now a same-price swap with no charge, and the manual-price refusal is tested on a dearer bike. Then the changed blocks: 69 tests in `order-changes`.
- Playwright `e2e/orders.spec.ts`, `e2e/board.spec.ts` and `e2e/order-follow-ups.spec.ts`: 42 passed, 10 skipped.
- The full database suite is CI's.

**After the Fable re-check of PR 110 at `c1d3396`** (fix first on decision 2's money holes; Mark's decisions of 4 Dec 2026, plan §14). Each fix had its test written first and seen red. Migration 12 was edited in place (local only).

- **S1, the change in force.** It is the rental's most recently written period or extra line on a charge that is not void, leaving out a line a later credit took back whole. If that line has no change, there is none, so a dropped special price stays dropped. The database reads it in `platform_private.price_change_rules_for()`, used by `set_price_change_rules()`. The app reads it in `changesToCarry()` (`lib/price-change-carry.ts`), used by `extensionFor()`, `swapFor()` and `earlyReturnFor()`. The extension's "last period's discount" (`lastPeriodOf()`) and Return early's billed lines (`billedLines()`) leave out lines taken back too. The early-return credit had the same cause: it could credit a superseded line, more than was billed. Test: the reviewer's case. The owner books 4 days at ฿1,200 changed to ฿600 and it is paid; staff shorten it to 3 days with recalculate (฿900, "dropped" in History). An extension is then ฿300 at list with nothing kept, and the early-return preview shows no special price and credits at most ฿900.
- **S2, revert after Return early.** `revert_return()` is re-created behind the MD5 guard. It takes back the return's difference charge: voided when no money is allocated to it, and when money is, a credit charge beside it that mirrors its lines. The special price is whole again and History says "Special price restored (early return undone)" (`price_change_restored`). Tests: the 75-day ฿22,500→฿5,000 rental returned early with recalculate, with a new price and with keep. Each revert leaves ฿5,000 live, and a later extension carries the change. A paid difference charge gets its credit beside it, and an extension then carries the change.
- **Shorter means fewer rental days** (`ceil` of the length in days, database and app). Test: moving the end or the start of a 2-day rental by a minute asks nothing and carries the change.
- **L1.** `extend_rental()` and `swap_rental_unit()` read the change in force again under the order's row and answer `try_again` if it differs (`price_change_rules_moved()`). Forcing tests: a gate session holds the order's row and writes a later line without a change; the call, seen waiting for the lock, answers `try_again`.
- **N1.** A different-price swap writes "kept" once (one `price_change_kept` per rental per transaction).
- **Survivor tests:** a voided charge's change is not in force (the S2 reverts); a kept line is never the whole price (a ฿0.49 a day product changed to 1 satang for 2 days, extended a day: 1 satang); a recalculate line not marked dropped is `invalid_charge`; `same_price` sent with charges is `invalid_request`.
- **Known, not fixed (Mark, plan §14):** L2, N2, N3. **Open item:** the PR 102 flake (`rental-changes.test.ts:221`); closed on `test/pr110-review-gaps` (above).

**Mutations after the re-check at `c1d3396`: 85 of 85 killed.** The earlier set was re-run on this code. r2 and r8 were brought up to date; the runner now re-creates this round's new functions with `create or replace`. New for this round:
- n1 to n11: the change in force (the void filter, the taken-back filter, the latest line), shorter by days, the two L1 reads, the revert, N1, the cap, the recalculate marker, `same_price` with a charge.
- a8 to a12: the app's taken-back filters, `changesToCarry()`'s latest line, shorter by days.

Five first survived or were broken:
- r8, n3 and a10 (the latest line, not the latest changed line). The S1 test alone could not tell them apart, because its older line is taken back whole. r8 and n3 are killed by the L1 tests. a10 is killed by a new unit file, `lib/price-change-carry.test.ts` (5 tests: a later line with no change beside an older changed one carries nothing).
- n2: the mutation's SQL was broken; it was rewritten and is killed.
- n4: the database's own "fewer days" rule had no test. The days test now also sends a dropped line on a minute-shorter move by staff: `price_change_not_allowed`.

**Checks after the re-check at `c1d3396`** (636xx, Next on 3360):
- Unit tests: platform 961, `@mango/core` 767, `@mango/booking` 53. Typecheck and lint clean.
- The database files this round touches, 17 files: 389 of 389. Then the S2 and days tests again after their additions.
- Playwright `e2e/orders.spec.ts` and `e2e/order-follow-ups.spec.ts` on a fresh reset and seed: 30 passed, 4 skipped.
- The full database suite is CI's.

**Local set-up.** This worktree (`.claude/worktrees/order-follow-ups`) has its own stack, `Bike_Booking_order_followups`, on ports 636xx (API 63621, database 63622, shadow 63620, Studio 63623, mail 63624, analytics 63627, pooler 63629, inspector 63683), started with CI's service list; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. Playwright's Next server on **port 3360** (`E2E_PORT=3360`). Stage 10's stack on 634xx and every other stack were left alone. **New Thai-facing strings:** 18, on `docs/platform/thai-review-products.md` under "Order follow-ups".

**Next:** the Fable re-check of this PR (stage 10 is merged and merged in).

## Phase 3, stage 10: the Today board, the order list and Settings › Orders (branch `platform/phase-3-stage-10-board`, 4 Dec 2026)

The eleventh build stage of Phase 3 (`docs/phase-3-plan.md` §8 row 10, §9, §9.1, §3.6, §3.9, §3.10, §14). From `main` at `b0c171d` (stage 9 merged). Built on Opus; a Fable check comes before merge. **No migration**: the screens sit on stage 7's reads (`today_board`, `order_list`, `bookings_at_risk`), stage 8's `save_order_settings()` and `overdue_alerts()`, and stage 2a's `save_staff_permissions()`. A follow-up PR is building beside it on 636xx; whichever merges second merges `main` in.

**The Today board** (the Dashboard, `app/[tenant]/dashboard/page.tsx`, `lib/today-board.ts`)

- The four tabs keep their counts and Late's highlight; **pickups and returns** now fill Today, Tomorrow and Upcoming from `today_board()`, and Late gets **late returns** (out past the booked end, flagged at once, SPEC › overdue alerts) and **missed pickups**. The read decides each item's tab against now in the default place's time zone; `buildBoard()` keeps that tab (`DashboardItem.place`) and sorts a section by the moment. One item per reservation, extras included (Mark, 2 Dec 2026). Each item names the product and plate and the order, its time ("Pickup 10:00", "Back 18:00"), and for owners, managers and staff the customer's name and phone.
- **A late return past the grace says how late**, from stage 8's `overdue_alerts()` by rental ("Due back Wed 2 Dec, 07:00 · 2 days late"); one still inside the grace says so. This replaces stage 8's Late › Overdue vehicles items (now the board's own, opening the order page); a shop with no place yet keeps stage 8's items.
- **Bookings at risk** above the tabs: how many pickups in the board's reach (the next 9 days) may not get their vehicle, with the reasons in words (in repair, lost, sold or retired, still out overdue, short turnaround, the vehicle at another place), and a link to the order list's at-risk filter. Each such pickup carries an "At risk" chip in its tab; a short one "No vehicle yet".
- **Mechanics and drivers** see units and dates only (the read leaves the customer and money out); an item opens its vehicle, not the order (they can't open orders).
- **Another day's board: not wanted for now** (plan §14 left it to this stage): every tab is judged against now, and the calendar (stage 11) shows any day.

**The order list** (`/[tenant]/orders`, `lib/order-list.ts`)

- `order_list()` behind the Orders tab: **one search box** (order number, "#number" for that order only, name, phone, plate; stage 7's phone rule: only a phone-looking search matches phone digits, a leading 0 also without it); **the five quick filters** of SPEC › Staff app 2 (today: a rental on the go during the shop's day; upcoming: held, requested or reserved from now; out now: picked up or mixed; overdue; unpaid: unpaid or part paid); **"More filters"**: status, payment, channel, at risk, short, overdue, place (when there are several), dates (rentals on any of those days, in the shop's zone; a "to" before "from" is taken the other way round), sort and direction. Everything is in the address (keyboard, Back, bookmarks); pages of 25 with Previous and Next.
- A row: number and status, customer and channel, flags, first pickup → last return, plates and products, total and payment status ("Unpaid: THB 600.00 due"); it opens the order page. One responsive list: cards on a phone, columns from 1024 px.
- **Drivers** have the Orders tab but the read refuses them: they are told the list is for owners, managers and staff (it shows customers and money). The search placeholder no longer mentions a passport (the read doesn't search one).

**Settings › Orders** (`/[tenant]/settings/orders`, `lib/order-settings.ts`)

- Owners and managers (`requireArea(slug, "settings")`; the database refuses anyone else with 42501, said in words). **Two panels, each with its own Save**, so a refusal never leaves half of one saved: the order settings through `save_order_settings()` (the time step, the late-return grace, the shop's and the customer's overdue alert days, the end-of-rental email, archive days, the swap options and the one picked first, keep the discount on a swap, the leftover choices and the one picked first), and **the six staff permissions** through `save_staff_permissions()`.
- Each value is checked in the form first, as the database will (a day list: up to 10 whole days from 1 to 365, commas or spaces, a repeat counted once; grace 0 to 1,440; archive 1 to 365; each list keeps one choice and its default is one of them); an `invalid_setting` the database still answers is shown under the box it names. Errors are branched on by code (42501, 55P03 and 57014 as "try again").
- **The time step is followed by every picker:** New order and the order page already were (stage 9); the Pricing tab's price check and a vehicle's downtime boxes now step by it too. The note under the emails says sending is off until Phase 6.
- **The order page's swap choices for a shop with no pricing settings row** were narrower than the columns' defaults (only "remainder" and "credit"); they now fall back to the same defaults Settings › Orders shows (`readChangeSettings()`).

**Decisions made here (for the Fable check and Mark)**

1. **"At risk" stays as planned** (Mark, 4 Dec 2026, asked with the board on screen): every future booking on a bike still out and overdue is at risk, however far ahead. The board shows the next 9 days; the order list's flag and filter and the order page show them all.
2. **Another day's board is not built**: every tab against now (above).
3. **Two Saves on Settings › Orders**, one per database writer, rather than one Save calling both (two transactions, so a second refusal would have left the first saved).
4. **The board's late returns replace stage 8's Late › Overdue vehicles items** and link to the order page; the alerts' days late are shown on them.
5. **The board covers every place on the default place's calendar** (`today_board()` without a place). A place picker on the board waits until a shop with places in two time zones asks.
6. **Quick filters as defined above** (the read has no "out" filter, so "Out now" is picked up or mixed: a mixed order may have nothing out at that moment).

**Tests**

- Unit (49 new): `lib/order-settings.test.ts` (26: the day lists, every box refused under its own field, a list and its default, the six permissions, the database's refusals by code, the calls the screen makes), `lib/order-list.test.ts` (15: the address read and written back, each quick filter's read filters in the shop's zone, the full filters on top, dates as whole days including New York's 23-hour day, the swapped range, page counts), `lib/today-board.test.ts` (8: names, places, days late only past the grace, at-risk flags on pickups only, no customer for mechanics, the read's tabs kept by `buildBoard()`). `tests/settings-access.test.ts` holds Settings › Orders to its own owner-or-manager check.
- Playwright (`e2e/board.spec.ts`, 375 and 1280 px): **the board** (a late return past the grace with how late, Late highlighted with its count, a booking on the same bike tomorrow at risk with the reason above the tabs and its chip, the item opening its order, the at-risk link into the list); **a mechanic's board** (no phone, nothing opens an order); **the order list** (by plate, by a local phone number, "#number" alone, a quick filter keeping the search, status and channel and dates in More filters, a page past the end, a row opening its order); **drivers told the list is not theirs**; **Settings › Orders** (a wrong value said under its box, the time step saved here followed by New order's pickers and a downtime's boxes, the days list read back as saved); **a staff permission** ("Write off a credit": off, not offered and `write_off_credit()` answers staff `not_allowed`; on, offered and the database gets past the permission; off again, gone and refused; staff can't open the screen); **Thai at phone width** (board, list, settings, nothing wider than the phone). The board test books the latest free past hour of its bike and the permission test an order far ahead, so both run again on the same database (a cancelled booking keeps the part of its block that has passed).

**Checks** (this PC, stack on 634xx, Next on 3340): unit suites platform 918; typecheck and lint clean; `e2e/board.spec.ts` 13 passed, 3 skipped (phone-only or desktop-only cases), twice in a row on one database. The full Playwright set once: 236 passed, 16 skipped, 6 failed: four were `foundations.spec.ts` finding the list's count as a second "Orders" heading and its Phase 0 placeholder line ("Searching for …") gone, both fixed here (the count is a status line, not a heading; the assertion now reads the count, "No orders for …"); two (`price-check.spec.ts`'s driver, `products-stage-c.spec.ts`'s Moto Mangos tab) timed out signing in under the local auth limit. Those four specs with `board.spec.ts` re-run: all passed but the old foundations line, then `foundations.spec.ts` 22 of 22. The full database suite is CI's (no SQL changed).

**Screenshots** (375 and 1280 px, English and Thai): `board-{phone,desktop}.png`, `board-late-{phone,desktop}.png`, `order-list-{phone,desktop}.png`, `orders-{phone,desktop}.png`, `settings-orders-{phone,desktop}.png`, `board-th-phone.png`, `order-list-th-phone.png`, `settings-orders-th-phone.png`, written by `SHOTS_DIR=… npx playwright test e2e/board.spec.ts` (not committed).

**Thai:** 126 new or changed strings on `docs/platform/thai-review-products.md` (stage 10 section) for Korn; `Orders.searchPlaceholder` changed (no passport).

**After the Fable review of PR 109** (head `85caae0`: fix first, no blocker, two display bugs, weak tests; Mark's decisions of 4 Dec 2026, plan §14). Each fix has a test written first and seen red without it.

- **A late bike's helmet said "within the grace time"** when days late (`overdue_alerts()` lists vehicles only). `latenessOf()` (`lib/today-board.ts`): a late return's own alert, else the alert of the same order with the same booked end, else "within the grace" only while now is before the end plus the shop's grace (`readShopOrderSettings().lateReturnGraceMinutes`, which replaces the dead `staffCanChangePrice` read), else "late" with no day count ("Due back … · late"). Tests: `tests/db/board-wording.test.ts` (a bike and its helmet picked up, three days late, from the database's own `today_board()` and `overdue_alerts()`: both "2 days late"; red on `85caae0`'s `lib/today-board.ts`), `lib/today-board.test.ts` (another order's alert or another end's is not borrowed; inside, at and past the grace).
- **"Manual amount" was offered on a swap to staff with "Change a price" off** (the database refuses it). `swapChoicesFor()` (`lib/order-change-rules.ts`) leaves "manual" out unless `may.change_price` and moves a "manual" default to the first option left; used by the swap's server options (`change-actions.ts`) and by the dialog. Tests: `lib/swap-choices.test.ts` (4), `e2e/board.spec.ts` › "a swap offers 'Manual amount' to staff only with 'Change a price' on" (off: the other choices, no "Manual amount"; on: shown).
- **The place on each board item** (Mark): named when the shop has more than one place (`getPlaces()`), none for a one-place shop. Tests: `lib/today-board.test.ts` (both); the mechanic's browser test checks BSR (one place) names none.
- **Stronger tests:** the mechanic's board test now books its own pickup tomorrow and checks that item (plate, time, no customer, no phone, opening `/fleet/units/<id>`); Late's highlight is `tabAlert()` in `lib/dashboard.ts`, unit-tested empty and not; the time-step test checks the Pricing tab's price check (BSR's product, not another shop's of the same name); `lib/order-list.test.ts` checks "Today" at 20:00 UTC (already tomorrow in Bangkok) and 02:00 UTC in New York, and the page size as 25 itself.
- **Minor:** the list's dates show the year when it isn't this one in the shop's zone (`sameYear()`, tested across New Year in Bangkok); the at-risk box now says "N pickups on the board may not get their vehicles", which is what it counts (missed pickups included); `lib/order-changes.ts` back to `main` but stage 10's ten lines (the reformatting around them undone: PR 110 edits that file).
- **Mutations** (each alone, its tests run, the file put back): **10 of 10 killed.** The review's five: the mechanic's items opening orders (browser), Late always highlighted, the Pricing tab's step held at 15 (browser), "Today" in UTC, page size 50. The fixes': the helmet borrowing no alert (unit and database), "within the grace" always, "Manual amount" never filtered (unit and browser), a place named in a one-place shop.
- **Strings:** 2 new or changed, English and Thai, on Korn's list.

**Checks after the review** (this PC, 634xx, Next on 3340/3341): unit suite platform 930; typecheck and lint clean; `tests/db/board-wording.test.ts` 1 of 1; `e2e/board.spec.ts` 12 passed, 6 skipped (single-width cases). The reviewer's spec, from a temporary copy, on the fixed code: R1 to R5 all passed in the first run; in a later run R3 (which books DEMO-018 from an hour ago) could not book, because this database's earlier runs left that bike blocked around now. That is test data, not the fix. The swap test therefore chooses among three bikes from the current quarter hour; the full database and Playwright suites are CI's.

**Local set-up.** This worktree (`.claude/worktrees/phase-3-stage-10`) has its own stack, `Bike_Booking_phase3_s10`, on ports 634xx (API 63421, database 63422, shadow 63420, Studio 63423, mail 63424, analytics 63427, pooler 63429, inspector 63483), started with CI's service list; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. The Next server for its Playwright runs is on **port 3340** (`E2E_PORT=3340`). The follow-up building on 636xx was left alone.

## Phase 3, stage 9: New order and the order page (branch `platform/phase-3-stage-9-order-page`, 2 Dec 2026)

The tenth build stage of Phase 3 (`docs/phase-3-plan.md` §8 row 9, §9, §9.1, §9.2, §6.1 to §6.4, §14). From `main` at `efbafbf` (stage 7 merged). Built on Opus; a Fable check comes before merge. **No migration at first** (the screens sit on the order functions of stages 2b to 6 and the reads of stage 7); **one after the Fable review** (`20261207000100_platform_return_time_rule`, below; on staging since 4 Dec 2026, 81/81 (pushed with 20261206000100 and 20261207000100; see the order follow-ups' "On staging", top of this file); not on live). Open beside it: PR 105 (stage 8) and the deposit follow-up (`order_money_core()`'s `deposit_required`), not opened yet when this was built; whichever merges first, the others merge `main` in.

**New order** (`/[tenant]/new-order`, `app/[tenant]/new-order/`)

- One invoice-style order (§9.1, §9.2 › Layout): the header with "Not saved", the channel as a read-only badge ("Counter") and one quiet line with the pickup and return place; the customer (search by name, phone or email, or add one through `save_customer()`); "Search to add products" with each product's free count for the first line's dates; one block per line with its pickup and return first and largest, a vehicle's plate (any free one, or a named one) and gear's quantity, gear or a service going with the vehicle line above it as an extra; the totals (total, net, VAT once, the deposit apart, never in the total) and, for a rental over 30 days, what is due when; the coupon; notes; **Reserve** (needs a customer, §9.2 answer 7), **Hold for N minutes**, **Save as draft**.
- Per-line dates with **"Apply these dates to all"**; a new line takes the first line's dates; the first line starts on the next step of the shop's clock (`defaultDates()`); **every picker is stepped by `tenants.time_step_minutes`** (1, 5, 10, 15, 30 or 60; New order, the order page and every change dialog).
- **The price is the server's**: `priceDraft()` runs `planStaffBooking()` (below) and the screen formats what it answers; the browser sends products, dates, quantities, a named unit, the customer and the code, never a price. `placeOrder()` books through `bookAsStaff()` (`create_order`, with an idempotency key made once per screen).
- **The overlap in words** (§8 row 9): `create_order()`'s `unit_taken` and `unavailable` name only the line, so the action asks stage 7's `product_orders()` over that line's dates which order holds the named unit (or the first by pickup): "This vehicle is booked from Sat 5 Dec, 10:00 to Tue 8 Dec, 10:00 (order #12)." With no live order to name (a returned bike still in its turnaround, downtime) it says "That vehicle is already booked for these dates."
- **The Price check moved to `/[tenant]/price-check`** (it stays after Phase 3 as a quick-quote tool, §9.1): a tab for mechanics and drivers (counts only, as before), a link from New order for owners, managers and staff. `lib/roles.ts` gains `staffPages` (the four tabs and `price-check`); `canSeeTab()` lets every role open it. `e2e/new-order.spec.ts` is now `e2e/price-check.spec.ts`.

**Long rentals split into months at booking.** `bookAsStaff()` now prices through **`planStaffBooking()`**, which runs `planBookedCharges()` (stage 6's core): the booking charge holds the first month of each rental and the deposit, each later month is a `period` charge due at its start (`periodChargeOf()`). This closes §14's "a booking's long-rental split is not yet called by `bookAsStaff`" for the staff path (`bookOnline()` is Phase 8's). `discountRequestOf()` (in `@mango/booking/coupons`) is the one builder of `decideDiscounts()`' request, shared by `decideFor()` and the plan. **`planBookedCharges()` changed in `@mango/core`:** a deposit per vehicle stays per vehicle on the booking charge (each vehicle line keeps its own deposit, so the order page can tell one rental's deposit from another's, and a cancelled rental's isn't asked); other modes are fixed on the first charge as before. Test in `booked-charges.test.ts`.

**The order page** (`/[tenant]/orders/[id]`, `app/[tenant]/orders/[id]/`)

- `order_view` through `orderViewFrom()`, laid out by PR 91's `OrderPageView`, with History (`order_history`, newest first, in words) and the hover card (`product_orders`, read when opened). A member the database answers `not_allowed` (mechanics, drivers) is told so in words; another shop's order is "not found".
- **Actions, each through the order functions as the signed-in member** (`lib/order-calls.ts`: one `orderCall()`, `try_again` for 55P03, 57014 and 40P01): confirm, hold or reserve a draft, pick up (taking the deposit as money there, or not), return, archive, unarchive, back to draft, restore, cancel the order or a rental, take a payment, refund credit (naming the payment or not), write off credit, take a deposit, give a deposit back or keep it (a kept deposit becomes a payment), undo the last step (a pickup or a return). The priced changes (`app/[tenant]/orders/[id]/change-actions.ts`, `lib/order-changes.ts`, `components/order/change-dialogs.tsx`): **return with the late charge** (priced by `@mango/core` when late after the grace, waived with a reason when `staff_can_waive_late_charge`), **extend** (one `extension` charge per month period of the added time, keeping the last period's discount), **swap** (any free active vehicle at the place; the shop's pricing options and leftover choices; the old bike into repair for a breakdown; a long rental's later months re-priced; the deposit difference shown, never moved), **return early** (the unused part credited, as the shop allows), **edit return time** (`staff_can_edit_return_time`, with a reason; the late charge voided and replaced, or a difference beside a paid one), **change dates** (before pickup, re-priced through `editCharges()`), **cancel a rental** (re-priced, the coupon re-decided), **add products** (`add_to_order` on a booked order, `save_order` lines on a draft or held one) and **the coupon** on a held or draft order (`swap_order_coupon`). Every request is priced on the server from the database's rows; the browser sends ids, times, choices and reasons.
- **Each action is shown only when the role and the staff permissions allow it** (`order_view`'s `may`: revert, refund, write-off, waive, edit return time, archive), and **any refusal the database gives anyway is shown in words** (`lib/order-refusals.ts`: every reason the Phase 3 functions answer, English and Thai; an unknown one is shown by its code, never silently). The mapper now offers **Change coupon** (held or draft) and **Unarchive** (archived, to whoever may archive).
- **Hold expiry:** the header says "Held until …"; once the time passes, the page says the hold has run out (the server settles it on the next call); Confirm then answers `hold_expired` in words and the order shows as a draft with Reserve.
- **A return "now" sends no time** when it is on time, so the database records its own now: a time sent from the server's clock was refused `in_the_future` when the database's clock ran behind (found in this PC's test runs) and would be refused `before_pickup` a minute after a pickup. A late return sends the time its charge was priced at, 30 seconds back (two minutes until the re-check of PR 106, below).

**Decisions made here (for the Fable check and Mark)**

1. **The Price check's address** (§9.1 keeps it, §9 gives New order its address): `/price-check`, a tab for mechanics and drivers and a link from New order.
2. **No staff price change on New order.** `store_charges()` writes no `override_reason` or `override_by`, so a price change with its reason (§9.2 answer 8) can't be saved without a migration; the brief allows none. Left for a follow-up (see below).
3. **New order's channel is always "Counter" (`walk_in`).** §9.1 makes the channel a read-only badge; a phone order would need a choice, which §9.1 removed.
4. **Gear and services go with the vehicle line above them** (as extras, their free count from the extras list), or on their own when picked so.
5. **A deposit is taken as money at pickup** (cash, transfer, other). A card hold is the provider's (Phase 7), so staff can't record one; §9.2 answer 3's hold-or-charge choice at pickup waits for Phase 7.
6. From the priced changes (built in parallel, reviewed here): a re-priced booking (dates, cancel rental, coupon) is priced at today's prices with no staff price change carried over; a swap offers every free active vehicle at the same place (not only the same model), with "prorated" or "manual" figures above the new bike's list price charged at its list price (`quote()` takes no surcharge); an extension keeps the last period's discount; add products takes lines on their own (no extra parented to a vehicle already on the order, no named unit); on an early return a period that starts after the return is credited whole.

**Recorded for later stages**

- **A staff price change with a reason** (§9.2 answer 8): needs `store_charges()` to take `override_reason` (and `override_by` from `app_uid()`), a migration: **its own PR after this one merges** (Mark, 3 Dec 2026).
- **Assign or change a unit before pickup** (`assign_order_units`, "Change vehicle" in §9): no dialog here: **its own PR after this one merges** (Mark, 3 Dec 2026).
- **The manual swap price will need `staff_can_change_price`** (Mark, 3 Dec 2026): in the deposit follow-up PR, which already re-creates `swap_rental_unit` (not touched here).
- **`refund_due`** after a swap or early return with "refund" is not shown on its own; the credit shows in Payments and "Refund credit" is offered to whoever may refund.
- **Thai:** 311 new strings on `docs/platform/thai-review-products.md` (two sections) for Korn.

**Tests**

- Unit: `lib/order-stage9.test.ts` (15: refusals in words for every reason in both languages, the booking in the way, the draft's checks, apply to all, default dates on the step in Bangkok and New York across the end of daylight saving, the time steps, the plan read into the screen, deposit sources, undo choices, hold expiry), `lib/order-view-read.test.ts` (+3: coupon and unarchive offered only where the database takes them; revert, refund and write-off hidden without the setting), `lib/order-changes.test.ts` (17: late or not with the grace, an extension's month periods, which charges an edit re-prices, a swap's new charge, a carried discount), `@mango/core` `booked-charges.test.ts` (+1, the deposit per vehicle), `lib/roles.test.ts` (+2).
- Playwright (`e2e/orders.spec.ts`, 375 and 1280 px): **the full lifecycle** new → reserved → picked up → returned → archived (with a payment, and History naming each step); **an overlap refused** "This vehicle is booked from … to … (order #N)." with the first order's number; **add to order** (gear on a reserved order, an "Added" charge); **a hold that runs out** (the page says so; Confirm answers `hold_expired`; the order is a draft with Reserve); **the deposit**: a three-month rental shows its months and asks for the deposit once, a card hold released never shows as owed, and with a deposit per vehicle a cancelled rental's deposit is not asked; **Thai at phone width** (New order and the order page, nothing wider than the phone); **the time step** (30 minutes: New order's and the order page's pickers); **permissions**: staff see no revert, refund, write-off or archive with the settings off, and when revert is switched off under an open page the database's refusal is said in words; mechanics and drivers can't open an order or New order. The orders a test makes are given back after it (`releaseMade()`, through the order functions as the server), and sessions are reused per role (the local auth server allows 30 sign-ins in five minutes). `foundations.spec.ts` follows the New order tab.

**Checks** (this PC, stack on 634xx, Next on 3340): unit suites platform 792, `@mango/core` 760, `@mango/booking` 53, marketplace 370, `@mango/db` 11; typecheck and lint clean. `e2e/orders.spec.ts` 17 passed, 1 skipped (Thai is phone-only), both widths. The full Playwright set 224 passed, 8 skipped (11 in other specs needed one re-run under this machine's load and the local sign-in limit; none in a stage 9 spec). **The full database suite on a fresh reset: 1162 of 1162** (44 min).

**Screenshots** (375 and 1280 px, English and Thai): `new-order-en-{phone,desktop}.png`, `order-reserved-en-{phone,desktop}.png`, `order-archived-en-{phone,desktop}.png`, `new-order-th-phone.png`, `order-reserved-th-phone.png`, written by `SHOTS_DIR=… npx playwright test e2e/orders.spec.ts` (not committed).

**After PR 105 (stage 8) merged** (`main` at `e34ef00`, merged into this branch, 3 Dec 2026): the conflicts were in the message files and docs only (both sides kept; the messages merged key by key, 2,067 keys in each language, none renamed or changed on both sides) and `database.types.ts`, regenerated from the merged migrations on a fresh reset. Stage 8 touches nothing stage 9 reads or writes: `orders.unarchived_at` is stamped by its own trigger whenever an order leaves `archived`, so the order page's Unarchive (through `unarchive_order()`) starts the archive job's count again as intended; the Dashboard's Late › Overdue vehicles links to the order list (stage 10), not to these screens; `order_view` and the archive functions are not re-created. The time-step test now sets the step through `save_order_settings()` as the owner (stage 8's writer) instead of the service key. Checks after the merge: unit suites platform 822, `@mango/core` 760, `@mango/booking` 53, marketplace 370, `@mango/db` 11; typecheck and lint clean; `e2e/orders.spec.ts` 17 passed, 1 skipped (Thai is phone-only); **the full database suite on a fresh reset: 1240 of 1240** (51 min). The full Playwright set was not run again: the merge changed no screen of either side's.

**After the Fable review of PR 106** (head `cd43882`: fix first, one blocker, six should-fix; Mark's decisions of 3 Dec 2026, plan §14). Each fix has a test written first and seen red without it.

- **Migration `20261207000100_platform_return_time_rule`** re-creates `return_rental()` only (body checked by MD5 first; locks, lock order, the 6-second lock timeout and grants unchanged; the caller pin stays 20; charge-writers and lock-takers unchanged). A return dated more than two minutes before the database's now needs `staff_can_edit_return_time` (owners and managers always, never the server) and a reason, else `back_dated_not_allowed` / `reason_needed`. **Where the reason is kept:** on the return's own audit event (`after.reason`), the record of who returned it and when, which `order_history()` already shows to owners, managers and staff: no column and no read changed. The Return dialog offers the picker and a reason only to members who may; "now" stays the default and sends no time when on time (the database records its own now), the time priced otherwise, so "now" in the two minutes after the grace is never answered `late_charge_needed`. Tests: `tests/db/return-time-rule.test.ts` (6: the reviewer's proof, staff without the permission three hours late refused and still late; with it and a reason, taken, late judged on that time, the reason in History; no reason refused for staff and owners; owners and managers whatever the setting; now and within two minutes need nothing; a reason not text or too long refused).
- **Blocker, the deposit of an addition** (`lib/order-changes.ts`): `additionFor()` priced with the shop's deposit, so a fixed amount per order was asked again. Now `addedDeposit()` (`lib/order-change-rules.ts`): fixed per order nothing, per vehicle the new vehicles' own, a percentage of the added vehicles' price only (VAT included), nothing for gear (Mark). `repriceBooking()` asks the same when the charges it re-prices are not the booking charge (re-pricing an added rental asked the order's fixed deposit again too). Extend, late, swap, early return and edit return time price with no deposit (checked).
- **The builders tested against the database** (`tests/db/order-changes.test.ts`, 20): add products in each deposit mode, a re-priced added rental, the addition's total beside a paid booking; the late charge (paid and unpaid, inside the grace); extend keeping the last period's discount (paid and unpaid); early return crediting the unused part once (paid and unpaid); edit return time with and without money on the late charge; swap (paid and unpaid); re-price (unpaid voided and re-issued; paid kept with the difference to the satang); the returning-customer discount neither appearing nor going on a re-price; a 75-day staff booking storing its months. To run them the order-data reads take the caller's client. **Found by them:** extend dropped the last period's discount (`season_total` is the season adjustment, not the price after it).
- **New order's total is what will be stored:** the planned charges added up, each rounded as stored (a 7.5% coupon or VAT on top rounds per month), lines and VAT by rate too; later months are numbered per rental. A paid re-price is compared against those charges merged (`mergedCharge()`), not one quote of the whole booking (the stray 0.01 difference charge). Unit tests in `lib/order-review.test.ts`: the 12 cases (VAT included and on top, coupons, 45/75/100 days), the paid re-price with no stray difference in each, and the old way leaving one.
- **Returning-customer discount:** 0 completed rentals in New order and in a re-price alike, until stage 12 counts real orders.
- **Swap:** priced and sent at the app's now less two minutes. `swap_rental_unit()` checks that the new period's charge starts at the swap time it records, so `at` can't be left out as an on-time return's is; the margin keeps it out of the database's future.
- **A refusal scrolls into view and takes focus** (the reviewer's R3 passes at 375 px); the live price's note does not.
- **Minor:** a raised database error is answered in words (its own reason when it is one, else `server_error`) and a lost answer is `no_answer`, the draft kept; an edited draft gets a new idempotency key (R5: the edited order, not the first); the server accepts only counter orders, a place and customer of the shop's own (R4: another shop's customer refused in words) and times on the shop's step (New order and the change actions; a time the order already has passes); `defaultDates()` on instants (never past, 24 wall-clock hours across DST; the reviewer's two tests pass); the core deposit test reads the setting in force (with the customer and order overrides); the Price check's pickers on the step; arrow keys through the search lists; 44 px controls on phones. Strings: 8 new, English and Thai, on Korn's list.

**Mutations** (each with its targeted test; `node mutate.mjs`, one change, the named tests, the file put back): **19 of 19 killed**. The reviewer's survivors: extend's last-period discount not kept; add products' total replaced; return never late; early-return credit doubled; re-price treating paid charges as unpaid; staff booking dropping later month charges; customer/order deposit override dropped (core M1); the setting read from the shop not the one in force (core M3); draft accepting any channel; reserve without a customer; the New order role check removed. The fixes': the addition's deposit, the re-priced added rental's deposit, New order showing one whole quote, the returning count in re-price, a raised error thrown, defaults in the past, the step check, the "now" margin.

**Checks after the review** (this PC, 634xx, Next on 3340): unit suites platform 856, `@mango/core` 761, `@mango/booking` 53, marketplace 370, `@mango/db` 11; typecheck and lint clean; `e2e/orders.spec.ts` 20 passed, 4 skipped (phone-only or desktop-only cases); the reviewer's spec, run unchanged from a temporary copy, 4 of 4; **the full database suite on a fresh reset: 1266 of 1266**; the full Playwright set once: 226 passed, 11 skipped, 1 (`fleet.spec.ts`, a screen this stage does not touch) passed on its re-run alone.

**After the Fable re-check of PR 106** (head `0202dd2`: everything from the first round fixed, the migration clean; fix first for one new blocker; Mark's decisions of 3 Dec 2026, plan §14). Each fix has a test written first and seen red without it (the unit tests against `0202dd2`'s code: 7 red; the database ones by the mutations below).

- **Blocker, a late return "now" was refused for everyone.** The app sent its clock less exactly two minutes, the database's own allowance, so the time a request took to arrive put it over the line (staff: `back_dated_not_allowed`; the owner: `reason_needed`); an on-time "now" in the margin before the grace ran out took the same path. **"Now" is now sent 30 seconds back** (`NOW_MARGIN_MS`, `nowSent()` in `lib/order-change-rules.ts`), for the return, return early and the swap alike; **the database's allowance stays two minutes** and migration 11 is unchanged (Mark). The Return dialog asks a reason only for a time picked more than the database's two minutes back (`BACK_DATED_AFTER_MS`). The Return request is built in one place, `returnFor()` in `lib/order-changes.ts`, which the action and its test both call, so the test sends what the screen sends. **Found by the new browser test:** a late booking picked up and returned at once was then refused `before_pickup` (30 seconds back fell before the pickup), so "now" is `nowFor()`: the later of that and the pickup of the rental or an extra out with it, rounded up to the millisecond (the database keeps microseconds), for return, return early and swap. Tests: `tests/db/order-changes.test.ts` › "a return 'now', as the Return dialog sends it" (late, by staff who may not edit a return time and by the owner: taken, the late charge stored as priced; late and picked up a moment ago: never sent before the pickup; on time in the margin before the grace runs out: the time sent, taken, not late); `e2e/orders.spec.ts` › "a late return 'now' by staff who may not edit a return time is taken, with its late charge"; `lib/order-review.test.ts` (the margin and the database's allowance).
- **A late return with nothing more to pay** (found by the new browser test: a few hours booked are billed a whole day, so a return a few hours late priced its late charge at ฿0, which `return_rental()` refused as `invalid_charge`, and staff who may not waive couldn't return the bike at all). Settled below (Mark, 3 Dec 2026).
- **A shared e2e helper, recorded and not changed here:** `releaseMade()` in `e2e/orders.ts` reads `rentals` with `reservations(state)` embedded, which PostgREST now refuses as ambiguous (two relationships), so it releases nothing; a bike a stopped run leaves out stays out. The new browser test cleans up its own bikes (`reservations` read directly). A past-window browser test still can't run twice on one database: a bike returned now stays blocked over its booked window, so reset before re-running.
- **The time-step check is dropped for the order page's changes** (extend, change dates, edit return time, return, return early): only times the order already had passed it, so a shop that went from a 30-minute step to an hour got `off_step` extending to half past. **New order keeps it** (Mark). Tests: `app/[tenant]/orders/[id]/change-actions.test.ts` (extend, change dates and edit return time to half past under an hour's step: previewed and sent) and `app/[tenant]/new-order/actions.test.ts` (New order still refuses a time off the step).
- **Thin tests filled** (`tests/db/order-changes.test.ts` › "thin spots the re-check of PR 106 found"): a long paid booking with a 15% coupon on ฿333.33 a day, re-priced, stores what a fresh booking of the same dates stores, to the satang, coupon use included; the same booking re-priced as it stands sends nothing (no stray minor unit); a 75-day swap to a dearer kind (paid and unpaid) re-issues the later months at its price (the months are calendar months: 31, 31 and 13 days in the run that set this test); cancelling one of two rentals (paid and unpaid) prices only the one left.
- **Migration 11's untested edges:** the server is refused a back-dated return, reason or not; the line is two minutes by the database's clock: 125 seconds back refused, 100 seconds back taken (`tests/db/return-time-rule.test.ts`, 8).
- **A database error is read by its code** (`refusalOfError()` in `lib/order-calls.ts`): P0001 or 22023, then the reason; any other code is `server_error` whatever its message says (`lib/order-recheck.test.ts`).
- **`price_change_not_allowed`** (the deposit follow-up's `swap_rental_unit()`, a manual swap price without `staff_can_change_price`) has its words now, English and Thai, on Korn's list, so the order page says it once that PR merges.

**Mutations, this round** (`mutate.mjs`; the two on migration 11 applied to the local database by `psql` and put back after each run): **10 of 10 killed**: "now" sent two minutes back again; "now" not held to the pickup; the pickup's microseconds dropped; the refusal read by message; a paid re-price compared with one whole quote again; a swap not re-issuing later months; a cancelled rental still priced; the coupon's amount off by one; the server let through a back-dated return; the allowance widened to ten minutes. My first "server allowed" mutation (dropping `v_service or`) survived because `staff_may()` already answers no for the server; the one that lets the server through (`not v_service and …`) is killed. **The first round's 19, re-run on this code: 19 of 19 killed** (one, a raised error thrown, brought up to date for the new `refusalOfError()`).

**Checks after the re-check** (this PC, 634xx, Next on 3340): unit suites platform 864, `@mango/core` 761, `@mango/booking` 53, marketplace 370, `@mango/db` 11; typecheck and lint clean; the database files this round touched, `tests/db/order-changes.test.ts` and `tests/db/return-time-rule.test.ts`, 38 of 38; `e2e/orders.spec.ts` with the reviewer's spec (from a temporary copy) on a fresh reset and seed: 26 passed, 8 skipped (phone-only or desktop-only cases), none failed. **The full database suite is CI's** (Mark, 3 Dec 2026: not run locally any more). One local run before that rule, at 19:17, possibly beside another worktree's race loop, gave 1276 of 1278; its two failures (`coupons.test.ts`'s archive-between-quote-and-reserve case, `order-core.test.ts`'s lock-wait case, files this PR does not touch) passed with their files run alone, 101 of 101.

**A late return with nothing more to pay** (Mark's decision, 3 Dec 2026, plan §14). Migration 11 (`20261207000100`, then local only; on staging since 4 Dec 2026, 81/81, not on live) edited in place: `return_rental()` takes `"no_late_charge": true` (true only, with `returned_at`, never beside a charge or a waiver; on time it is `not_late`) and records the return **late with no charge stored** (no row; `rentals.late_charged` stays empty); its audit event carries `with_money: false`, which `order_history()` already passes, and History says "Returned late, nothing to pay". Without it, a late return with no charge and no waiver is still `late_charge_needed`. The MD5 guard, locks, lock order, the 6-second lock timeout and the grants are unchanged. The app (`returnRequest()`) sends `no_late_charge` whenever the late time prices at 0, never a ฿0 charge or a waiver, for staff with or without the waive permission; the Return dialog says "Late, but nothing more to pay" and offers no waiver then. **Limit, recorded:** the database can't check the ฿0 itself (the price comes from the app), so a member calling the database directly could claim ฿0 to skip a late charge: the same class as the 1-minor-unit late charge that sidesteps the waive permission and the price-trust limit, closed at the Neon move (`neon-move-plan.md` §8). Tests (red first): `tests/db/order-changes.test.ts` (staff who may not waive and the owner return a three-hour booking two hours late: taken, late, no charge, `late_charged` empty, History's entry late with `with_money` false; a late time that costs something sent without a charge or a waiver: still `late_charge_needed`, staff and owner); `tests/db/return-time-rule.test.ts` (`no_late_charge` only `true`, with the time, never beside a charge or a waiver; on time `not_late`); `lib/order-review.test.ts` (priced at 0: `no_late_charge`, a waiver ignored); `e2e/orders.spec.ts` › "a late return with nothing more to pay…" at both widths (the Honda Scoopy, given a price by the test). Strings: 2 new, English and Thai, on Korn's list.

**`releaseMade()` releases again** (`e2e/orders.ts`): it reads `reservations` itself (the embedded read was refused as ambiguous, so it released nothing without a word), returns what is out (a late one with nothing to pay, as the server may not waive: test clean-up only, and it leans on the limit above), cancels what is held or reserved, and fails the test loudly, naming the order, when one it was asked to release still holds a bike. The late-now test's own clean-up is gone. Checked after a run: the only BSR orders still holding bikes are the seed's demo bookings.

**Checks for this round** (this PC, 634xx, Next on 3340): `tests/db/order-changes.test.ts` and `tests/db/return-time-rule.test.ts` on a fresh reset, 44 of 44; `e2e/orders.spec.ts` on a fresh reset and seed, 24 passed, 4 skipped; unit suites platform 868, `@mango/core` 761, `@mango/booking` 53, marketplace 370, `@mango/db` 11; typecheck and lint clean; the full database suite is CI's.

**After PR 107 (the deposit follow-ups) merged** (`main` at `8089664`, merged into this branch, 3 Dec 2026): conflicts in the docs only, both sides kept (this section first, newest; in the plan's migration table the deposit fixes, `20261206000100`, are row 10 and this branch's `20261207000100` row 11, by migration number, and this section's references renumbered to match). `database.types.ts` regenerated on a fresh reset (80 migrations): no change. **`price_change_not_allowed` now reaches the order page from the database:** `tests/db/order-changes.test.ts` › "a manual swap price without staff_can_change_price" (staff, the permission off, a manual swap price built by `swapFor()`: refused `price_change_not_allowed`, nothing written, and said in English and Thai). Checks after the merge: the database files `order-changes`, `return-time-rule`, `swap-manual-price` and `deposit-follow-ups`, 52 of 52; unit suites platform 867, `@mango/core` 761, `@mango/booking` 53, marketplace 370, `@mango/db` 11; typecheck and lint clean; `e2e/orders.spec.ts` on a fresh reset and seed, 22 passed, 4 skipped. The full database suite is CI's.

**Local set-up.** This worktree (`.claude/worktrees/phase-3-stage-9`) has its own stack, `Bike_Booking_phase3_s9`, on ports 634xx (API 63421, database 63422, shadow 63420, Studio 63423, mail 63424, analytics 63427, pooler 63429, inspector 63483), started with CI's service list; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. The Next server for this worktree's Playwright runs is on **port 3340** (`E2E_PORT=3340`: `playwright.config.ts` now takes the port from it, 3300 by default). `packages/db/src/database.types.ts` regenerated from this stack (stages 5 to 7's functions and columns, which it lacked). The stacks on 639xx (stage 8), 637xx (review of PR 105), 636xx and faregoblin's were left alone.

## Platform: deposit follow-ups, the swap race, the alert place key and the manual swap price (branch `platform/deposit-follow-up`, 3 Dec 2026)

Follow-ups found by the Fable reviews of PR 102 (stage 6), PR 103 (stage 7) and PR 105 (stage 8), all merged. From `origin/main` at `e34ef00`. Money, lock and job code: built on Opus; **an independent Fable review and re-check come before merge**. **One migration, `20261206000100_platform_deposit_fixes`** (on staging since 4 Dec 2026, 81/81 (pushed with 20261206000100 and 20261207000100; see the order follow-ups' "On staging", top of this file); not on live), its five re-created functions behind the MD5 guard. Every fix had its test written first and shown red.

1. **`order_money_core()`'s `deposit_required` left out a cancelled rental's deposit only in the read** (Mark's open item, 2 Dec 2026). New `platform_private.deposits_required()` is the one definition, read by `order_deposits()` and `order_money_core()` (both re-created), so the page and `order_money()` agree. Callers checked: nothing gates on `deposit_required` (`pickup_blockers()` has no deposit rule, §3.5; `archive_core()` and stage 8's `archive_settled()` read `deposit_held` and `holds_open`; a deposit return is bounded by `deposit_left()`; `cancel_*` and refunds don't read it). Tests (`tests/db/deposit-follow-ups.test.ts`, item 1): two bikes at 20,000, paid, one cancelled: 40,000 → **20,000**, equal to `order_deposits`, credit 50,000; the other bike asks its own at pickup (`requiredAtPickup`, owed), taken: held 20,000, a return of 20,001 is `deposit_exceeded` (left 20,000), archive refused `deposit_held` by hand and by the job until it is handed back, then archived; the whole order cancelled with a deposit held: required 0, held 20,000.
2. **The page dropped a deposit taken when no rental asked any more.** `orderViewFrom()` now emits one entry (the first rental's) carrying the events, its amount what is still held (the read's `taken[].left`, money and holds) to hand back; never owed, not in the totals' deposit. Tests: three unit tests (rental cancelled; whole order cancelled with a hold; handed back in full) and two DB-to-mapper tests (items 1 and 2 of the file).
3. **A reversed deposit row** (review of PR 103, N7, which survived): `order_deposits` already left it out of `taken`, but `deposit_left()` still counted it, so `deposit_held`/`holds_open` (and with them the archive refusal) saw it and a return could be drawn on it. `deposit_left()` is re-created to give it nothing. No function writes such a reversal before Phase 7 (`record_reversal()` takes refunds, chargebacks and deposit returns), so the tests write it by hand: a `deposit_in` and a `deposit_hold` reversed are out of `taken`, 0 held in both reads, nothing can be returned from it (`deposit_exceeded`, left 0), and the page asks for the deposit again.
4. **A deposit on a line naming no rental: counted as the order's own** (not refused in `store_charges()`). §6.4 knows two deposits, a rental's (once per rental) and the order's (once per order); a deposit that is no rental's is therefore the order's, as the read counted it before PR 103's review. It needs no change to `store_charges()`, the writer every booking function calls, and nothing writes such a line today. With it: **an order whose rentals are all cancelled asks no deposit of its own** (Mark's rule of 2 Dec 2026 carried to the order's own); an order with no rental at all (a sale, a charge added by hand) still asks for what its charges carry. The full suite caught a first version that asked nothing of such an order (five tests in `payments` and `order-reads-review`). Tests: a bike's 20,000 and a fee line's 5,000: 20,000 and 5,000, 25,000 in both reads and on the page; the order's own asked with one rental cancelled, 0 once the order is cancelled; an order with no rental: its charge's 5,000 asked in both reads.
5. **Stage 6's swap race** (`rental-changes-races.test.ts`, about 1 run in 3): when `move_unit()` of the old bike committed before the swap read anything, the swap's credit line (the product the caller priced the old bike as) no longer matched the reservation and was raised `invalid_charge`. `swap_rental_unit()` is re-created: a credit naming the credited period line's product while the reservation names another is `try_again` (after every line is checked, before any lock; nothing written); any other product is still `invalid_charge`. The re-read under the locks can't see this case, because the move landed before the unlocked read. Forcing test (deterministic, the move committed first): `try_again`, nothing written, stock in step; a wrong product `invalid_charge`; sent again with the reservation's product, taken. The race test now accepts a refused swap only when the move was taken, with `try_again` or `unit_busy`. **The new bike's side too** (asked for in this PR): a period line naming the product the new bike's unit was last moved off (its latest product change in `units_audit`, which records every unit update) is `try_again`, nothing written; a product the unit was never moved off is still `invalid_charge`. Forcing test: the new bike's unit moved first: `try_again`, nothing written, stock in step; a product it never held `invalid_charge`; sent again with the unit's product, taken. Both forcing tests are in the race file, so the 20-run check covers both sides.
6. **Stage 8's keys after a place move** (re-check of PR 105, finding 1): `rentals_past_end()` is re-created to give the rental's **as-booked place** (`rentals.location_id`) and that place's time zone, not the live reservation's, which `move_unit()` changes. Test (`order-jobs-place.test.ts`): an out bike moved to Tokyo after its end-of-rental message and to Auckland after its day-1 alerts: no second end of rental, day-1 staff or customer alert; every key and message names the booked place in its zone; the Dashboard agrees; day 3 still comes once. **`alert_queued` checks the day** (mutation q7): a queued day-1 message is not day 3's. The reviewer's probe P1 (`C:\dev\scratch\review-pr105.test.ts`) was read, not copied.
7. **The flaky "wrote nothing" snapshots** (CI run #358 on PR 106, `coupons.test.ts` finding 2): the minute's hold sweep can expire an old hold between two whole-shop snapshots. New `holdJobsOff()` / `withJobsHeldOff()` in `tests/db/helpers.ts` pause the sweep and the close and archive jobs, wait out a run in flight, and put each job back as it was found (nested pauses stay paused). The eight files with whole-shop or whole-product snapshots hold them off for the file (`coupons`, `booking-rules`, `extras-screens`, `order-core`, `reservations`, `product-extras`, `availability`, `phase-2-accept`), so each check still proves that nothing changed at all. `scheduled-jobs-held.test.ts` makes the CI failure happen on purpose (a hold run out, the sweep between two snapshots) and tests the helper, its restore after a throw and a nested pause.
8. **A manual swap price needs `staff_can_change_price`** (Mark's decision, 3 Dec 2026, from the Fable review of PR 106): `swap_rental_unit()` refuses `option: manual` with **`price_change_not_allowed`** unless `staff_may(…, 'change_price')` (owners and managers always; the server, with no role, may, as `order_view()`'s `may.change_price` says), before any lock, nothing written. Tests (`swap-manual-price.test.ts`, red first: staff's manual swap was taken): staff without the permission refused, nothing written; staff with it taken; with it off, a manager, an owner and the server taken; `no_charge` and `remainder` swaps by staff unaffected. **Stage 9 (PR 106)** needs the refusal's words in `order-refusals.ts` and the messages. `return_rental` is not re-created here (PR 106's `20261207000100_platform_return_time_rule` does that).

**Mutation testing** (each fix broken on the fresh-reset database, its tests run, then put back; SQL through a script that re-creates the mutated function and restores it):

| # | Mutation | Killed by |
| --- | --- | --- |
| 1a | `deposits_required()`: a cancelled rental's deposit required again | item 1 (2 red) |
| 1b | `order_money_core()`: `deposit_required` as before (every non-void charge's deposit) | item 1 (3 red) |
| 2a | mapper: no entry when no rental asks | 3 unit tests |
| 2b | mapper: that entry's amount 0 | 2 unit tests |
| 3a | `deposit_left()`: a reversed deposit row counted | item 3 (2 red) |
| 3b | N7: a reversed deposit row back in `taken` | item 3 (2 red) |
| 4a | a rental-less line's deposit dropped (every line's deposit taken off) | item 4 (2 red) |
| 4b | the order's own deposit asked with every rental cancelled | item 4 (2 red) |
| 4c | an order with no rental asks no deposit (the "has rentals" clause dropped) | item 4, no rental (1 red) |
| 5a | the stale credit raised again | both forcing tests |
| 5b | any credit product answered `try_again` | the forcing test (the wrong product) |
| 5c | the stale credit noted but `try_again` never answered (the swap goes on) | the forcing test |
| 5d | the new bike: the stale period raised again | the new-bike forcing test |
| 5e | the new bike: any product answered `try_again` | the new-bike forcing test (a product it never held) |
| 6a | the live reservation's place in the keys | the place test |
| 6b | the live place's time zone | the place test |
| 6c | q7: `alert_queued` without the day | the day test |
| 8a | the manual-price check removed | the staff test |
| 8b | the server refused a manual price | the manager, owner and server test |
| 8c | every swap option needs the permission | the unaffected-options test |
| 7a | `holdJobsOff()` pauses nothing | `scheduled-jobs-held.test.ts` |
| 7b | the restore turns every job on, whatever it was | the nested-pause test |

**No survivors.**

**Checks (local stack, 3 Dec 2026).** On a fresh reset (79 migrations): the full DB suite, before Mark's rule of 3 Dec 2026 (no full suite locally; CI runs it): **1260 of 1260, 55 files** (a first run found the no-rental case of item 4, fixed with its own test, and three timing failures from another stack's suite running beside it, green alone). **The race file `rental-changes-races.test.ts`, whole, 20 times: 20 of 20**, after two test-only fixes to stage 6's races that the loop showed (both were refusals with nothing written, which the tests did not yet accept): a swap that loses to an extension of the same rental answers `charges_changed` (2 in 20), now in `CLEAN`; a `return_rental` that loses to the swap answers `try_again` (1 in 20) and is sent again. Runs cut off when Docker Desktop was stopped at about 18:00 to compact its disk were thrown away and the loop started again. Unit tests (all workspaces), typecheck and lint: green. CI runs the full suite on the pushed head.

**Local set-up.** This worktree (`.claude/worktrees/deposit-follow-up`) has its own stack, `Bike_Booking_deposit_fix`, on ports 636xx (API 63621, database 63622, shadow 63620, Studio 63623, mail 63624, analytics 63627, pooler 63629, inspector 63683), started with CI's service list; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. The stage 9 stack on 634xx and faregoblin's were left alone. **No new Thai-facing strings.**

**Next:** the Fable review and re-check of this PR; whichever of this PR and PR 106 merges second merges `main` in.

## Phase 3, stage 8: jobs, the outbox and the email sender (branch `phase-3-stage-8`, 1 Dec 2026)

The ninth build stage of Phase 3 (`docs/phase-3-plan.md` §3.6, §3.8 row 9, §4.2 to §4.4, §6.3, §8 row 8, §14; decisions 12, 16, 21, 28, 43). From `origin/main` at `c770371` (76 migrations). The job SQL is built on Opus per Mark's decision of 30 Nov 2026; **an independent Fable review and re-check come before merge** (the sender: Opus + Fable check). **One migration, `20261205000100_platform_order_jobs`**, named to sort after stage 7's `20261204000100_platform_order_reads` (PR 103, still open), and using nothing of it. **Migration on staging since 3 Dec 2026, 78/78** (pushed with stage 7's; see "On staging" below); **not on live.** It re-creates one function behind the MD5 guard (`queue_renewal_notifications`, as stage 4 left it) and deletes nothing.

**On staging since 3 Dec 2026; not on live.** Migrations 20261204000100 (stage 7) and 20261205000100 (this stage) pushed to staging together, 78/78. They were pushed to staging (`mango-works-staging`, `qafhmdxsodeqkeznafaq`) at 00:16 UTC on 3 Dec 2026 (07:16 in Bangkok), on the owner's word ("push to staging", these two migrations only), from `main` at `e34ef00` (PR 105 squash-merged), with `supabase db push --db-url` (CLI 2.121.0; never `--linked`); the connection string was checked to name the staging project, and not live's, before each use, and was never printed. Live (`mfaqydyoweerlqsgwnay`) was not touched. The demo seed was not re-run; no setting was changed; no test suite was run; no local stack was started, stopped or reset. **The three order jobs run on staging's pg_cron, with sending off.** Staging had 78 after this push; `20261206000100`, `20261207000100` and `20261208000100` followed on 4 Dec 2026 (**81/81**; see the order follow-ups' "On staging", top of this file).

- **Checks before** (`docs/runbook/pr103-105-staging-checks.sql`, read-only session, 00:15 UTC), every value as expected:
  1. 76 migrations on record, newest `20261203000100`, neither of the two among them.
  2. **The one guarded function matched its guard ("ok")**: `platform_private.queue_renewal_notifications(timestamptz)`. Neither migration re-creates any other.
  3. None of the 49 new function names taken (21 from stage 7, 28 from this stage). The baseline: 218 other functions in `platform` (76) and `platform_private` (142), one md5 over their oids, signatures and body md5s `b95d4118…` and one over their settings and ACLs `b69443ec…`; 219 in all.
  4. Nothing in the way: no other session held a lock on `tenants`, `notification_outbox`, `orders`, `reservations`, `locations`, `customers` or `pricing_settings`; no advisory lock; no other session in a transaction.
  5. Orders, reservations, rentals and order charges 0; unit blocks 21, all downtime.
  6. Baseline: tenants 3; members 10; pricing settings 1; locations 4 (each shop has exactly one default place); products 34; units 215 (195 active, 14 maintenance, 5 retired, 1 lost); unit renewals 10; coupons 2; customers, orders, payments 0; order counters 3; stock movements 1; **audit events 3,463, highest id 3976**; notification outbox 9 rows (6 `renewal_reminder`, 3 `renewal_expired`, all queued), highest id 1487.
  7. **The outbox back-fill could not fail:** no kind or status outside the new checks, no renewal row whose `expires_at` or month it could not read, no default place with an unknown time zone; both checks it drops present. **No shop has outbox rows and no default place** (0 shops, 0 rows), and none has two default places.
  8. **Tenants:** none of the four new columns there; the defaults (`{1,3,15,30}`, `{}`, 7) pass the new checks' rule, so all 3 rows would.
  9. pg_cron 1.6.4 available and installed (in `pg_catalog`), with two jobs: `platform-renewal-notifications` (`7 * * * *`) and `platform-release-expired-holds` (every minute). RLS on for all 38 tables in `platform`.
- **Dry run:** exactly the two migrations, no seed.
- **Push** (00:16:32 to 00:16:40 UTC): both applied at the first attempt. No guard failure, no lock timeout, no error.
- **Checks after** (the same file with `-v post=1 -v outbox_max=1487`, 00:16 UTC): the before-and-after diff held only the file's expected differences.
  1. 78 on record, newest `20261205000100`.
  2. **`queue_renewal_notifications` re-created as on `main`:** the guard now "differs" and the body's md5 equals the one worked out from the migration file; same oid, settings and ACL.
  3. **No other function re-created:** the 218 others have the same count and the same two aggregate md5s; the per-function list changed only in the guarded body and gained the 49 new ones (268 in all). All 50 new or re-created bodies match `main`; none reads `auth.uid()` or `auth.role()` directly; none is executable by `anon` or `PUBLIC`. The grants the migrations spell out all hold (33 of 33): `valid_day_list` to `authenticated` and `service_role`; `save_order_settings` to `authenticated` only; the job wrappers and the sender's two calls to `service_role` only; `overdue_alerts` and stage 7's reads to `authenticated` and `service_role`; `order_job_schedules` and `schedule_order_jobs` to neither.
  4. **Nothing deleted:** every count of the baseline unchanged; audit events still 3,463, highest id 3976; the outbox still 9 rows, highest id 1487.
  5. **The outbox back-fill:** all 9 rows have `due_at` = `created_at`, `held_reason` `sending_off` (all are queued) and `stale_after` set; channel `email`, recipient `shop`. `due_at` not null with default `now()`; `held_reason` defaults to `sending_off`. 12 new columns (8 → 20), the kind and status checks with the new lists, 7 new constraints, 2 new indexes.
  6. **Tenants:** 4 new columns (24 → 28), all 3 rows at the defaults, the 3 checks. `orders.unarchived_at` (nullable, nothing written) and the trigger `orders_unarchived_at` (before update of status). Stage 7's 4 indexes on `reservations` and `orders`. RLS on for all 38 tables; grants on `tenants`, `notification_outbox` and `orders` as before.
  7. **pg_cron:** the two jobs there before unchanged (same md5), plus exactly the three: `platform-queue-due-messages` (`*/5 * * * *`), `platform-close-expired-holds-on-orders` (`2-59/5 * * * *`), `platform-archive-settled-orders` (`37 * * * *`), each running its `platform_private` job, active, as `postgres`.
- **The jobs' runs** (`cron.job_run_details`, read-only, 3 Dec 2026 16:00 UTC, about 15¾ hours after the push): **every run succeeded, none failed.** Queue 195 runs (first 00:20 UTC), close 196 (first 00:17), archive 16 (first 00:37, hourly). The two older jobs succeeded too in the same window (sweep 973, renewal 16). **What they did: nothing to do.** Staging has no order, so no outbox row was queued (still 9, highest id 1487; none with `sending_off` added), no order closed or archived, and no audit event written (still 3,463). Note: section 14 of the check file took about half an hour on staging (it scans `cron.job_run_details` more than once).
- **Not checked here:** nothing in a browser against staging; no job or setting function was called by hand (each would write); the sender was not run against staging.

**What the migration adds**

- **Shop settings** on `tenants` (§3.6): `overdue_alert_days` (default `{1,3,15,30}`), `overdue_customer_days` (default empty: off), `end_of_rental_email` (on), `archive_after_days` (7, decision 12). Each day list is whole days 1 to 365, at most 10, sorted, no repeats (a table check, `valid_day_list()`).
- **`notification_outbox`**: the kinds `end_of_rental`, `overdue_staff`, `overdue_customer` beside the renewal kinds; `channel` (`email`; `line` allowed for Phase 6), `recipient` (`shop` or `customer`, with `customer_id` for a customer: **no address is copied**, it is read when the message is sent); `due_at` and `stale_after`; `held_reason` (`sending_off`, the default while Phase 3 sends nothing: decision 28); the sender's `attempts`, `next_attempt_at`, `claimed_until`, `last_error`, `failed_at`, `expired_at`; the status `expired`. Rows hold facts, never words. The renewal rows already queued were given their due and stale times and the held reason by the migration.
- **`queue_renewal_notifications` re-created** (guarded): the same rows (lost, sold and retired vehicles still left out), now with `due_at`, `stale_after` and the place's time zone in the facts.
- **`platform.save_order_settings(tenant, settings)`**: the one writer of the shop's order settings: `time_step_minutes` (the owner's 24 Nov decision: its writer here, before stage 10), `late_return_grace_minutes`, the four above, and stage 6's `swap_options`, `swap_default`, `swap_keep_discount`, `leftover_options`, `leftover_default` (a shop with no `pricing_settings` row gets one in its currency). Owner and manager only (`booking_roles('order_settings')`; raises `42501` otherwise; staff never, whatever their permissions; the server has no grant). Every value is checked; a bad one answers `invalid_setting` with the setting's name and nothing is written; a list and its default are checked together. Each change is audited by the tables' own triggers (who, before, after); a call that changes nothing writes nothing.
- **`queue_due_messages(p_now, p_tenant)`**: outbox inserts only, one runner (its own job lock, class `1a10`, asked for without waiting: a second runner answers `running`). End of rental to the customer when the booked end passes and the rental is out (the shop's switch on, an address on file, not once a day old); overdue alerts to the shop on `overdue_alert_days` and to the customer on `overdue_customer_days`, counted from the end plus `late_return_grace_minutes` (§6.3) **in the place's own calendar days** (23 or 25 hours across a daylight-saving change); a run that finds several days reached queues only the latest; an extension starts a new series. Each message once (its dedupe key).
- **`close_expired_holds_on_orders(limit, p_tenant)`**: only `new` orders whose hold has run out by the clock and that hold no `held` reservation (the sweep has expired them); per order the row `for no key update skip locked` (a busy order is skipped, never waited on), checked again under it, then **`settle_order_hold()`** (Mark, 1 Dec 2026): a staff order becomes a draft, an online order is canceled (`system`, `expired`) with its charges voided. No advisory lock, no reservation, no block.
- **`archive_settled_orders(p_now, limit, p_tenant)`**: decision 12 through stage 4's `archive_core()`: booked orders whose last return (rentals' recorded returns; items for sale's hand-over) is `archive_after_days` of the shop's calendar behind; the row `skip locked` first, then under it no live reservation and still due, then `archive_core()`, whose refusals (open balance, credit, deposit or card hold held, open chargeback, not returned) are counted in the answer.
- **By-hand wrappers** for the server only: `platform.queue_due_messages`, `close_expired_holds_on_orders`, `archive_settled_orders`.
- **`platform.overdue_alerts(tenant, p_now)`**: the Dashboard's read of late rentals (out past their end plus the grace), with whole days late in the place's calendar, the latest alert day reached and whether its alert is queued; for every member (no customer, no money); another shop's caller is refused.
- **The sender's two calls** (service role only): `claim_outbox_messages(limit, now, lease, tenant)` marks stale messages `expired` first (past `stale_after`, or about a rental no longer out), then claims due messages `for update skip locked` with a lease, answering the addresses (customer's email; the shop's place email, else its owners' and managers'), the language and the reply-to read now; `finish_outbox_message(id, attempt, outcome, retry_at, error)` records sent, retry or failed, only for the claim that holds the message.
- **The schedules in one place**: `order_job_schedules()` (queue every 5 minutes; close every 5 minutes, 2 past; archive hourly at :37) and `schedule_order_jobs()`, called by the migration where pg_cron is available (as the two older jobs).

**Outside the migration**

- **The sender** (`apps/platform/lib/outbox`): `sendDueMessages()` with an `OutboxStore` (the database's two calls, service-role client) and an `EmailTransport` (`resendTransport()`; `FakeTransport` for tests). The words are next-intl messages (`Emails.*`, English and Thai), in the customer's language or the shop's locale, times in the place's zone. Retries after 1, 5, 30 and 120 minutes; the fifth failure is final; no address fails at once. **The switch is `EMAIL_SENDING=on`, read from server config, unset (off) everywhere**: off, the sender returns before it reads the outbox. Run by `netlify/functions/send-messages.mts` (every 5 minutes; off, it calls nothing) through `/api/outbox/send` (a shared secret; the proxy lets that one path through), because the service-role client is server-only. **No Resend key anywhere**; `.env.example` lists `EMAIL_SENDING`, `EMAIL_FROM`, `RESEND_API_KEY`, `OUTBOX_SEND_SECRET`. Nothing deployed, Netlify untouched.
- **The Dashboard**: late rentals in Late › Overdue vehicles (`lib/overdue-alerts.ts`, `overdue-alerts-data.ts`), opening the Orders tab searched by the order number until stage 9's order page.
- Root `CLAUDE.md` (the jobs' lock order), plan §3.8 row 9, §4.3, §14, `docs/platform/pg-cron-go-live-checklist.md` (three more jobs), types regenerated.

**Decisions (for the Fable review and Mark)**

1. **The close job settles through `settle_order_hold()`** and so voids an online order's charges (Mark, 1 Dec 2026, asked before building). It is on `charge-writers.test.ts`'s reviewed list as a caller of `settle_order_hold()` that holds the order's row first.
2. **The archive job's lock order** (the review of PR 94's note): **the order's row `skip locked` first; `archive_core()` only when no reservation is live under that row.** A reservation becomes live only through a function holding that row, so with the row held and none live, `archive_core()`'s product locks are none and its row lock is ours: no advisory lock ever follows an order's row, and `archive_core()` is not re-created. Rejected: calling `archive_core()` first (it would wait up to 6 seconds on a busy order rather than skip it) and a second variant of `archive_core()` (one more body to keep in step).
3. **The time step** governs the pickers only; nothing stored is held to it, so a change leaves every booking as it is (tested). No refusal was needed; the plan settled it (§9.1).
4. **Overdue counting**: from the booked end plus the grace; day *d* at the same wall-clock time *d* calendar days later in the rental's place; only the latest of several days reached at once.
5. **No contact detail in the outbox**; addresses are read at send time.
6. **`held_reason = sending_off` is the column's default** (the database cannot read the app's switch); the sender clears it when it claims. Phase 6 changes the default with the switch.
7. **"Expired unless still due" is a stale moment per row** (end of rental and overdue: a day after due; renewal reminder: the expiry; expired: 7 days; digest: month's end) plus "the rental is no longer out".
8. **The archive job runs hourly** (the plan's "nightly", for shops in many time zones; each shop's days in its own zone).
9. **The jobs take an optional shop** (the schedule passes none): the tests, and a by-hand run for one shop.

**Tests** (local stack `Bike_Booking_phase3_s8`)

- **`tests/db/order-jobs.test.ts`** (19): an owner's own update of the shop's row still works under the new checks (a check runs with the writer's rights: the full suite found every member update refused until `valid_day_list()` was granted to `authenticated` and `service_role`); settings defaults; roles (owner, manager; not staff with every permission on, a mechanic, a driver, another shop's owner, the server) and a one-key call keeping the rest; 23 bad values each named, nothing written; days sorted and deduplicated, a list with its default, a pricing row made; audit (who, before, after; a no-op writes nothing, `updated_at` unchanged); the time step (bookings untouched, an off-step time still booked); end of rental (facts, no address in them, due and stale, held "sending off", twice written once; not queued: switch off, no address, no customer, a day old; an extension's new end); overdue in Europe/London across 25 March and 28 October 2035 (23 and 25 hours), in Asia/Bangkok (24 hours), days 1, 3, 30 with 15 skipped when reached together, the grace at 120 minutes, customer reminders, a returned rental; the Dashboard read (in the grace not listed, days late across the change, alert queued, every role, another shop refused, anon no grant); four runs write once.
- **`tests/db/order-jobs-holds.test.ts`** (8): a staff order becomes a draft with its reservations and blocks untouched by the job; a hold not yet swept left as it is; untouched orders; run twice writes once; **an online order with a payment taken during its hold settled by the job and an identical one by `confirm_order()`: the same ledger** (status, charges, payments, allocations, balance, credit, audit); a locked order skipped at once and closed next run; **the job racing `confirm_order()` both ways round** (job first: confirm waits, then sees it settled; confirm first: the job skips; one settlement, one void, credit kept, 0 deadlocks).
- **`tests/db/order-jobs-archive.test.ts`** (11): archived once after the shop's days and not before, once only; `archive_after_days` 3; not returned; open balance; credit; a cash deposit held; a card hold open then released; an open chargeback; one vehicle back and one out (never given to `archive_core()`, no `1a02` lock taken); a locked order skipped at once and archived next run; no `1a01` or `1a02` lock taken at all.
- **`tests/db/order-jobs-sender.test.ts`** (10): sending off (the outbox not read, nothing to the transport, rows still queued "sending off"); end of rental in English and Thai, from the neutral sender, replying to the shop, sent once; a renewal reminder to the shop in its language; fail once then sent after the backoff; failing five times over the backoff then failed; sending turned on late (stale expired, the due one sent); a returned rental's message expired; no address failed at once; two claims at once never share a message, and only the holding claim records it; the two calls are the server's only.
- **`tests/db/order-jobs-races.test.ts`** (4): a second queue run while the first holds the job lock answers `running` at once; eight runs released together write each message once; four close runs over six orders settle each once; three archive runs over four orders archive each once; 0 deadlocks.
- **`tests/db/lock-takers.test.ts`** (2, new, plan §4.4): every function in `platform` and `platform_private` that takes an advisory or row lock is on a reviewed list with where its lock order is written; a new one fails until reviewed, a stale line fails too (78 listed).
- **Reviewed lists**: `charge-writers.test.ts` (`close_expired_holds_on_orders` among `settle_order_hold()`'s callers). The caller pin stays at 20 (nothing here reads `auth.uid()` or `auth.role()`).
- **Unit**: `lib/outbox/sender.test.ts` (13: the switch, sending, retry and failure, no address, backoff, wording in English and Thai for every kind, escaping), `lib/overdue-alerts.test.ts` (1).
- **Full database suite on a fresh `supabase db reset`** (after checking no other suite was running): **1,153 of 1,154**, 46 files; the one failure was `default-grants.test.ts`'s exact list of what the service role may run in `platform_private`, which now names `valid_day_list()` (granted on purpose, above); that file re-run: 44 of 44. A first full run had found every member update of a shop's row refused (the grant missing); fixed and re-run from a fresh reset. Unit suites: `@mango/core` 759, `@mango/booking` 53, `@mango/db` 11, platform 760, marketplace 370, all passing; typecheck and lint clean. CI runs the whole suite.

**Mutation checks** (each rule broken in the database, or in the sender's source, the named test run, the function or file put back; the harness compares each function's definition after restoring)

**36 of 40 killed. The 4 survivors are each one half of a double (or triple) check; removing both halves is killed** (9b, 11b). Three tests were tightened on the way, after a first run let a mutation through: the not-yet-swept hold is now held by its reservation's own expiry (so pg_cron's sweep can't settle it mid-test), the live-reservation archive test uses an order with one vehicle back and one out (so only the job's own checks keep it from `archive_core()`), and the no-op settings call checks `updated_at` (the audit trigger alone hid a needless write).

| # | Rule broken | Test | Result |
| --- | --- | --- | --- |
| 1 | queue_due_messages: no one-runner lock | races: a run holding the job lock | killed |
| 2 | overdue counted from the end, the grace ignored | the grace is respected | killed |
| 3a | days as 24 hours, not the place's calendar days (March) | the March change | killed |
| 3b | the same (October) | the October change | killed |
| 4 | every alert day reached queued, not the latest | Asia/Bangkok | killed |
| 5 | end_of_rental_email ignored | not queued | killed |
| 6 | end of rental without an address | not queued | killed |
| 7 | end of rental queued when already a day old | not queued | killed |
| 8 | the end left out of the end-of-rental key | an extension moves the end | killed |
| 9a | close: held reservations not left out of the candidates (one half of a double check) | holds: not expired yet | survived: the same check under the row catches it (9b, both removed: killed) |
| 9b | close: held reservations not checked at all (both halves) | holds: not expired yet | killed |
| 10 | close: waits for a locked order (no skip locked) | holds: the job answers at once | killed |
| 11 | archive: archive_core() called with a live reservation under the row | archive: one vehicle back | survived: archive_due() reads the state and catches it (11b, both removed: killed) |
| 11b | archive: neither the live check under the row nor the state in archive_due() (both halves) | archive: one vehicle back | killed |
| 12 | archive: waits for a locked order (no skip locked) | archive: the job skips it at once | killed |
| 13a | archive: no waiting days | archive: settled and back | killed |
| 13b | archive: 7 days whatever the setting | archive: archive_after_days is the count | killed |
| 14a | archive: archive_due() does not read the state (one half) | archive: one vehicle back | survived: the live check under the row catches it (11b: killed) |
| 14b | archive: not returned checked nowhere (archive_due and archive_core) | archive: not returned | survived: the live check under the row and a null return time each keep the order out (triple check) |
| 15 | archive_core: an open balance archived | archive: an open balance | killed |
| 16 | archive_core: credit archived | archive: credit left | killed |
| 17a | archive_core: a cash deposit held archived | archive: a cash deposit held | killed |
| 17b | archive_core: an open card hold archived | archive: a card hold open | killed |
| 18 | archive_core: an open chargeback archived | archive: a chargeback not reversed | killed |
| 19 | settings: no role check | owner and manager may | killed |
| 20 | settings: a key not sent read as an empty list | owner and manager may | killed |
| 21 | settings: days not sorted or deduplicated | days are kept sorted | killed |
| 22 | settings: a call that changes nothing still writes (and audits) | each change is audited | killed |
| 23 | settings: a swap default outside its list | every value is checked | killed |
| 24 | claim: stale messages not expired | sender: sending turned on late | killed |
| 25 | claim: the lease ignored | sender: two runs at once | killed |
| 26 | claim: the backoff ignored | sender: fails once | killed |
| 27 | finish: any claim may record an outcome | sender: two runs at once | killed |
| 28 | outbox_stale: a rental returned still sent | sender: a rental returned before sending | killed |
| 29 | overdue_alerts: no role check | listed once late | killed |
| 30 | sender: the switch not read | sender: the outbox is not even read | killed |
| 31 | sender: retried at once (no backoff) | sender: fails once | killed |
| 32 | sender: always English | sender: end of rental in the customer's language | killed |
| 33 | sender: gives up after one failure | sender: keeps failing | killed |
| 34 | settings: members cannot run the day lists' check (no grant) | the new checks on the shop's row run as whoever writes it | killed |

**Local set-up.** This worktree (`.claude/worktrees/phase-3-stage-8`) has its own stack, `Bike_Booking_phase3_s8`, on ports 639xx (API 63921, database 63922, shadow 63920, Studio 63923, mail 63924, analytics 63927, pooler 63929, inspector 63983), started with CI's service list; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. The stacks on 635xx (stage 7), 636xx (stage 6), 637xx (review of PR 102), the review of PR 103's and faregoblin's were left alone. Only this stage's test files ran during the build; the full suite ran once, after checking that no other suite was running. **New Thai-facing strings**: 22 email texts and the Dashboard's late item, in `docs/platform/thai-review-products.md` under "Phase 3, stage 8".

**Left open**

- Staff alert emails don't yet list the customer's phone, LINE or GPS tracker id (SPEC › overdue alerts): only the order. The end-of-rental email has no extend link (no customer page yet). Both Phase 6, with the templates.
- The local stack runs the three jobs on pg_cron every few minutes, as it runs the sweep; the tests use 2035 dates or check the order rather than the job's counts so a scheduled run can't change an outcome.
- Stage 10 builds Settings › Orders on `save_order_settings()`.

**CI run 350 (head `b0e9942`) failed one stage 6 test: the cause was the test's set-up, not the jobs.** `rental-changes-review.test.ts` › "an extra still out is extended with its vehicle" got one rental id from `extend_rental` where it expects two. `withExtra()` called `minutes(to)` once for the bike and once for the helmet; when the millisecond ticked between the two calls, the helmet ended 1 ms after the bike, and `extend_rental` rightly left it out (an extra is extended only when it ends with its vehicle, stage 6). **Reproduced** by giving the helmet that 1 ms: the same assertion, one id. **The jobs ruled out:** the three jobs (and the renewal job), run by hand at that point in the test, now and 30 days ahead, change nothing (3 of 3 pass); none of them writes `rentals` or a booked order's reservations (the close job settles only `new` orders, the archive job only returned ones, the queue only inserts outbox rows); pg_cron does run them in CI's stack (as it runs the sweep), and they fired near the test only by chance. **Fix:** `withExtra()` reads the clock once and both lines share it; set-up now checks the two ends match. The test's assertions are unchanged. No other helper reads the clock twice for lines that must end together. **Full database suite on a fresh reset after both fixes (the default-grants list and this): 1,154 of 1,154, 46 files** (after checking no other suite was running).

**Review of PR 105 (Fable, 2 Dec 2026: fix first, no blockers) and Mark's decisions of 2 Dec 2026.** Migration 9 edited in place (still local only). The reviewer's proofs (`.claude/worktrees/review-pr-105`, untracked) were run here first: R1, R2, R3b, R4a, R4b, R5, R8 and the route's non-ASCII case red; R3, R6, R7, R9 green. Each fix below has its own test, red first.

- **1. Archive starvation.** Candidates are only orders whose money is settled (`platform_private.archive_settled()`, the same sums as `archive_core()`), and `p_limit` counts orders archived, not looked at. Tests: R1 (three returned orders, the two lower ids unpaid, the highest paid, limit 2: the paid one archived); the limit counts archives (limit 1, three settled orders: one a run).
- **2. Double send (Mark: fixed now, not in Phase 6).** Every attempt at a message carries the idempotency key `outbox-<id>` (`Idempotency-Key` to Resend, which answers a repeat within 24 hours with the first result); a run stops when its lease is nearly over (60 s kept in hand, `left` in the report); each send gets a timeout of at most 30 s and never more than what is left inside the lease (`AbortSignal.timeout`); a send whose outcome could not be recorded is left claimed (`unrecorded`) and sent again under the same key once the lease is over. The fake transport behaves as Resend does (a key it has taken is answered as a repeat; a send slower than its timeout throws and may still have been taken). Tests: R4a (finish fails once after a good send: one email, one repeat); R4b (a slow provider, the next run starting at 310 s inside the first run's send: each customer once); the lease stop (100 s lease, 25 s sends: one sent, the next timed out at 15 s, three left; the next run sends the four, one as a repeat); the Resend transport sends the key and a signal (fetch mocked); the fake's own rules.
- **3. The equal-ledger test** now runs out and settles the second order only after the job has run, checks it is still `new`, and has `confirm_order()` settle it (answering `hold_expired`), with the scheduled close job paused meanwhile (`withJobPaused()`: tests say when the schedule may come; production keeps every job running). Plus the reviewer's case: an overpaid hold whose credit was written off.
- **4. One raising order no longer stops a run.** The close and archive jobs catch any other error per order (not a cancel, 57014): undone on its own, counted `failed`, a warning naming the order (`close_expired_holds_on_orders: order … failed: …`), and the run goes on. `queue_due_messages()` is set-based and loops over no orders. Tests: R8 for each job (a temporary trigger raising for one order: the other closed or archived; the warning read from psql).
- **5. Untested rules.** Extras and a rental given back are left out of the messages (three bikes, a helmet with the first and a fourth bike given back: the messages list the three); archive days in the shop's time zone (returned 10:00 GMT on 20 March 2035 in London: archived at 09:00 UTC on the 27th, not at 08:59:59).
- **6. Mark's decisions.** (a) An order unarchived by hand is archived again only `archive_after_days` after the unarchive (`orders.unarchived_at`, kept by a trigger on any move out of `archived`; test R2: returned a month ago, archived, unarchived: still booked at 0.05 and 6.99 days, archived at 7.01). (b) **One message per order**: one end-of-rental message per order per booked end, one overdue message per order per alert day to the shop and to the customer, each listing its rentals as facts (`rentals: [...]`); the Dashboard's read stays per rental (`alert_queued` looks for the order's message listing the rental); a message is stale once none of its rentals is out. Words: `{items}` joined in the reader's language (`Intl.ListFormat`). Tests: three bikes, one message of each kind per recipient per day, listing only the bikes still out.
- **7. The route** compares SHA-256 digests (always 32 bytes): a header as long as the right one but with a non-ASCII letter is a 401. Route tests (in-process, the sender mocked): switch off, no header, wrong secret, same length, no `Bearer`, the non-ASCII case, no secret set, the right secret.
- **8. Settings:** whole numbers written 7.0 or [1, 3.0] are taken (cast through `numeric`), 7.5, [1.5] and 60.25 answer `invalid_setting` with their setting. The test sends raw JSON (a client's `JSON.stringify(9.0)` is `"9"`).
- **9. `overdue_alerts()`** works days late out directly (`local_days_between()`, wall-clock subtraction in the place's zone) instead of 3,650 dates per row. Test: 50 late rentals read in under 500 ms (best of three; days late 4 each).
- **10. The back-fill** sets `due_at` and the held reason for every row first, without the join; only the stale moments need the default place (a shop without one keeps them empty).
- **11. Docs:** plan §14's note on the live-reservation check now says what mutation 11 showed (one half of a double check); §4.3's claim row says stale rows in id order, due rows by `due_at, id`, `skip locked` never waits.
- **12. Thai:** `FormErrors.unitInUse` (คำสั่งเช่า → ออเดอร์) and the four changed email lines are on Korn's list, with the question whether a bare สวัสดี suits a customer email.
- **13. Netlify:** `netlify/functions/send-messages.mts` is **the platform site's first Netlify scheduled function**. After the first deploy that includes it, check in Netlify (Functions › Scheduled) that it is listed with `*/5 * * * *` and that its runs log "Email sending is off: nothing sent". Netlify was not touched here.
- The reviewed lists: `default-grants.test.ts` lists the new `orders_unarchived_at` trigger; `lock-takers.test.ts` and `charge-writers.test.ts` unchanged (no new lock taker or charge writer). Caller pin still 20.
- **The reviewer's mutation list was not in the review worktree or on the PR**, so the reviewer's own 20 database and 8 sender mutations could not be re-run as written. This round re-ran every mutation of the first round (brought up to date) and added at least one per fix, the route's included.

**Mutations, this round: 64 of 71 killed.** The 7 not killed: five are one half of a double check, each with the pair killed (9b, 11b, R1c); two (16, 18) are equivalent in today's ledger.

| # | Rule broken | Result |
| --- | --- | --- |
| 1 | queue_due_messages: no one-runner lock | killed |
| 2 | overdue counted from the end, the grace ignored | killed |
| 3a | days as 24 hours, not the place's calendar days (March) | killed |
| 3b | the same (October) | killed |
| 4 | every alert day reached queued, not the latest | killed |
| 5 | end_of_rental_email ignored | killed |
| 6 | end of rental without an address | killed |
| 7 | end of rental queued when already a day old | killed |
| 8 | the end left out of the end-of-rental key | killed |
| 9a | close: held reservations not left out of the candidates (one half of a double check) | survived: the same check under the row (9b, both: killed) |
| 9b | close: held reservations not checked at all (both halves) | killed |
| 10 | close: waits for a locked order (no skip locked) | killed |
| 11 | archive: archive_core() called with a live reservation under the row (one half) | survived: archive_due() reads the state (11b, both: killed) |
| 11b | archive: neither the live check under the row nor the state in archive_due() (both halves) | killed |
| 12 | archive: waits for a locked order (no skip locked) | killed |
| 13a | archive: no waiting days | killed |
| 13b | archive: 7 days whatever the setting | killed |
| 14a | archive: archive_due() does not read the state (one half) | survived: the live check under the row (11b: killed) |
| 15 | an open balance archived (archive_settled() and archive_core() both) | killed |
| 15a | an open balance: archive_settled() only (one half) | killed |
| 16 | credit archived (both checks) | survived, equivalent: balance = open − credit, so archive_core()'s open-balance rule refuses credit too |
| 17a | a cash deposit held archived (both checks) | killed |
| 17b | an open card hold archived (both checks) | killed |
| 18 | an open chargeback archived (both checks) | survived, equivalent: a chargeback reopens its charge, so the open-balance rule refuses it too |
| 19 | settings: no role check | killed |
| 20 | settings: a key not sent read as an empty list | killed |
| 21 | settings: days not sorted or deduplicated | killed |
| 22 | settings: a call that changes nothing still writes (and audits) | killed |
| 23 | settings: a swap default outside its list | killed |
| 24 | claim: stale messages not expired | killed |
| 25 | claim: the lease ignored | killed (after the test gained a sequential third claim; it first survived on timing) |
| 26 | claim: the backoff ignored | killed |
| 27 | finish: any claim may record an outcome | killed |
| 28 | outbox_stale: a rental returned still sent | killed |
| 29 | overdue_alerts: no role check | killed |
| 30 | sender: the switch not read | killed |
| 31 | sender: retried at once (no backoff) | killed |
| 32 | sender: always English | killed |
| 33 | sender: gives up after one failure | killed |
| 34 | settings: members cannot run the day lists' check (no grant) | killed (by hand: the grant revoked, then given back) |
| R1a | archive: refused orders among the candidates (one half: the limit still counts archives) | survived: the limit counts archives (R1c, both: killed) |
| R1b | archive: the limit counts orders looked at (one half: the candidates still settled) | survived: the candidates are settled (R1c, both: killed) |
| R1c | archive: both (as before the fix) | killed |
| R1d | archive: the limit not applied at all | killed |
| R2a | archive: days from the last return only (the unarchive ignored) | killed |
| R2b | unarchived_at never written | killed |
| TZ | archive: days counted in UTC, not the shop's zone | killed |
| R8a | close: an order that raises stops the run | killed |
| R8b | archive: an order that raises stops the run | killed |
| EX | extras listed (parent_rental_id is null removed) | killed |
| EX2 | the same, the overdue test | killed |
| RET | a rental given back still listed | killed |
| PO1 | end of rental: one message per rental, not per order | killed |
| PO2 | overdue to the shop: one message per rental | killed |
| PO3 | overdue to the customer: one message per rental | killed |
| R5 | settings: 7.0 cast straight to integer | killed (after the test sent raw JSON: JSON.stringify(9.0) is "9") |
| R5b | settings: [1, 3.0] cast straight to integer | killed (the same) |
| R7 | Dashboard: days late counted in UTC hours, not the place's calendar | killed |
| AQ | Dashboard: alert_queued not tied to the rental | killed |
| ST | outbox_stale: stale as soon as any listed rental is back (not all) | killed |
| R4k | sender: a new key per attempt | killed |
| R4k2 | the same, R4b | killed |
| R4f | sender: a failed record stops the run | killed |
| R4l | sender: no stop before the lease is over | killed |
| R4t | sender: the timeout not bounded by the lease | killed |
| R4r | Resend transport: no idempotency key | killed |
| R4s | Resend transport: no timeout | killed |
| R4p | fake provider: a repeated key sent again | killed |
| RT | route: lengths compared in characters (the old check) | killed |
| RT2 | route: the secret not checked | killed |
| RT3 | route: the switch not read | killed |

**Recorded, not fixed (review of PR 105):** Resend keeps an idempotency key 24 hours, so a renewal reminder retried more than a day later could in principle be sent twice (its stale moment can be weeks away). (A second limit recorded here, an extension losing a day's overdue alert, is fixed by the re-check below.) The reviewer's own R2 (re-run 8 days after the unarchive) and R4 (two separate fake transports) were written before these decisions and are not tests of them; their versions here are.

**Tests after this round:** the full database suite on a fresh `supabase db reset` (no other suite running): **1,168 of 1,168**, 46 files. The stage 8 files: order-jobs 23, order-jobs-holds 10, order-jobs-archive 16, order-jobs-sender 13, order-jobs-races 4, lock-takers 2. Unit suites: `@mango/core` 759, `@mango/booking` 53, `@mango/db` 11, platform 770 (the new `transport.test.ts` 4 and `route.test.ts` 5 among them), marketplace 370. Typecheck and lint clean. In the all-workspaces run `tests/file-lock.test.ts` (the browser tests' lock file, untouched here) failed once under load and passed alone and in the platform's own run.

**Re-check of PR 105 (Fable, 2 Dec 2026: fix first, one new fault) and Mark's decision of the same day.** `main` (`efbafbf`, stage 7, PR 103) merged in first: the conflicts in this file and the plan resolved by keeping both sides (stage 7's row 8 and §14 entries beside this stage's). Stage 7's migration now sorts before this one; after a reset, the job files and stage 7's four read files (`order-reads`, `-access`, `-review`, `-speed`) and the reviewed lists ran together: 200 of 200. Migration 9 edited in place (still local only).

- **1. Overdue alerts per booked end (Mark, 2 Dec 2026: one message per order, booked end and alert day, staff and customer; bikes due back together share one; no alert lost).** The keys are `overdue_staff:<order>:<place>:<end>:<day>` and `overdue_customer:<order>:<place>:<end>:<day>`, grouped the same way; `alert_queued` checks the order, the end, the day and the rental. Tests (`order-jobs-recheck.test.ts`): N1 (two bikes, the second due back two days later: each its own days 1, 3, 15); N2 (one bike, day 1 queued, extended five days and late again: a new day 1 about the new end, `alert_queued` false until it is queued); two bikes due back together: one message listing both, to the shop and the customer; two bikes due back three hours apart on one day, reached in different runs: each its alert, both recipients; `alert_queued` is about the rental (a bike back when its order's alert went out, then out again: not queued). **The recorded limit of the first review round (an extension losing a day's alert) is gone.**
- **2. Resend's 409 `invalid_idempotent_request`** (the same key, other words): the transport answers it as a repeat, so the message is marked sent (it was delivered once); any other 409 is tried again. The fake behaves the same (`conflicts`). Tests: the customer's language changed between a send whose record failed and the next run: sent, one email, not failed; the transport with `fetch` mocked; the fake's rule.
- **3. Keys name the environment:** `outbox-<environment>-<id>`, `OUTBOX_ENVIRONMENT` from server config (letters, digits, dashes; `.env.example` lists it), required when sending is on. Tests: the key; parsing; the sender refuses to start without it.
- **4. A failed record is logged** (`outbox: could not record message <id> (attempt <n>, <outcome>): <error>`, no address or words). Test: the log line, and no address in it.
- **5. One rule for days late and alert days:** `platform_private.days_reached()` (the largest d with `plus_local_days(from, d)` at or before now; the wall-clock count corrected by one either way), used by `overdue_alerts()` and the queue (`latest_alert_day()`). Tests: every 5 minutes for 8 hours around the spring and autumn changes in London and New York, from 00:30, 01:30 and 02:30 local, `days_reached()` is exactly what `plus_local_days()` has reached (and the first round's wall-clock count is not); and in New York, every 5 minutes across the spring change, the Dashboard's days late, its alert day, the queued row and `alert_queued` agree.
- **6. Wording and places:** "bring it back" / "bring them back" by the number of rentals listed (English; Thai กรุณานำมาคืน / กรุณานำทั้ง # รายการมาคืน, on Korn's list); messages grouped by place too, each with its place's time zone. Tests: one order with a bike at the Bangkok place and one at a Tokyo place: two end-of-rental and two overdue messages, each with its place and zone; the wording in both languages.
- **Beside stage 7's reads:** `today_board()` and `order_list()` flag a return late at its booked end (SPEC: at once); `overdue_alerts()` and the alerts start after the grace (§6.3) and leave extras out. A test (real times, `today_board()` is judged by now) holds the relation: a bike 10 minutes past its end is late on the board and not alerted; a bike 2 hours past, with a helmet, is late on the board with its helmet and alerted alone; every alerted rental is a late return on the board. The Dashboard page reads `overdue_alerts()` only, until stage 10 wires `today_board()`.
- **Recorded, not fixed:** a rental put back out after its order's alert for that end and day went out (a reverted return) is not alerted again for that day; the Dashboard shows `alert_queued: false`. Resend keeps a key 24 hours (as recorded above).

**Mutations, this round: 18 of 18 killed**, the first round's `alert_queued` one (AQ3) re-run with them.

| # | Rule broken | Result |
| --- | --- | --- |
| K1 | overdue to the shop: the booked end left out of the key (N1) | killed |
| K2 | the same, N2 (an extension) | killed |
| K3 | overdue to the customer: the booked end left out of the key | killed |
| AQ1 | alert_queued: the end not checked | killed |
| AQ2 | alert_queued: the rental not checked | killed |
| AQ3 | alert_queued: never true (the first round's AQ) | killed |
| PL1 | messages not grouped by place: every rental at the default place | killed |
| DR1 | days_reached(): the wall-clock difference alone (no correction) | killed |
| DR2 | the same, the Dashboard against the queue in New York | killed (after the New York test also checked each moment against plus_local_days() itself: with the wrong rule in the one shared function the two reads were wrong together) |
| DR3 | the Dashboard counts days late its own way (wall clock), not days_reached() | killed |
| R409a | Resend transport: 409 invalid_idempotent_request an error | killed |
| R409b | fake provider: the same key with other words sent again | killed |
| R409c | fake provider: the same key with other words fails (as an error) | killed |
| ENV1 | the key without the environment | killed |
| ENV2 | sending on with no environment allowed | killed |
| ENV3 | the sender ignores the environment in its key | killed |
| LOG | a failed finish not logged | killed (the first mutation left a syntax error and proved nothing; re-run as console.debug) |
| PLR | always "bring it back" (count 1) | killed |

**Tests after this round:** the full database suite on a fresh `supabase db reset` (no other suite running), now with stage 7's files: **1,239 of 1,240**, 51 files, in 73 minutes (the last run took 48: the machine was slow). The one failure was stage 7's speed test, `order_list` page size 100 at 238 ms against its 200 ms target; this round adds only a column and an update trigger to `orders`, nothing `order_list` reads differently, and the file run alone afterwards passed twice (3 of 3 each time). The stage 8 files: order-jobs 23, order-jobs-holds 10, order-jobs-archive 16, order-jobs-sender 14, order-jobs-races 4, order-jobs-recheck 9, lock-takers 2. Unit suites: `@mango/core` 759, `@mango/booking` 53, `@mango/db` 11, platform 786, marketplace 370. Typecheck and lint clean.

**Next:** the Fable re-check of this round. PR 103 is merged and `main` is in this branch.

## Phase 3, stage 7: the reads (branch `platform/phase-3-stage-7-reads`, 1 Dec 2026)

The eighth build stage of Phase 3 (`docs/phase-3-plan.md` §8 row 7, §2.6, §3.9, §3.10, §6.4 "The deposit on an order", §9.1, §9.2, §14). From PR 102's head (`origin/platform/phase-3-stage-6-rentals` at `a2f2908`), so its diff includes stage 6 until PR 102 merges; `main` is merged in then. Built on Opus per decision 31; **an independent Fable review (role leakage in the security-definer reads, and the at-risk rule) comes before merge.** **Migration on staging since 3 Dec 2026, 78/78** (pushed with stage 8's; see "On staging" below); **not on live.**

**On staging since 3 Dec 2026; not on live.** Migration 20261204000100 pushed to staging with stage 8's 20261205000100, 78/78, at 00:16 UTC on 3 Dec 2026 (07:16 in Bangkok), on the owner's word, from `main` at `e34ef00`, with `supabase db push --db-url` (CLI 2.121.0; never `--linked`). Live was not touched. The checks before and after (`docs/runbook/pr103-105-staging-checks.sql`) are under stage 8's "On staging": this migration re-created no function, its 21 functions match `main` (13 in `platform_private`, 8 in `platform`, the 8 reads executable by `authenticated` and `service_role`, none by `anon` or `PUBLIC`), its 4 indexes are there, and no row changed.

**What the migration adds** (`20261204000100_platform_order_reads`)

- **Reads only.** Every function is `stable` (Postgres refuses a write from inside one), takes no lock and writes no row. Four indexes: live reservations by start, out ones by end, a product's live reservations, orders by `created_at` (a payments index by order and time was dropped in the review: `payments_order_idx` serves the same lookups).
- **Who is reading:** `platform_private.read_role(tenant)`, through `app_uid()`/`app_role()` only (caller pin stays 20): `service_role`, or the member's role in that shop, or null. `reads_orders()` (owner, manager, staff, server) and `reads_units()` (every member, server). Not allowed is answered before anything of the shop is read, so another shop's member can't tell an order from none.
- **Order reads** (owners, managers, staff, the server): `order_view`, `order_list`, `order_deposits`, `order_history`, `product_orders`. **Unit reads** (every member; **mechanics and drivers get no customer and no money**, by key): `bookings_at_risk`, `today_board`, `timeline`. Grants: `authenticated` and `service_role`; nothing to anon or PUBLIC; private helpers to nobody signed in.
- **`bookings_at_risk(tenant, order?)`** (§2.6): a held or reserved booking of a booked rental of a new or booked order, per unit and reason: `repair` (unit in maintenance), `lost` (its future blocks kept, stage 1), `not_in_fleet` (sold or retired, a backstop: `units_guard` refuses it while blocks lie ahead), `overdue` (the unit still out on a rental whose end has passed; `since`, `other_order_id`), **`turnaround_short`** (the unit's previous block ends exactly at this block's start and the return moment, `swapped_at` or the rental's `returned_at`, plus the booked after-buffer goes past it: the clip of `return_rental`, `swap_rental_unit` and `return_early`; `short_by_minutes`), `extra_elsewhere` (an extra whose vehicle's live reservation is at another place, §5.3). A shortage is its own flag, not a risk.
- **`order_deposits(tenant, order)`** (decision 37): `required` per rental (the deposit on its lines in non-void charges: once per rental, a long rental's on its first charge), the order's own (a charge deposit no line carries), and `taken`: one entry per `deposit_in` (charged) or `deposit_hold` (held) with its events in time order, `released` / `expired` (a release the system recorded) / `refunded` / `kept`, each with its date and amount; rows a reversal undid are left out. Never the balance.
- **`order_list(tenant, filters)`**: status (the badge's), payment status (`none`, `unpaid`, `partly_paid`, `paid`, `credit`), shortage, at risk, overdue, channel, place, dates; search by `#number` (that order only), or number, code, customer name, phone digits (3 or more), plate or gear label; paged (up to 100), sorted by created, number, pickup or return. A filter on a derived fact computes only that set (`order_states()`, `order_balances()`, `at_risk()`, two reservation sets); the page's derived facts are worked out for its rows with the single-order functions. `plan_cache_mode = force_custom_plan` on the function (a cached generic plan took 2 s).
- **`today_board(tenant, place?)`**: today, tomorrow, the 7 days after (pickups held or reserved; returns out), late (returns overdue, pickups missed), at-risk reasons on each item, counts; today in the place's time zone (the default place's when none is sent), every tab against now (no day argument since the review).
- **`order_history(tenant, order)`**: the order's own audit events (entity `bookings`: reserve, confirm, pick up, return, edit return time with its reason, cancel with who and why, …), its ledger rows (amount, method) and its price changes (list price, amount, reason), each `{ at, event, by, detail }` with the person's name and only whitelisted detail keys: no raw row, no contact.
- **`product_orders(tenant, product, from, to, exclude?)`**: the hover card: live orders of the product over the dates, with number, customer name, units, dates and stage; at most 50.
- **`timeline(tenant, from, to, place?)`**: units with their blocks (overdue bars flagged, at-risk reasons, downtime notes), and the unassigned lane; at most 93 days. The plan's §3.8 lists it in this migration; the Gantt is stage 11.
- **`order_view(tenant, order)`**: everything the order page shows (order, customer with completed rentals, rentals with units and flags, lines, charges, `order_money_core()`, payments with who and VAT, deposits, pickup blockers, grace minutes, time step) and **`may`**: what the caller may do (`staff_may()` per setting, the roles), so the page offers only what the database takes.
- Private: `completed_rentals(tenant, customer)` (§3.1, S2), `order_states()` and `order_balances()` (set-based twins of `order_state()` and `order_balance()`, held equal by a test), `order_deposits()`, `order_time_zone()`, `reservation_units()`, `person_name()` (a profile's name).

**Outside the migration**

- **`apps/platform/lib/order-view-read.ts`**: `orderViewFrom(read, now)` maps `order_view`'s answer onto PR 91's `OrderView`: the badge, extras' lines on their vehicle's row, charge names (a long rental's booking charge is Month 1), where each charge stands, due now and due later (never a deposit), the deposits, the actions by state and `may`.
- Root `CLAUDE.md`: the reads take no lock and stay `stable`. `docs/phase-3-plan.md` §3.8 row 8 as built, §14.

**OrderView fields no read supplies** (the mapper fills a safe value)

- `CustomerView.depositWaived`: no such column (always `false`).
- `DepositView.topUp`: a swap's deposit difference is not stored (always `null`).
- **Per-rental deposit events when several rentals ask for a deposit**: the ledger's deposit rows name no rental. The mapper then shows one deposit for those rentals together, so a deposit taken is never shown as owed; with one rental (or nothing taken) it is exact.
- `CancelView.note`: `cancel_order` takes no note (always `null`).
- `ChargeStatus` paid `at`: when a charge became settled is not recorded (always `null`).
- `LineView.otherVehicle.plate`: a swap period's line names the product, not the unit (`null`).

**Decisions the plan did not settle (for the Fable review and Mark)**

1. **The server (service role) reads everything**, as `order_money()` already does; it is treated like an owner.
2. **Mechanics and drivers see order numbers and ids** on the unit reads (no customer, no money): they need to know which booking a bike is for.
3. **"Overdue" is the booked end passed**, not end plus the late-return grace (the grace is about charging).
4. **An out rental on a lost unit is not "at risk"** (it is out); the order view shows its unit's status `lost`. At risk is only for bookings not yet out.
5. **A clipped turnaround is judged from today's rows**: after `edit_return_time` it is worked out from the edited return time.
6. **Two reasons beyond the four named**: `not_in_fleet` (backstop) and `extra_elsewhere` (§5.3 says "at risk on the order").
7. **"Expired" is a hold's release recorded by the system** (`source = system`); Phase 7 writes these when a card hold runs out.
8. **Payment status** values and rules as above; a canceled order with money is `credit`.
9. **Search**: `#123` is that order only; a bare number also matches plates and names containing it (numbers start at 1 in every shop). Phone digits are matched only when the search looks like a phone (digits, spaces, +, -, dots, brackets); a leading national 0 also matches the number stored without it (since the review).
10. **The Today board's "late"** holds overdue returns and missed pickups; "upcoming" is the 7 days after tomorrow.
11. **`order_history`'s `by`** is the person's profile name (colleagues' names are shown to staff).
12. **`timeline` is built here** (the plan's §3.8 lists it; the brief did not).
13. **No staff permission setting hides anything from a read** (all six are about writing); "seeing costs" is not a setting that exists, and no read returns costs.

**Tests** (local stack `Bike_Booking_phase3_s7`)

- **`tests/db/order-reads.test.ts`** (27): at risk for each reason (repair, lost, lost while out with the next booking at risk, overdue, clipped turnaround after a late return, a return with the buffer whole, an extra left elsewhere, a canceled order); deposits (required once per rental, held → released, held → expired, charged → refunded, charged → kept, kept in part, never in the balance, list or page, a three-month rental asks once); the list (state and balance equal `order_state()` and `order_balance()` on every order, each filter, dates, search by `#number`, number, code, name, phone, plate, a `%` matched as itself, paging and sorting, no contact in a row, bad filters refused); the Today board (tabs and counts in New York's time zone, a mechanic's board with no customer or money; **writes nothing**: no row inserted, updated or deleted in any table and no audit row, and every read `stable`); history (made, picked up, paid, returned, return time edited with its reason, price changed; no contact; staff can't read the audit table); the hover card; the order view mapped onto `OrderView`; the timeline.
- **`tests/db/order-reads-access.test.ts`** (17): every read × A's owner, manager, staff, mechanic and driver, B's owner, a stranger, the server and anon; mechanics and drivers checked by key and by value for customer and money; per read, cross-tenant (B's order under A's id `not_found`, nothing of B in A's answers, A's list exactly A's two orders, B's product and place under A's id); grants; the six settings through `may`.
- **`tests/db/order-reads-speed.test.ts`** (3): 10,000 orders in one shop, median of 5 in the database as the owner. Targets and the last run on this machine:

| Read | Target | Median |
| --- | --- | --- |
| `order_list`, first page | 200 ms | 128 ms |
| `order_list`, a search | 200 ms | 139 ms |
| `order_list`, at risk and unpaid | 200 ms | 149 ms |
| `order_list`, page 50 by pickup | 200 ms | 100 ms |
| `today_board` | 150 ms | 58 ms |
| `bookings_at_risk` | 150 ms | 33 ms |
| `order_view` | 100 ms | 16 ms |
| `order_history` | 50 ms | 2 ms |
| `order_deposits` | 50 ms | 1 ms |
| `product_orders` | 50 ms | 3 ms |
| `timeline`, 7 days | 300 ms | 32 ms |

  On this machine the times swing up to 2× when another stack runs tests; CI runs them on its own. **On CI's second run** (after the whole database suite, statistics not current), the list's first page and "at risk and unpaid" took 251 and 284 ms on every try (76 and 97 ms on the first run, same SQL): the page's rows each called `at_risk()` for their order. The page now works out its orders at risk in one call, and the speed test's seed analyzes every table it writes.
- **`lib/order-view-read.test.ts`** (8): the mapper's rules.
- On a fresh `supabase db reset`: the three new files with `caller-functions`, `default-grants`, `lock-strength`, `charge-writers`, `order-status`, `payments` and `tenant-isolation`, 237 of 237 (220 s). Unit suites: platform 754 (with the mapper's 8), marketplace 370, `@mango/core` 756, `@mango/booking` 53, `@mango/db` 11; typecheck and lint clean. CI runs the whole database suite.

**Mutation checks** (one rule removed in the database, or in the mapper, the tests meant to catch it run, the function put back): **19 of 20 killed.**

| # | Where | Rule removed | Result |
| --- | --- | --- | --- |
| 1 | `read_role` | membership of any shop counts (tenant filter) | killed |
| 2 | `reads_orders` | mechanics and drivers allowed | killed |
| 3 | `order_view` | role check | killed |
| 4 | `order_list` | tenant filter on the candidates | killed (once the test counted A's list, not only looked for B's ids: the rows' own filter hid B's orders but the total was wrong) |
| 5 | `today_board` | no customer or money for mechanics | killed |
| 6 | `today_board` | the place's tenant filter | killed |
| 7 | `bookings_at_risk` | no customer name for mechanics | killed |
| 8 | `order_history` | mechanics and drivers allowed | killed |
| 9 | `product_orders` | tenant filters (reservations and orders) | killed (with one filter removed it survived: the other scopes it) |
| 10 | `at_risk` | tenant filters on the live reservations, rentals and orders | **survived**: the blocks join and each caller's own join keep it to the shop |
| 11 | `at_risk` | repair reason | killed |
| 12 | `at_risk` | lost reason | killed |
| 13 | `at_risk` | overdue reason | killed |
| 14 | `at_risk` | clipped turnaround | killed |
| 15 | `order_balances` | a deposit counted in the balance | killed (once the list's shop had a deposit) |
| 16 | `order_deposits` | an expired hold shown as released | killed |
| 17 | `order_view` | staff may refund whatever the setting | killed |
| 18 | `order_states` | a mixed order read as picked up | killed (once the list's shop had a mixed order) |
| 19 | mapper | the deposit added to the total | killed (once the unit test checked the total) |
| 20 | mapper | the deposit counted as due now | killed |

**Recorded for later stages**

- **Stage 9:** connect the page with `orderViewFrom()`; the fields above that no read supplies.
- **Stage 10:** the Today board, the list and Settings › Orders call these reads; the six settings reach screens through `order_view`'s `may`.
- **Phase 7:** a hold that runs out is a `deposit_release` with `source = system`; per-vehicle card holds may need a rental reference on deposit rows.

**Where I am least sure about role leakage (for the Fable review)**

- **`read_role()` reads `memberships` with `app_uid()`**; everything rests on it and on `reads_orders()` / `reads_units()`. A user in two shops is answered per shop.
- **Mechanics and drivers on the unit reads**: no customer and no money keys, but order numbers, `other_order_id`, plates and **downtime notes** (free text a mechanic writes) are there.
- **`person_name()`** reads `public.profiles` for any id an order's rows name (audit actor, `recorded_by`, `override_by`, `created_by`): only ids written by this shop's own functions, but the function itself takes any id.
- **`order_view` gives staff the customer's email and LINE id** (§3.9: staff see customers); the list shows only the name.
- **`at_risk()` is tenant-wide** and its rows are scoped again by each caller (mutation 10 survives because of that layering).

**Local set-up.** This worktree (`.claude/worktrees/phase-3-stage-7`) has its own stack, `Bike_Booking_phase3_s7`, on ports 635xx (API 63521, database 63522, shadow 63520, Studio 63523, mail 63524, analytics 63527, pooler 63529, inspector 63583), started with CI's service list; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. The stacks on 636xx (stage 6), 637xx/638xx (review of PR 102), 634xx and faregoblin's were left alone. **No new Thai-facing strings** in this stage (no screen): `thai-review-products.md` is unchanged.

**After PR 102's review round** (merged its head `da274bb` into this branch, 1 Dec 2026): a swap on a long rental now voids and re-issues the later months, or keeps a paid one beside a `difference` charge, and each long rental's months run from its own pickup. The reads needed no SQL change; the mapper now numbers a month among the month charges of the rental its period lines name, by distinct due date, so a month and its re-issue share a number and two rentals' months don't interleave, and a period line takes its charge's month (a swap's period has none). New tests: the mapper (a re-issued month; two rentals from different pickups) and `order-reads.test.ts`'s run of PR 102's real swap (months 2 and 3 voided and re-issued: names, period lines, totals, the new plate, and the timeline's blocks on both bikes). On a fresh reset: the three reads files, PR 102's `rental-changes-review` and `rental-changes-money`, `order-status`, `caller-functions`, `default-grants`, `lock-strength`, `charge-writers`: 186 of 186.

**After PR 102 merged** (`main` at `9cb6687`, merged into this branch): its last round (a swap voids the unpaid later months before the swap charge is stored; `no_later_periods`) changes no read. The swap charge's snapshot is now `{ non_taxable, totals, rental_change, quote }` (read through `quoteOf(kind, snapshot)` in `@mango/booking`); **no read and no rule of the mapper reads a charge's snapshot**: `order_view` gives totals, rate groups and lines, and only a line's own `periods`. A new test in `rental-changes-money.test.ts` reads PR 102's two planned bookings through `order_view` and the mapper: a ฿5,000 coupon spread over a 75-day rental's months (months 1 to 3, total ฿2,500, list total ฿7,500, due now plus later equal to the total) and two long rentals ten days apart (each numbers its own months). Stage 9 reads a swap's priced quote with `quoteOf()` if it needs one; `order_view` does not return snapshots.

**After the Fable review of PR 103** (head `3ae0bcc`: fix first, no blockers; 2 Dec 2026). The migration is still local only, so it was edited in place. Each fix has a test written first and shown red on `3ae0bcc` (`tests/db/order-reads-review.test.ts`, 6 red of 13 there), then the fix.

- **Fix 1, the Today board's day:** `today_board` put pickups by the day asked for (`p_on`) and late returns by now. `p_on` is gone (nothing called it); every tab is judged against now. Test: a call naming a day is refused and the function's arguments are `(p_tenant_id, p_location_id)`; the writes-nothing check calls it twice without one. Another day's board is stage 10's to define if wanted (plan §14).
- **Fix 2, a cancelled rental's deposit** (Mark, 2 Dec 2026): `order_deposits` asked for the deposit of a rental cancelled from a paid booking charge (the charge stays, with money). A rental with status `canceled` is left out of `required`, and `required_total` is taken from the same set (plus the order's own). Test: two bikes at 20,000 deposit each, paid, one cancelled: only the other asks, 20,000; the mapper shows one deposit, for that bike. `order_money_core()`'s `deposit_required` has the same fault and gets its own follow-up PR (plan §14).
- **Fix 3, phone search:** any digits in a search were matched against phones ("Honda 125" found a phone ending 5125). Phone digits now match only a phone-looking search (digits, spaces, +, -, dots, brackets), a leading national 0 also matching the number without it. Tests: "Honda 125" and "Click 125i" don't match `+66 81 234 5125`; "081 234 5125", "+66812345125", "5125" and "(081) 234-5125" do. The stage's own search test now expects "081234" to find `+66 81 234 5678`.
- **A hold that ran out, not swept yet** (minor 6): it held nothing but still showed as a pickup, at risk and on the hover card. `at_risk()`, `today_board` and `product_orders` leave out a held reservation whose `hold_expires_at` has passed. Test: a held booking on a bike in repair is on all three, then not once its hold runs out.
- **`order_history`'s details** (minor 7): a date change now carries each rental's old and new dates, an extension its old and new end, a swap its time and the old and new bike (plate and product, never unit or reservation ids), within the same role rules. Test: all three, and no raw id in the swap's detail.
- **One definition** (minor 8): `display_status()` and `payment_status()` are plain immutable SQL with no search path of their own, so Postgres inlines them; `order_list` uses them in place of its three CASEs.
- **The redundant index** (minor 9): `payments_order_created_idx` dropped. `EXPLAIN` of a payment lookup by order (10,000 orders): before, `Index Scan using payments_order_created_idx`, then the sort by time; after, `Index Scan using payments_order_idx`, the same shape.
- **Clock flakes** (minor 5): the deposit test sends its events' times (the page orders them, and this PC's clock and the database's differ), and the long-rental swap scene's `at` is 2 minutes back, not 1 second. The deposit list lookup uses `#number`.
- **Decisions recorded** (Mark, 2 Dec 2026; plan §14): extras on the Today board stay one item per reservation (a bike with two helmets is three items); at risk stays as the plan says (every future booking on an overdue bike), revisited in stage 10.

**The review's mutation survivors**, each closed by a test in `order-reads-review.test.ts` and the mutation run again (red each time):

| Review # | Mutation | Test that now catches it |
| --- | --- | --- |
| M10 | a void charge counted in a list row's total | a void charge is not in a list row's total (7,000 open, 3,000 void: total, balance, unpaid) |
| M11 | a voided charge's deposit still required (its lines' and its own) | a voided charge's deposit is not required |
| M12 | a deposit return that a reversal undid still shown | the reversal: events "charged" only, 10,000 held again |
| M13 | the board's days cut in UTC | days cut at the shop's midnight: Bangkok pickups at 00:30 and 23:30 tomorrow, 00:30 the day after |
| M15 | `order_history` shows every order's payments | two paid orders in one shop, each its own payment |
| M16 | `order_view` shows every order's payments | the same test |
| M18 | `completed_rentals` (no test before): cancelled orders counted; a rental still out counted | 0, out 0, returned 1, a reserved order 1, a second returned 2, that one cancelled 1; the order page says 1 |
| M23 | a missed pickup not late | a pickup missed before today is late; one still ahead never is |
| (fix 2) | a cancelled rental's deposit required again | the two-bike test |
| (fix 3) | phone digits matched in any search | "Honda 125" |
| (minor 6) | a run-out hold still live in `at_risk()` | the run-out hold test |

**The review's M03 is equivalent** (the reviewer's own verdict): no test can tell it from the original, so it has none.

**Speed after the review** (10,000 orders, median of 5, this machine): `order_list` first page 60 ms, a search 64, at risk and unpaid 77, page 50 by pickup 61, **a status filter (picked up) 57**, **page size 100: 100** (target 200 each); `today_board` 64 (150); `bookings_at_risk` 30 (150); `order_view` 19 (100); **`order_history` on an order with 60 audit events, 30,000 in the shop: 4** (50); `order_deposits` 2, `product_orders` 3 (50); `timeline` 7 days 40 (300). No target missed. `order_list` scans the whole shop for a derived filter or a sort on its dates: linear growth, fine at 10,000 orders (plan §14).

**Checks after the review** (fresh `supabase db reset`): the full platform database suite, **1161 of 1162** (38 min). The one failure was stage 6's race test "a breakdown swap into repair against a move_unit() of the old bike" (`rental-changes-races.test.ts`), which this PR does not touch (the reads take no lock); it passed with its whole file run alone (20 of 20) and on its own 5 times in a row, so it looks timing-sensitive under the full suite's load. Recorded for stage 6's owner, not changed here. Unit suites: platform 759, marketplace 370, `@mango/core` 756, `@mango/booking` 53, `@mango/db` 11; typecheck and lint clean.

**Next:** the Fable re-check of this PR; the follow-up PR for `order_money_core()`'s deposit; then stage 8 (jobs, outbox and email).

## Phase 3, stage 6: rental changes and long rentals (branch `platform/phase-3-stage-6-rentals`, 1 Dec 2026)

The seventh build stage of Phase 3 (`docs/phase-3-plan.md` §6.1 to §6.4, §8 row 6, §9.2 ⚑ 1, §5.3, §14; `docs/products-redesign.md` §9.19). From `origin/main` at `3576a0f` (75 migrations). Built on Opus per Mark's decision of 30 Nov 2026; **an independent Fable review and re-check come before merge**. **One migration, `20261203000100_platform_rental_changes`.** **Migration on staging since 1 Dec 2026, 76/76** (see "On staging" below); **not on live.** It deletes nothing and re-creates only the seven functions its guard names; on staging the checks showed both.

**On staging since 1 Dec 2026; not on live.** Migration 20261203000100 pushed to staging, 76/76. It was pushed to staging (`mango-works-staging`, `qafhmdxsodeqkeznafaq`) at 13:25 UTC on 1 Dec 2026 (20:25 in Bangkok), on the owner's word ("push to staging", this migration only), from `main` at `9cb6687` (PR 102 squash-merged), with `supabase db push --db-url` (CLI 2.121.0; never `--linked`); the connection string was checked to name the staging project, and not live's, before each use, and was never printed. Live (`mfaqydyoweerlqsgwnay`) was not touched. The demo seed was not re-run; no test suite was run; no local stack was started, stopped or reset.

- **Checks before** (`docs/runbook/pr102-staging-checks.sql`, read-only session, 13:24 UTC), every value as expected:
  1. 75 migrations on record, newest `20261202000100`, this one not among them.
  2. **All seven guarded bodies matched the guard ("ok")**: `settle_order_hold`, `cancel_reservation`, `order_balance`, `store_charges` (8 arguments), `order_money_core`, `order_charges_guard` (in `platform_private`) and `revert_return` (in `platform`).
  3. None of the 8 new function names taken. The baseline: 204 other functions in `platform` (71) and `platform_private` (133), one md5 over their oids, signatures and body md5s `e706b957…` and one over their settings and ACLs `93264489…`; 211 in all.
  4. Nothing in the way: no other session held a lock on `pricing_settings`, `reservations`, `rentals`, `order_charges`, `orders`, `units` or `unit_blocks`; no advisory lock; no other session in a transaction.
  5. Reservations 0; unit blocks 21, all downtime (BSR 20, big-fleet 1); no rental and no order charge.
  6. Baseline: tenants 3; members 10; pricing settings 1 (BSR); locations 4; products 34; units 215 (195 active, 14 maintenance, 5 retired, 1 lost); coupons 2; coupon redemptions 0; customers, orders, rentals, order charges, order lines, payments and payment allocations 0; order counters 3; stock movements 1 (received, 50); **audit events 3,463**, highest id 3976, newest 25 Nov; notification outbox 9 rows, highest id 1487.
  7. None of the seven new columns or three new checks existed; `pricing_settings` 14 columns, `rentals` 21, `reservations` 20; 7 triggers and 48 constraints on the three; RLS on for all 38 tables in `platform`; `authenticated` reads the three tables and writes none.
- **Dry run:** exactly one migration to push, `20261203000100_platform_rental_changes.sql`.
- **Push** (13:25:29 to 13:25:36 UTC): applied at the first attempt. No guard failure, no lock timeout, no error.
- **Checks after** (the same file with `-v post=1`, 13:25 UTC): the before-and-after diff held only the file's expected differences.
  1. 76 on record, newest `20261203000100`.
  2. **The seven guarded functions re-created as on `main`:** each guard now "differs" and each body's md5 equals the one worked out from the migration file. All seven kept their oids, settings (`lock_timeout = 6s` still on `cancel_reservation` and `revert_return`) and ACLs.
  3. **No other function re-created:** the 204 others have the same count and the same two aggregate md5s; the per-function list changed only in the seven guarded bodies and gained the 8 new ones (219 in all).
  4. **Nothing deleted:** every count of the baseline unchanged, reservations 0, 21 downtime blocks, stock movements 1, pricing settings 1; **audit events still 3,463, highest id still 3976**; the outbox still 9 rows, highest id 1487.
  5. `pricing_settings` gained `swap_options` (default remainder, prorated, no_charge, manual), `swap_default` (`remainder`), `swap_keep_discount` (true), `leftover_options` (credit, refund, no_charge) and `leftover_default` (`credit`), all not null, with their two checks; its one row is at the defaults. `reservations.swapped_at` (timestamptz, nullable, with `reservations_swapped_at_check`: only with `returned`) and `rentals.late_charged` (bigint, nullable), nothing written to either. Columns 14 → 19, 20 → 21, 21 → 22; triggers as before (7); constraints 48 → 51.
  6. The 4 new functions in `platform` (`extend_rental`, `swap_rental_unit`, `return_early`, `edit_return_time`): `security definer`, empty search path, `lock_timeout = 6s` on all; execute for `authenticated` on all and for `service_role` on all but **`edit_return_time`, which the service role cannot run**; none for `anon` or `PUBLIC`. The 4 new in `platform_private` (`void_order_charges`, `keep_written_off_credit`, `block_end_at`, `rental_change_allowed`): `security definer` and empty search path on every one, no lock timeout, and no execute for `authenticated`, `anon` or `PUBLIC`. All 15 new or re-created bodies match `main`; none reads `auth.uid()` or `auth.role()` directly.
  7. `authenticated` may read the five new `pricing_settings` columns and insert or update none; `anon` neither. RLS on for all 38 tables in `platform`; grants on the three altered tables as before.
- **Not checked here:** nothing in a browser against staging; no rental-change function was called (each would write). Staging has no order, so there is nothing to extend, swap or return yet.

**What the migration adds**

- **Guard** (MD5) that the seven functions it re-creates are as stage 5 left them.
- **Settings** on `pricing_settings` (§3.7, §9.19): `swap_options` (remainder, prorated, no_charge, manual) and `swap_default`, `swap_keep_discount`, `leftover_options` (credit, refund, no_charge) and `leftover_default`. No writer yet: it comes with migration 9's order settings, as `late_return_grace_minutes` did. A shop with no row has the defaults.
- **`reservations.swapped_at`** (a reservation a swap closed; only with `returned`) and **`rentals.late_charged`** (what a return's late charges come to once `edit_return_time` moved money).
- **`extend_rental(tenant, order, rental, {ends_at, was_ends_at, charges})`**: a booked rental, reserved or out, overdue or not, with the extras that end with it, on the **same units**: each block lengthened in place and its reservation's `block_period` with it (§14: `revert_return` then puts it back to the extended end). One `extension` charge per month period of the added time, following one another from the old end, each due at its start (decisions 3, 17; §9.2 answer 2); no coupon, no deposit. Refused `unit_taken` with the `order_id` and `order_number` of the booking in the way (or `downtime`); a run-out hold in the way is released first.
- **`swap_rental_unit(tenant, order, rental, {unit_id, was_unit_id, at, repair, charge})`**: a vehicle rental that is out and **not overdue** (`rental_overdue`); the old reservation returned with `swapped_at`, its block ended at the swap time plus its after-buffer (clipped); a new reservation of the same rental, out on the new bike to the rental's end plus the same buffer; the extras' reservations re-parented to it; the billed period the swap falls in closed (`closed_at`). One `swap` charge: the new bike's period line to the end of that period and the old period's unused part as a `credit` line (⚑ 1). The new bike: same place, in the fleet, active, free, not on the order at a touching time (`unit_twice`). **`repair: true`** puts the old bike into repair in the same step. The pricing option and what happens to a cheaper bike's rest are checked against the shop's settings (`not_allowed`); a manual amount needs its reason. The deposit is never moved (a swap charge with a deposit is refused).
- **`return_early(tenant, order, rental, {returned_at, charge})`**: as `return_rental` for the stock (blocks ended at the return, reservations returned, `return_id` and `return_charge_id` written, so `revert_return` undoes it); every billed period it leaves is closed at the return time; one `early_return` charge of `credit` lines, 0 or below; `not_early` after the booked end; the answer's `refund_due` when the shop's choice was refund.
- **`edit_return_time(tenant, order, rental, {returned_at, was_returned_at, reason, late_charge, waive_reason, difference})`**: a signed-in person's only (`staff_can_edit_return_time`; the server has no grant), until archived, never in the future; no advisory lock (it moves no block). No money on the return's late charge: voided and replaced (or none). Money on it: kept, and the change is a `difference` beside it, whose total must be exactly the change (`difference_needed` with the amount); `late_charged` then records what the return comes to. **This is the way out of stage 4's trap** (credit applied to a mistaken late charge, §14).
- **`store_charges` re-created**: `swap` and `early_return` charges are signed like a difference (a total below 0 is a credit charge, its rate groups negative) and take `credit` lines, so a charge's lines add up to its total with the unused part inside it (re-check of PR 79). Credit lines anywhere else are still refused.
- **`revert_return` re-created**: a swapped reservation stays returned; an early return's closed periods open again; a return edited with money is refused `charge_has_money`; and **a `credit_applied` row on the return's charge is not money** (the void undoes it): an early return's own credit, set against an unpaid booking, no longer blocks its revert.
- **A written-off credit is kept when the order is cancelled** (Mark, 1 Dec 2026): `void_order_charges()` is the whole-order void of `cancel_reservation()` and `settle_order_hold()`; it voids a written-off credit charge with the rest, and `keep_written_off_credit()` moves the write-off onto the payments whose money it kept (a `credit_write_off` naming each, oldest first, then a `reversal` of the old row). `order_balance()` counts the reversal of a write-off; `order_money_core()`'s `paid` leaves out a moved one. Paid 1000, 300 written off, cancelled: credit 700 (was 1000), a refund of 1000 refused and 700 taken, a second write-off takes 700, paid never below 0, "balance = open less credit" holds. `order_charges_guard` lets a written-off credit charge go only under the whole-order marker. **The one case left as stage 5 had it:** write-offs larger than all the order's money (credits above its charges, which no price gives) stay on their open credit charge.

**Outside the migration**

- **`@mango/core`**: `rental-period`'s `paidRemainder` is now **`unusedCharged`** (⚑ 1: charged × unused share, paid or not); `earlyReturn` the same. **`decideDiscounts` caps a coupon at what carried credits leave** (a fixed amount on its lines, `cappedTo` in the outcome), not applied when nothing is left (`takes_nothing`): no `credit_exceeds_base` from a stacked coupon (§5.3). **`planBookedCharges(request)`** (`booked-charges.ts`): `decideDiscounts` once on the whole booked rental, month periods date to date from the pickup, percentage discounts on every period, fixed amounts on the first charge holding their lines, flat-fee lines and the deposit on the first, the coupon's redemption the sum of its amounts over the charges (decision 17, M8).
- **`@mango/booking`** (server-only): `rental-changes.ts` builds the charges: `extensionChargesOf`, `swapChargeOf` (a cheaper bike's rest as one more credit line), `earlyReturnChargeOf` (VAT once per rate group), `quoteOf` (a stored snapshot without its `rental_change` key, for `readSnapshot()`).
- Root `CLAUDE.md`: the rental changes' lock order and the whole-order void. `docs/phase-3-plan.md` §6.2 (⚑ 1 as built), §3.8 row 7, §14; `docs/products-redesign.md` §9.19 (⚑ 1).

**Decisions the plan did not settle (for the Fable review and Mark)**

1. **Early return credits like ⚑ 1** (the brief's question): the unused part is the amount *charged* × the unused share, whether or not it was paid. Why: an early return is a swap to nothing (decision 26), and with credit applied automatically (⚑ 4) an unpaid customer then owes only the time used, the same net as a paid one; crediting only money received would bill an unpaid customer for days the bike stood in the shop.
2. **The swap's new period runs to the end of the billed period the swap falls in** (§9.19's "same end"), not the rental's end; a long rental's later months keep their frozen price (decision 4). The new reservation (the stock) runs to the rental's end.
3. **A swap or early return moves no money.** "Refund" as the leftover choice leaves a credit charge; the refund is a separate `record_refund()` by whoever may refund (§3.10: staff without `staff_can_refund` leave it for a manager). `return_early` answers `refund_due`.
4. **The staff's choice sits under the charge snapshot's `rental_change` key**, because `readSnapshot()` refuses unknown keys; readers take it off with `quoteOf()`.
5. **The swap and leftover settings have no writer** until migration 9's order settings (as the grace minutes). **Mark confirmed (1 Dec 2026): the early-return leftover default stays `credit`** (`leftover_default`, as the migration sets it).
6. **`extend_rental` works on reserved and out rentals** (overdue too: the late time becomes an extension) and never picks another unit. It takes no product row (as `change_rental_dates`; §4.3 lists one): its unit's status is guarded by the unit lock (sold, retired, lost) and a unit going into repair may stay booked (decision 9).
7. **The new bike must be at the same place** (`wrong_location`; transfers are Phase 11) and named by staff (no automatic pick).
8. **`edit_return_time` refuses an early return's time** (`early_return`): its credit was priced from that time; revert and return again.
9. **`revert_return` no longer counts a `credit_applied` row as money** on the return's charge (the void undoes it, the credit is back); money from a payment (unplaced money applied as credit included) still blocks it.

**Tests** (local stack `Bike_Booking_phase3_s6`)

- **`tests/db/rental-changes.test.ts`** (23): extend (block and `block_period` in step, then a return and revert to the extended end; `unit_taken` naming the next booking, nothing changed; month periods telescope, a gap and a late line start refused; `not_later`, a stale end, a returned rental, a mechanic; a lost unit `unit_not_in_fleet`); swap (old returned and new out, lines adding up; ⚑ 1 unpaid against paid; overdue and not out; taken, same unit, not allowed, manual reason; `unit_twice`; repair; deposit; revert after a swap leaves the swapped reservation; derived state); early return (unpaid and paid, the freed time booked at once, `refund_due`, no charge, `not_early`, the shop's leftover setting, revert); edit return time (no money: voided; later: replaced; the mistaken late return with credit: revert refused, the edit gives the credit back as a difference, a wrong difference refused, a second edit measured from it; who and when); the credit line refused outside its three kinds.
- **`tests/db/rental-changes-races.test.ts`** (18), each call in its own session released from a gate, 3 shops (THB, USD with daylight saving, VND), the deadlock count and the ledger's invariants checked: **the gate test** (`extend_rental` against `move_unit()` of its unit, 6 rounds a shop: `try_again` or both, never a half move); two swaps onto the last bike; a swap against a new booking of that bike, against an extension of the same rental, against `return_rental`; extend against `pick_up`; `return_early` against a booking of the freed time and against a payment; `edit_return_time` against a payment onto the late charge; extend against the hold sweep releasing a hold in its way; a swap against stage 5's `change_rental_dates`. **Seven forcing tests** (the first call commits while the second, having read without a lock, waits for its locks): extend under `move_unit()` and under `return_rental`; swap under a `move_unit()` of the new bike, under a booking of it, under an extension; `return_early` under `return_rental`; `edit_return_time` under another edit.
- **Stage 5's tests updated** for the kept write-off (`order-edits.test.ts`: the cancel now leaves credit 700; two new: refund after, write-off again).
- **`@mango/core`**: `booked-charges.test.ts` (8), the ⚑ 1 tests in `rental-period.test.ts` (2), the credit cap in `discounts.test.ts` (2 rewritten). **`@mango/booking`**: `rental-changes.test.ts` (9).
- The reviewed lists: `charge-writers.test.ts` (`void_order_charges`, `edit_return_time`, the new callers of `store_charges`, `keep_written_off_credit` among the ledger writers), `lock-strength.test.ts` (`swap_rental_unit` arrived).
- On a fresh `supabase db reset`: the two new files, 41 of 41; then order-core, order-status, order-edits, payments, reservations, the stage 4, 5 and ledger races, caller-functions, charge-writers, lock-strength and default-grants, 342 of 342. Unit suites: `@mango/core` 756, `@mango/booking` 53, `@mango/db` 11, platform 746, marketplace 370, all passing; typecheck and lint clean. CI runs the whole database suite.

**Mutation checks** (each rule removed in the database, or in `@mango/core`, the test that should catch it run, the function put back)

**31 of 34 killed; the 3 survivors are one half of a double check** (the same condition read before the locks and again under them, each catching the case alone).

| # | Function | Rule removed | Result |
| --- | --- | --- | --- |
| 1 | `extend_rental` | no `try_again` when the advisory locks were the wrong ones | killed (forcing test) |
| 2 | `extend_rental` | the booked block period not kept in step | killed |
| 3 | `extend_rental` | the booking in the way not named | killed |
| 4 | `extend_rental` | the stale end refused before the locks | survived: the same check under the locks answers `try_again` |
| 5 | `extend_rental` | charges need not follow one another | killed (once a test of a late line start behind a right due time was added) |
| 6 | `extend_rental` | the reservations not read again under the locks | survived: the blocks' re-read catches the return that changed them |
| 7 | `swap_rental_unit` | overdue not refused | killed |
| 8 | `swap_rental_unit` | the new bike's product not checked under its lock | killed (forcing test) |
| 9 | `swap_rental_unit` | the old reservation not marked swapped | killed |
| 10 | `swap_rental_unit` | a unit on the order twice | killed |
| 11 | `swap_rental_unit` | breakdown not into repair | killed |
| 12 | `swap_rental_unit` | the period not closed | killed |
| 13 | `swap_rental_unit` | the shop's setting not checked | killed |
| 14 | `swap_rental_unit` | the rental's end not read again under the row | survived: the reservation's own end, read again, catches the extension |
| 15 | `return_early` | a return after the end taken as early | killed |
| 16 | `return_early` | periods not closed | killed |
| 17 | `return_early` | not read again under the locks | killed (forcing test) |
| 18 | `return_early` | the leftover setting not checked | killed |
| 19 | `edit_return_time` | money on the late charge ignored | killed |
| 20 | `edit_return_time` | a stale return time | killed (forcing test) |
| 21 | `edit_return_time` | the setting not checked | killed |
| 22 | `edit_return_time` | the difference's amount not checked | killed (once a test of a wrong amount was added) |
| 23 | `revert_return` | a swapped reservation reverted with the return | killed |
| 24 | `revert_return` | an early return's periods left closed | killed |
| 25 | `revert_return` | a `credit_applied` row counted as money | killed |
| 26 | `void_order_charges` | the write-off not kept | killed |
| 27 | `keep_written_off_credit` | the old row not reversed | killed |
| 28 | `order_balance` | a reversed write-off not counted | killed |
| 29 | `order_money_core` | a moved write-off counted twice in `paid` | killed |
| 30 | `store_charges` | a credit line in any charge | killed |
| 31 | `store_charges` | a swap may not be a credit | killed |
| 32 | `planBookedCharges` | a fixed coupon on every charge | killed |
| 33 | `planBookedCharges` | the deposit on every charge | killed |
| 34 | `decideDiscounts` | a coupon not capped beside a credit | killed |

The harness replaces one snippet of `pg_get_functiondef()` (so the function's settings stay), runs the one test by name, and restores the function. Its first pass had a Windows quoting fault (a test name with parentheses matched nothing) and was run again; mutations 9 to 13 were run a second time because a helper file changed while they ran. All results above are from the clean runs.

**Recorded for later stages**

- **Migration 9:** the writer of the swap and leftover settings, with the other order settings.
- **Stage 9:** the order page builds the three charges with `@mango/booking/rental-changes`, reads a swap's snapshot through `quoteOf()`, shows a swap's deposit difference (never moved) and offers `refund_due` to whoever may refund; `bookAsStaff` and `bookOnline` to use `planBookedCharges` for a rental over 30 days.
- **Later:** `revert_pickup` after a swap reverts only the new bike's reservation (the swapped one stays returned); an extra is not swapped with its vehicle (re-parented, on its own units); `edit_return_time` counts a `credit_applied` row on the late charge as money where `revert_return` no longer does; the write-offs larger than all the order's money (above).

**Where I am least sure (for the Fable review)**

- **The swap's product rows**: two strengths in one loop (sorted ids, each row once). With the same product for both bikes and repair, the one row is taken `for no key update`; the counts trigger of the repair update takes it again in the same strength.
- **`void_order_charges()`'s decision** (`v_written <= v_money`) is taken before the void, on what is left of each payment; the move after it reads unplaced money once the void's credit run has released it. If those ever disagree, `write_off_not_kept` is raised and the whole cancel undone (not reached in any test).
- **The reversal of a write-off** is a new meaning of `reversal`: `order_balance()` counts it, `payment_money()` needs nothing (the old row names no payment). `record_reversal()` (Phase 7) does not accept a write-off; any other reader of `reversal` rows should be checked.
- **`edit_return_time`'s `late_charged`**: once money moved, later edits are measured from it, and `revert_return` refuses the return. If the money is later refunded off the late charge, the return stays unrevertable.
- **`extend_rental` takes no product row**, and names the booking in the way from a read before the write (the exclusion constraint has the last word, answering `unit_taken` without the order's name).

**Local set-up.** This worktree (`.claude/worktrees/phase-3-stage-6`) has its own stack, `Bike_Booking_phase3_s6`, on ports 636xx (API 63621, database 63622, shadow 63620, Studio 63623, mail 63624, analytics 63627, pooler 63629, inspector 63683), started with CI's service list; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. The stacks on 634xx (stage 5), 635xx (stage 4), 637xx (review of PR 94) and faregoblin's were left alone. **No new Thai-facing strings** in this stage (no screen): `thai-review-products.md` is unchanged; stage 9's screens bring the rental changes' words.

**Review of PR 102 (Fable, 1 Dec 2026: merge after fixes) and Mark's money rules of the same day.** Migration 7 edited in place (still local only).

- **MUST 1. A swap to a cheaper bike can be stored.** `swapChargeOf()` left the snapshot's `totals` at the quote's (0) while the charge was below 0, and `store_charges()` refused it in both tax styles. A quote snapshot can't hold a negative total (`readSnapshot()`'s amounts are never below 0), so a swap's snapshot is now `{ non_taxable, totals, rental_change, quote }`: the charge's own figures at the top (checked by `store_charges()`) and the quote inside, untouched; an early return's is `{ non_taxable, totals, rental_change }`. Readers branch on the kind: `quoteOf(kind, snapshot)`. **`rental-changes-money.test.ts`** stores every builder's output through `platform_private.store_charges()` (swap dearer and cheaper, credit and refund; extension in two periods; a later period re-issued; early return credit, refund and no charge; a late charge and its difference up and down), in both tax styles, taxed and not taxable. New builders for `edit_return_time` and the swap's later periods: `lateChargeOf`, `lateDifferenceOf`, `periodChargeOf`, `laterPeriodsOf`.
- **MUST 2.** `extend_rental` takes only extras that still have a reserved or out reservation, in both reads: an extra returned on its own stays as it is and the vehicle is extended (was `not_extendable`).
- **MUST 3.** Once a difference was stored beside the late charge (`late_charged` set), every later `edit_return_time` takes the difference path. The reviewer's sequence (late 500 paid, edited later +150, the 500 refunded off the late charge, edited to on time) now asks for a difference of −650 and ends with nothing owed; the return then can't be reverted (`charge_has_money`).
- **MUST 4.** "No charge" as the leftover means a charge of 0, for `return_early` and `swap_rental_unit`; a charge below 0 must be credit or refund (`invalid_charge`).
- **Mark 5. A swap on a long rental re-prices the rest of it.** `swap_rental_unit` takes `replace` (every charge holding one of the rental's period lines from the end of the swapped period on, as the caller saw it) and `charges` (the new bike's `period` charges, each due at its start, and the differences beside charges with money). Under the order's row: `charges_changed` when the later charges are not the ones named, `later_periods_needed` when none are sent; then `replace_charges()` voids the ones without money, the new charges are stored, and the old bike's later lines kept (with money) are closed at the swap. products-redesign §9.19 and plan §6.2 say so.
- **Mark 6. A fixed coupon is spread over the booking.** `planBookedCharges` places a fixed amount on the first charge holding its lines and carries what does not fit to the following charges in turn, until it is used or the charges run out; never below 0 on a charge, never on the deposit; the redemption is the sum placed. ฿5,000 on a 75-day ฿7,400 rental: ฿3,000, ฿2,000, ฿0. The percentage coupon stays per charge.
- **Mark 7. Each long rental's months run from its own pickup**, with its extras, also beside another long rental on the order. The booking charge holds every rental's first month; each later month of each rental is a `period` charge of its own (`rentalLineId` says whose). No SQL derives period boundaries (the database checks only that an extension's charges follow one another).
- **SHOULD 8.** `edit_return_time` counts money on the late charge as `revert_return` does: a `credit_applied` row is not money. A late charge paid only by a credit charge is voided by an edit, and the return can still be reverted.
- **SHOULD 9.** `swap_rental_unit` answers `refund_due` when the leftover is refund.
- **SHOULD 10.** `charge-writers.test.ts` lists `void_order_charges` as held with its two callers (`cancel_reservation`, `settle_order_hold`) and keeps `settle_order_hold`'s caller list (with `extend_rental`, `swap_rental_unit`, `return_early`); a reviewed function that writes only through a held one is now followed to its call.
- **SHOULD 11.** Tests for an extra through extend, a swap's re-parenting and an early return closing its lines; revert after an edit that moved money; an early-return credit line from before the return and a credit line above 0; write-offs larger than the order's money (the cancel leaves that credit charge open, credit = money paid); a breakdown swap raced against `move_unit()` of the old bike. The shared `order()` helper writes an extra's charge line as `extra` with its product's type.
- **SHOULD 12.** products-redesign §9.19's early return reads "the amount charged × the unused share".

**Tests after a fresh reset:** rental-changes (23), rental-changes-races (19, the swap with repair new), rental-changes-money (18, new), rental-changes-review (13, new), order-edits, order-status, order-core, payments, charge-writers and coupons: **317 of 317**. `@mango/core` 759 and `@mango/booking` 53, all passing; typecheck and lint clean. CI runs the whole suite.

**Mutations, one per fix** (the function changed in the database, or the source in `@mango/core` / `@mango/booking`; the test named turned red; the function or file put back):

| Fix | Mutation | Test that turns red |
| --- | --- | --- |
| MUST 1 | `swapChargeOf()`'s snapshot back to the quote with `rental_change` beside it | `rental-changes-money`: a swap to a dearer bike and to a cheaper one (both tax styles, taxed) |
| MUST 2 | `extend_rental` takes an extra whatever its reservations | `rental-changes-review`: MUST 2 |
| MUST 3 | `v_money` ignores `late_charged` | `rental-changes-review`: MUST 3 |
| MUST 4 | `return_early` accepts no charge with a credit | `rental-changes-review`: an early return labelled no charge |
| MUST 4 | `swap_rental_unit` accepts no charge with a credit | `rental-changes-review`: a cheaper bike labelled no charge |
| Mark 5 | the later charges not checked against `replace` | `rental-changes-review`: day 10 of month 1 |
| Mark 5 | the later charges not voided | `rental-changes-review`: day 10 of month 1 |
| Mark 5 | the old bike's later lines kept with money not closed | `rental-changes-review`: with money paid on month 3 |
| Mark 6 | a fixed amount not carried past the first charge | `booked-charges`: spread over the next ones; larger than the whole booking |
| Mark 7 | every long rental's months from the order's first pickup | `booked-charges`: each long rental's months from its own pickup |
| SHOULD 8 | `edit_return_time` counts a `credit_applied` row as money | `rental-changes-review`: SHOULD 8 |
| SHOULD 9 | `swap_rental_unit` answers no `refund_due` | `rental-changes-review`: a cheaper bike labelled no charge |
| SHOULD 10 | `cancel_reservation` voids before it takes the order's row | `charge-writers`: every writer is on the reviewed list |

**13 of 13 red.** The first run of the database ten read vitest's "Failed Tests" banner as the summary and reported them green; with the summary line read, all ten are red. The swap's no-charge rule first survived (a credit labelled no charge is also caught by "below 0 needs credit or refund"); a dearer swap labelled no charge (a charge above 0) is now tested, and only that rule catches it.

**Recorded, not fixed (review of PR 102)**

- `extend_rental` takes no product row (§4.3 lists one), and ignores the Moto Mangos cap and units owed to short reservations.
- A swap has no undo; swapping back to the first bike inside its after-buffer answers `unit_taken`.
- The new bike's block uses the old product's after-buffer.
- The percentage coupon is rounded per month.
- After a cancel the payments list shows three rows for one kept write-off (the old write-off, its reversal, the write-off naming the payment): stage 9's wording.
- `write_off_not_kept` inside a hold settlement would wedge the order (unreachable today: `void_order_charges()` moves write-offs only when the money covers them).
- **Stage 9:** an early-return snapshot is not a quote, and a swap's quote is under `quote`: readers branch on the charge's kind before `readSnapshot()` (`quoteOf(kind, snapshot)`).

**Re-check of PR 102 (Fable, 1 Dec 2026: fix first).** Migration 7 edited in place (still local only).

- **MUST 1. A swap to a cheaper bike on a long rental billed the later months twice.** 3 months at ฿3,000, month 1 paid, swapped on day 10 for a −฿500 swap charge with months 2 and 3 re-issued at ฿2,000: the order owed ฿9,500, not ฿3,500. The swap charge was stored first and its credit went at once onto the oldest open charge (the old month 2); the later write of `replace_charges()` then saw money the caller hadn't, answered `charges_changed`, and the answer was dropped (`perform`), so nothing was voided. Now `swap_rental_unit` voids the later charges **before** it stores the swap charge, and raises that call's answer, so the whole swap is undone. No other call in the migration drops an answer: `settle_order_hold()` answers "settled or not" (every caller reads the order's status after it), and the rest return nothing or raise. Tests: a cheaper bike with month 1 paid (owes ฿3,500), the same with the rest refunded (฿3,500), with nothing paid (฿6,500), and a dearer bike (฿14,000).
- **MUST 2. Three tests that had no teeth.** (a) A credit line above 0 in a swap whose other checks pass: only `store_charges()`'s own sign rule refuses it. (b) `replace` held to the money on each charge: a plain test (read, pay, swap: `charges_changed`, nothing changed) and a forcing race (the payment commits while the swap waits for the order's row). (c) A new period charge not due at its start is refused.
- **SHOULD 3.** `swap_rental_unit` refuses `charges` when there is no later period to replace (`no_later_periods`).
- **Found on the way:** the race file's `behind()` put its marker at the end of the statement, and `pg_stat_activity` keeps only the first 1,024 characters of a query: a swap's request is longer, so the forcing test could never see it waiting. The marker now comes first.

**Tests after a fresh reset:** rental-changes, rental-changes-races, rental-changes-money, rental-changes-review, order-edits, order-status, payments, charge-writers and coupons: 287 of 288 in one run, the one the forcing race (its marker, above); with the marker first, the eight forcing tests pass. **288 of 288.** `@mango/core` 759 and `@mango/booking` 53; typecheck and lint clean.

**Mutations, one per fix:**

| Fix | Mutation | Test that turns red |
| --- | --- | --- |
| MUST 1 | the later charges voided after the swap charge is stored, the answer dropped (as at `da274bb`) | `rental-changes-review`: a swap on a long rental bills each month once |
| MUST 2a | `store_charges()` takes a credit line above 0 | `rental-changes-review`: a credit line above 0 is refused by store_charges |
| MUST 2b | `replace_charges()` does not compare the money on each charge | `rental-changes-review`: replace is held to the money; `rental-changes-races`: a payment onto them lands first |
| MUST 2c | a new period charge need not be due at its start | `rental-changes-review`: a new period charge not due at its start |
| SHOULD 3 | charges taken with nothing to replace | `rental-changes-review`: charges with no later period to replace |

**6 of 6 red.** MUST 1's mutation turns two of the four long-rental tests red (month 1 paid, with credit and with refund: the swap charge's credit lands on the old month 2); with nothing paid it lands on month 1, which is not replaced, so those two cases stay right either way.

**Recorded, not fixed (re-check of PR 102)**

- Credits carried to a long booking that exceed the first month's charge can't be planned (`planBookedCharges` throws); true before this round.
- A re-issued period charge must carry the extras' lines too; the database doesn't check it (stage 9).
- In one swap request, `charge` counts rentals from 0 for the swapped rental while `charges` use the order's rental positions.
- An extra that runs longer than its vehicle looks clipped to the vehicle's months (read from the code; unproven).

**Next:** the Fable re-check of this PR; stage 7 (PR 103) merges this head.


## Phase 3, stage 5: order edits, add to order, coupon swap (branch `platform/phase-3-stage-5-edits`, 1 Dec 2026)

The sixth build stage of Phase 3 (`docs/phase-3-plan.md` §2.3, §3.3, §5.2, §5.3, §6.3, §6.4 "Credit", §8 row 5, §14). From `origin/main` at `859e79a` (74 migrations), rebased on `226691e` (no new migration). Built on Opus per Mark's decision of 30 Nov 2026; **an independent Fable review and re-check come before merge**. **One migration, `20261202000100_platform_order_edits`.** **Migration on staging since 1 Dec 2026, 75/75** (see "On staging" below); **not on live.** It deletes nothing and re-creates only the five functions its guard names; on staging the checks showed both.

**On staging since 1 Dec 2026; not on live.** Migration 20261202000100 pushed to staging, 75/75. It was pushed to staging (`mango-works-staging`, `qafhmdxsodeqkeznafaq`) at 07:12 UTC on 1 Dec 2026 (14:12 in Bangkok), on the owner's word ("push to staging", this migration only), from `main` at `3576a0f` (PR 100 squash-merged), with `supabase db push --db-url` (CLI 2.121.0; never `--linked`); the connection string was checked to name the staging project, and not live's, before each use, and was never printed. Live (`mfaqydyoweerlqsgwnay`) was not touched. The demo seed was not re-run; no test suite was run; no local stack was started, stopped or reset.

- **Checks before** (`docs/runbook/pr100-staging-checks.sql`, read-only session, just before the push), every value as expected:
  1. 74 migrations on record, newest `20261201000100`, this one not among them.
  2. **All five guarded bodies matched the guard ("ok")**: `reserve_core`, `cancel_order`, `store_charges` (8 arguments), `settle_order_hold`, `cancel_reservation`.
  3. None of the 15 new function names taken. The baseline: 191 other functions in `platform` (64) and `platform_private` (127), one md5 over their oids, signatures and body md5s `c549a235…` and one over their settings and ACLs `051c66d1…`; 196 in all.
  4. Nothing in the way: no other session held a lock on `rentals`, `order_charges`, `orders`, `reservations`, `units` or `unit_blocks`; no advisory lock; no other session in a transaction.
  5. Reservations 0; unit blocks 21, all downtime (BSR 20, big-fleet 1); no rental and no order charge.
  6. Baseline: tenants 3; members 10; locations 4; products 34; units 215 (195 active, 14 maintenance, 5 retired, 1 lost); coupons 2; coupon redemptions 0; customers, orders, rentals, order charges, order lines, payments and payment allocations 0; order counters 3; stock movements 1 (received, 50); **audit events 3,463**, highest id 3976, newest 25 Nov; notification outbox 9 rows, highest id 1487.
  7. Neither new column nor either new trigger existed; `rentals` and `order_charges` had 6 triggers and 29 constraints; RLS on for all 38 tables in `platform`.
- **Dry run:** exactly one migration to push, `20261202000100_platform_order_edits.sql`.
- **Push** (07:12:44 to 07:12:51 UTC): applied at the first attempt. No guard failure, no lock timeout, no error.
- **Checks after** (the same file with `-v post=1`, 07:13 UTC): the before-and-after diff held only the file's expected differences.
  1. 75 on record, newest `20261202000100`.
  2. **The five guarded functions re-created as on `main`:** each guard now "differs" and each body's md5 equals the one worked out from the migration file. All five kept their oids, settings (`lock_timeout = 6s` still on `reserve_core`, `cancel_reservation` and `cancel_order`) and ACLs.
  3. **No other function re-created:** the 191 others have the same count and the same two aggregate md5s; the per-function list changed only in the five guarded bodies and gained the 15 new ones (211 in all).
  4. **Nothing deleted:** every count of the baseline unchanged, reservations 0, 21 downtime blocks, stock movements 1; **audit events still 3,463, highest id still 3976**; the outbox still 9 rows, highest id 1487.
  5. `rentals.canceled_at` and `order_charges.voided_at` (timestamptz, nullable, no default), nothing written to either; the triggers `rentals_canceled_at` (before insert or update of status) and `order_charges_guard` (before update), each for each row (6 → 8 triggers); constraints as before (29).
  6. The 7 new functions in `platform` (`save_order`, `add_to_order`, `change_rental_dates`, `cancel_rental`, `unreserve_order`, `restore_order`, `swap_order_coupon`): `security definer`, empty search path, `lock_timeout = 6s` on all; execute for `authenticated` on all and for `service_role` on all but **`unreserve_order`, which the service role cannot run**; none for `anon` or `PUBLIC`. The 8 new in `platform_private` (`rentals_canceled_at`, `order_charges_guard`, `replace_charges`, `unit_free_except`, `unit_on_order`, `order_rental_ids`, `edit_answer`, `edit_charges`): `security definer` and empty search path on every one, no lock timeout, and no execute for `authenticated`, `anon` or `PUBLIC`. All 20 new or re-created bodies match `main`; none reads `auth.uid()` or `auth.role()` directly.
  7. RLS on for all 38 tables in `platform`; grants on `rentals` and `order_charges` as before.
- **Not checked here:** nothing in a browser against staging; no edit function was called (each would write). Staging has no order, so there is nothing to edit, cancel or restore yet.

**What the migration adds**

- **Guard** (MD5) that the five functions it re-creates are as stage 4 left them: `reserve_core`, `cancel_order` and `store_charges`, and (since the review of PR 100) `settle_order_hold` and `cancel_reservation`.
- **`rentals.canceled_at` and `order_charges.voided_at`**, written by triggers in the transaction's own time (`now()`), so everything one `cancel_order()` took carries the order's `canceled_at`: `restore_order()` brings back exactly that.
- **`order_charges_guard`** (§14, review of PR 88): a charge's amounts, kind, dates and snapshot never change after insert, for any role (`charge_fixed`); a credit charge (total below 0) that a refund or write-off settled can't be voided (`credit_refunded`).
- **`store_charges` re-created**: kinds `addition` and `difference`; a difference may be below 0 (a credit) and then every rate group, its VAT, net and what is not taxable are 0 or below and add up to its total (§14); `credit` lines (0 or below) only in a difference; a difference carries no deposit (decision 37).
- **`replace_charges()`**: the charges an edit re-prices, each sent with the money the caller saw on it, checked again under the order's row (`charges_changed`); the ones with no money are voided, the ones with money stay and the caller sends a difference beside them (S5).
- **`reserve_core` re-created with a fourth action, `add`**: lines added to an order there is (draft, held or booked, picked up or not) through the same pick, locks and checks; a held order's new lines run out with the order; the order is read again under its row (`try_again`); **200 lines per order** at most (`too_many_lines`); the pick ranks the free units once per product, place and window in an attempt, and the under-lock re-check asks only of the picked units (see "the 200-line test").
- **Order functions:** `save_order` (lines added, or customer, notes and re-priced charges), `add_to_order` (booked orders only; `addition` or `difference` charges), `change_rental_dates` (keeps each unit when free, else another unit of the same product and place, chosen before the locks and checked under them), `cancel_rental` (one rental with its extras; the coupon re-decided on what is left), `unreserve_order` (booked → draft), `restore_order` (canceled → draft, un-voiding what the cancel voided), `swap_order_coupon` (§5.2: both coupon rows in id order; the old use given back first). Each with `lock_timeout = '6s'`, the order's row before any charge write, and a run-out hold settled and kept.
- **`cancel_order` re-created**: the no-show rule's pickup time is read again under the order's row; a date change between the unlocked read and the cancel answers `try_again` (§14, stage 4).

**Outside the migration**

- **`chargeDifference(old, next)`** in `@mango/core` (`charge-difference.ts`): per rate group, new less old, in whole minor units; one difference when every rate moved the same way, two (up, then down) when not, each all of one sign.
- **`editCharges()`** in `@mango/booking` (`order-edits.ts`, server-only): what an edit sends (`replace` and `charges`) from the stored charges and the server's new quote.
- **A line for N bikes is billed one line per bike** (`bookingChargeOf`, §14): each names its own rental; amounts shared out in whole minor units, the first lines taking the remainder. `bookAsStaff` and `bookOnline` pass each line's N rentals.
- `charge-writers.test.ts` reviews the new writers (`replace_charges`, `restore_order`, and the new callers of `store_charges` and `settle_order_hold`); `default-grants.test.ts` lists the two new triggers.

**Decisions the plan did not settle (for the Fable review and Mark)**

1. **Where the price check lives.** The database cannot price (quote() is TypeScript), so the check lives in the server: `bookAsStaff`, `bookOnline` and the edit helpers price with `@mango/core` from the database's own inputs, and no amount comes from the browser. **What stays open:** a staff member who calls PostgREST directly with their own sign-in can still send any price, and a late charge of 1 minor unit still sidesteps `staff_can_waive_late_charge` (§14, review of PR 94). Closing that needs a trusted signer between the server and the database: the platform app holding the service role (today "the app never uses it", and it is never set on Netlify), or a key the database can check (no secrets in the database: Vault is barred). `staff_can_change_price` is therefore not enforced by the database in this stage. **Decided by Mark, 1 Dec 2026: accepted as a known limit until the Neon move.** At the move, the functions that write prices (the order functions with charges, `save_order`, `add_to_order`, `change_rental_dates`, `cancel_rental` and the return's late charge) become callable only through a server-only database login, never by a signed-in user directly; the screens never send a price; and every charge records who wrote it. **Today** a charge has no writer column of its own: who made each change is in the call's `audit_events` row (`actor`), written in the same transaction, so a charge's writer column (`created_by`, the platform's own caller id) is part of that item.
2. **save_order's shape.** Lines are added through `reserve_core` (draft, held or booked); the customer, the notes and re-priced charges in a second form; dates through `change_rental_dates`, rentals through `cancel_rental`, the coupon through `swap_order_coupon`. A customer change and added lines are never in one call.
3. **A paid charge is kept; an unpaid one voided** (`replace_charges`), including an unpaid credit charge from an earlier edit (it is re-priced away).
4. **The 200-line cap is per order**, however many calls made it (`too_many_lines`).
5. **An addition takes no coupon** and changes no coupon use; the caller re-prices.
6. **`change_rental_dates` on rentals not picked up only** (`not_editable` when out or returned: an extension is stage 6's). Extras whose dates were their vehicle's move with it unless named. Buffers stay what they were. A replacement unit is the free one with the lowest lock key (no best fit).
7. **`cancel_rental`**: refuses the order's last rental (`last_rental`: cancel the order); a block that has started is clipped at now, as `cancel_order` does; `coupon_amount` null gives the use back.
8. **`unreserve_order`**: members only, counter and phone orders only (an online order is never a draft); charges kept.
9. **`restore_order`**: not for an online hold that ran out (`not_restorable`); the server may restore as it may cancel.
10. **`swap_order_coupon` on a draft** changes only the coupon recorded on the order (a draft holds no use); on a held order it gives the old use back and takes the new one under both rows.

**Tests** (local stack `Bike_Booking_phase3_s5`)

- **`tests/db/order-edits.test.ts`** (26): `store_charges`' signs on a credit (a group against the sign, parts pulling apart, what is not taxable, a deposit, a difference of nothing, a credit line outside a difference); the two guards on `order_charges`; `add_to_order` on a reserved and a picked-up order, its refusals and the 200-line cap; `save_order` (a held order's new lines run out with it, `hold_expired` settled and kept, a draft, a customer change against the coupon's per-customer limit); `change_rental_dates` (its unit kept, another taken, `unavailable`, an out rental refused, a paid and an unpaid charge re-priced, `charges_changed`, a draft); `cancel_rental` (its credit pays an addition, `last_rental`, the coupon's amount re-decided, `revert_return` beside it); `unreserve_order`; `restore_order`; `swap_order_coupon` (A → B, the same coupon, none, a used-up coupon, a hold running out); a repeated hold then confirm.
- **`tests/db/order-edits-races.test.ts`** (14), each call in its own session released from a gate, the deadlock count and `brokenInvariants()` checked after: the gate test (`save_order` adding a rental against `pick_up`, 6 rounds a shop, 3 shops); `change_rental_dates` and `cancel_rental` each against `pick_up`, `return_rental`, the hold sweep and a payment or refund; coupon swaps A → B against B → A and against a booking taking B's last use; the no-show against a date change. **Two ordered tests** hold the window a race leaves to chance: the first call commits while the second, having read the order unlocked, waits for its locks (a cancel under an addition; a date change into the future under a no-show), so the re-read under the order's row is what answers `try_again`.
- **`@mango/core`**: `charge-difference.test.ts` (9, one of them 500 generated rounds). **`@mango/booking`**: `order-edits.test.ts` (5) and the N-bike split in `charges.test.ts`.
- The reviewed lists: `charge-writers.test.ts` and `default-grants.test.ts`.
- On a fresh `supabase db reset`: the two new files with order-core, order-status, coupons, payments, caller-functions, lock-strength and the reviewed lists, 302 of 302. Before it, a run of order-core, reservations, availability, coupons, product-extras, order-status and order-edits: 348 of 348. CI runs the whole suite.

**Mutation checks** (each rule removed in the database, the tests that should catch it run, the function put back)

**29 of 29 killed.**

| # | Function | Rule removed | Result |
| --- | --- | --- | --- |
| 1 | `replace_charges` | money on a replaced charge not compared | killed |
| 2 | `replace_charges` | a paid charge voided too | killed |
| 3 | `order_charges_guard` | a charge's total may change | killed |
| 4 | `order_charges_guard` | a refunded credit charge may be voided | killed |
| 5 | `store_charges` | a rate group against the credit's sign | killed |
| 6 | `store_charges` | a credit line on any charge | killed |
| 7 | `store_charges` | a deposit on a difference | killed |
| 8 | `reserve_core` add | a run-out hold carried on | killed |
| 9 | `reserve_core` add | no 200-line cap per order | killed |
| 10 | `reserve_core` add | a held order's new lines get an expiry of their own | killed |
| 11 | `reserve_core` add | the status not read again under the order's row | killed |
| 12 | `add_to_order` | a draft taken | killed |
| 13 | `change_rental_dates` | its own unit never kept | killed |
| 14 | `change_rental_dates` | an out rental moved | killed |
| 15 | `change_rental_dates` | a run-out hold carried on | killed |
| 16 | `change_rental_dates` | replaced charges not checked under the row | killed |
| 17 | `cancel_rental` | the order's last rental cancelled | killed |
| 18 | `cancel_rental` | an out or returned rental cancelled | killed |
| 19 | `cancel_rental` | the coupon's use keeps its old amount | killed |
| 20 | `restore_order` | every cancelled rental restored, not only this cancel's | killed |
| 21 | `restore_order` | the charges left void | killed |
| 22 | `swap_order_coupon` | the old use kept | killed |
| 23 | `swap_order_coupon` | uses not counted | killed |
| 24 | `swap_order_coupon` | a run-out hold carried on | killed |
| 25 | `save_order` | a new customer past the coupon's per-customer limit | killed |
| 26 | `unreserve_order` | the coupon's use kept | killed |
| 27 | `cancel_order` | the no-show's pickup not read again under the row | killed |
| 28 | `rentals_canceled_at` | the clock instead of the transaction's time | killed |
| 29 | `reserve_core` pick | picked units not checked against the other picks | killed |

Three survived the first pass and were answered with tests, not by loosening anything: **5** (every bad credit the test sent was also refused by the VAT's sign or the sums; two cases now reach only the group's own check), **11** and **27** (the race seldom hit the window; the ordered tests above hold it open). Mutation 15's first run hung: not the mutation, but the harness's test-name filter, whose `;` Windows' `cmd.exe` split; its filter has none now.

**Recorded for later stages**

- **The Neon move:** where a price is trusted (decision 1 above, Mark's of 1 Dec 2026): the price-writing functions callable only through a server-only database login, the screens never sending a price, and every charge recording who wrote it (`created_by`).
- **Stage 6:** `extend_rental` and a swap must keep `rentals.canceled_at` / `voided_at` meaningful (they are written by trigger, so nothing to do unless a function sets status outside a cancel); `change_rental_dates` on an out rental is `extend_rental`'s.
- **Stage 9:** the order page calls `editCharges()` with the stored charges (`order_money()`'s `allocated`) and the server's new quote, and answers `charges_changed` by pricing again.
- **Extras for an existing vehicle** (`parent` naming a rental already on the order) are not taken by `add_to_order` yet: a new extra goes with a new vehicle line only.
- **`revert_return`'s status re-read** (stage 4 fix 8) is not reachable through `cancel_rental`, which refuses a returned rental; the test shows the two in sequence.
- The pick's ranking is kept per product, place and window: an order of 200 different products gains nothing from it (each line still lists its own product's free units).

**Local set-up.** This worktree (`.claude/worktrees/phase-3-stage-5`) has its own stack, `Bike_Booking_phase3_s5`, on ports 634xx (API 63421, database 63422, shadow 63420, Studio 63423, mail 63424, analytics 63427, pooler 63429, inspector 63483), started with CI's service list; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. The stacks on 635xx (stage 4), 637xx (review of PR 94) and another project's on the default ports were left alone.

**Review of PR 100 (Fable, 1 Dec 2026: merge after fixes).** Migration 6 edited in place (still local only).

- **Fix 1.** `change_rental_dates` checks under the unit locks that each chosen unit is still the product and place its reservation named when the unit was chosen (`try_again`).
- **Fix 2.** `settle_order_hold()` and `cancel_reservation()` re-created (MD5 guard extended) with a transaction-local marker, `platform.voiding_order`, around their one whole-order void; `order_charges_guard` lets a **refunded** credit charge go under it (paid 1000, refunded 300: credit 700 after the cancel; `restore_order` brings the balance to 0, invariants hold). A void on its own is still refused. **A written-off credit charge is not voided by the whole-order void, and never can be.** The review asked to cover it too, and voiding it breaks the ledger: `write_off_credit()` writes off a credit charge with a write-off that names no payment, so once the charge is void that money is out of the order on no payment and no charge. The balance counts it (-700, right) but `order_money()`'s credit cannot see it (1000), and the invariant "the balance is open less credit" breaks (seen in a trace; `record_refund` would also see 1000 free). So the cancel leaves that charge open: the cancel goes through, the books agree, and the customer's credit is the whole payment (1000). **Decision for Mark** below.
- **Fix 3.** `replace_charges()` voids a charge whose allocations add up to 0, the rule `editCharges()` already had.
- **Fix 4.** `platform_private.unit_on_order()` (a unit on another live reservation of the order at an overlapping or touching rental time; a hold that has run out holds nothing). The add path's pick passes over the order's own units, a named one is `unit_twice`, and the picks are checked again under the order's row (`try_again`); `change_rental_dates` keeps or takes no such unit.
- **Fix 5.** `cancel_rental` and `unreserve_order` take the unit rows before the coupon's row. No test can show the order red short of a deadlock; it is read from the function.
- **Fix 6.** `restore_order` of an online order by a member: `not_allowed` (Mark, 1 Dec 2026); the server may.
- **Fix 7.** `change_rental_dates` takes `coupon_amount` (required when the order has a coupon, refused when it has none: `invalid_request`, before any lock). Under the coupon's row, taken after the unit rows, a coupon that no longer applies (null, switched off, archived, another currency, a fixed coupon below the amount, coupons off) answers `coupon_not_valid` with nothing written; otherwise the use and the order carry the new amount. A coupon changed between the read and the order's row: `try_again`.
- **Fix 8.** `cancel_rental` refuses a coupon amount above a fixed coupon's (`coupon_not_valid`).
- **Fix 10.** The 200-line test is bounded at 3 s, and its comments say so.
- **Also.** `cancel_rental` and `unreserve_order` answered `try_again` when the hold sweep had released a run-out hold's blocks between their read and their locks; now only a block on a unit they did not lock does (the sweep race of `cancel_rental` failed on it once).
- **Tests.** `order-edits.test.ts` 36 (10 new), `order-edits-races.test.ts` 17 (3 new, ordered: the first call commits while the second waits for its locks). The review's probe files were not committed; their cases are in these files. After a fresh reset: order-edits, the stage 5 races, order-status, order-core, payments, payments-races, charge-writers, coupons and default-grants, 314 of 314; `@mango/core` and `@mango/booking` 745 and 44, all passing.
- **Mutations: 45 of 45 killed** (the 29 above, run again on the new migration, and these 16):

| Fix | Function | Rule removed | Test that turns red |
| --- | --- | --- | --- |
| 1 | `change_rental_dates` | the chosen unit's product and place not checked under the locks | fix 1: a `move_unit()` of it to another product lands first |
| 2 | `order_charges_guard` | the whole-order marker ignored | fix 2: a refunded credit charge is cancelled |
| 2 | cancel core | a written-off credit charge voided with the order | fix 2: the written-off case |
| 3 | `replace_charges` | voids only a charge with no allocation rows | fix 3: paid and refunded in full |
| 4 | `reserve_core` add | the pick takes the order's own unit | fix 4: add_to_order, picked |
| 4 | `reserve_core` add | a named unit the order has | fix 4: add_to_order, named |
| 4 | `change_rental_dates` | keeps a unit the order has at a touching time | fix 4: change_rental_dates |
| 6 | `restore_order` | an online order restored by a member | fix 6 |
| 7 | `change_rental_dates` | the use keeps its old amount | fix 7 |
| 7 | `change_rental_dates` | a coupon that no longer applies kept | fix 7 |
| 8 | `cancel_rental` | a fixed coupon above its amount | fix 8 |
| 9 | `change_rental_dates` | the new unit's freedom not checked under the locks | item 9: another order books it first (answered `unit_taken` by the constraint instead of `try_again`) |
| 9 | `restore_order` | charges of any void restored | item 9: not one voided by an earlier edit |
| 9 | `order_charges_guard` | a written-off credit charge voided alone | fix 2: the written-off case |
| 9 | `store_charges` | a credit's untaxed part against its sign | item 9: the untaxed part of the other sign |
| 9 | `reserve_core` add | the picked unit's product and place not checked under the locks | item 9: the unit moved to another place first |

**Recorded, not fixed (review of PR 100)**

- **Mark:** whether the shop keeps a written-off credit when the order is then cancelled (see fix 2). Keeping it needs the ledger to count a write-off that names no payment (`order_money()`, `payment_money()`, `record_refund()`'s free money).
- `add_to_order` accepts a booked order whose rentals are all returned (it then reads mixed).
- A date change ignores units owed to short reservations, the Moto Mangos cap and listing rows (3M), and takes no product row (§4.3 lists one).
- `cancel_rental` raises `invalid_request` after settling a run-out hold when a coupon amount is sent for an order whose coupon the settlement just removed (the raise undoes the settlement).
- `swap_order_coupon` judges the hold's expiry before waiting for the coupon rows (harmless).
- `restore_order` matches on a timestamp: two transactions of one order in the same microsecond would collide.
- `chargeDifference()` throws when VAT rounding moves against gross by a minor unit across several kept charges.
- The service role can write `voided_at` and `canceled_at` directly.
- A reversed refund still blocks voiding its credit charge (Phase 7).
- **The Neon move:** the price-trust item is now in `docs/platform/neon-move-plan.md` §8 itself.

**Next:** the Fable re-check of this PR; then stage 6 (rental changes and long rentals, migration 7).

## Phase 3, stage 4: the status machine (branch `platform/phase-3-stage-4-status`, 30 Nov 2026)

The fifth build stage of Phase 3 (`docs/phase-3-plan.md` §2.3, §2.6, §3.4, §3.5, §6.3, §6.4, §8 row 4, §9.2 ⚑ 9, §14; `docs/platform/3m-open-points.md` point 3). From `origin/platform/phase-3-stage-3-ledger` at `299c7d6` (PR 88, in its final re-check, not merged yet). **One migration, `20261201000100_platform_order_status.sql`.** **Migration on staging since 30 Nov 2026, 74/74** (see "On staging" below); **not on live.** It deletes nothing and re-creates only the six functions its guards name; on staging the checks showed both. **Built on Opus** (Mark, 30 Nov 2026: stages 4, 5, 6 and stage 8's job SQL are Opus builds with an independent Fable review and re-check before merge; plan §8 and §14 say so).

**On staging since 30 Nov 2026; not on live.** Migration 20261201000100 pushed to staging, 74/74. It was pushed to staging (`mango-works-staging`, `qafhmdxsodeqkeznafaq`) at 12:48 UTC on 30 Nov 2026 (19:48 in Bangkok), on the owner's word ("push to staging", this migration only), from `main` at `859e79a` (PR 94 squash-merged), with `supabase db push --db-url` (CLI 2.121.0; never `--linked`); the connection string was checked to name the staging project, and not live's, before each use, and was never printed. Live (`mfaqydyoweerlqsgwnay`) was not touched. The demo seed was not re-run; no test suite was run; no local stack was started, stopped or reset.

- **Checks before** (`docs/runbook/pr94-staging-checks.sql`, read-only session, 12:48 UTC), every value as expected:
  1. 73 migrations on record, newest `20261130000100`, this one not among them.
  2. **All six guarded bodies matched their guards ("ok")**: `cancel_order`, `order_money`, `unit_blocks_guard`, `store_charges` (the 7-argument signature), `queue_renewal_notifications`, `units_guard`.
  3. None of the 14 new function names taken. The baseline: 176 other functions in `platform` (56) and `platform_private` (120), one md5 over their oids, signatures and body md5s `48440896…`; 182 in all.
  4. Nothing in the way: no other session held a lock on `tenants`, `rentals`, `stock_movements`, `orders`, `units` or `unit_blocks`; no advisory lock; no other session in a transaction.
  5. Reservations 0; unit blocks 21, all downtime (BSR 20, big-fleet 1); no order the two new `orders` checks would refuse (0 and 0).
  6. Baseline: tenants 3; members 10; locations 4; products 34; units 215 (195 active, 14 maintenance, 5 retired, 1 lost); coupons 2; coupon redemptions 0; customers, orders, rentals, order charges, order lines, payments and payment allocations 0; order counters 3; stock movements 1 (received, 50); **audit events 3,463**, highest id 3976, newest 25 Nov; notification outbox 9 rows, highest id 1487.
  7. None of the new columns, constraints or the stock policy's "names no line" existed; the four altered tables had 63 constraints; RLS on for all 38 tables in `platform`.
- **Dry run:** exactly one migration to push, `20261201000100_platform_order_status.sql`.
- **Push** (12:48:50 to 12:49:00 UTC): applied at the first attempt. No guard failure, no lock timeout, no error.
- **Checks after** (the same file with `-v post=1`, 12:49 UTC): the before-and-after diff held only the file's expected differences.
  1. 74 on record, newest `20261201000100`.
  2. **The six guarded functions re-created as on `main`:** each guard now "differs" and each body's md5 equals the one worked out from the migration file. The five replaced in place kept their oids; the old 7-argument `store_charges` is gone and the 8-argument one (with `p_kinds`) has a new oid, with the same ACL (owner only).
  3. **No other function re-created:** the 176 others have the same count and the same aggregate md5 (`48440896…`); the per-function list changed only in the six guarded rows and gained the 14 new ones (196 in all).
  4. **Nothing deleted:** every count of the baseline unchanged, reservations 0, 21 downtime blocks, stock movements 1; **audit events still 3,463, highest id still 3976**; the outbox still 9 rows, highest id 1487.
  5. `tenants.late_return_grace_minutes` integer NOT NULL, default 60, check 0 to 1440, all 3 shops at 60; `rentals.return_id` and `return_charge_id` (uuid, nullable; the charge a foreign key to `order_charges`, with `rentals_return_check` and a partial index); `stock_movements.order_line_id` (foreign key to `order_lines`, partial index) with `stock_movements_order_line_kind_check` (a line only on `sold` or `returned`); the insert policy "Owners and managers record stock" re-created with `order_line_id IS NULL`; `orders_cancel_system_check` and `orders_no_show_check`. Nothing written to the new columns. The four tables gained exactly those seven constraints (63 → 70); triggers on them and on `units` and `unit_blocks` as before.
  6. The 7 new functions in `platform`: `security definer`, empty search path, `lock_timeout = 6s` on all but `pickup_blockers`; execute for `authenticated` on all and for `service_role` on all but **`revert_pickup` and `revert_return`, which the service role cannot run**; none for `anon` or `PUBLIC`. The 8 in `platform_private` (7 new names and the new `store_charges`): empty search path on every one, `security definer` on all but `json_time_text`, `lock_timeout = 6s` on `lock_order_stock` and `archive_core`, and no execute for `authenticated`, `anon` or `PUBLIC`. None of the 20 new or re-created functions reads `auth.uid()` or `auth.role()` directly.
  7. RLS on for all 38 tables in `platform`; grants on `tenants`, `rentals`, `stock_movements` and `orders` as before.
- **Not checked here:** nothing in a browser against staging; no transition was called (each would write). Staging has no order, so there is nothing to pick up, return or archive yet.

**What the migration adds**

1. **The transitions**, each `security definer`, empty search path, `lock_timeout = '6s'`, answers returned (never raised): `platform.pick_up` (reserved → out; pickup blockers; items for sale handed over), `revert_pickup` (out → reserved; items for sale back when nothing of the order is out or returned), `return_rental` (out → returned; late charge after the grace, waivable; never refused for being late; clipped at the unit's next block), `revert_return` (returned → out; voids the return's late charge, refused `charge_has_money` with money on it, `unit_taken` if the freed time was booked since), `archive_order` (with `platform_private.archive_core` for the 7-day job) and `unarchive_order`.
2. **Who may:** pick up and return, the server and any owner, manager or staff member (Moto Mangos orders too: it happens at the counter); reverts, owners and managers, and staff with `staff_can_revert`, never the server; archive and unarchive, the server, owners and managers; waiving a late charge, owners and managers, and staff with `staff_can_waive_late_charge`, never the server.
3. **Reads:** `platform_private.order_state()` (reserved, picked_up, returned, mixed for a booked order; the stored status otherwise), `platform_private.pickup_blockers()` and `platform.pickup_blockers()` for the order page (no customer, no unit, a shortage, a unit not active, a unit still out on another rental). `platform.order_money()` gains `state`; its sums now come from `platform_private.order_money_core()`, which the archive rule reads.
4. **The archive rule:** returned, and no credit, nothing open, no open chargeback, **and no deposit held or card hold open** (decided here; see below).
5. **A lost vehicle brought back late is returned** (§6.3): `unit_blocks_guard` re-created (now reading the caller through `app_uid()`): `return_rental` sets a transaction-local marker naming the reservation and may lengthen that reservation's out allocation on a **lost** unit. Every other lengthening on a sold, retired or lost unit is refused as before.
6. **`cancel_order` re-created: the no-show rule by channel.** On a Moto Mangos order a no-show only from the first rental's start plus the shop's grace (`too_early_for_no_show` before); any time on every other channel. Table checks tie `cancelled_by = 'system'` to `cancel_reason = 'expired'` and `no_show` to the reason.
7. **Columns:** `tenants.late_return_grace_minutes` (default 60; no writer until migration 9), `rentals.return_id` and `return_charge_id` (what a return wrote), `stock_movements.order_line_id`.
8. **`store_charges` re-created** with the kinds it accepts (a `late_return` charge).
9. **Renewal reminders leave lost vehicles out** (Mark, 30 Nov 2026): `platform_private.queue_renewal_notifications()` re-created with `lost` beside `sold` and `retired` (so also out of the "expired" message and the digest). Back to active, the unit is in the list again from the next run. The dashboard's renewal list is fixed to match in a separate PR.

**Lock order.** Each transition: the product-and-location advisory locks of the order's live reservations (and those it makes live again, and the places of items for sale it moves), sorted once and read again; the unit locks of the blocks it changes; then the order's row `for no key update`, units `for key share`, rentals, reservations, blocks, charges, lines, stock movements. Then it settles a run-out hold with every lock held, and reads its rentals and reservations again under the order's row (`try_again` if anything moved). `return_rental` and `revert_return` write `order_charges` and hold the order's row first (on the reviewed list of `charge-writers.test.ts`).

**Also in this PR:** the flaky stage 2b gate test (order-core › "the one-row cancel core: while someone holds the OTHER product's lock it waits…", PR 91's CI run 46351646159) now waits until the call's own statement is running before giving it the 5-second window to be seen in its lock wait, and reads the order while it waits through the file's open session (well inside the 6-second lock timeout). Red with the cancel core taking only its own product's lock; green 10 runs in a row on this stack. Root `CLAUDE.md`: the ledger sentence from PR 88 ends with a full stop.

**Found by the races and fixed before the PR:** `return_rental`, `pick_up` and `revert_pickup` chose their rentals before taking any lock and did not read that list again under the order's row: a `return_rental` racing a `revert_pickup` answered ok and stamped a return on a rental that was back to reserved. Each now reads its rentals again under the order's row (`try_again` if they changed).

**Each key test fails with its fix removed** (30 Nov 2026, this worktree's stack). 30 fixes were removed one at a time in the local database, the test that must catch each was run, and the fix put back (its MD5 checked); **all 30 went red**. Two first went green and their tests were strengthened: the late charge's end (a wrong-end case added) and two `it.each` cases a filter could not select (now named tests).

| # | Fix removed | Test that fails |
| --- | --- | --- |
| 1 | `return_rental` does not read its rentals again under the order's row | races: `return_rental` against `revert_pickup` (the bug the race found) |
| 2 | `pick_up` does not settle a run-out hold first | `pick_up` settles it first |
| 3 | `archive_core` does not settle a run-out hold first | `archive_order` settles it first |
| 4 | `pick_up` does not ask the pickup blockers | pickup blockers (each kind) |
| 5 | `pickup_blockers` without `unit_out` | each blocks (a unit still out) |
| 6 | `pickup_blockers` without `no_customer` | each blocks (no customer) |
| 7 | `pick_up` does not check `before_pickup_time` | a pickup before the block has started |
| 8 | the late rule ignores the grace | within the grace: no charge, `not_late` |
| 9 | a late return taken with no charge | past the grace: `late_charge_needed` |
| 10 | a waiver without `staff_can_waive_late_charge` | waived: refused with the setting off |
| 11 | the late return not clipped at the next block | clipped at the start of the unit's next block |
| 12 | the late charge's period end not checked | a late charge not from the end to the return time (case added after this mutation first went green) |
| 13 | `unit_blocks_guard` without the return-path exception | a lost vehicle found and brought back late |
| 14 | `unit_blocks_guard` without the marker check | any other lengthening on a lost unit (a direct lengthening while out added for it) |
| 15 | `revert_return` ignores money on the charge | `charge_has_money` |
| 16 | `revert_return` does not void the charge | revert_return voids the late charge |
| 17 | `revert_return` does not put the block back | `unit_taken` when the freed time was booked since |
| 18 | a revert without `staff_can_revert` | reverts by role and setting |
| 19 | archive: credit not checked | the archive rule |
| 20 | archive: an open chargeback not checked | the archive rule |
| 21 | archive: a deposit held not checked | the archive rule |
| 22 | archive: the state not checked | the archive rule |
| 23 | `cancel_order`: no-show any time on Moto Mangos | Moto Mangos: a no-show from pickup plus grace |
| 24 | `pick_up` does not take items for sale out of stock | handed over with the pickup |
| 25 | `revert_pickup` does not put them back | handed over with the pickup |
| 26 | `order_state` counts a handed-over item as reserved | items for sale and the derived state |
| 27 | `queue_renewal_notifications` without `lost` | a lost unit gets no renewal reminder |
| 28 | the who-and-why table checks dropped | staff pick customer or shop; the table ties them |
| 29 | `pick_up` without its lock timeout | grants and lock timeouts |
| 30 | order-core: the one-row cancel core locks only its own product (the flaky test) | order-core › the one-row cancel core waits for the other product's lock |

**Results** (30 Nov 2026, this worktree's stack)

- `npm run typecheck`, `npm run lint`: clean in every workspace.
- `npm test`: marketplace 370, platform 698, `@mango/booking` 39, `@mango/core` 736, `@mango/db` 11.
- **Platform database suite, once, on its own, on a fresh `supabase db reset` (74 migrations): 957 of 957 passed, 34 files, 32 minutes; the database's deadlock counter 0 after.** No other database suite was running on the machine. 45 tests are new, in two new files.
- A first full run stalled: the race test called the cron's `release_expired_holds()`, which sweeps every shop with no lock timeout and waited behind other files' gates. The race now sweeps its own shop (the same code). That run also showed `payments.test.ts`'s static list needing `order_money_core` in place of `order_money` (the sums moved there).

**After the independent review of PR 94 (30 Nov 2026): MERGE AFTER FIXES.** The migration was still local only, so it was edited in place (no new migration).

| Fix | Test | The mutation that turns it red |
| --- | --- | --- |
| 1. **Items for sale can't be faked as handed over.** Only `pick_up` and `revert_pickup` name an order line on a stock movement: the members' insert policy gains `order_line_id is null`, a table check allows a line only on `sold` and `returned`, and every sum by line (in `order_state`, `pick_up`, `revert_pickup`) counts only those two kinds | An owner's and a manager's movement naming a line refused (42501), the server's refused by the check (23514); the pickup still hands the line over | The policy without `order_line_id is null`; separately, the check dropped. (The sums' kind filter is behind both and has no test of its own: nothing can write another kind on a line now) |
| 2. **`pick_up` works out the sale place again under the order's row** when the call did not name it, `try_again` if it moved | `move_unit` against `pick_up` on an order with an item for sale, 4 rounds × 3 shops: the item leaves from where the reservation was when the pickup held its locks (judged by the audit events' order) | The re-read removed, with a 3-second pause after the unlocked reads (as the review reproduced it). With the same pause and the fix kept, it stays green |
| 3. **No sale or retirement while a unit is out** (Mark, 30 Nov 2026): `units_guard` re-created, `unit_is_out`; lost stays allowed | Sold and retired refused while out, even past the end; allowed after the return; lost allowed while out and the late return works (replaces the test that pinned "sold while overdue") | The `unit_is_out` refusal removed |
| 4. **`pick_up`'s re-read under the order's row now has tests** | `pick_up` against `pick_up` with an item for sale (one ok, the item leaves stock once); "pick up everything" against `revert_pickup` of one rental (an ok pickup after the revert leaves nothing reserved) | The re-read removed: both red (the second also with no pause) |
| 5. **The archive rule's open card hold now has a test** | A card hold open: `deposit_held`; released: archived | `holds_open` dropped from the rule |
| 6. Plan §4.3's archive row says its class 1 locks (from live reservations, to settle a run-out hold); root `CLAUDE.md` has a line on the six status functions | (docs) | — |
| 7. The race test's always-true `seen.size > 0` removed; the comment says what each round proves | (test) | — |
| 8. `revert_return` reads the rental's status again under the order's row (before stage 5's `cancel_rental`) | No test until something can cancel a rental under that row (stage 5) | — |

**9 mutations, all red as they must be** (30 Nov 2026), each put back and its MD5 checked; plus one control that must stay green (the pause alone).

**Results after the fixes** (this worktree's stack, reset first): `order-status` 42, `order-status-races` 9, and `order-core`, `fleet`, `fleet-rework`, `gear-stock-rework`, `products-stage-b`, `unit-lock-rules`, `default-grants`, `caller-functions`, `charge-writers` (261 together), all passing. Typecheck and lint clean. The full database suite was not run again locally (CI runs it).

**Recorded by that review, not fixed** (plan §14)

- **With `staff_can_change_price` (stage 5):** a late charge of 1 minor unit sidesteps `staff_can_waive_late_charge`, for staff and the server: the same class as caller-supplied prices; handle the two together.
- **Stage 6 (`edit_return_time`):** credit goes straight onto a new late charge, after which the return can't be reverted (`charge_has_money`): a mistaken late return on an order with credit has no way out until then.
- **`revert_return` answers `not_returned` before any lock**, so it does not settle a run-out hold on a rental that was never returned (the next call that takes the order's row does).
- **The lost-unit marker's clear is belt and braces:** a failure between setting and clearing it is undone with the inner block's subtransaction.
- **No test catches a swapped lock order in `revert_return`:** its lock order rests on review.
- **Stage 8:** the 7-day job must call `archive_core()` without taking the order's row itself first (a `skip locked` row lock and then `archive_core()` would ask for product locks after the row; it would answer `try_again`).
- **3M:** staff may pick up and return a Moto Mangos order, and the server any order: wider than plan §3.9's last bullet; settle at 3M.
- **The server is not held by the members' insert policy** on `stock_movements`: the table check (a line only on `sold` or `returned`) is what holds it.

**Decided in this stage, for the owner to see** (the plan did not settle these)

- **Archiving is refused while a cash deposit is held or a card hold is open** (`deposit_held`). Decision 37 keeps deposits out of the balance, so the plan's rule (credit, open balance, open chargeback) would archive an order whose deposit the shop still holds. Say if it should archive anyway.
- **A return before the booked end frees the unit from the return time plus its buffer, and moves no money.** Crediting or refunding the unused part is `return_early` (stage 6).
- **A pickup before the booking's block has started (its before-buffer included) is refused, `before_pickup_time`.** Handing a bike out earlier would leave it out with no block, open to another booking; change the dates first (stage 5).
- **A late charge** is priced by `@mango/core` and sent with the recorded return time; the database checks it is a `late_return` charge above 0 whose lines run from each returned rental's end to that time, and that it adds up (`store_charges`). **A waiver** is a `late_return` charge of 0 with the reason in its snapshot. **The server can't waive** (a person's decision, with the setting).
- **A vehicle's extras that are out go back with it** (and are picked up with it); a gear rental is returned whole.
- **Items for sale** are handed over with the order's first pickup, from the one place of its live reservations (else `location_needed`, or `location_id` in the call), and come back with `revert_pickup` only when nothing of the order is out or returned. An order whose only booked thing is items for sale, handed over, reads `returned`.
- **Reverts are never the server's** (a person correcting a mistake): `revert_pickup` and `revert_return` have no grant to the service role.
- **`late_return_grace_minutes` is added in this migration** (the plan put the order settings in migration 9): stage 4 needs it for the late charge and the no-show rule. Its writer stays in migration 9.
- **`cancel_order` keeps its defaults** (`shop` / `shop_request` for a member, `customer` / `customer_request` for the server) when nothing is sent; the database refuses `system` and `expired` from anyone. Stage 9's Cancel dialog makes staff pick both (§9.2 ⚑ 9).
- **`order_money()` now answers `state` too.**

**Recorded for later stages** (plan §14)

- **Phase 7:** what closes a lost dispute. Stage 4 refuses archiving while a chargeback is not reversed, so an order with a lost dispute stays unarchivable until Phase 7 decides how a lost dispute ends (paid again, or written off).
- **Stage 5:** `restore_order` clears `cancelled_by`, `cancel_reason` and `no_show` together (the new table checks). `cancel_order` reads the pickup time for the no-show rule before its locks; only stage 5's date changes move it.
- **Stage 6:** `revert_return` puts each block back to `upper(block_period)` (the booked end), so `extend_rental` must keep `block_period` in step; a swap's old reservation (left `returned`) must not be reverted with the new one (today `revert_return` reverts every `returned` reservation of the rentals that one return wrote).
- **Stage 7:** the at-risk read shows a clipped turnaround (`return_rental` answers `clipped_unit_ids`; the clip is in the blocks).
- **Stage 8:** the 7-day job calls `platform_private.archive_core()`; `late_return_grace_minutes` gets its writer.
- **No new Thai-facing string** in this stage (database only): `docs/platform/thai-review-products.md` is unchanged.

**Before this went to staging** (done 30 Nov 2026, see "On staging" above): staging must have stage 3's migration first. The migration deletes nothing; it adds three columns, two checks on `orders` (which fail, with nothing changed, if a canceled order has `cancelled_by = 'system'` without `expired`, or `no_show` out of step with its reason: count them first, expect 0), functions, and re-creates five functions behind an MD5 guard.

**Local set-up.** This worktree (`.claude/worktrees/phase-3-stage-4`) has its own stack, `Bike_Booking_phase3_s4`, on ports 635xx (API 63521, database 63522, shadow 63520, Studio 63523, mail 63524, analytics 63527, pooler 63529, inspector 63583), started with CI's service list; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. The stacks on 634xx (stage 3), 637xx (review of PR 88) and another project's on the default ports were left alone.

**Next:** the Fable re-check of the fixes; then stage 5 (order edits, migration 6).

## Phase 3, stage 9 prep: order page components, no data (branch `platform/order-page-components`, 30 Nov 2026)

The order page's presentational parts, built ahead of stage 9 from `docs/design/order-screen-prototype.html` and `docs/phase-3-plan.md` §9.1, §9.2 and §6.4 › The deposit on an order. **No data, no route, no server action, no migration**: stage 9 connects them to stage 7's reads.

- **View model:** `apps/platform/lib/order-view.ts`: `OrderView`, exactly what the page shows (number and code, status, channel, location, who made it, customer, rentals with their own dates and lines, charges, totals, payments, deposits, cancel), every amount in minor units as a read gives it. Pure display rules beside it: `depositStatus()` (decision 37), `cancelReasonOptions()` / `noShowFrom()` (§9.2 answer 9; the Moto Mangos no-show rule, 3m-open-points point 3), `datesEditable()`, `timeOptions()` (the shop's time step, default 15). Fixtures in `lib/order-view-fixtures.ts`: reserved; a picked-up three-month rental; a returned order with a hold released, a deposit partly kept and a hold expired; a canceled order with credit; a Moto Mangos order.
- **Components** (`apps/platform/components/order/`): `OrderHeader`, `CustomerCard`, `OrderLines` (per-line pickup and return, pickers with "apply to all" when editing), `TotalsCard`, `PaymentsCard` and `ChargesCard`, `DepositCard`, `CancelForm` / `CancelDialog`, `OtherOrdersList` / `OtherOrdersHoverCard`, `DateTimePicker` (time step as a prop), and `OrderPageView`, which lays them out (one column below 56 rem of the page's width). They format only; nothing is added up.
- **Tests:** `lib/order-view.test.ts` (the rules) and `components/order/order-page.test.tsx` (every fixture rendered in English and Thai). The platform has no DOM test setup, so the component tests render with `react-dom/server` (already a dependency) in Vitest; no new framework.
- **Strings:** 213 new keys under `OrderPage`, English and Thai; the Thai is on the review list (`docs/platform/thai-review-products.md`).

**Decisions made here (for stage 9 to confirm):**

- A deposit never taken once the vehicle has gone out shows "Not taken at pickup" with a Take deposit button, **not as owed**: the plan says the only due a deposit shows is "required, not yet taken" before pickup. The prototype showed it in red as "Required, not taken".
- On a Moto Mangos order before pickup plus grace, No-show is shown greyed out with the time it opens, rather than hidden.
- "Cancelled by" offers customer and shop on every channel, as the brief says. 3m-open-points point 3's proposal (b), a shop's cancel of a Moto Mangos order always recorded as the shop's, is not decided; if it is, the dialog needs a channel rule for "Cancelled by" too.
- Not built: History (`order_history`'s shape comes with stage 7), editable Notes, the "Search to add products" bar and the dialogs other than Cancel (Pick up, Return, Extend, Swap, Take payment, Refund).
- The dialog sheet copies the one in Products › Stock (`gear-stock.tsx`, local there); the two could share one component later.

## Phase 3, stage 3: the payments ledger (branch `platform/phase-3-stage-3-ledger`, 29 Nov 2026)

The fourth build stage of Phase 3 (`docs/phase-3-plan.md` §6.4, §8 row 3, §14). From `main` at `7a13f62` (PR 87 merged; 72 migrations). **One migration, `20261130000100_platform_payments_ledger.sql`.** **Migration on staging since 30 Nov 2026, 73/73** (see "On staging" below); **not on live.** It deletes nothing and re-creates no existing function; on staging the checks showed both.

**On staging since 30 Nov 2026; not on live.** Migration 20261130000100 pushed to staging, 73/73. It was pushed to staging (`mango-works-staging`, `qafhmdxsodeqkeznafaq`) at 06:06 UTC on 30 Nov 2026 (13:06 in Bangkok), on the owner's word ("push to staging", this migration only), from `main` at `0431a98` (PR 88 squash-merged as `5875ef3`; PR 91 after it), with `supabase db push --db-url` (CLI 2.121.0; never `--linked`); the connection string was checked to name the staging project, and not live's, before each use, and was never printed. Live (`mfaqydyoweerlqsgwnay`) was not touched. The demo seed was not re-run; no test suite was run; no local stack was started, stopped or reset.

- **Checks before** (`docs/runbook/pr88-staging-checks.sql`, read-only session, 06:05 UTC), every value as expected:
  1. 72 migrations on record, newest `20261125000100`, this one not among them.
  2. None of the migration's 36 function names taken. The baseline: 146 other functions in `platform` (51) and `platform_private` (95), one md5 over their oids, signatures and body md5s `8cd2bef1…`.
  3. Nothing in the way: no other session held a lock on `tenants`, `orders`, `order_charges` or `audit_events`; no advisory lock; no other session in a transaction.
  4. Reservations 0; unit blocks 21, all downtime (BSR 20, big-fleet 1); no charge the new deposit check would refuse (0).
  5. Baseline: tenants 3; members 10; locations 4; products 34; units 215; coupons 2; coupon redemptions 0; customers, orders, rentals, order charges and order lines 0; order counters 3; **audit events 3,463**, highest id 3976, newest 25 Nov.
  6. Neither ledger table, neither new column, the deposit check nor the two `order_charges` statement triggers existed; `order_charges` had 2 triggers and 11 constraints.
  7. RLS on for all 36 tables in `platform`.
- **Dry run:** exactly one migration to push, `20261130000100_platform_payments_ledger.sql`.
- **Push** (06:06:38 to 06:06:55 UTC): applied at the first attempt. No lock timeout, no error.
- **Checks after** (the same file with `-v post=1`, 06:07 UTC): the before-and-after diff held only the file's expected differences.
  1. 73 on record, newest `20261130000100`.
  2. **No existing function re-created:** the 146 others have the same count and the same aggregate md5 (`8cd2bef1…`), so the same oids and bodies; the per-function list gained the 36 new rows only (29 in `platform_private`, 7 in `platform`).
  3. **Nothing deleted:** every count of the baseline unchanged, reservations 0, 21 downtime blocks; **audit events still 3,463, highest id still 3976**.
  4. `payments` and `payment_allocations` exist, empty, with their keys, checks and 14 indexes, among them `payments_provider_key` unique on `(tenant_id, provider, provider_ref, kind) where provider is not null`; the append-only (row, before update or delete) and no-truncate (statement) triggers on both, and `payments_audit`; their two read policies (select, `authenticated`, by `my_tenant_ids(pricing_roles('read'))`). `order_charges` gained `order_charges_credit_after_insert` and `order_charges_credit_after_update` (statement level, transition tables) and `order_charges_deposit_kind_check`, nothing else. `tenants.deposit_vat_mode` is NOT NULL, default `'none'`, and all 3 shops read `none`; `orders.payment_after_archive_at` is nullable timestamptz.
  5. The seven functions in `platform`: `security definer`, empty search path, `lock_timeout = 6s` on all but `order_money()`; execute for `authenticated` on `record_payment`, `record_refund`, `record_deposit`, `write_off_credit` and `order_money`, **`record_chargeback` and `record_reversal` for `service_role` only**; none for `anon` or `PUBLIC`. The 29 in `platform_private`: empty search path on every one (25 security definer; `payment_vat`, `negate_groups`, `ledger_request` and `ledger_staff_request` are not, as written), `lock_timeout = 6s` on `apply_order_credit` and the six cores, and no execute for `authenticated`, `anon` or `PUBLIC`. None reads `auth.uid()` or `auth.role()` directly.
  6. Table privileges on both ledger tables: `service_role` and `authenticated` SELECT only (no insert, update, delete, truncate, references or trigger); `anon` nothing; nothing granted to `PUBLIC`.
  7. RLS on for all 38 tables in `platform`.
- **Not checked here:** nothing in a browser against staging; no ledger function was called (each would write). Staging has no order, so the ledger has nothing to record yet.

**The design came first** (Step A, commit `3234fe8`, the owner's go on 29 Nov 2026): **credit on an order is applied to its next open charges, oldest due first, without staff action** (§9.2 ⚑ 4; decision 14 changed). Refund and write-off stay for credit that no charge is open against. The owner's answers: charges not yet due are paid from credit too; a provider overpayment's rest is taxed at the default tax profile's rate for now; K11 to K13 stay open questions for Korn (§11.2), none blocking.

**What the migration adds**

1. **`platform.payments` and `platform.payment_allocations`**, append-only for every role: update, delete and truncate are refused by triggers (the tables' owner too), and nobody writes either table directly, the service role included (`select` only; the schema's default grants are taken back). Read like prices, by owners, managers and staff. A whole shop can still be deleted. Currency keys with no cascade (`payments_currency_fkey`). An allocation is keyed to a payment and a charge **of one order**.
2. **Credit, applied automatically.** `platform_private.apply_order_credit(tenant, order)`: a void charge gives back what it holds in rows; credit charges (a negative total) are set against open charges through a `credit_applied` row that is not money; unplaced money is allocated from the payment it came from (`reason = credit`), with no new payment row, no VAT and no document. Oldest due first (`due_at`, else when the charge was made; then `created_at`, kind, id), due or not. **An order never has credit and an open charge at the same time.** It runs at the end of every ledger function and from **two statement triggers on `order_charges`** (insert; a change of status), once per order a statement touches.
3. **The ledger functions**, each `security definer`, empty search path, `lock_timeout = '6s'`: `platform.record_payment`, `record_refund`, `record_deposit`, `write_off_credit` (the server goes straight to the core; a signed-in owner, manager or staff member through the staff rules: cash, transfer or other, never more than is open, `staff_can_refund`, `staff_can_write_off_credit`), and `platform.record_chargeback` and `record_reversal` (the server's only). Idempotency keys; provider rows unique per shop on `(tenant_id, provider, provider_ref, kind)`; a staff payment, refund or deposit needs an idempotency key; a provider row's `received_at` is the time passed in.
4. **VAT once per payment** (decision 27): `payments.rate_groups` is written once, on the row's total, per rate group, half up. `paymentVat` and `splitOverGroups` in `@mango/core` (`packages/core/src/payment-vat.ts`) are the same sums as the database's `payment_vat()` and `charge_split()`; a parity test holds them equal.
5. **Deposits and holds** (decisions 36, 37, 42): never in the balance; a kept deposit is a `deposit_capture` plus a `payment` (method `deposit`); a hold's captures and releases never exceed it; `tenants.deposit_vat_mode` (default `none`; no screen, no writer) and `platform_private.deposit_needs_tax_invoice(tenant, kind)`; only a `booking` or an `addition` charge can carry a deposit (`order_charges_deposit_kind_check`).
6. **`platform.order_money(tenant, order)`**: balance, open, credit, paid, the deposit required and held, holds open, an open chargeback, each charge with what it holds. No cached balance anywhere.
7. **`orders.payment_after_archive_at`**: an archived order that a provider payment arrives for is unarchived and flagged.

**Lock order.** Every ledger function takes one lock that can wait, the order's row (`for no key update`), then writes payments and allocations. No new lock class. **A function that writes `order_charges` holds the order's row first** (root `CLAUDE.md`, plan §4.3): the routine takes the row itself, so a writer that skipped it would wait there under the routine's 6-second lock timeout, holding only a key-share lock on the order's row, and can't deadlock.

**Also in this stage** (plan §14, re-check of PR 79): the Settings action no longer matches any constraint ending `_currency_fkey`. `isCurrencyLocked()` and `CURRENCY_KEYS` in `apps/platform/lib/tenant-settings.ts` name the ten keys to the shop's currency, and a database test holds the list equal to the keys there are.

**As built, where it differs from the plan** (plan §6.4 "As built"): one entry point per action for both callers; the split over a charge's rate groups is in proportion to what each group has open; `deposit_needs_tax_invoice` takes the shop and the kind; `deposit_vat_mode` can be read by members with the rest of the shop's row (no member can change it); a refund with no payment named is given one; one chargeback per payment; a reversal returns the money unplaced and it is applied again.

**The sums are done in SQL**, not in `@mango/core` before the transaction: credit is applied inside the database, with no app code in between. The caller sends an amount, never a split or a VAT figure.

**Tests**
- **`payments.test.ts`** (new, 54 tests: 47, and 7 after the review), three shops (Bangkok THB, New York USD, Saigon VND): the two tables and who may do what; VAT once per payment (included, on top, no decimals; three month charges, one figure); a charge's allocations adding up group by group; idempotent payment and refund; overpayment refused for staff only; a provider payment on an archived and on a canceled order; `received_at`; refunds, reversals, chargebacks; deposits, holds and `deposit_needs_tax_invoice()` in both modes; a three-month rental's deposit; and every credit case of the design (a charge added with no call, oldest due first with each tie-break, never across orders, cancel, part void and un-void, the accountant's ฿1,800 / ฿1,500 / ฿300 with ฿19.63 of VAT both ways, a credit charge, a provider overpayment, refund of credit, `refund_credit_first`, chargeback after credit and its reversal, write-off, deposits never involved, what archiving will ask). The invariants of §6.4 "Credit" are checked over every order of each shop at the end.
- **`payments-races.test.ts`** (new, 11 tests): **20 parallel payments, a refund and a cancel on one order**, released at the same instant from a gate (22 sessions, each shop) and five rounds a shop through the API; **the 20-payment race with a charge added mid-way**; **a new charge, a payment and a refund at once**, ten rounds; **a provider row recorded twice at once gives one row** (on a gate, five rounds a shop, and three callers through the API, ten rounds). Every round: exact amounts, the invariants, the deadlock count unchanged. **The statement triggers:** one statement inserting or voiding several charges of one order applies credit once (counted with `pg_stat_xact_user_functions`) and correctly; a statement touching two orders applies each alone and moves nothing across.
- **`payments-parity.test.ts`** (new, 2 tests): the database's split and VAT equal `@mango/core`'s on **1,000 generated payments** (THB, USD, VND; VAT included and on top; part payments, payments across charges, exact settlements, overpayments). The set rounds up in hundreds of groups and hits exact halves.
- **`charge-writers.test.ts`** (new, 9 tests): the reviewed list of functions that write `order_charges` (`cancel_reservation`, `settle_order_hold`, `store_charges`), each holding the order's row first; the ledger's own functions take that row before any ledger row, nothing else, with the lock timeout. **A rogue writer** (a definer function made by the test, in `platform_private`, and dropped) is found by the static check; a direct insert by the owner is refused; with nobody holding the order's row the credit is still applied; while another session holds it the rogue waits and then goes on; against a payment in flight it waits and never deadlocks; past 6 seconds it gives up (`55P03`) with nothing written.
- `packages/core`: `payment-vat.test.ts` (new, 16 tests). `apps/platform/lib/tenant-settings.test.ts`: `isCurrencyLocked` (2 new).
- `tenant-isolation.test.ts` (the two tables, with a payment in each shop's fixture), `default-grants.test.ts` (the two triggers on `order_charges`), `order-core.test.ts` (the currency refusal read through `isCurrencyLocked`).
- **`caller-functions.test.ts`: the pin stays at 21.** Nothing new reads `auth.uid()` or `auth.role()`.

**Each key test fails with its fix removed** (29 Nov 2026, this worktree's stack). 32 fixes were removed one at a time, in the local database or in the source file, the test run (42 runs), and the fix put back; **all 42 failed as they must**:

| Fix removed | Test that fails |
| --- | --- |
| The append-only triggers | the tables' own owner is refused |
| The revoke of the service role's default grants | nobody, and not the service role, writes directly |
| SQL VAT rounds down | parity; three month charges, one figure |
| Core VAT rounds down | parity; core's unit tests |
| SQL split ignores the largest remainders | parity |
| Core split not in proportion to what is open | parity |
| Unplaced money never applied | a charge added is paid from credit; part void |
| The two credit triggers | a charge added is paid from credit; cancel with payments |
| Charges taken by id, not by due time | oldest due first; several charges in one statement |
| The kind tie-break | oldest due first |
| The keys that tie an allocation to one order | never across orders |
| The staff overpayment refusal | an overpayment is refused for staff |
| A void charge keeps its money | part void; cancel with payments |
| `apply_order_credit` takes no order row | the rogue waits; the static check |
| `apply_order_credit` has no lock timeout | the rogue gives up after 6 seconds; the static check |
| `record_payment` takes no order row itself | the static check |
| A provider row not looked up first | twice at once gives one row |
| The idempotency key not looked up | idempotent payment; idempotent refund |
| The trigger calls once per row | several charges in one statement apply once |
| A refund may exceed its payment | a refund never exceeds its payment |
| `refund_credit_first` | refund the credit first |
| `staff_can_refund` not asked | refund per setting |
| `staff_can_write_off_credit` not asked | write-off per setting |
| A deposit counted in the balance | a deposit never changes the balance |
| Captures and releases may exceed a hold | any sequence of captures and releases |
| A provider row without `received_at` dated now | `received_at` is the time passed in |
| A reversal does not apply the money again | reversal of a refund; a reversed refund applied again |
| A month's charge may carry a deposit | a three-month rental's deposit |
| `deposit_needs_tax_invoice()` ignores the mode | both modes |
| A credit charge never set against a charge | the accountant's swap with a credit charge |
| An archived order not unarchived | a provider payment for an archived order |
| The Settings action matches a suffix again | `isCurrencyLocked` |

**Results** (29 Nov 2026, this worktree's stack)

- `npm run typecheck`, `npm run lint`: clean in every workspace.
- `npm test`: marketplace 370, platform 698, `@mango/booking` 39, `@mango/core` 734, `@mango/db` 11.
- **Platform database suite, once, on its own, on a fresh `supabase db reset` (73 migrations): 905 of 905 passed, 32 files, 21 minutes; the database's deadlock counter 0 before and 0 after.** No other database suite was running on the machine. 69 of them are new, in four new files.
- The demo seed runs on the migrated database (`npm run seed`).

**After the independent review of PR 88 (30 Nov 2026): MERGE AFTER FIXES.** The migration was still local only, so it was edited in place (no new migration). Seven fixes, each with a test shown red with the fix removed:

| Fix | Test | The mutation that turns it red |
| --- | --- | --- |
| 1. **"Oldest due first" where credit is applied.** The order of charges is written once, in `platform_private.open_charges()`, read by `record_payment`'s placement and by `apply_order_credit` (each had its own copy, so the routine's could lose `m.due` unseen) | Unplaced money and three charges whose due order is the reverse of `created_at` and of kind rank, applied by the insert trigger and by an un-void; a static check that the order is written in one function | `m.due` removed from `open_charges()` |
| 2. **Half up on a negative tie, both sides.** Neither was wrong: −105 at 100% is −53 in SQL and in core | `payment-vat.test.ts` (core); a direct `payment_vat()` check | SQL: negative ties rounded towards +∞ (−52). Core: `vatOfGross` truncating a negative size (−52). Each alone |
| 3. **A chargeback or a reversal on an archived order** unarchives and flags it, as a provider payment does | A chargeback on an archived paid order; a reversed refund on an archived order | The unarchive call removed from `record_chargeback`; from `record_reversal` |
| 4. **Provider rows unique per shop:** `(tenant_id, provider, provider_ref, kind)` | The same provider, reference and kind in two shops records both; the one-shop duplicate tests stand | The index put back across shops |
| 5. **Staff payments, refunds and deposits require an idempotency key** (`idempotency_key_required`). Provider and system rows are unchanged | A call without a key refused (payment, refund, deposit; staff, owner, manager); two calls at once and a retry with one key give one row | The key check removed from each of the three entry points, one at a time |
| 6. **Root `CLAUDE.md`:** the key-share backstop is safe only for a writer that holds nothing else | (wording) | — |
| 7. **A wider parity set:** the same rate stored twice, negative groups, up to eight groups; core's `splitOverGroups` takes a negative group as the database does. The reversing split has no twin in core (noted in the test) | `payments-parity.test.ts`, 1,000 payments | `charge_parts()` merging a rate at its last entry; core giving a negative group a share; SQL giving a negative group a share. Each alone |

**12 mutations, 13 test runs, all 13 red as they must be** (30 Nov 2026), each put back afterwards. With `m.due` removed from `open_charges()` the stage's first "oldest due first" test goes red too, which it did not while the routine had its own copy. The 32 mutations of 29 Nov were not run again.

**Results after the fixes** (30 Nov 2026, this worktree's stack, reset first): `payments` 54, `payments-races` 11, `payments-parity` 2, `charge-writers` 9, `order-core` 38, all passing; `packages/core` 736. Typecheck and lint clean. The full database suite was not run again locally (CI runs it). `order-core`'s 200-line order took 7.2 s against its 6-second bound once, in the run of four files together, and passed three times out of three alone: the machine, not the change (a new order's one charge insert runs the credit trigger, which finds no payment and returns).

**Recorded by the review, not fixed**

- **Stage 5.** Voiding a refunded (or written-off) credit charge on its own breaks two of the invariants of §6.4 "Credit": it needs a guard that refuses the void, not just a rule. A direct update of a charge's `total` fires no credit run: totals must never change after insert, or a guard must refuse the update.
- **Phase 7.** One chargeback per payment holds even after the first is reversed (`already_charged_back`), so a second dispute on the same payment can't be recorded. A lost dispute is never reversed, so `open_chargeback` never clears and the order can never be archived: stage 4 or Phase 7 must say what closes a lost dispute.
- **Korn (K3, plan §11.2).** In `on_receipt` mode a kept deposit is taxed twice (the `deposit_in`'s tax invoice, and the payment its capture becomes), and a `deposit_out` is taxed at today's default rate, not its `deposit_in`'s. **`deposit_vat_mode` stays `none` until Korn answers.**
- **Korn / Phase 6.** Staff can backdate a payment to any past time, and that time dates the tax invoice. Decide a limit then.
- **Neon move.** `isCurrencyLocked()` reads the constraint's name out of the error's message text.
- **Harmless.** `coupons_currency_fkey` is in `CURRENCY_KEYS` but cascades on update, so it never refuses a currency change.

**Decided in this stage, for the owner to see**

- **Staff return a deposit without `staff_can_refund`** (a deposit return is not a refund of a payment; the plan names the setting for refunds only). Say so if it should need the setting.
- **Staff record cash, transfer or other.** A shop with its own card terminal can't record "card" by hand until Phase 7; "other" with a note is the way until then.
- **`deposit_vat_mode` can be read by members** with the rest of the shop's row; hiding it would mean column grants on `platform.tenants`, which every `select *` there would then fail on.
- **An "open chargeback" is a chargeback with no reversal.** A dispute the shop lost stays open by that reading, so stage 4 must say what closes it (the customer pays again, or the amount is written off) before the archive rule uses it.

**Known issues and follow-ups**

- **A credit charge that was refunded or written off should not be voided** (stage 5): the void gives the write-off's or refund's allocation back, and the balance rises by it.
- **A credit charge's `rate_groups`** (stage 5) must be negative per group and, with what is not taxable, add up to its total; a charge with groups of both signs is split in proportion on its own side only until it is settled, when each group takes its rest.
- **Money taxed at one rate and applied to a charge at another** is applied all the same; `platform_private.payment_free_parts()` shows the difference per payment (K12, Phase 6).
- **Every new writer of `order_charges`** (stages 4 to 6, Phase 7) joins the reviewed list in `charge-writers.test.ts` and holds the order's row first.
- **The `credit` line inside a charge** is still stage 6's (`store_charges` refuses a charge that carries credits).
- **No screen calls the ledger yet** (stage 9). No new Thai-facing string in this stage: `docs/platform/thai-review-products.md` is unchanged.
- **For Korn, not blocking:** K11 (the VAT rate of money received before its charge exists), K12 (above), K13 (written-off credit in the books).

**Before this went to staging** (done 30 Nov 2026, see "On staging" above): staging must be at 72 of 72. The migration deletes nothing: it adds two tables, two columns, a check on `order_charges` (which fails, with nothing changed, if a charge that is not a booking or an addition carries a deposit: count them first, expect 0), functions and two triggers.

**Local set-up.** This worktree (`.claude/worktrees/phase-3-stage-3`) has its own stack, `Bike_Booking_phase3_s3`, on ports 634xx (API 63421, database 63422, shadow 63420, Studio 63423, mail 63424, analytics 63427, pooler 63429, inspector 63483), started with CI's service list; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. `Bike_Booking_phase3_s2b` (638xx) and another project's stack on the default ports were left alone.

**Next:** stage 4, the status machine (migration 5).

## Phase 3, stage 2b: the order core and the test port (branch `platform/phase-3-stage-2b-core`, 25 Nov 2026)

The third build stage of Phase 3 (`docs/phase-3-plan.md` §2, §3.3, §3.8 row 3, §4.2, §5.1, §8 row 2b). From `main` at `e2cf33d` (PR 77 merged; 71 migrations). **One migration, `20261125000100_platform_order_core.sql`.** **Migration on staging since 29 Nov 2026, 72/72** (see "On staging" below); **not on live.** It can delete rows (item 1); on staging it deleted none.

**On staging since 29 Nov 2026; not on live.** Migration 20261125000100 pushed to staging, 72/72. It was pushed to staging (`mango-works-staging`, `qafhmdxsodeqkeznafaq`) at 14:31 UTC on 29 Nov 2026 (21:31 in Bangkok, 09:31 Eastern), on the owner's word ("push to staging", this migration only), from `main` at `1d24c1e` (PR 79 squash-merged), with `supabase db push --db-url` (CLI 2.121.0; never `--linked`); the connection string was checked to name the staging project, and not live's, before each use, and was never printed. Live (`mfaqydyoweerlqsgwnay`) was not touched. The demo seed was not re-run; no test suite was run; no local stack was stopped or reset.

- **Checks before** (`docs/runbook/pr79-staging-checks.sql`, read-only session, 14:30 UTC), every value as expected:
  1. 71 migrations on record, newest `20261124000100`, this one not among them.
  2. The md5 guard "ok" on all five functions (`reserve` `e0ca7239…`, `confirm_hold` `fb5aa3c6…`, `cancel_reservation` `858f50b0…`, `assign_units` `8e3813d7…`, `currency_locked` `fe3d2da0…`).
  3. Nothing in the way: no other session held a lock on `reservations`, `unit_blocks`, `coupon_redemptions`, `orders` or `rentals`; no advisory lock; no other session in a transaction.
  4. Bookings: **reservations 0 (none without a rental), coupon redemptions 0, unit blocks 21, all downtime** (BSR 20, big-fleet 1), no allocation, hold or transfer, none naming a reservation. So the migration's clearing had nothing to delete: 0 reservations, 0 blocks, 0 redemptions.
  5. Baseline: tenants 3 (big-fleet, bsr, saigon-scooters); members 10; locations 4; products 34; units 215; customers, orders, rentals, order charges and order lines 0; order counters 3; coupons 2, coupon products 0; product pricing 15; price templates 5; **audit events 3,463**, highest id 3976, newest 25 Nov (the five reservation deletes of the PR 77 push).
  6. None of the six order functions, the twelve private cores and helpers, the new columns (`orders.coupon_id`, `orders.coupon_amount`, `rentals.position`), the new constraints or the `orders_require_number` trigger existed; `reservations.rental_id` was nullable; the four Phase 2 entry points were there.
  7. RLS on for all 36 tables in `platform`.
- **Dry run:** exactly one migration to push, `20261125000100_platform_order_core.sql`.
- **Push** (14:31:11 to 14:31:16 UTC): applied at the first attempt. No lock timeout (`55P03`), no guard stop.
- **The migration's NOTICE lines were not captured:** the CLI (2.121.0) prints no notices, as found at stage 2a. The counts they report are the ones the checks read a minute before and straight after: **before, 0 reservations with no rental, 0 of their blocks, 0 coupon redemptions of no order (21 other blocks stay); after, 0 and 0 (21 other blocks stay).** The migration raises an error, and applies nothing, if either count is not 0 afterwards or the other blocks' count moved, and it did not.
- **Checks after** (the same file with `-v post=1`, 14:31 UTC): the before-and-after diff held only the file's expected differences.
  1. 72 on record, newest `20261125000100`.
  2. `reserve`, `confirm_hold`, `cancel_reservation` and `assign_units` are gone (no function of those names is left in `platform`); `currency_locked()` is re-created (`3ce89008…`).
  3. **Nothing deleted:** reservations 0, redemptions 0, downtime blocks 21 (BSR 20, big-fleet 1), as before. Every count of the baseline unchanged; **audit events still 3,463, highest id still 3976**: the migration wrote no audit event.
  4. All six order functions, the twelve private cores and helpers, the three columns, the eight constraints and the deferred trigger exist; `reservations.rental_id` is NOT NULL.
  5. The six order functions: `security definer`, empty search path, `lock_timeout = 6s`; execute for `authenticated` on all six and for `service_role` on all but `assign_order_units`; none for `anon` or `PUBLIC`. `currency_locked()` as it was (definer, empty search path, `authenticated` and `service_role`). The twelve private functions: empty search path on every one, `lock_timeout = 6s` on `reserve_core`, `confirm_hold`, `cancel_reservation` and `assign_units`, and no execute for `authenticated`, `anon` or `PUBLIC`. None of them reads `auth.uid()` or `auth.role()` directly.
  6. `orders_coupon_fkey` has no on-delete action, like the key from `coupon_redemptions` to `coupons`; `orders_coupon_check` is `(coupon_id is null) = (coupon_amount is null)`; `cancelled_by` and `cancel_reason` have their lists; `request_status` has none. `orders_require_number` is deferrable, initially deferred, enabled.
  7. RLS on for all 36 tables in `platform`, as before.
- **Not checked here:** nothing in a browser against staging; no order function was called (each would write). Staging has no order yet: the seed, which now books through `create_order`, was not re-run.

**Every booking is an order.** `platform.reserve()`, `confirm_hold()`, `cancel_reservation()` and `assign_units()` are dropped; the only ways in are `create_order()`, `hold_order()`, `reserve_order()`, `confirm_order()`, `cancel_order()` and `assign_order_units()`.

**What the migration does** (replaced functions behind an MD5 guard: `reserve`, `confirm_hold`, `cancel_reservation`, `assign_units`, `currency_locked`)

1. **Locks the three booking tables first, then looks again for reservations with no rental and clears them** with their blocks and the coupon uses of bookings that are no order, as migration 2 did; then `reservations.rental_id` is required. Same lock hardening as migration 2 (one `DO` block: `set_config('lock_timeout', '10s', true)`, then `lock table … in access exclusive mode`). Downtime blocks are counted before and after and must not move.
2. **A reservation's rental is one of its own order's**: `(tenant_id, booking_id, rental_id)` is keyed to `rentals (tenant_id, order_id, id)`.
3. **`rentals.position`** (the line a rental was booked as); **`coupon_redemptions.customer_id` is keyed to `customers`**; **value lists**: `orders.cancelled_by` is `customer`, `shop` or `system`, `cancel_reason` is `expired`, `customer_request`, `shop_request`, `no_show` or `other` (`request_status` stays without a list until 3M).
4. **No order is committed without its number**: a deferred constraint trigger, `orders_require_number`.
5. **`platform_private.reserve_core(tenant, order, rentals, request)`**: `reserve()` written for orders. It inserts the order and its rentals after the coupon's row and before the reservations, each reservation with its `rental_id`, stores the booking charge with its lines, writes the coupon's use with the order's customer, and takes the shop's counter last. Hold, reserve or draft (a draft takes no stock and no lock). 200 lines. Only an exclusion violation and the block's own key to its unit are "a unit was taken, pick again"; any other key failure is raised.
6. **The cores** `confirm_hold` (live reservations only), `cancel_reservation` and `assign_units` in `platform_private`, each taking the order's row; nobody signed in can call them.
7. **The six order functions**, each `security definer`, empty search path, `lock_timeout = '6s'`; `create_order` is idempotent by an optional key.
8. **`platform.currency_locked()`** is true for a shop with an order, and Settings maps the orders' currency key (`23503`) to the same "currency is fixed" message as the trigger's.

**The owner's decisions in this stage**

- **"A unit on an order only once" means not twice at the same time** (25 Nov 2026). Extensions, a long rental's monthly periods and a swap back may reuse the unit. **No new table constraint and no `rentals.unit_id`** (plan M2 stands). `create_order` and the assign core refuse the same unit on two lines of one order whose rental times overlap or touch (`unit_twice`, not `unit_taken`), and the automatic pick follows the rule; another period of the same unit is allowed. Plan §3.8 row 3 and §14.

- **Shop members may cancel any order of their own shop except Moto Mangos (`marketplace`) orders, whose cancellation rules come at 3M** (25 Nov 2026, after the PR was opened). `cancel_order` answers a member `not_allowed` for a marketplace order; the server cancels any order, as before. The PR first let members cancel every order of the shop, as Phase 2's cancel did; fixed in the same PR, with a test (member refused on a marketplace order in three shops and three roles with nothing changed; member allowed on walk-in, phone, booking-page and api orders; the server allowed on marketplace). **Shown to bite:** with the channel condition taken out of `order_caller()` on this stack the test failed (the owner cancelled a marketplace order); put back, it passed.
- **The 200-line cap stays for now; revisit at stage 5** (25 Nov 2026).
- **One line per vehicle stays; the `cancelled_by` and `cancel_reason` lists stand as built; the reading of "touching" stands** (25 Nov 2026). Each is described below.

**Built as recommended, and since confirmed by the owner** (asked 25 Nov 2026 with the unit question; confirmed the same day)

- **One line per vehicle.** A vehicle rental is one bike (`rentals_vehicle_quantity_check`), so `create_order` refuses a vehicle line with a quantity above 1 (`invalid_request`) and callers send N lines. `bookOnline()` and `bookAsStaff()` still take a line for N bikes: they price it as one quote line and send N rentals, and its one billed line names the first rental. The screens of stage 9 send one line per bike.
- **The cancel lists** above.
- **"Touch" is read on rental times**: a line that starts the moment another ends, for the same unit, is refused; a period that starts after the turnaround (so the two blocks sit back to back) is allowed. The owner's note said both "overlapping or touching: refused" and "back-to-back periods: allowed"; this is the reading that keeps both.

**Differed from the plan** (each is in the plan's §14)

- **Where the order's row is taken.** §3.3 says "advisory locks, then the order's row, then settle". A function that picks units knows its unit locks only after the pick, and a retry must give them back. So `reserve_core` (holding or reserving a draft) and the `assign_units` core take the order's row inside each attempt, after that attempt's unit locks: §4.2's order holds exactly. A run-out hold is settled there; since a refusal undoes the attempt, `reserve_core` takes the row once more after the loop, with no unit lock held, and settles again, so the settlement is still kept.
- **Who may cancel.** The server for any order; a member with the cancel role for any order of the shop except a Moto Mangos one (the owner's decision above). So a shop cancels a booking-page booking at the counter. Making, holding, reserving and confirming follow the channel, as §3.9 says.
- **One reservation of an order can't be cancelled through the API** until `cancel_rental()` (migration 6). The core still can; only tests reach it.
- **Charges are optional in `create_order`**, and checked by addition and comparison only: the lines against the total (since the review), the rate groups against the totals, the lines' VAT against the charge's, the snapshot's totals and deposit against the columns. Kinds `booking` and `period`.
- **A draft holds no coupon use**; its coupon is recorded on the order and taken again by `hold_order` and `reserve_order` (the review, below).
- **`create_order` takes the id of a customer there is**; it does not make one (plan §4.2 class 3.6). `save_customer()` first, today.
- **The idempotent repeat answers the order as it stands now**, marked `repeat`.
- **Callers answer `try_again` for `40P01` too** (`isOrderTryAgain`), with `55P03` and `57014`.
- **Audit**: the booking events keep Phase 2's entity `bookings` (the order's id), beside the row events of `orders` and `rentals`; a settled hold writes `hold_expired`.

**App code**

- **`packages/booking` (`@mango/booking`)**, new, server-only (decision 15): `bookOnline()` moved here with `booking-inputs`, `pricing-inputs`, `coupons` and `try-again`, plus `charges` (the booking charge from a quote snapshot) and `order-lines` (N bikes to N lines and back). `apps/platform/lib` keeps re-exports. The static test (`src/book-online.test.ts`) walks both apps and every package: nothing but `bookOnline()` can be a path to `create_order()` for an online channel. CI's matrix has the new workspace.
- **`apps/platform/lib/staff-booking.ts`** calls the order functions; new `reserveDraft()`; `cancelReservation()` cancels a whole order; `assignUnits()` names the order and the rental.
- **Seed** (`scripts/seed.mts`) and `e2e/unit-move.spec.ts` book through `create_order`.

**After the PR was opened** (25 Nov 2026; the migration was still local only, so it was edited in place)

1. **A member can't cancel a Moto Mangos order** (the owner's decision, above).
2. **`assign_order_units()` after the sweep.** The hold sweep runs every minute. When it had already released a run-out hold's reservations, `assign_order_units()` found nothing live, answered `not_assignable` and left the order `new`. It now hands the rental's last expired reservation to the core, which takes the order's row, settles the order and answers `hold_expired`, as it does when it gets there before the sweep. Found when `order-core.test.ts` ran beside another file and the sweep landed between the test's two steps; the test now makes that order of events on purpose (sweep, then assign). `confirm_order`, `hold_order`, `reserve_order` and `cancel_order` already took that order of events.
3. **`main` merged in** (PR 80, `25a82df`: test reliability). No conflict.
4. **Checked after these, on a fresh `supabase db reset`:** `order-core`, `security-audit`, `availability` and `default-grants` together, 178 of 178, deadlock counter 0; typecheck and lint clean; unit tests 370, 693, 39, 720, 11. The full database suite was not run again locally: CI runs it on the PR.

**After the independent review of PR 79** ("merge after fixes", one must-fix, six should-fix; 26 Nov 2026; the migration was still local only, so it was edited in place)

1. **Must-fix: stored snapshots lost their null keys.** `create_order` built the request for the core with `jsonb_strip_nulls`, which works at every depth: every charge and line snapshot was stored without its null keys (`parent_line_id`, `rental_start`, …) and `readSnapshot()` / `readSnapshotLine()` refused them. It now adds only the top-level keys that were sent; `reserve_existing` the same. No other `jsonb_strip_nulls` is left in the migration. Test: `bookAsStaff()` and `bookOnline()` with a coupon and an extra, both stored snapshots read back with the core's readers.
2. **`assign_order_units` and the one-reservation cancel settle a run-out hold under every product's lock.** They took only their own reservation's product-and-place lock and then settled the whole order. They now take the locks of all the order's live reservations first, in §4.2's order, and read again, as `confirm_hold` does. Tests: with another session holding the other product's lock, each is seen waiting with nothing settled, then settles the whole order (three shops); and an assign against `move_unit()` of the other product's bike, 10 rounds × 3 shops, no deadlock, no block left on a unit of another product than its reservation names.
3. **A draft's coupon is recorded on the order** (the owner's decision): `orders.coupon_id` and `coupon_amount`, written for every order. `hold_order` and `reserve_order` take it again under the coupon's row; used up meanwhile, they answer `coupon_used_up` and write nothing; a coupon sent with the call replaces the order's. **Changed by the re-check (29 Nov 2026):** the key from the order to its coupon is a plain key (no action), as a use's key to its coupon is, so a coupon an order names can't be deleted (it is archived, as today); and `orders_coupon_check` holds the pair together (both set or both empty). The first fix set the coupon to null on delete and left its amount behind. Deleting a whole shop still works. Test: deleting a coupon a draft names is refused `23503`; half a pair, either way, is refused `23514`; the shop that owns the order and the coupon is deleted with both. Tests: a one-use coupon on a draft, used by another order, then reserving and holding the draft refused with nothing written; draft → reserve, draft → hold → confirm and a run-out hold held again each end with exactly one live use.
4. **A charge's lines add up to its total** (plan §3.2): each line's amount, plus its VAT when the VAT is on top. Test: a charge of 500 with one line of 5 is refused, and so are on-top VAT left out of the sum and a total with no line.
5. **The port's weakenings undone** (`booking-rules`, `coupons`, `availability`): see "Tests" below.
6. **The 200-line order has a loose bound** (6 s inside the database). Timed alone on this stack it had grown to 4.1 to 4.8 s, and read 6.6 s with another run on the machine, so the pick was made cheaper in the same change: it counted the free units for every line, and now counts them only when a short reservation is owed some (otherwise the line may take all it asks for, and the pick can't return more units than are free: the same result). After: 2.5 and 3.5 s on two runs alone.
7. **`@mango/booking`:** `charges` and `order-lines` now `import "server-only"`, with `book-online`. **Not** `booking-inputs`, `pricing-inputs`, `coupons` and `try-again`: the platform's browser code uses them (the price check and the pricing form price in the browser; the extras editor reads `try-again`), so marking them would break those screens. The README now says which modules are server-only and why the others are not. The static test also sees a call made through a wrapper (`call(db, "create_order", …)`): today's callers are `bookOnline()` and the staff path, and the staff path has no service role and names no online channel; the generated types file is left out by name.

**Each new test was shown to fail without its fix** (the function broken on this stack, the test run, the function put back with the same MD5): the snapshot test (`parent_line_id` "is missing"), the two lock tests (the call never waits for the other product's lock), the draft's coupon tests (reserving after the coupon was used up is not refused), the line sum (a charge of 500 with a line of 5 is stored).

**Checked after the review's fixes** (29 Nov 2026, this stack, a fresh `supabase db reset`, no other database suite running): `order-core`, `booking-rules`, `coupons`, `availability`, `reservations`, `product-extras`, `default-grants`, `tenant-isolation`, `caller-functions`, `lock-strength` and `orders` together: 438 of 439, deadlock counter 0. The one failure was load: `order-core`'s "50 orders at once" sent its three shops' 150 calls together straight after the reset and the API's connection pool timed out (`PGRST003`). The shops now run one after another (50 calls at once each, as the plan asks); the file alone afterwards: 37 of 37, deadlock counter 0, the 200-line order 2.4 s. Typecheck and lint clean; unit tests 370, 693, 39, 720, 11. The full database suite was not run locally: CI runs it.

**The port's weakenings, undone** (item 5 above; counts in the table below are after this)

- **`booking-rules.test.ts`, `leftAloneByTheSweep`:** it retried a scene whenever it found an `expired` reservation, which since the port a settling `confirm_order` leaves too, so a real failure after a confirm was retried. It now retries only when the audit trail shows a sweep released the hold (an `expire` event with no `hold_expired` event of the same transaction, which only `settle_order_hold()` writes); any other failure is thrown on the first run. Shown to bite on a failure made on purpose in both cases.
- **`coupons.test.ts`, the stage 8 guard:** after the port both assertions stopped at "`reserve` does not exist". The test now runs the guard's own block with the dropped functions' entries taken out, once as it is and once with a function that still exists drifted, and sees the MD5 comparison stop it ("is not the body main has").
- **`availability.test.ts`:** the assign helper's lookup of the order and rental is done before the race, so both sides are released together; a test that fills part of a gear shortage in one call and one that names the held units plus a new one are back (on gear tracked unit by unit, where a reservation still has a quantity); and a new test for the assign core's key-failure handler (a failure that is not the block's key to its unit is raised, the unit's own is "pick again"). The last three were each shown to fail with `assign_units` broken on the stack, and the function put back (same MD5).

**Recorded by the review, not fixed here**

- **Idempotency, before stage 9 and Phase 8:** `bookOnline()` and `bookAsStaff()` read availability and the coupon's uses before the database sees the key, so a retry after a lost answer for the last bike or the last coupon use is refused. Look the key up first.
- **Prices are the caller's:** a staff member can call `create_order` with any charge. Enforce when `staff_can_change_price` is built (stage 5).
- **A priced line for N bikes** (quantity N on the first rental) must be split per rental before `cancel_rental` (stage 5).
- **The Settings action** matches any constraint ending `_currency_fkey`; tighten if another such key appears.
- **An early refusal on a run-out hold** (an unknown coupon sent with `hold_order`, say) returns before settling; the next call settles it.
- **Credits, before stage 6 sends them:** `store_charges`' line-sum check refuses a charge that carries credits, because a credit lowers the total but is not a line. Stage 6 needs a credit line (the `credit` line kind is there) before credits are sent (re-check, 29 Nov 2026).

**Stage 1's known issues**

- **N7: gone with `reserve()`.** The tolerance it described lives in `expire_holds()` (a run-out hold found through its blocks' units as well as through its own product), which this stage did not re-create; `move_unit()` keeps a reservation on its unit's product, so that branch still can't be reached by a test.
- **N3 and N6: not fixed here.** This stage re-created none of their functions (`units_product_not_retired`, the counts triggers, `units_busy_on_delete`, `unit_blocks_guard`). N6's `unit_blocks_guard` is still migration 5's.

**Tests** (`apps/platform/tests/db`)

**The port, counted per file** (tests are `it(` / `it.each(` declarations; assertions are `expect(` calls). No test was deleted, skipped or weakened; every race keeps its rounds.

| File | Tests before | Tests after | Assertions before | Assertions after |
| --- | --- | --- | --- | --- |
| `reservations.test.ts` | 52 | 52 | 281 | 282 |
| `availability.test.ts` | 78 | 81 | 462 | 507 |
| `booking-rules.test.ts` | 45 | 45 | 205 | 206 |
| `coupons.test.ts` | 57 | 57 | 414 | 435 |
| `product-extras.test.ts` | 28 | 28 | 147 | 147 |
| `phase-2-accept.test.ts` | 4 | 4 | 14 | 14 |
| `unit-lock-rules.test.ts` | 24 | 24 | 157 | 157 |
| `orders.test.ts` | 30 | 30 | 164 | 165 |

- **How it was ported.** Shared helpers at the end of `helpers.ts` (`createOrder`, `orderSql`, `cancelOrder`, `cancelReservationCore`, `orderWithRental`, `createCustomer`) take a Phase 2 request, send a vehicle line for N bikes as N lines and fold the answer back to one entry per line the test sent, so requests, rounds and outcomes stay as they were.
- **Outcomes that changed, by design:**
  - a vehicle line for N bikes is N reservations of one, so row assertions count rows and add up shortages; a shortage is filled rental by rental;
  - two lines of one product whose times touch no longer share a bike (the 25 Nov rule): `reservations.test.ts` moves the second line an hour later;
  - a coupon with a limit per customer and no customer is refused `customer_needed` (it was booked, with the limit not enforced);
  - a confirm or an assign on a run-out hold answers `hold_expired` and settles the order (assign answered `not_assignable`; a confirm left the rows `held` for the sweep);
  - cancelling one row with its extras goes through the core, so who may do it is not tested until `cancel_rental()`;
  - the `move_unit()` split tests use gear, since a vehicle row is never for several units now;
  - an order by hand needs its number, and a rental its position; `rental_id` is required.
- **`order-core.test.ts`** (new, 37 tests, 283 assertions): what an order writes; one line per vehicle; a held order's one expiry; drafts; who may; **50 orders at once in each of three shops** (no number or code twice, numbers run on from the counter); an order with no number refused at commit; the idempotency key, also six calls at once; **200 lines booked and timed, 201 refused**; a refusal leaves nothing written (orders, rentals, reservations, blocks, charges, lines, uses, the counter); a key failure that is not the block's key to its unit is raised, the unit's own is "pick again"; the unit rule (twice with overlapping or touching times refused, back-to-back periods allowed, an overlap across orders refused by the pick, by name and by the exclusion constraint; the assign core); **a draft held, run out, held again and confirmed**, three shops; **a run-out hold settled and kept** when `confirm_order` or `assign_order_units` answers `hold_expired`, staff and online; `cancel_order` and its lists; charges stored; **the per-customer limit, the last use of one customer by two staff at once, 10 rounds × 3 shops**; the currency lock; the cores closed to everyone; **migration 3's re-check**, run again from the migration's own text inside a transaction that is rolled back.
- **`caller-functions.test.ts`: the pin went down from 24 lines to 21** (16 functions, 4 column defaults, 1 policy): `reserve`, `confirm_hold` and `cancel_reservation` left it and nothing joined.
- `default-grants.test.ts`, `lock-strength.test.ts`, `tenant-isolation.test.ts`: the new functions and columns.
- **Unit:** `packages/booking` 39 (the 28 of `book-online.test.ts` moved from the platform, 11 new for `order-lines`); the platform's `staff-booking.test.ts` and `coupons.test.ts` rewritten for the order functions.

**Results** (25 Nov 2026, this worktree's stack)

- `npm run typecheck`, `npm run lint`: clean in every workspace.
- `npm test`: marketplace 370, platform 693, `@mango/booking` 39, `@mango/core` 720, `@mango/db` 11.
- **Platform database suite, once, on its own, on a fresh `supabase db reset` (72 migrations): 824 of 825 passed, 28 files, 37 minutes; the database's deadlock counter 0 before and 0 after.** No other database suite was running on the machine. The one failure was `order-core.test.ts`' 200-line order: sent through the API on a machine busy with the suite, it ran past the API's 8-second statement limit and was ended (`57014`, nothing written). That is a finding, not a flake (next item). The test now runs the call in the database as the staff member, without the API's limit, and records the time without bounding it; run alone afterwards it passed (5 runs). **The full suite was not run a second time locally after that change: CI's run on the PR is the full suite on the final commit.**
- **The 200-line order, timed** (200 lines of one gear product with 300 units, the worst case for the pick: every line reads the same 300 free units again): **about 2.7 s inside the database on an idle machine; 5.3 s through the API in CI; over 8 s through the API on this machine in the middle of the full suite.** So a 200-line order of one product can be ended by the API's 8-second limit on a loaded server; the caller is then answered `try_again` with nothing written. A real group order (40 vehicles of a few models, with extras) is lighter, but this was not measured.
- An earlier run of the suite the same afternoon is void: the computer went to sleep in the middle of it (single tests report 11 and 87 minutes). It ended 819 of 825, all six failures in the two files that were running across the sleep.

**Known issues and follow-ups**

- **A 200-line order is slow** (above): the pick reads a product's free units once per line and compares them with what the call has already picked, so the work grows with lines × units. **Decided (the owner, 25 Nov 2026): the cap stays for now; revisit at stage 5**, where `add_to_order` reuses the pick and `reserve_core` could pick all the lines of one product, place and window in one read.
- **An online or priced staff line for N bikes is one billed line** naming the first of its N rentals. Per-vehicle revenue (Phase 1b) wants a line per bike: the screens of stage 9 should send one line per bike, and Phase 8's booking page too.
- **`create_order` does not make a customer.** A caller saves the customer first.
- **`assign_order_units` on a rental whose gear row `move_unit()` split** (two live reservations) answers `not_assignable`.
- **The sweep leaves a run-out order `new`** until an order function touches it; the close job is migration 9's (plan §3.6).
- **A cancel voids the order's open charges.** Payments and the credit they leave arrive with the ledger (migration 4).
- **The hold tests set `orders.hold_expires_at` and the reservations' by hand** to run a hold out: `confirm_order` judges the order's, the sweep and `coupon_uses()` the reservations'. The functions always write both together.
- N3 and N6 above.

**Before this goes to staging** (the owner's word; it deletes data): staging must be at 71 of 71 with `main`'s bodies (the guard checks the five functions and stops with nothing changed if one differs). Count reservations with no rental before (staging's seed made 5 after migration 2, so expect 5 cleared with their blocks; no order exists yet, so every coupon redemption goes too); after: 0, downtime blocks unchanged, `reservations.rental_id` not null, `platform.reserve` gone; then `npm run seed:staging`, which now books through `create_order`. **On live the count must be 0 before the push.**

**Local set-up.** This worktree (`.claude/worktrees/phase-3-stage-2b`) has its own stack, `Bike_Booking_phase3_s2b`, on ports 638xx (API 63821, database 63822, shadow 63820, Studio 63823, mail 63824, analytics 63827, pooler 63829, inspector 63883), started with CI's service list (the full list failed its health check on analytics and Studio); `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. No other stack was touched.

**Next:** stage 3, the payments ledger (migration 4).

## Platform: UI polish from the help-docs audit (branch `platform/ui-polish-help-audit`, 26 Nov 2026)

**UI only: no migration, no SQL, no change to booking, pricing or money logic.** From `main` at `466adb6`. Fixes the app inconsistencies the help-docs audit (PR 84) listed, plus the owner's follow-up list. Help articles in `docs/help/en` updated to match; new Thai lines are in `docs/platform/thai-review-products.md` for Korn.

- **Wording.** `model_has_active_units` no longer talks of retiring a product (the screens can't). No build-phase names on any screen ("Coming in a later update"; `PlannedCard` takes no phase now; `lib/dashboard.ts` still records them). The plate-pending warning no longer promises a check-out warning. Settings › Extras' try-again message names no vehicle. Save messages: "Season saved.", "Price list saved.", "Coupon saved."; History says "Walk-ins" as the form does; one "choose a category first" text. Maintenance search: "Plate, frame or engine number" (what it matches). The monthly digest's help says it isn't sent yet.
- **Check a price.** A long rental whose extra days are held to one more month now says so (`Pricing.basis.monthsCapped`) instead of "N days at X a day". Display only: `packages/core` is untouched, so the price tests prove the amount is the same.
- **Gear replacement value 0:** its own message (`replacementZero`), not "choose Free".
- **Tab bar help** counts the role's tabs (`tabsFor`): three for mechanics and drivers.
- **Coupon save, unexpected error:** "Couldn't save" on the form (caught in `settings/coupons/actions.ts`, reported to Sentry), not the error page. `lib/coupon-save.ts` and `lib/coupons.ts` unchanged.
- **A vehicle's Product dropdown** leaves out retired products, except the one the vehicle is under.
- **New seasons** have no direction chosen; saving without one is refused with "Choose Increase or Decrease." (`lib/seasons.ts`).
- **New coupons** start with all three channels ticked.
- **Sold or retired vehicle, staff and mechanics:** every status choice is shown greyed out, as `units_guard` refuses any change out of sold or retired for them.
- **Print stickers** shows only when a vehicle is in the fleet; the sheet with none says why.
- **Time-zone message** only for the owner-only refusal (code `42501` and its own words); any other error mentioning a time zone gets the general message.
- **Settings › Extras for staff:** the menu now leads there. Staff's sidebar (and Me on a phone) has **Shop settings**, opening Settings › Extras (`menuAreasFor()` in `lib/settings-access.ts`). Chosen over hiding the vehicle Extras tab's link because the owner's brief has staff reading that page; the change is one helper and two call sites, and no other Settings page opens for staff.
- **Skipped: a History line for connecting a Moto Mangos model.** History rows are written by the database (the audit trigger on `platform.products`); connecting is an update of `catalog_id` from empty, which is also what "send to Moto Mangos for review" writes (`submit_product_to_catalog`), so the screen can't tell them apart from the row. It needs an explicit audit action (e.g. `listing_connect`) written by a migration.
- **Merged with PR 84** (help articles, `9574287`): its corrected articles and `roles` front matter are the base; only this branch's wording is applied on top (new messages, "Coming in a later update", the tab count, Shop settings for staff, the coupon channel and season direction defaults, the digest note). `en/team/what-each-role-can-do.md` now says staff have Shop settings.
- A unit test (`lib/coupon-screens.test.ts`) banned "in a later update" anywhere in `en.json`; it now checks Settings › Pricing and tax only, which is what its comment and the matching e2e check meant.

## Phase 3, stage 2a: orders: tables, RLS, customers, settings (branch `platform/phase-3-stage-2a-orders`, 24 Nov 2026)

The second build stage of Phase 3 (`docs/phase-3-plan.md` §3.1, §3.2, §3.8 row 2, §3.9, §3.10, §9.1, §8 stage 2a). From `main` at `4901c0d` (PR 70 merged; 70 migrations). **One migration, `20261124000100_platform_orders.sql`.** **Migration on staging since 25 Nov 2026, 71/71** (see "On staging" below); **not on live.** **It deletes rows** (below), so its staging push was a separate step on the owner's word.

**On staging since 25 Nov 2026; not on live.** Migration 20261124000100 pushed to staging, 71/71. It was pushed to staging (`mango-works-staging`, `qafhmdxsodeqkeznafaq`) at 18:20 UTC on 25 Nov 2026 (01:20 on 26 Nov in Bangkok, 13:20 on 25 Nov Eastern), on the owner's word ("push to staging", this migration only), from `main` at `e2cf33d` (PR 77 squash-merged), with `supabase db push --db-url` (CLI 2.121.0; never `--linked`); the connection string was checked to name the staging project, and not live's, before each use. Live (`mfaqydyoweerlqsgwnay`) was not touched. The demo seed was not re-run; no test suite was run.

- **Checks before** (`docs/runbook/pr77-staging-checks.sql`, read-only session, 18:17 UTC):
  1. 70 migrations on record, newest `20261123000100`, this one not among them. The dry run listed exactly this one.
  2. The md5 guard "ok" on both functions (`move_unit` `e443cea8…`, `booking_roles` `51a20ff2…`). None of the six tables, `reservations.rental_id`, `tenants.time_step_minutes`, `staff_may()`, `save_customer()` or `save_staff_permissions()` existed.
  3. Nothing in the way: no other session held a lock on `reservations`, `unit_blocks`, `coupon_redemptions`, `tenants` or `units`; no advisory lock; no other session in a transaction.
  4. Bookings: **reservations 5**, all BSR's (reserved 4, expired 1); **unit blocks 26**: allocation 5 (BSR, each naming a reservation), downtime 21 (BSR 20, big-fleet 1), no hold, no transfer; **coupon redemptions 0**. So the clearing was to write **5 audit events** (one per reservation; no redemption; no audited block names a reservation).
  5. Baseline: tenants 3 (big-fleet, bsr, saigon-scooters); members 10 (1, 6, 3); locations 4; products 34; units 215; product pricing 15, price templates 5 (150 days), price rules 0; coupons 2, coupon products 0; **audit events 3,458** (big-fleet 270, bsr 3,143, saigon-scooters 45), highest id 3458, newest 20 Nov.
- **Push:** the first attempt (18:19 UTC) could not connect to the pooler ("Connection terminated unexpectedly"), so nothing ran; a read-only check showed staging still at 70 with 5 reservations; the second attempt (18:20 UTC) applied the migration. No lock timeout (`55P03`).
- **Checks after** (the same file with `-v post=1`, 18:20 UTC): the before-and-after diff held only the file's expected differences.
  1. 71 on record, newest `20261124000100`. `move_unit()` (`e92b87b9…`) and `booking_roles()` (`5ef63872…`) re-created; every object in check 2 now exists.
  2. **Reservations 0, allocation and hold blocks 0, no block names a reservation, coupon redemptions 0.** Downtime 21 (BSR 20, big-fleet 1), as before.
  3. Tenants, members, locations, products, units, prices and coupons: every count unchanged. **Audit events 3,463 (+5, all BSR: 3,148)**, the five new rows all `reservations` `delete`, at 18:20:21 UTC. Their ids are 3972–3976: the id sequence had moved past 3458 in transactions that were rolled back since 20 Nov (sequence values are not given back); the count rose by exactly 5.
  4. The six new tables: RLS on, one policy each, no grant to `anon` or `PUBLIC` (`authenticated` select on all but `order_counters`; `service_role` select, insert, update, delete); none holds a row except `order_counters`: **3 rows, one per shop, each at 1**.
- **Not checked here:** nothing in a browser against staging; `save_customer()`, `save_staff_permissions()` and `move_unit()` were not called (each would write).

**What the migration does** (re-created functions behind an MD5 guard: `move_unit()`, `booking_roles()`)

1. **Clears Phase 2's bookings** (S7, decision 24): every reservation, its allocation and hold blocks, every coupon redemption. Downtime blocks, coupons, products, units and prices stay. Each deleted reservation and coupon use leaves its audit event (a booking's blocks are not audited row by row). It counts before and after (as notices) and stops if anything is left or a downtime block went.
2. **Six tables:** `customers`, `orders`, `rentals`, `order_charges`, `order_lines`, `order_counters`, as plan §3.1 and §3.2. All have RLS; nobody signed in writes any of them. Owners, managers and staff read customers, orders and rentals (`booking_roles('orders')`) and charges and lines (`pricing_roles('read')`); nobody signed in has any grant on the counter. Empty until migration 3 brings their writers.
3. **`reservations.rental_id`**, nullable until migration 3.
4. **`move_unit()`** re-created from stage 1's text with one change: a split row carries the same `rental_id`. The marker rules are untouched (`started` straight after the `one_move_per_transaction` check, set again in the deadlock handler).
5. **Shop order settings on `tenants`:** the six staff permissions (three on, three off) and `time_step_minutes` (default 15; only 1, 5, 10, 15, 30, 60). Members read them; nobody signed in writes them directly.
6. **`platform_private.staff_may(tenant, permission)`**, **`platform.save_customer()`**, **`platform.save_staff_permissions()`**.
7. **`booking_roles()`** gains `orders` and `order_settings`; `lib/booking-permissions.ts` is its copy.

**Differed from the plan** (each is written into the plan where it belongs, and listed in its §14)

- **No key to `auth.users`.** `created_by`, `picked_up_by`, `returned_by` and `override_by` are plain ids: root `CLAUDE.md` forbids a new key to the `auth` schema. They get a key when the platform has its own users table (Neon plan, open point).
- **The LINE id is kept out of the audit too**, with phone and email (the plan named two). A customer's name, nationality, language and notes are recorded as any column is.
- **`order_lines.currency`** also has the no-cascade key to the shop's currency; a line's charge and rental, and an extra's parent rental, are keyed to the same order.
- **`request_status`, `cancelled_by`, `cancel_reason` have no value lists yet.** Neither the plan nor the spec names the values. `cancelled_by` and `cancel_reason` get theirs in migration 3, where `cancel_order` first writes them; `request_status` at 3M.
- **`order_counters`** gets its row from a trigger on `tenants`, and is not audited.
- **`citext`** is a new extension, for `customers.email`. Checked on Neon's list (24 Nov 2026): supported on Postgres 14 to 18.
- **A phone is stored as E.164 only when it arrives as an international number** (`+…` or `00…`); otherwise as typed. Reading a national number needs the country and a phone library, which is the form's part (stage 9).

**Who writes the time step: decided (the owner, 24 Nov 2026).** The column is stored and read from now on; no function changes it yet. **Its writer goes in migration 9 (stage 8), with the other order settings, before stage 10** (Settings › Orders, which has no migration of its own). Plan §3.8 row 9.

**After the independent review of PR 77** ("merge", no must-fix, four should-fix; 24 Nov 2026; the migration was still local only, so it was edited in place)

1. **The migration locks the three booking tables first** (`reservations`, `unit_blocks`, `coupon_redemptions`, `access exclusive`, in a booking's own order), 10 seconds at most, before the guard. It waits for bookings in flight, and fails cleanly (`55P03`) with nothing written if it can't have the tables. **Both the timeout and the lock are inside one `DO` block** (`set_config('lock_timeout', '10s', true)`, then `lock table`), not top-level statements (the owner, 25 Nov 2026). Why: the CLI (2.121.0) sends a migration as one transaction without a `BEGIN` of its own. It is atomic (a failing statement rolled the whole file back with nothing recorded), but Postgres refuses a top-level `LOCK TABLE` there (`25P01`: `supabase db reset` stopped on it with nothing applied). **Proved on this stack:** (a) a temporary line straight after the block reported `lock_timeout` as `10s` during `supabase db reset` (raised as a warning and read from the database's log, because the CLI prints no notices; removed again); (b) with a second session holding one `reservations` row `for update`, `supabase migration up` failed with `55P03` after about 10 seconds (14 s on the clock, of which about 3 are the CLI's own), history still 70 of 70, no `customers` table, no `rental_id` column, the 5 reservations untouched; with the row released it applied in 3 seconds and the counts went to 0.
2. **A bracketed trunk zero is dropped:** `+66 (0)81 234 5678` is stored as `+66812345678`, as `+66 81 234 5678` is. A zero without brackets is kept (`+66 081 234 5678` is stored `+660812345678`: its digits as typed, the spaces gone as for any number with a country code), because whether it is a trunk zero depends on the country.
3. **`save_customer()` reads `expected_updated_at` with the other fields:** a value that is not a moment is `invalid_customer` (it was a raw `22007`).
4. **`tenant-isolation.test.ts`:** a line can't name a rental of another order of the same shop (`23503`). **Shown to bite:** with `order_lines_rental_fkey` weakened by hand to `(tenant_id, rental_id)` the test failed on that line; the key was put back by the reset that followed.

**Results after the review's fixes** (25 Nov 2026, this stack, a fresh `supabase db reset`): `orders.test.ts`, `tenant-isolation.test.ts` and `unit-lock-rules.test.ts` run together, **83 of 83** (30, 29, 24), deadlock counter 0; typecheck and lint clean; unit tests 370, 714, 720 and `@mango/db` 11. The full database suite was not run again locally: CI runs it. An earlier run of the three files that day had one race test in `unit-lock-rules.test.ts` time out because the computer went to sleep in the middle of it (it reported 5.4 hours); rerun, it passed.

**For stage 2b (migration 3), from the review and the owner's decisions**

- **`cancelled_by` and `cancel_reason` get their value lists in migration 3**, where `cancel_order` first writes them. `request_status` gets its list at 3M.
- **`currency_locked()` and the Settings action must know about orders in the same PR that adds `create_order`** (below).
- **"A specific unit can be on an order only once"** (the owner's decision, 19 Nov 2026) **gets its constraint in migration 3**, when rentals gain a unit.
- **The time step's writer is migration 9's** (above), not stage 2b's.

**Tests** (`apps/platform/tests/db`; every accept test of plan §8 stage 2a passes)

- **`orders.test.ts`** (new, 30 tests): who reads and who writes the six tables (5 roles × 2 shops, Bangkok THB and New York USD, a signed-in stranger, a Moto Mangos customer, a signed-out visitor); `save_customer()` (roles, what is stored, what is refused, stale, another shop's customer); contacts never in the audit (through the function and by a direct write, and a search of every audit row of both shops); the six permissions' defaults, `staff_may()` for each setting on and off and each role, `save_staff_permissions()` and its audit; the time step; what the tables refuse; the `move_unit()` split; the currency key; the clearing, run again from the migration's own text inside a transaction that is rolled back.
- **`tenant-isolation.test.ts`:** the six tables joined the harness (fixture, payload, change, foreign keys across shops); 29 tests.
- **`default-grants.test.ts`:** a stage 2a group (5 tests): table privileges, policies, function grants and settings, triggers, the new `tenants` columns.
- **`caller-functions.test.ts`:** **the pin stays at 24 lines** (19 functions, 4 defaults, 1 policy). Nothing on it was converted: `move_unit()` was converted in stage 1 and `booking_roles()` never read the caller. Two new tests hold stage 2a's functions and defaults to `app_uid()`/`app_role()` and check that none of the six tables has a key into the `auth` schema.
- **`unit-lock-rules.test.ts`:** the pin test the PR 70 re-check asked for: another session holds the unit's row `for update` at a gate, `move_unit()` answers `try_again`, and a second `move_unit()` (or a direct product change) in the same transaction is refused. Three shops.
- **Unit:** `lib/booking-permissions.test.ts` (the two new actions).

**Results** (24 Nov 2026, this worktree's stack)

- `npm run typecheck`, `npm run lint`: clean in every workspace.
- `npm test`: marketplace 370, platform 714, `@mango/core` 720, all passing.
- Platform database suite, run once on its own on a fresh `supabase db reset` (all 71 migrations): **791 of 791 passed, 0 skipped, 27 files; the database's deadlock counter 0 afterwards.** It was 752 in 26 files after stage 1: 30 new in `orders.test.ts`, 5 in `default-grants.test.ts`, 2 in `caller-functions.test.ts`, 1 each in `unit-lock-rules.test.ts` and `tenant-isolation.test.ts`. Another chat's short database rerun, on its own stack, overlapped the first two minutes of this run (about 09:36 to 09:38); nothing failed, so nothing was rerun. **After that run `main` was merged in (PRs 72, 75, 76: the one-row helpers across the tests, docs)**; the four files this stage changes most (`orders`, `tenant-isolation`, `default-grants`, `caller-functions`) were rerun alone, 108 of 108, with typecheck, lint and the unit tests (370, 714, 720, and `@mango/db` 11); the whole database suite after the merge is CI's run on the PR.
- **The clearing, on a database with the demo seed plus two downtime blocks and two redemptions added by hand:** before, 5 reservations, 6 allocation and hold blocks, 2 coupon redemptions; after, 0, 0 and 0, with the 2 downtime blocks, 2 coupons and 180 units as they were and 7 new audit events (5 reservations, 2 redemptions). The seed rerun after it made its 3 bookings and a hold again (5 reservations, none with a rental).

**Known issues and follow-ups**

- **The currency lock's read does not know about orders yet.** `platform.currency_locked()` (what Settings shows) and `settings/actions.ts` (which maps the trigger's `currency_locked` message) are unchanged; a shop with an order is refused by the foreign key (`23503`) instead. No order can exist before migration 3, so **the PR that adds `create_order` (stage 2b) must add orders to the read and map `23503` in the action**.
- **One-row reads.** PR 72 (`exactlyOne()`/`atMostOne()`) merged while this PR was open; `main` is merged in and the new one-row reads use `exactlyOne()` (19 in `orders.test.ts` through its `only()`, 5 in `tenant-isolation.test.ts`). No `.single()` or `.maybeSingle()` was added.
- **A customer's name and notes are in the audit** as plain values. The plan asks only for the contacts to be kept out; retention of personal data in audit rows is Phase 4.
- **The clearing takes blocks before reservations** (the foreign key forces it), the opposite of a booking's order. Since the review the migration locks the three tables whole first, in the booking's order, so the two can only take turns (item 1 above).
- **`staff_may()` runs as its owner and is granted to signed-in people only**; the service role has no call (the cores never ask it). `default-grants.test.ts` pins that.

**Before this goes to staging** (the owner's word; it deletes data): **the migration now waits up to 10 seconds for bookings in flight and fails cleanly with nothing written if it can't get its locks; pushing while nobody is booking is still the advice** (if it fails on the locks, send it again). Staging at 70 of 70 with `main`'s bodies (the guard checks `move_unit()` and `booking_roles()`); count reservations, blocks with a reservation and redemptions before, expect 0 of each after, downtime blocks unchanged; then `npm run seed:staging`. **On live** the three counts must be 0 before the push, or the push stops.

**Local set-up.** This worktree (`.claude/worktrees/phase-3-stage-2a`) has its own stack, `Bike_Booking_phase3_s2a`, on ports 636xx (API 63621, database 63622, shadow 63620, Studio 63623, mail 63624, analytics 63627, pooler 63629, inspector 63683), started with CI's service list; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. Every other stack was left alone.

**Next:** stage 2b, the core and the test port (migration 3).

## One-row reads counted by us (branch `platform/db-single-wrapper`, 23 Nov 2026)

**No migration, no SQL; behaviour unchanged on Supabase.** `exactlyOne()` and `atMostOne()` in `@mango/db/rows` replace all 279 `.single()` / `.maybeSingle()` calls in `apps/` (63 in app code, 193 in database tests, 13 in Playwright, 10 in scripts; 7 of the tests came with PR 70), because Neon's Data API gives no error when zero or several rows match. The seven typed `.single<T>()` / `.maybeSingle<T>()` (marketplace inclusions) now say `.overrideTypes<T[], { merge: false }>()` on the query. They return what Supabase returned (PGRST116, 406), keep `.throwOnError()`, and are unit-tested (`packages/db/src/rows.test.ts`). ESLint refuses `.single()` and `.maybeSingle()` outside `packages/db` (`singleRowRule`). **Known difference:** on a write, PostgREST rolled back an insert, update or delete that touched other than one row; the helpers report it after the write. Every write call site touches one row at most: a one-row insert or upsert, an update by primary key, or (demo seed) a tenant's one default location.

## Phase 3, stage 1: unit lock rules (branch `platform/phase-3-stage-1-unit-locks`, 23 Nov 2026)

The first build stage of Phase 3 (`docs/phase-3-plan.md` §3.8 row 1, §3.11, §4, §8 stage 1). From `main` at `15dadd2` (PRs 57, 68 and 69 merged; 69 migrations). **One migration, `20261123000100_platform_unit_lock_rules.sql`.** **Migration on staging since 24 Nov 2026, 70/70** (see "On staging" below); **not on live.**

**On staging since 24 Nov 2026; not on live.** Migration 20261123000100 pushed to staging, 70/70. It was pushed to staging (`mango-works-staging`, `qafhmdxsodeqkeznafaq`) at 13:57 UTC, on the owner's word, from `main` at `4901c0d` (PR 70 squash-merged), with `supabase db push --db-url` (never `--linked`); the connection string was checked to name the staging project, and not live's, before each use. Live (`mfaqydyoweerlqsgwnay`) was not touched.

- **Checks before** (`docs/runbook/pr70-staging-checks.sql`, read-only, 13:55 UTC):
  1. 69 migrations on record, newest `20261120000200`, this one not among them. The CLI's migration list showed 69 matching the repo and this one not yet on staging; the dry run listed exactly this one.
  2. The md5 guard "ok" on all five functions (`move_unit` `978f6a1f…`, `units_guard` `c58ae1d2…`, `units_clamp_product_counts` `9bd013e2…`, `review_catalog_request` `b0ebe8f4…`, `lock_units` `4578d952…`).
  3. Baseline: 91 tables (platform 30, public 24, auth 27, storage 10; `platform_private` has none) and **4,499 rows**, against 4,487 recorded on 23 Nov. The 12 more are all in `auth` (sessions, refresh tokens and their claims; the newest session is from 23 Nov, 11:29 UTC, the sign-ins of the PR 57 smoke test); no `public` or `platform` table differs, and the newest audit row is still of 20 Nov. Units 215 (active 195, maintenance 14, retired 5, lost 1); products 34 (vehicle 26, gear 4, service 3, sale item 1); listings 4, 2 enabled; catalog 86 (approved 12, requested 2, rejected 72); reservations 5 (reserved 4, expired 1), all BSR's, in 4 bookings, one with a shortage; unit blocks 26 (allocation 5, downtime 21); coupons `WELCOME10` and `MOTO200`, no redemptions; audit rows 3,458.
  4. None of the eight new functions or the two new triggers existed; the old row trigger and its function were there, with nothing else depending on the function.
  5. No other session held or waited for a lock on `platform.units`, `products`, `product_listings`, `unit_blocks`, `reservations` or `public.bike_catalog`; no advisory lock held by anyone; no other session in a transaction.
- **Checks after** (the same file with `-v smoke=1`, 13:59 UTC): 70 on record, newest `20261123000100`. The before-and-after diff matched the script's expected-differences list and held nothing else.
  - `app_uid()` and `app_role()`: stable, invoker, `search_path=""`, execute to `authenticated` and `service_role` (and the owner); not `anon`, not `PUBLIC`.
  - `platform.units` has `units_counts_after_update` and `units_counts_after_delete` (for each statement, with transition tables) and no `units_clamp_product_counts` (trigger and function gone); the other eight triggers are unchanged; `platform` has 83 triggers (82 before). `units_guard` (`414c054d…`), `move_unit()` (`e443cea8…`), `review_catalog_request()` (`9d044f05…`, now with `lock_timeout=6s`) and `lock_units()` (`b0cc8150…`) are re-created, each with the owner, security and grants it had.
  - Grants of the eight new functions: none to `anon` or `PUBLIC`. `unit_lock_class()`, `unit_lock_key()` and `holds_unit_lock()` to `authenticated` only, as `lock_units()`; `clamp_product_counts()` and the two trigger functions to the owner only.
  - Every other function in `public`, `platform` and `platform_private` (one fingerprint per schema), every policy and every table grant: unchanged. Every count of the baseline, each table's rows (91 tables, 4,499 rows), the fingerprints over units, products and listings (2 enabled) and the audit log: unchanged.
  - **Smoke test, as the service role, inside one transaction that was rolled back:** a direct `update` of a vehicle's `product_id` was refused with `use_move_unit`; one statement taking two active vehicles to `retired` was refused with `one_unit_status_change`, both still active. After the rollback the fingerprint over all 215 units, the units by status and the audit log (3,458 rows) read as before.
- **Not checked here:** nothing in a browser against staging; `move_unit()`, the gear functions and `review_catalog_request()` were not called (each would write). No local database suite was run for this push.

**What the migration does** (re-created functions are read from the database behind an MD5 guard: `move_unit()`, `units_guard()`, `units_clamp_product_counts()`, `review_catalog_request()`, `lock_units()`)

1. **A unit's product changes only through `move_unit()`, one unit per transaction.** `move_unit()` sets the transaction-local setting `platform.moving_unit` to the unit's id just before it updates the unit and to `done` straight after. `units_guard` refuses any other product change (`use_move_unit`), for the service role and the database's owner too, and a direct one after a `move_unit()` in the same transaction; a second `move_unit()` in one transaction is refused (`one_move_per_transaction`). It already took both product rows in id order, `for no key update`. The app already moved every product change through `move_unit()` (`fleet/actions.ts`), so no screen changed. A place change alone is still a plain update.
2. **The counts trigger runs once per statement.** `units_clamp_product_counts` (a row trigger) is replaced by `units_counts_after_update` and `units_counts_after_delete` (statement level, transition tables), each locking the distinct affected product ids once, sorted, `for no key update`, then clamping each product and its listing through `platform_private.clamp_product_counts()`. `units_busy_on_delete` stays per row. The audit row `clamp_booking_counts` is as it was for one unit; for several units of one product in one statement it now also carries `because_units` (all of them; `because_unit` is the first).
3. **One unit per transaction to sold, retired or lost** (`one_unit_status_change`, checked before the second unit's lock), **unless the transaction already holds every such unit's lock (as `lock_units()` takes them)** (the owner's decision, 23 Nov 2026; see "Differed from the plan").
4. **Lost at any time** (decision 19): `units_guard` no longer refuses `lost` with `unit_has_future_blocks`. A rental that is out stays open, future bookings keep their blocks, downtime from now on is cleared as before. Sold and retired are refused as before.
5. **`review_catalog_request()`** takes its products' rows in id order and then the catalog entry (it took the entry first, the opposite of a product's delete); a product linked in between is answered `try_again` with nothing written. **Approve and merge no longer switch a Moto Mangos listing on**: they set `catalog_id` and `catalog_approved_at` only and never write `product_listings`; a listing that exists keeps its values; the shop switches it on with `save_listing()`. Reject still switches a listing off.
6. **`platform_private.app_uid()` and `app_role()`** (decision 43): `language sql stable`, empty search path, executable by `authenticated` and `service_role` only. **They read `request.jwt.claims` directly** (the owner's decision, 23 Nov 2026), so they work on Supabase now and on Neon later; null with no request. Every function this migration re-creates or creates calls them and never `auth.uid()` or `auth.role()`.
7. **The unit lock's key in one place:** `unit_lock_class()`, `unit_lock_key(uuid)` and `holds_unit_lock(uuid)`; `lock_units()` is re-created to use the first two. Granted as `lock_units()` is.

**Found about `auth.uid()` and `auth.role()`.** On this Supabase they still read the older settings `request.jwt.claim.sub` and `request.jwt.claim.role` first, then `request.jwt.claims`. Nothing sets the older ones: PostgREST here is v16.4, which sets `request.jwt.claims` only, and no test, script or migration sets them. So the fallback is **not** copied into `app_uid()` and `app_role()`; a test holds the two pairs equal for anon, a signed-in owner and staff, the service role and no request, and a second one pins the one place they differ (the older settings set by hand).

**Differed from the plan**

- **Gear units** (stopped and asked; the owner's answer and conditions, 23 Nov 2026). Draft 2 said the app changes units to sold, retired or lost one at a time. Not for gear: `report_gear_problem()` marks several lost or writes several off in one call, and `set_stock_quantity()` retires several. Both take the product-and-location lock and then all their units' locks, sorted, through `lock_units()` before they update. The rule is now "one unit per transaction, **unless the transaction already holds every such unit's lock**": the guard looks in `pg_locks` (`holds_unit_lock()`), before it asks for the unit's lock, and the marker never lets a held unit and an unheld one mix. The two gear functions are unchanged and are the only users of that path. **Condition checked:** every unit lock (class `1a01`) in the database is transaction-level (`pg_advisory_xact_lock` or `pg_try_advisory_xact_lock`: `lock_units()`, `units_guard`, `unit_blocks_guard`, `units_busy_on_delete`); the only session-level advisory lock anywhere is the tests' gate, in its own class. `pg_locks` can't tell the two kinds apart, so this must stay true (root `CLAUDE.md` says so).
- **`app_uid()` and `app_role()` read the claims**, not `auth.uid()` and `auth.role()` (the owner's decision in the stage's brief). Plan §3.11, §3.8 and decision 43 are corrected.
- **The listing fix** joins migration 1 (the owner's brief). Plan §3.8.
- **The lock-strength test's reviewed list has two entries, not one:** `swap_rental_unit` (arrives in stage 6; the entry is kept and marked "arrives") and `save_product_extras`, which the test found on `main`: the vehicle's row `for no key update`, then the extras' rows `for key share`. Different rows, the stronger first, none raised; as root `CLAUDE.md` already describes.
- **`one_move_per_transaction` is raised, not returned**, so a transaction that tries a second move is undone whole (the first move with it). Through the API every call is its own transaction, so no caller meets it.
- **availability.test.ts ~3583** could not be "rewritten to build the state through `move_unit()`": that state (a unit on B whose hold still names A) is exactly what `move_unit()` never leaves. The test now moves the unit with its hold through `move_unit()`, lets the hold run out, and checks that a booking of B releases it.
- **`product-listings.test.ts:521`** (now ~516) updates `product_listings.product_id`, not a unit: checked, unchanged, still `listing_product_fixed`.

**Tests** (`apps/platform/tests/db`; every accept test of plan §8 stage 1 passes)

- **`unit-lock-rules.test.ts`** (new, 23 tests after the review). The races hold real sessions at one gate and release them at the same instant, **30 rounds, three shops at once** (Bangkok THB, New York USD, Saigon VND), with Postgres's deadlock count read before and after:

| Race | Rounds × shops | Deadlocks |
| --- | --- | --- |
| Two opposite `move_unit()` calls at one place | 30 × 3 | 0 |
| Two opposite `move_unit()` calls at two places | 30 × 3 | 0 |
| A change to maintenance of 40 units of Y and then one of X against a real two-product `reserve()` (two units before the review) | 30 × 3 | 0 |
| A delete of 40 units of Y and then one of X against a real two-product `reserve()` (two units before the review) | 30 × 3 | 0 |
| `report_gear_problem()` against `set_stock_quantity()`, same units | 30 × 3 | 0 |
| Catalog review against the product's delete | 30 × 3 | 0 |

- **Crossing tests** (in the same file) put the two sessions exactly where the old code deadlocked, in each of the three shops: the two-unit status change and the two-product delete against a booking that holds X and asks for Y; a product's delete against a review. **Red on `main`'s triggers** (run against the database before this migration, 23 Nov 2026): all three failed with a real `deadlock detected`, the first two inside `units_clamp_product_counts() line 23`, the third inside `review_catalog_request() line 26`. **Green after:** one waits, both finish, the count does not move.
- Also there: a direct product change refused (owner, service role, database owner, with and without bookings), after a `move_unit()` in the same transaction too; a second `move_unit()` refused; the triggers' shape; one statement over two products clamps each listing once; a plain two-unit update to sold, retired or lost refused with nothing changed; the same with only one of the two locks held, whichever (three orders each); with both held it is taken; both gear functions still change several units in one call; lost while out and with a booking ahead (blocks kept, future downtime cleared, sold and retired still refused); approve and merge leave the listing off or unchanged and the shop then switches it on.
- **`recheck-followups.test.ts`:** the swap test is no longer skipped. It is a gate test of two opposite `move_unit()` calls, 6 rounds, both `ok`, deadlock count unchanged; the `pg_sleep` starting line and its comment are gone. **No database test is skipped any more.**
- **`caller-functions.test.ts`** (new, 7 tests): the pinned list of direct `auth.uid()` and `auth.role()` uses in `platform` and `platform_private`, **24 lines (19 functions, 4 column defaults, 1 policy), 27 uses**; it fails on a new use and on a stale line. `app_uid()` and `app_role()` are not on it (they call no `auth.*`). Converted by this stage: `units_guard`, `move_unit()`, the counts trigger. Plus the equality, stability, search path and grants of the two functions.
- **`lock-strength.test.ts`** (new, 3 tests): the static check of plan §4.1, with its reviewed list.
- **Ported:** `availability.test.ts` (four tests), `review-fixes.test.ts` (the clamp on a move, through `move_unit()`), `reservations.test.ts` (two tests: lost is no longer refused while booked), `product-listings.test.ts`, `products.test.ts`, `fleet-rework.test.ts` (approval no longer lists), `default-grants.test.ts` (`app_uid()` and `app_role()` on the service role's list).
- **Browser tests edited, not run here** (CI runs them): `e2e/fleet.spec.ts` and `e2e/products-stage-c.spec.ts` expected the switch on after an approval or a merge; they now expect it off and switch it on.

**Results** (23 Nov 2026, this worktree's stack, on a fresh `supabase db reset` with all 70 migrations)

- `npm run typecheck`, `npm run lint`: clean in every workspace.
- `npm test`: marketplace 370, platform 713, `@mango/core` 720. One core test (`discounts.test.ts`, "a percentage coupon") ran past its 5-second timeout in the full run on a busy machine; the file alone: 134 of 134.
- Platform database suite, run once on its own: **749 of 749 passed, 0 skipped, 26 files** (23 Nov). **After the review's fixes and the merge of `main` (24 Nov), again on a fresh reset: 752 of 752 passed, 0 skipped, 26 files; the database's deadlock counter 0 afterwards.**

**Help:** `en/platform-admin/review-catalog-requests.md` and `en/products/connect-a-bike-to-moto-mangos.md` say approval and merge connect the product and the shop lists it; the entry in `docs/help/PENDING.md` is removed.

**After the independent review of PR 70** ("ready after small fixes", 24 Nov 2026; the migration was still local only, so it was edited in place)

- **S1, the crossing tests did not reliably fail on the old trigger.** They assumed a statement over two units reads Y's unit first (inserted first, lower id). That holds on an empty table only: the order follows the plan the planner picks and, for a scan of the table's pages, where each row lies, which depends on the free room earlier tests left behind (and, with a member's policy in the plan, the units can be read by product, X's first). With X's unit first the old row trigger takes the product rows in the booking's own order: no crossing, and a test that passes on the bug. Three changes:
  - **The statements read the units by their key.** The test's own transaction switches off the two other scans (`set local enable_seqscan`, `enable_bitmapscan`), so the units come in id order, Y's given the lower ids: a plan the planner may choose anyway, made certain. The race statements run as the database's owner for the same reason.
  - **The order is read back and asserted**, with the same `where id in (…)`, before each crossing and each round; a scene that does not read Y's first is built again another way, and the test stops if none does.
  - **The two `reserve()` races are over 40 units of Y and then one of X**, on products with a listing to clamp. With two units the old trigger's window (Y's product row taken, X's not yet asked for) was a few microseconds and a race almost never landed in it; now the old trigger works through 40 clamps with Y's row in hand.
  - **Proof, on this worktree's stack, the WHOLE file each time (24 Nov 2026).** With `main`'s row trigger put back (`units_clamp_product_counts`, the same body, MD5 `9bd013e2…`) and the statement triggers dropped: **7 of 23 failed**: both crossing tests with a real `deadlock detected`, both `reserve()` races in round 0 (`reserve()` answered `try_again`, which is how it reports a deadlock Postgres broke), the trigger-shape test, the audit-detail test, and the file's own deadlock count, **0 before, 8 after**. Restored (a fresh `supabase db reset`): the whole file inside the full suite on a fresh reset, 23 of 23, deadlock count unmoved. Along the way: the first red run, before the two later changes, had the crossing tests red and the two-unit races green, and a run on a fresh database could not build a "X read last" scene from row placement alone, which is why the statements now read by key.
- **S2:** a gate test for the new `try_again` in `review_catalog_request()`: a second product is linked to the entry and held at a gate, the review is seen waiting for the entry, the gate opens, the review answers `try_again` with nothing written (no approval, the entry still waiting, no event, no listing); sent again, both products are approved and no listing exists. Three shops.
- **N2:** `move_unit()` sets its marker (`started`) straight after the `one_move_per_transaction` check, before anything that can answer early. A second call in the same transaction is refused whatever the first answered (nothing to do, `stale`, `bookings_changed`, `try_again`), because the first one's locks are still held; the handler that turns a broken deadlock into `try_again` sets the marker again. `not_allowed` is answered before the check, with no lock. The test that pinned "a move that changed nothing can be sent again" now pins the opposite, with a new test for the three early answers.
- **N4:** wording. The guard checks that the transaction already **holds** every such unit's lock; it cannot check that they were taken sorted. Only `lock_units()` callers are meant to use the path, and it is not reachable through PostgREST. Plan §4.1 and §4.3, root `CLAUDE.md`, the PR description.
- **N5:** `one_unit_status_change` has a readable message (`FormErrors.one_unit_status_change`, en and th), through `dbErrorKey()` in `lib/fleet.ts`, which the unit forms and the gear actions (`products/actions.ts`) all use. The Thai is provisional, on `docs/platform/thai-review-products.md`.
- **N9:** `review_catalog_request()` has `lock_timeout = '6s'`; a test reads it.
- **N10:** the manager is in the direct-change refusal test (`use_move_unit`).

**Known issues and follow-ups**

- **N3 (recorded, no code): one statement over a retired and an active unit of one product takes that product's row twice, weaker first.** Bringing the retired unit back takes the row `for share` in `units_product_not_retired` (a before trigger); the active unit leaving then has the counts trigger take it `for no key update`. The same on `main` (the row trigger did the same). One row, raised inside one statement, by two functions: the static lock-strength test reads one function at a time and can't see it.
- **N6 (recorded, no code): `units_busy_on_delete` and `unit_blocks_guard` still spell the unit lock's key inline** (`x'1a01'`, `hashtext(id)`), where `lock_units()`, `units_guard` and `holds_unit_lock()` use `unit_lock_class()` and `unit_lock_key()`. A test holds the helpers equal to that formula. Convert each when a stage re-creates it (`unit_blocks_guard` in migration 5).
- **N7 (recorded, no code): a gap in coverage.** `availability.test.ts`' "a hold that has run out on a unit since moved to another product" used to force a unit across with the triggers off, leaving a run-out hold that still named the old product, and showed `reserve()` releasing it. That state can no longer be made, so the rewritten test moves the hold with the unit; `reserve()`'s tolerance of a run-out hold naming another product than its unit is no longer exercised by any test. It goes with `reserve()` itself in stage 2b (`reserve_core`).
- **The Moto Mangos tab's "waiting" line is corrected** (`Fleet.motoMangos.waiting`, the owner, 23 Nov 2026): it said the model "goes live once approved"; it now says that once it is approved the shop switches its listing on itself. English final; the Thai is provisional and on `docs/platform/thai-review-products.md` ("Phase 3, stage 1") with the old and new English, for Korn's check.
- `platform.moving_unit` and `platform.unit_status_change` are lock-order rules, not permissions: a session that can run SQL of its own (a console) can set them. Nothing reachable through the API can.
- `review_catalog_request()` can now answer `try_again` (a product linked to the entry between its two steps); the admin screen shows its usual "failed" line and the reviewer presses again.
- One `pg_sleep` is left in `tests/db`: `security-audit.test.ts` (from PR 57), not this stage's. **Removed 25 Nov 2026:** see "Test reliability: security-audit `pg_sleep`, file-lock under load".
- The stuck `product-extras.test.ts` process from 17 Nov 2026 was not running on this machine today.
- The Thai line above needs Korn's check.

**Before this goes to staging** (the owner's word; done 24 Nov 2026, see "On staging" above): staging must be at 69 of 69 with `main`'s bodies; the guard checks the five functions and stops with nothing changed if one differs. Afterwards: the triggers on `platform.units` are `units_counts_after_update` and `units_counts_after_delete` (statement level) and no `units_clamp_product_counts`; `app_uid()` and `app_role()` are executable by `authenticated` and `service_role` only; listings, units and products counts unchanged.

**Local set-up.** This worktree (`.claude/worktrees/phase-3-stage-1`) has its own stack, `Bike_Booking_phase3_s1`, on ports 634xx (API 63421, database 63422, shadow 63420, Studio 63423, mail 63424, analytics 63427, pooler 63429, inspector 63483), started with CI's service list; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. Another project's stack (on the default ports) was left alone; no older Mango Works stack was running.

**Next:** stage 2a, orders: tables, RLS, customers, settings (migration 2).

## Test reliability: security-audit `pg_sleep`, file-lock under load (branch `test/flake-fixes`, 25 Nov 2026)

Test code only: no migration, no app or SQL change.

**Follow-ups closed**

- **The last `pg_sleep` in `tests/db` is gone** (`security-audit.test.ts`, "a caller who will be refused takes no lock first", from PR 57). The holder kept a row `for update` for 3 seconds with `pg_sleep(3)`, the test slept 700 ms for it to start and timed the call: a refused call under 1.5 s, the owner's let-through call over 1.5 s. The holder now waits at a gate (`closedGate()`, `holding()` in `helpers.ts`, as in the ten files moved in stage 10) and the test looks instead of timing: a refused call has answered while the holder is still at its gate (`stillHolding()`); the owner's `delete_price_template()` is seen waiting for a lock (`seenWaitingForLock()`), has not answered while the gate is closed, and goes through once it is opened. Same 25 tests, same claims; the file sets `GATE_TIMEOUTS`. On this stack: 25 of 25, 48.7 s before, 24 to 25 s after (five runs in a row on a fresh reset, all green).
- **`tests/file-lock.test.ts` holds under load** (it failed once under load in PR 34). With a busy loop on every core it failed two ways:
  - "waits out a fresh lock … for the stale time and no longer" read 225 ms for a 300 ms stale time: the stopwatch started after the file was written, and the process was paused in between. It now measures from the file's own mtime, as the lock does.
  - "a holder that was taken over …" ran out of the 5-second default timeout: the worker was starved (a takeover that needs 300 ms took up to 1.3 s; no file-system error was seen in 200 tries). The file sets a 30-second test timeout.
  - The two "a live holder keeps it" tests use a 1-second stale time (heartbeat still 50 ms), so a stall of the shared event loop can't let the waiter take a live lock; the holder still outlives three stale times. `e2e/file-lock.ts` is unchanged.
  - **Runs** (`npx vitest run tests/file-lock.test.ts`, one at a time; "load" is one `node -e "for(;;){}"` per core, 8): before, 20 of 20 idle and 29 of 30 under load (one failure, the 225 ms one); after, 20 of 20 idle and 30 of 30 under load. The original fails rarely, so the counts alone prove little; both failures seen have a cause and a fix. The file now takes about 4 s, up from 2 s (the liveness test waits 3 s instead of 0.9 s).

**Local set-up.** Worktree `.claude/worktrees/test-flakes`, stack `Bike_Booking_test_flakes` on ports 639xx (API 63921, database 63922, shadow 63920, Studio 63923, mail 63924, analytics 63927, pooler 63929, inspector 63983), CI's service list; `supabase/config.toml` local only (`--skip-worktree`). The full database suite was not run here (CI runs it).

## Faster `wrappers.test.ts` sweep (branch `core/wrappers-test-speed`, 24 Nov 2026)

`packages/core/src/wrappers.test.ts`, the first time.ts test ("over 8939 instants…", 5.3 s and one timeout in a busy full run): the wrappers cost about 70 µs a call and it made four of them, plus four reference calls and four `toEqual`s, per instant. It now runs over 2,855 instants: every fourth of the grid (time of day and weekday still cycle through every value) plus, for every month from 2019 to 2035, the millisecond before Bangkok midnight, midnight and the millisecond after (so every month end, year end and the four leap days are hit on purpose, not by chance), plus the eight named edge instants. Same four properties. That test went from 1.9 to 2.7 s to 1.0 to 1.4 s back to back on the same machine; the other tests in the file still take 1 to 2 s each and are the next to look at if it flakes again. No timeout raised, source untouched.

## Faster "totals never fall" tests (branch `core/discounts-test-speed`, 24 Nov 2026)

`packages/core/src/discounts.test.ts`: the six "totals never fall" tests timed out at 5 s on a busy machine (each priced 2,418 quotes, and `decideDiscounts` plus `quote` per quote was the cost). They now price every day to 70, every tenth day after, and days 365, 366 and 400, with the lines built once per start date instead of once per play: same properties, same start dates; the file went from 42 s (4 timeouts) to 13 s, each of those tests from 4 to 9 s down to 1 to 2 s. No timeout raised; `packages/core` source untouched. Separately seen, not fixed: `wrappers.test.ts` "over 8939 instants" took 5.3 s and timed out once in a full run on the same busy machine.

## Neon spike (branch `spike/neon`, 23 to 24 Nov 2026)

Stage 1 of `docs/platform/neon-move-plan.md` (§7.1) is done. **Decision: Go (Mark, 23 Nov 2026).**

- **Write-up:** `docs/platform/neon-spike.md`. All eight rows have a number or a yes or no. Seven pass; row 2's reading on the always-on compute after a whole night was not clean, so stage 11 watches the first request of the morning.
- **To fold into `neon-move-plan.md` (a separate PR):** the write-up's 18 points under "What the plan got wrong, or did not foresee". The ones that change the stages: Neon's `auth` schema is closed to us, so stage 2's baseline needs our own "who is calling" functions and users table from the start; the Data API's schema cache must be refreshed after every migration run; `.single()` returns no error for zero or many rows (35 call sites in the apps); a request with no token is refused, so the signed-out path needs a signed `role: anon` token; staging on Neon Free cannot run the minute sweep.
- **Spike code:** not on `main`. It is kept at the tag `archive/neon-spike-2026-11` (`spike/neon/`).
- **Clean-up:** the Launch project and the organisation "Mango Works spike" are deleted (23 Nov 2026 US time). The rest is in hand: the Free project, the API keys, the Netlify site, the LINE channel, the Google Cloud project and the local files. Staging is as it was (91 tables, 4,487 rows before and after); live was never touched.

## Neon plan updated after the spike (branch `docs/neon-plan-update`, 23 Nov 2026)

Docs only. `docs/platform/neon-move-plan.md` §7.1 marked done (Go, Mark, 23 Nov 2026) and the spike's 18 points folded into the stages (§7.0 says where each went). New stage 4a: a one-row wrapper in `packages/db` for the 35 `.single()` calls, a separate PR before the move. Root CLAUDE.md's "Not tied to Supabase" gained the rules that follow (no `.single()`/`.maybeSingle()` outside `packages/db` once the wrapper lands; nothing relies on the `auth` schema; no role-level settings; no branching on error text). Open before stage 2: the migration tool, our own users table, the anon token (plan §8).

## Price check: compact layout (branch `platform/price-check-compact`, 20 Nov 2026)

**No migration; what the screen calculates is unchanged.** The owner's feedback (20 Nov 2026): "much more consolidated", the top card repeated much of the bottom one, the long list of products was inconvenient; "simple to use, easy to understand. A compact price checker."

- **One card** (`app/[tenant]/new-order/page.tsx`): pickup, return, location (when there are several) and **Booked from** as a small select (default "The counter") on top; one search box with a **Check** button; one product's answer under it; the "only a check" line at the foot. The list of every product and the separate "Check a price" card with its own date boxes are gone.
- **The search** (`new-order/search.tsx`, a combobox): matches a product by name, kind or category (`matchOptions()` in `lib/new-order.ts`, pure and tested); picking one sends the GET form with `product`. Before the scripts start, or on Enter with nothing picked, the text goes as `q` and the page opens the one match or lists the matches as links. Products with nothing at the location are still left out (a service always shows). The last five products looked at are quick chips, kept in this browser's localStorage per shop (`recentAfter()`, `readRecent()`).
- **The answer**: name, kind · category, "N of M free" (red only at 0) and the refusal in red, all unchanged rules and messages. For owners, managers and staff, `CheckPrice` in a new `compact` mode: priced for the card's dates (no date boxes, no days/dates switch), the breakdown, coupon box and returning-customer tick, with quantity and extras folded under "Quantity and extras". The Pricing tab's `CheckPrice` is unchanged. Mechanics and drivers: the count only; `getPricingInputs()` is never called for them, and the browser test checks the server's response holds none of the price part.
- **Reads:** the same as before (`getPriceCheckReads()` for every product, then `answersFor()`); `getPriceCheckProducts()` also reads `vehicle_type` and `categories` for the search.
- **Strings:** gone `NewOrder.intro`, `channelHelp`, `results`, `seePrice`; new `NewOrder.search`, `searchPlaceholder`, `noMatch`, `recent`, `pickHint`, `pickHintCounts`, `Pricing.check.more`, `moreQuantity`; `nothingBooked` shortened. Thai in `docs/platform/thai-review-products.md` (new section). Help: `docs/help/en/price-check/price-check.md` rewritten for the new steps.
- **Tests:** `lib/new-order.test.ts` (search ranking, recent list); `e2e/new-order.spec.ts` rewritten, 12 tests at 375 px and 1280 px, all passing locally, including no sideways scroll at 375 px and the mechanic/driver server-response check. `products-stage-d5`/`d6` (the Pricing tab's Check a price) pass; two d5 tests timed out once on phone under load in a combined run and passed alone.
- **Local set-up.** This worktree has its own stack, `Bike_Booking_pricecheck` on ports 6382x, started with CI's service list; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. Other stacks were left running.

## Neon move: assessment, decisions and plan (branch `docs/neon-move-plan`, 19 Nov 2026)

**Docs only: no code, migration or test changed; nothing run against staging or live.** Written from `main` at `d458717`.

- **`docs/platform/neon-move-plan.md`**: every Supabase dependency counted, what Neon offers for each (checked against the vendors' pages on 19 Nov 2026, cited), the RLS pattern and its pitfalls, the test harness, cost at three sizes, the assessment's recommendation, Mark's decisions, the staged plan with the spike first, and what is still open.
- **The assessment recommended staying** (the move is about 12 to 15 PRs and saves roughly nothing a month). Its cost and risk findings are kept in the document as written.
- **Mark decided on 19 Nov 2026 to move, if the spike passes.** The twelve decisions are in the document under its Summary. In short:
  - **Full move to Neon after Phase 3, before 3M and before BSR goes live.** Never a part move that keeps Supabase Auth.
  - **A spike comes first, as its own stage, with a go or no-go for Mark.** It measures latency from Netlify functions against today's Supabase, cold start, a `service_role` that bypasses RLS, the Data API's timeouts and RPC handling (the gate tests' `lock_timeout` behaviour included), LINE and Google through Better Auth, and pg_cron running the minute sweep. No meaningful performance loss on live, or the move stops.
  - **Live: Neon Launch, always on, Singapore, no scale-to-zero, 7-day restore window.** Staging: a Neon Free project that may scale to zero, with no scheduled hold sweep. Trial projects: a Neon Free organisation, from now.
  - Calls through the Neon Data API (fallback: PostgREST run by us in Singapore; if that fails too, no-go). Sign-in by Better Auth in the apps. Jobs on pg_cron. Migration tool decided after the spike.
  - **Phase 3 adds our own "who is calling" functions from stage 1** (sent to the Phase 3 plan).
- **Root `CLAUDE.md`:** the "Not tied to Supabase" section now states the decision, keeps the four rules, adds two (who is calling is read in our own functions; database jobs only queue), and has a "do not start using" list. **`docs/platform/SPEC.md`:** tech stack rows, build order (… 3 → Neon move → 3M …), Hosting and data, change request 51, one open decision.
- **Twelve stages**, each with its model and a rollback (document §7.5): 0 caller functions inside Phase 3; 1 spike; 2 baseline, roles and local stack; 3 sign-in helper on Supabase; 4 Better Auth; 5 data path; 6 public listing images to R2; 7 jobs; 8 Neon projects, staging's move and the rehearsal; 9 cutover of live; 10 clean-up after 30 days; 11 go-live preparation (Netlify Pro, functions to Singapore). `main` stays able to run on Supabase until the cutover: each stage adds the Neon side behind a switch.
- **Functions run in US East** (Netlify's default, `cmh`; choosing a region needs Netlify Pro), so today every call crosses to Singapore and back. **Netlify Pro is not taken now (Mark, 19 Nov 2026): it is a final step of the build, just before go-live, when the functions move to Singapore** (the plan's stage 11; SPEC's "go-live preparation"). The spike compares Neon and Supabase from US East, both measured the same way; absolute latencies will drop once functions are in Singapore.
- **Mark's answers, 19 Nov 2026:** the line for "no meaningful performance loss" is 10% or 20 ms on median and 95th percentile, whichever is larger; the spike may read and write a throwaway shop on staging and must remove it afterwards; staff 2FA is built after the move, on Better Auth (noted against Phase 11 in SPEC); the `.from()`/`.rpc()`/`.schema()` rule stays in CLAUDE.md.
- **Still open** (document §8): the migration tool, decided after the spike; later, whether staging stays on Neon Free and whether live needs the Scale plan.
- **Not checked:** either vendor's incident history; the hosted project's dashboard (the send-email hook is not in the repo); two Neon behaviours that only a spike can show (a SQL-made role bypassing RLS; role settings after the Data API switches role).

## Phase 1b: plan only (branch `platform/phase-1b-plan`, 19 Nov 2026)

**No code, no migration, no test.** The plan is `docs/phase-1b-plan.md`, **draft 2**, written from `main` at `d458717`, PR 51's branch (`record_renewal()`) and the Phase 3 plan, draft 2. Draft 1 put fifteen questions to Mark; **he answered all fifteen on 19 Nov 2026** and they are in the plan's §6.

- **Already built in 1a** (plan §1.2): renewal records and costs, reminder settings, the hourly reminder queue, dashboard renewal items, downtime blocks, `units.notes`, one current odometer value. **Not built, though the spec listed them:** `track_maintenance_costs`, `avg_daily_km`, keys.
- **Decided, 19 Nov 2026:**
  - What is due is worked out on read; an hourly job only for messages and follow-ups. Intervals in km and/or days or calendar months. Counting starts the day the schedule is saved, with an optional "last done" per vehicle and task.
  - **Only a task marked "block when overdue" blocks a pickup**, with an override by owners and managers, and by staff behind a new staff permission (off). The tag users see is "Service due". Availability never depends on service state.
  - **Expired renewals never block a pickup.** Reminders only, plus a warning at check-out.
  - Standard cost per task only when no parts or labour cost is typed. Cost tracking off keeps saved costs, hidden. Job costs: owners, managers, mechanics; staff behind a second new staff permission (off); drivers never.
  - Key numbers, IMEI and SIM: everyone except drivers. No `registration` renewal kind. Average km per day is an estimate on the vehicle page and drives nothing. Service messages (Phase 6) default to staff, mechanics and owners.
  - "Remove for good": a unit status, `removed`; everything is kept, hidden; a product whose vehicles are all removed can be removed too.
- **No files on the platform (decision 10). This reverses the 10 Nov 2026 review decision that deferred the Google Drive option until after Gate B.** The storage module, receipt photos and renewal documents leave Phase 1b. A new, separate stage, **"Shop file storage (Google Drive)", comes before Phase 4**: each shop connects its own Drive, the platform keeps only a file id per file, one module serves 1b receipts, renewal documents, Phase 4 passports and licences and Phase 5 inspection photos, and a shop with no connected Drive can't attach files. Outline in the plan's §7; **its design is still to be written (Fable)**, and Phase 4 can't start without it.
- **`docs/platform/SPEC.md` corrected in this PR:** expired renewals as reminders; a lower odometer reading confirmed and audited (the Vehicle record line still said "manager override"); the `unit_renewals` kind list; file storage in the shop's Drive (Tech stack, Data model, Customers and KYC, Review decisions, Phase 4's build line, change requests 49 and 50).
- **Lock order:** no new advisory-lock class; the new rows sit inside class 3.9 of the Phase 3 plan's §4.2. A function holding a unit's lock takes the unit's row without waiting. **For the Phase 5 plan:** check-out and check-in write the odometer inside `pick_up` and `return_rental`, so there the unit's row is taken `for no key update nowait` (plan §2.7, rule 3).
- **Ten new tables, eight migrations, eleven stages**; seven Fable builds, four Opus with a Fable check or review. The plan re-creates five Phase 3 objects (`units_guard`, `move_unit()`, `staff_may()`, `save_staff_permissions()`, `pickup_blockers()`), each behind an MD5 guard.

## Phase 3: plan draft, for a Fable critique (branch `platform/phase-3-plan-draft`, 19 Nov 2026)

**No code and no migration. Not approved.** The draft is `docs/phase-3-plan.md`, written from `main` at `b9e0b33`, assuming PR 51 (Phase 2 stage 10) and Phase 2 stage 11 merge first.

- **Shape:** orders, rentals, billed-period lines and charges on top of Phase 2's `reservations` (Q1); `booking_id` becomes the order's id; one vehicle per rental (Q2); a charge is one `quote()` call and what a payment pays.
- **Eight migrations, twelve stages.** Stage 1 fixes stage 10's "two bikes swapping models" deadlock and states one global lock order for Phase 3 (plan §4).
- **Found while planning:** the Phase 2 rule that online bookings reach `reserve()` only through `bookOnline()` in `apps/platform/lib` can't serve the marketplace app at 3M (an app may not import from another app). Plan Q15.
- **16 open decisions** in §11, each with a recommendation. Nothing in the spec, INTEGRATION or the root `CLAUDE.md` is changed; §13 lists what each will need.

**Draft 2 (19 Nov 2026), after Fable's critique ("needs a second draft") and Mark's 25 decisions.** Written against `main` plus PR 51's branch (migration 6). Every critique item (M1–M8, S1–S10, minor, scope) is applied; plan §14 lists each with the section it changed, §11.1 the decisions.

- `reserve_core` takes the order and its rentals and inserts them inside the lock order; `platform.reserve()` is dropped and Phase 2's tests are ported to `create_order` (stage 2b). Line cap 200.
- Every order function reads unlocked, takes its advisory locks from the order's reservations, locks the order row, reads again (`try_again` if anything moved), and settles a run-out hold first.
- Intent status stored; reserved, picked up, returned and mixed derived. Shortage, at risk and completed rentals computed, not stored.
- Payments ledger and append-only allocations with VAT per payment (`paymentVat`); balance independent of allocation; staff permissions as six shop settings checked in the database.
- **Thirteen stages, nine migrations**; stage 1 makes `move_unit()` the only way a vehicle changes product and turns the counts trigger statement-level (the stage 10 deadlock and the multi-row crossing).
- **"Remove for good" (deleting a vehicle that has bookings, 12 Nov proposal) moved from Phase 3 to Phase 1b.**
- **Open points settled the same day** (decisions 23 replaced, 26 to 31): the Moto Mangos fee is 10% of everything booked through Moto Mangos (rental after discounts, paid extras, delivery; never the deposit) for the whole booked length, corrected in `docs/platform/SPEC.md`, `docs/INTEGRATION.md` and `docs/marketplace/SPEC.md`, with the `fees.ts` changes listed for Phase 8 (plan §7.3); invoice VAT once on each payment's total; emails off in Phase 3; overbooked vehicle rentals accepted; extras on long rentals; stage 7 on Opus with a Fable review. **Still open:** the fee's receipt (not a tax invoice), to confirm with Korn before Phase 8; whether the fee keeps its "never more than the base" ceiling.
- **Fable's re-check of draft 2 ("fix these first", 19 Nov 2026): 16 plan-text fixes applied, design unchanged** (plan §14, "Re-check 1" to "16"). Decision 32: the Moto Mangos fee is never more than its base, now in SPEC, INTEGRATION and the marketplace SPEC; INTEGRATION §3.12 has `createBooking` return the fee base, with no fee passed in. **Still open:** the fee receipt, to confirm with Korn before Phase 8.
- **Ledger changes from the payments design (PR 56 §10), decided 19 Nov 2026 as decisions 33 to 42** (plan §6.4, §11.1, §14): overpayment refused for staff entry only; refunds name their payment; reversals and chargebacks; a card hold is not money; deposits never in the balance, once per rental, with their own status, never converted between hold and charge; a negative `marketplace_fee` line on Moto Mangos orders; provider rows unique with a `source`; ledger cores and staff wrappers; room for card, PromptPay, `cancellation_fee` and `withholding`; VAT on deposits a shop setting pending Korn (K3). All in stage 3 / migration 4 bar two kind values (migration 2) and the deposit status read and screen (stages 7, 9). **Clash noted for PR 56:** its §3.6 offers to turn an expiring hold into a charged deposit, which decision 37 rules out.
- **Open points of draft 2 as first written** (plan §11.2, since settled): the Moto Mangos fee base in decision 23 differs from SPEC, INTEGRATION, the marketplace SPEC and `fees.ts` on the 30-day cap, promotions, VAT, the per-currency minimum, and the spec's old "Connect platform fee" line; when the sending domain is verified; two VAT questions for Korn; overbooked vehicle rentals; time-priced extras on long rentals.

## Security fixes from the 19 Nov audit (branch `security/audit-fixes-2026-11`, 19 Nov 2026)

Fixes for the findings of the security audit of `main` at `d458717`. Two migrations, kept apart on purpose: `20261120000100_marketplace_security_audit.sql` (public schema only) and `20261120000200_platform_security_audit.sql` (platform schema only). Both are timestamped after PR 51's `20261119000100` and need nothing from it. Every fix has a test that failed before it.

**Live stays untouched by decision; M1 remains open on live until the marketplace moves onto the platform (3M) or the Neon cutover, whichever comes first, when this migration applies with the rest.** (Mark, 19 Nov 2026: neither migration is pushed to live; both are in the PR for local and staging.) **The code fixes (M2, M3, M6 and the lows) reach live with the next publish**, when `main` is merged into `release`.

**H1 is closed.** Supabase Auth's "Confirm email" is on in both live and staging, and anonymous sign-ins are off (checked by Mark, 19 Nov 2026). The Neon move plan's Better Auth stage now says email verification must be required there too (branch `docs/neon-move-plan`).

**On staging since 23 Nov 2026; not on live.** Both migrations pushed to staging, 69/69. They were pushed to staging (`mango-works-staging`, `qafhmdxsodeqkeznafaq`) at about 11:10 UTC, from `main` at `dd9bada`, with `supabase db push --db-url` (never `--linked`). Live (`mfaqydyoweerlqsgwnay`) was not touched.

- **Checks before** (`docs/runbook/pr57-staging-checks.sql` as corrected in PR 68, read-only): 67 migrations on record, newest `20261119000100`; the md5 guard "ok" on all ten functions; the policy to drop was there and none of the six new function names or twelve trigger names was taken; section 3b listed no stored map link or photo the new rule would refuse. The dry run listed exactly the two, in order.
- **Checks after:** 69 on record, newest `20261120000200`. The before-and-after diff matched the script's expected-differences list and held nothing else; its changed lines were the same as on a fresh local database (reset to `20261119000100` plus both seeds, then the two migrations), apart from the value of the `public` policy fingerprint, which is each database's own. Row counts, the demo data and the audit log: no difference.
- **Smoke test through the API, read-only** (nothing written). As `staff@bsr.demo.test`: BSR's 25 products and its location load, `availability()` answers for five products, `pricing_inputs()` (the price check) and `booking_inputs()` answer. Anonymous: `bookings` with `select=*` or a Stripe column is refused (`42501`), a granted column answers no rows, the `platform` schema is refused; `station_list()` (182), `search_offers()`, `model_offer()`, `rental_price()`, `longest_walkin()` and `shop_stats()` answer, and `shop_numbers_readable()` is refused. As `owner@big.demo.test` (not a member of BSR): 9 products and 150 units of their own, none of BSR's products, units, reservations, coupons, memberships, audit rows or price lists; `availability()` for BSR answers `not_allowed` and `pricing_inputs()` answers empty. The platform's staging site answered 200.
- **Not covered:** staging holds no Moto Mangos shop or bike model (0 rows each), so the public shop and search reads answered empty and the re-created functions were called with an id that does not exist. No browser run.

**Marketplace and shared**

- **M1, shop members.** The policy "Owners add team members" let an owner insert a membership for any user id with any role, and the teammates policy then showed that user's profile. The policy is dropped and `insert` on `public.shop_members` is revoked from `anon` and `authenticated`. `create_shop()` and `accept_shop_invite()` still add members (tested). **Not on live** (see above).
- **M2, open redirect.** `safeNextPath()` in both apps kept `"/\t/evil.example"` (a browser drops the tab and reads `//evil.example`). It now keeps a value only when it starts with `/`, holds no control character or backslash, and `new URL(next, "http://x").origin` is still `http://x`. **Review fix (21 Nov 2026):** that origin check could not see a scheme-relative value naming the base host itself (`//x`, `//x/phish`, `//x:80/a`, `//evil.com@x/`, `//user:pw@x/a` all came back unchanged, and a browser leaves the site for each). A value that starts with two slashes, forward or back, with or without white space before them, is now refused in the first line, before the origin check. **Second re-check (21 Nov 2026): dot segments.** `/.//evil.example/`, `/x/..//evil.example/a`, `/%2e%2e//evil.example/` and `/.///evil.example/` were kept: the URL parser folds the dot segment away, the path becomes `//evil.example/`, and `redirect()` goes to another host (`/login?next=/.//evil.example/` on the platform). A value whose resolved pathname starts with two slashes is now refused, and **what is returned is the resolved address** (pathname, query, fragment), not the text that came in, so the redirect goes to exactly what was checked (`/a/../b` comes back as `/b`). A table of 36 attack strings in each app.
- **M3, Google reviews.** `/api/google-reviews/[shopId]` now calls `overLimit(request)` before anything else (60 calls a minute per caller, shared with place search). The limiter's key is Netlify's `x-nf-client-connection-ip` only; `x-forwarded-for` is never read (the caller writes it). With no Netlify header (local, another host) every caller shares one budget. **The limiter is in memory, so it is per server instance:** on Netlify each function instance counts by itself and instances come and go, so it slows one caller down and is not a hard cap. The hard cap on spend is the quota on the key in Google Cloud.
  - **No cache, by decision (Mark, 20 Nov 2026).** SPEC (Google rating and reviews) says rating and reviews are fetched from Google when the page is shown, because Google doesn't allow storing them. The response stays `no-store`; the rate limit stays.
- **M6, security headers** on both sites (`next.config.ts` › `headers()`, from `lib/security-headers.ts` in each app): `X-Frame-Options: DENY` and an enforced `Content-Security-Policy: frame-ancestors 'none'` (that one directive only); `X-Content-Type-Options: nosniff`; `Referrer-Policy: strict-origin-when-cross-origin`; `Strict-Transport-Security: max-age=31536000` (this host only: no `includeSubDomains`, no `preload`, until that is decided for the whole domain). **The full CSP is report-only** (`Content-Security-Policy-Report-Only`): it has no nonces, so `script-src` allows `'unsafe-inline'` (Next.js writes inline scripts into every page). It has no reporting endpoint: violations show in the browser's console. Enforcing it, and nonces, come after it has run clean on staging and live.
  - **What it reports today (20 Nov 2026, built apps on localhost, Playwright's Chromium, 375 px and 1280 px):** platform, 22 pages signed in as BSR's owner (every tab, products, a product, New product, fleet, a vehicle, stickers, import, locations, team, every settings page, the camera scanner, the service worker, `offline.html`): **one kind only**, zod's `new Function("")` feature check (`allowsEval`) on a product, New product and a vehicle. It is inside a try/catch and zod falls back without it, so enforcing would change nothing; `z.config({ jitless: true })` in the browser bundle silences it, and should be set before the policy is enforced. Marketplace, 9 pages (home, search with and without a place, a shop in English and Japanese, a bike, sign-in, account, privacy) with Google Maps' loader running on a placeholder key: **nothing**. Google's script, data requests and images came from `maps.googleapis.com` and `maps.gstatic.com`, all allowed. Not seen locally: map tiles and Google's fonts (the placeholder key stops Google first), the Places autocomplete widget, Sentry (no DSN locally), and Stripe, which Phase 4 must add to `script-src`, `connect-src` and `frame-src`. Watch the console on the deploy preview with the real key.
  - **`'unsafe-eval'` / `'wasm-unsafe-eval'` (24 Nov 2026, for Mark to decide):** `docs/platform/csp-decision.md`. Production builds of both apps need neither (only zod's optional probe and Sentry's `WebAssembly` name check turn up); recommendation is to keep both out of production in both apps (dev keeps `'unsafe-eval'`), after a Maps check on the marketplace preview with the real key, and to add a report endpoint, zod `jitless` and nonces before enforcing.
- **auth/confirm** (both apps) verifies only `email` and `magiclink` links; any other `type` goes back to sign-in without Supabase being asked.
- **Search functions** (`rental_price`, `model_offer`, `longest_walkin`, `shop_stats`) answer when the shop is live, or the caller is a member of it, or the caller is the server; anyone else gets what an unknown id gets. `longest_walkin()` looks no further than 90 days whatever it is asked (100000 ran to the statement timeout) and answers 0 for a model that is missing or not readable (it answered the limit). Not changed: `model_offer()` still accepts any date range (one row per day of it, ended by the API's statement timeout).
- **A shop's map link and photos.** `maps_url` must be an https address, with no user part and no port, on a host that is exactly one of eight named ones (**review fix, 21 Nov 2026: an allow-list, no pattern for country domains**): `www.google.com`, `google.com`, `maps.google.com`, `www.google.co.th`, `google.co.th`, `maps.google.co.th`, `maps.app.goo.gl`, `goo.gl`. On the Google hosts the path is `/maps` or under `/maps/` (never `/url`, Google's redirect); on `goo.gl` under `/maps/`; on `maps.app.goo.gl` anything. No `..`, `%2e` or `%2E` in the path; no backslash, white space or control character anywhere; at most 500 characters. **Second re-check (21 Nov 2026): the two sides now refuse the same characters and count the same length.** The trigger used `[[:space:]]` and `[[:cntrl:]]`, which follow the database's locale and do not hold the byte-order mark U+FEFF, so it kept a link with one inside that the app refuses; it now lists by code point what JavaScript's `\s` and `\p{Cc}` match (85 code points; the two patterns were compared over every Unicode code point on the local database and agree). The app counted the 500 in UTF-16 units and the database in characters, so a 500-character link with an emoji was kept by the trigger and refused by the app; the app now counts code points (`Array.from(link).length`), as `char_length()` does. The first version matched by pattern, and the trigger kept `https://www.google.com/maps/../url?q=…` and `https://maps.google.com/url?q=…`. **Two more kinds of link are kept, each in one narrow form matched against the whole text (21 Nov 2026):** a g.co short share link (`https://g.co/kgs/` and one name of letters, digits, `_` and `-`, nothing after it) and a classic business-listing link (`maps.google.com`, `www.google.com` or `google.com`, no path or `/` alone, then `?cid=` and 1 to 25 digits, no other parameter, no fragment). **Not kept:** anything else on `g.co`, `maps.google.com` links outside `/maps` that are not `?cid=` alone, and every other country's Google domain. The app (`safeMapsUrl()`) and the trigger hold the same rule, kept together by one table of cases (`apps/marketplace/lib/maps-url.cases.ts`: 22 kept, 76 refused) that both the app test and the database test run. The demo seed has no row the rule would refuse; section 3b of `docs/runbook/pr57-staging-checks.sql` lists staging's. A photo is a path, never an address: `/images/<file>` or a file in the row's own folder. Checked in the app (`lib/maps-url.ts`, `lib/photos.ts`: a stored `//host/x` used to be returned as it stood) and in the database by a trigger that looks only at a value being changed, so a row holding something older can still have its other columns saved. A Google domain such as `google.de` is refused by this rule; add its hosts to both lists (and a case to the table) when a market needs it.
- **Leftover grants on the public tables (review fix, 21 Nov 2026).** `anon` and `authenticated` held `truncate`, `references` and `trigger` on every `public` table (24 of 24 locally) from the old default grants. The marketplace migration revokes the three on every table in `public`; `select`, `insert`, `update` and `delete` are untouched (`shop_members` keeps `delete`), and the service role keeps its own. A database test asserts neither role holds any of the three on any public table. Nothing in either app or its tests used them.
- **Marketplace admin.** `requireAdmin()` reads `ADMIN_EMAILS` on every call: an admin no longer listed gets the 404 and loses the role then, not at their next sign-in.
- **Last owner of a marketplace shop.** `protect_last_owner()` takes the shop's row (`for no key update`) before it counts, so two owners removing each other at once take turns and one stays.
- **A booking's Stripe ids** (`stripe_customer_id`, `stripe_payment_method_id`): the spec gives the shop the customer's name, contact, dates, amount and code, not these. No signed-in user reads them now (column grants on `public.bookings`; the server reads everything). **`select("*")` on `bookings` is refused for signed-in users from now on, and a column added later needs its own grant.**
  - **Noted, not narrowed:** shop members read the full profile row of anyone who has a booking with them, declined and expired requests included ("Members read profiles of their shop's customers"). The spec says the shop sees the customer's "name, contact" on a booking and does not say what it sees after declining. **Mark, 20 Nov 2026: decided in Phase 4's customer design** (what a shop sees of a customer after declining a request, or after one expires). Until then the policy stays as it is.
- **Old redirect pages** (`/[tenant]/fleet/models/new` and `/[id]`): membership is checked first, the id must be an id, and the destination is built from the shop the membership names.
- **CI:** `permissions: contents: read`, and every action pinned to a commit (`apps/platform/tests/ci-workflow.test.ts` fails if either slips).
- **`cn` 0.5.0: kept, by decision (Mark, 20 Nov 2026).** It is not a one-line helper: it is shadcn-ui's own package (`github.com/shadcn-ui/cn`), a compiled replacement for clsx + tailwind-merge, and every component relies on its merging of conflicting Tailwind classes. A few local lines would change how components look; a faithful replacement would add `clsx` and `tailwind-merge`.

**Platform**

- **M5, the audit log.** `update`, `delete`, `truncate`, `references` and `trigger` on `platform.audit_events` are revoked from every role but the owner (the service role keeps `select` and `insert`). Two triggers refuse update, delete and truncate whoever asks (`audit_events_are_kept`), with one change let through: `actor` emptied and nothing else, which is what deleting a user's account does. `truncate` is revoked on every platform table. `price_template_days`, `price_rule_products`, `coupon_products` and `product_extras` have audit triggers (rows recorded under the table's own name, so the History screens read what they read before). **Audit volume of a price list save (corrected 21 Nov 2026):** `write_template_days()` deletes every day row of the list and inserts them all again, so each save writes about two audit rows per day row (a delete and an insert: about 60 for a 30-day list), for the days that did not change as well as those that did. Follow-up, in `docs/phase-3-plan.md` §5.3: write only the day rows that changed.
  - **A shop with audit rows can't be hard-deleted** (the delete would take its log). The test helpers remove a test's tenant as the local superuser, audit rows first with the triggers off for that statement (`session_replication_role`). **When PR 51 and this branch meet, `deleteTenant()` in both `tests/db/helpers.ts` files conflicts:** keep PR 51's version and add the two `set local session_replication_role` lines around its `delete from platform.audit_events`.
  - **Phase 4** (audit retention) and **Phase 11** (closing a shop) will need a deliberate way past these triggers, run by the database's owner.
- **Check before lock.** `save_listing()`, `save_product_pricing()`, `delete_price_template()` and `submit_product_to_catalog()` read the row unlocked, check the caller, and only then take the lock they took before. The lock order is unchanged. Bodies are main's with only that change:

| Function | md5 before | md5 after |
| --- | --- | --- |
| `platform.save_listing(uuid, jsonb)` | `1f5e5ac5fe92d0d7a4facf2ea1230cfc` | `9ecb770e0b5067baeb4fbbe78f33bfd4` |
| `platform.save_product_pricing(uuid, jsonb)` | `5e219d230c2981fd397353399bccd261` | `2e48043424ae349b50484d4ceff55aab` |
| `platform.delete_price_template(uuid)` | `5bd3763de4ff775e12e4b40e9ccf4477` | `81104426463ae1a80a0426b924e526c1` |
| `platform.submit_product_to_catalog(…)` | `d23b15e11893b605218a02df82b6bba5` | `af7d788f4cea1444ffe734f759e18cee` |
| `platform_private.units_guard()` | `9ecef4280ebf4c019a053d3addd14df4` | `c58ae1d2ab6f913ac4d294fec4d2a3de` |

  The marketplace migration guards its five the same way (`rental_price`, `model_offer`, `longest_walkin`, `shop_stats`, `protect_last_owner`).
- **`tenant_id` is fixed** on `platform.locations`, `platform.products` and `platform.price_templates` (a trigger: `tenant_is_fixed`). The price list is there because the check-before-lock in `delete_price_template()` relies on it.
- **`units_guard`:** a lost gear unit's problem line is changed by direct update only by whoever may mark a unit lost (owners, managers, staff), as in `update_unit_problem()`. A mechanic still edits a unit in repair.
- **`saveExtras`** checks the role in the app as well (`canExtras`).
- **A shop's last owner** can't go by a row delete or a direct role change (`memberships_keep_an_owner`), so the only owner's user account can't be deleted until someone else is an owner. It takes the shop's row without waiting (55P03 if a team change holds it). Who inherits a shop when its owner asks to be erased is Phase 11.
- **`execute` on `platform_private.audit()` stays with `authenticated`, by decision (Mark, 20 Nov 2026).** Eight functions run as their caller and call it (`change_listing_entry`, `disconnect_listing`, `import_fleet`, `report_gear_problem`, `reset_product_order`, `resolve_unit_problem`, `set_stock_quantity`, `update_unit_problem`): the revoke would break all of them. The function is not reachable through the API (its schema is not exposed) and it already refuses a tenant its caller is not in (20261111000800). Closing it would mean making those eight run as their owner with their own role checks.

**For Phase 4 (customer design)**

- **What a shop sees of a customer after declining a request** (or after it expires): today shop members read the customer's whole profile row ("Members read profiles of their shop's customers" counts any booking, declined and expired included). Phase 4's customer design decides it, and the policy follows (Mark, 20 Nov 2026).

**For Phase 3 (noted, not fixed)**

- **M4: `reserve()` trusts the coupon amount it is sent** and does not check again, in the database, the coupon's dates, channel, product scope, minimum days or minimum spend (it re-reads only what a save or another booking can have changed: switched off, archived, the currency, "Accept coupons", the uses). **Phase 3's `create_order` must recompute the amount and recheck every coupon rule under the coupon's row.**
- **`bookOnline()`:** its Phase 3 caller must take the tenant from the server (the booking page's address or the listing), never from the request body; rate-limit; and give one public reason for every refusal.
- **Hosted settings to check before each go-live:** Auth "Confirm email" on (on in live and staging, 19 Nov 2026) and anonymous sign-ins off; the redirect allow-list; the exposed schemas; table privileges on live and on staging (the default grants on older `public` tables included `truncate`, `references` and `trigger` for `anon` and `authenticated`: not reachable through the API, and revoked by this branch's marketplace migration, which is not on live: see "Leftover grants" above).

**npm audit** (`npm audit --package-lock-only`, root): before, 13 (1 high, 12 moderate). `npm audit fix` without `--force` fixed 9, the high one (`body-parser`) among them. Left: 4 moderate, one chain (`minimatch` ← `@ts-morph/common` ← `ts-morph` ← `shadcn`), whose only fix offered is `shadcn@1.0.0`, a breaking downgrade of a build-time tool.

**Review fixes, 21 Nov 2026** (an independent review of this PR; `origin/main` at `48f0f43` merged in first, a merge commit). Besides the items marked "review fix" above: the `marketplace-db` CI job that came from `main` has its three actions pinned to commits; two database tests were added for paths that had none (`price_templates.tenant_id` is fixed, on a price list the test makes itself; a sole owner's membership can't be demoted by a direct update, nor deleted), each seen to fail with its trigger dropped; and the reviewer's read-only staging checks are in `docs/runbook/pr57-staging-checks.sql`, run before and after the two migrations on a fresh local reset plus both seeds, with the outputs differing only as the list at its bottom says. Both migrations were edited in place: they are on no remote database.

- **After the second re-check (21 Nov 2026: dot segments in the redirect, the byte-order mark and the length unit in the map link rule)**, `origin/main` at `ce0b686` merged in first (a merge commit; PRs 61 and 56, docs only; one conflict, in this file, both sides kept), then a fresh `supabase db reset` (69 migrations) plus both seeds, one suite at a time: typecheck and lint clean; unit tests marketplace 370, platform 713, core 720; marketplace database suite **188 of 188**; platform database suite **718 passed, 1 skipped (719)**; browser tests, the sign-in and redirect specs only: platform `foundations.spec.ts` 22 of 22 (phone and desktop), marketplace `auth.spec.ts` 4 passed, 3 skipped (the hidden vendor screens). Red first: the redirect test 5 of 39 in each app (the four dot-segment strings and the resolved-path test; the backslash string was already refused); the map link app test 1 of 99 (500 characters with an emoji); the map link database test 1 of 101 (a byte-order mark in the middle; at the start and the end the rest of the rule already refused it, and the non-breaking space and the line separator were already refused by the locale's classes). The marketplace migration was edited in place again. The counts below are from before these changes.
- **After the g.co and cid links (21 Nov 2026)**, a fresh `supabase db reset` (69 migrations) plus both seeds, one suite at a time: typecheck and lint clean; marketplace unit tests 355; marketplace database suite **180 of 180**; platform database suite **718 passed, 1 skipped (719)**. Red first: 9 of 89 in the app test, 1 of 92 in the database test (the one test that saves every kept link). No browser run: nothing on a screen changed. The counts below are from before that change.
- **Final runs** on the merged branch, a fresh `supabase db reset` (69 migrations), one suite at a time: typecheck and lint clean in every workspace; unit tests marketplace 315, core 720, platform 706, 0 failures; both apps build; marketplace database suite **149 of 149**; platform database suite **718 passed, 1 skipped (719)**, the skip being `recheck-followups`' known one; platform browser tests, phone and desktop, on a fresh reset plus the demo seed: **207 passed, 7 skipped, 0 failed**. (A first browser run without the demo seed failed at sign-in, 187 tests: no demo users. Not a code failure.)
- **Red before, measured again:** on a database at `20261119000100`, the platform's `security-audit.test.ts` fails 20 of 25 (18 of the 23 it had before the two new tests; the PR first said 19) and the marketplace's 55 of 62.
- **Local set-up for these fixes:** worktree `.claude/worktrees/pr-57-review-fixes`, stack `Bike_Booking_pr57fix` on ports 6442x, started with five services only (Studio failed its health check on this machine and stopped the whole stack on the first try).

**Local set-up.** This worktree has its own stack, `Bike_Booking_secfix` on ports 6372x, started with CI's service list; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and both apps' `.env.local` name the same stack. The marketplace's sign-in browser tests read the mailbox at `MAILPIT_URL` (default port 54324): on a stack with other ports, set `MAILPIT_URL=http://127.0.0.1:<inbucket port>/api/v1`. They also need `ADMIN_EMAILS=admin@bike-booking.test` in `apps/marketplace/.env.local` (sign-in removes the admin role from anyone not listed, and since this branch every admin request checks the list too).

## File storage design: cross-document edits applied (branch `docs/file-storage-consolidation`, 21 Nov 2026)

**Docs only: no code, migration or test changed.** From `main` at `ce0b686` (PRs 56 and 61 merged).

- All 27 edits listed in `docs/platform/file-storage-design.md` §13.1 to §13.5 applied exactly as written, one commit per document: `SPEC.md` (19, including decision 52 in the change log and three new data model rows: `storage_connections`, `files`, `file_access_log`), `phase-1b-plan.md` (3), `neon-move-plan.md` (1), `payments-design.md` (2) and root `CLAUDE.md` (1, the file storage rule). Every find-text occurred exactly once; none skipped.
- The design doc's §13 now says the edits were applied, with the date and the commits.
- PR 57's parts (`neon-move-plan.md` §8, `docs/phase-3-plan.md` §5.3) were left alone.

## Shop file storage design (branch `docs/file-storage-design`, 20 to 21 Nov 2026)

**Docs only: no code, migration or test changed; no Google Cloud project created.** Draft 3 (21 Nov 2026), after an independent Fable critique of draft 2 and Mark's answers to it. Written from `main` at `48f0f43` (PRs 52, 54 and 55 merged) and `docs/payments-design` at `7227f3d` (PR 56, not merged).

- `docs/platform/file-storage-design.md`: the one module for private files, kept in each shop's connected Google Drive with only a link on the platform (decision 49, 19 Nov 2026). What lives where, connecting (`openid email drive.file`, owner only, refresh token encrypted with the tenant and connection as authenticated data), uploads (browser straight to Drive through a session our server opens, with the server checking progress, the file and its checksum at Drive), viewing (through our server, with the access log written in the same call and locked-down headers), folders and names, failure states, PDPA (deletion through the API, processor duties, the lawyer's questions), the customer's own upload link, the no-Drive case, later providers, cost and quota, eight stages, the Drive spike, and twenty-two decisions.
- **Decided by Mark: 1 to 14 on 20 Nov 2026, 15 to 22 on 21 Nov 2026** (6 and 12 reworded on 21 Nov). Among them: the browser uploads straight to Drive; only the owner connects; no personal data in Drive file names; a check-out without a Drive completes without photos, with a clear warning; the signed agreement PDF is always generated, sent to the customer only when staff choose "Send agreement", and stored only with a Drive; tax-document data is the record; Mango Works' own files go to Mango Works' own Drive; Mango Works staff never open shop files (our own promise and a PDPA processor duty, not a Google rule); `openid email` added; Disconnect deletes only our token until the spike shows a reconnect restores old files; one contact sheet per inspection and a day's browser cache for non-identity previews; a 10 MB cap; the live Google Cloud project created now under Mango Works and never changed (Mark creates it); the customer upload link designed here, built in Phase 4; the lawyer sees the PDPA note before file storage stage 6.
- **From the critique:** quota is not "far under": at 200 shops × 50 rentals a day draft 2 would use about 142M units a day and about 1.2M in a busy minute (over the 1M per-project limit); with the contact sheet and the browser cache, about 0.4M. Netlify's limits (to confirm on our account) set the 10 MB cap, the browser-built export and the fallback's chunks under 4.5 MB. Every file names its owner (owner kind and id), so Phase 3's append-only payments and the Neon move need no rework. RISC dropped.
- **Unproven, for the Drive spike at the start of the build (§11.2):** reconnecting the same account restores access to old files; a second client id in the same project; `sha256Checksum` on upload; browser upload across origins (`Range` and `Location`, preflight); `refresh_token_expires_in`; Netlify's limits on our account.
- **Doc edits for other documents are not made here.** §13 lists every edit exactly (file, text to find, text to put in its place), checked against `main` at `48f0f43` and the payments branch at `7227f3d`. They wait for PR 56 to merge, then go in one consolidation pass.
- **Where it sits:** after 1b and before Phase 4 (0 → 1a → 2 → 3 → Neon move → 3M → 1b → file storage → 4).

## Payments design (branch `docs/payments-design`, 19 Nov 2026)

**Docs only: no code, migration or test changed.** Written from `main` at `d458717` and `docs/phase-3-plan.md` draft 2 (`f996c4e`).

- `docs/platform/payments-design.md`: the design Phase 7 will build, and the Moto Mangos fee. Provider interface, shop payments on each shop's own Stripe account (direct charges), the fee as a separate charge on Mango Works' own account, webhooks and reconciliation, tax document data, vendor billing, security, ten build stages, and what Phase 8 adds.
- **Provider facts were checked against the providers' own pages on 19 Nov 2026** and are cited in the document; nothing was tested against an account. Points the pages leave unclear are listed as questions for Stripe (§11.3).
- **For Phase 3's plan, ten changes while it is on paper** (§10): the overpayment refusal binds staff entry only; a refund names its payment; reversal and chargeback rows; a card hold is not money; a `marketplace_fee` line on Moto Mangos orders; unique provider rows with no staff member; ledger cores the system can call; room in the method and charge-kind lists; a ledger that carries both deposit VAT modes; and a deposit that is never part of the balance or shown as owed.
- **Decided by Mark, 19 Nov 2026** (§11.1, fifteen decisions; draft 2): one Stripe account per business (BSR keeps its existing account and Mango Works uses one account for the platform, vendor billing and the fee, both pending Stripe); Visa and Mastercard only accepted for Phase 7; "72 hours" is 3 calendar days at the pickup's clock time; card first at checkout, PromptPay pays at booking; the fee as a negative line on the shop's order (pending Korn K2); deposits are the shop's choice of hold or charge, never overridden, nothing charged automatically, the card kept for later charges the agreement allows, asked once per rental and never shown as owed; VAT on deposits a shop setting with two modes; retries at due, +12, +24, +48 hours; disputes recorded and linked; vendor billing on our own invoices (the spec's "Stripe Billing" lines corrected); Omise not in Phase 7; Stripe's receipt emails off; unneeded money kept as credit; one fixed 72-hour cancellation rule for Moto Mangos bookings.
- **A gate before Phase 7 is scheduled:** Stripe's written answer on whether it supports vehicle rental shops through Connect in Thailand ("transportation services" is a restricted category there). If it refuses, Thai providers are compared first (2C2P, Omise, GB Prime Pay and any other with platform or sub-merchant support).
- **Open:** 13 questions for Korn (§11.2), 11 for Stripe (§11.3).
- **For Phase 6:** the rental agreement template must carry the clause that allows a later charge to the saved card; tax invoice, credit note and deposit receipt layouts for both deposit VAT modes. The Revenue Department's order Por.73/2541 reads as taxing a rental security deposit when it is received; Korn's answer to K3 may lock the setting to one mode.
- Doc edits the design will need are listed in its §12 and not made here (among them: `apps/marketplace/CLAUDE.md` still says the fee is a Connect application fee).

## Help articles: Phase 1-2 audit (branch `docs/help-phase-1-2`, 26 Nov 2026)

**Docs only: no code, migration or test changed.** From `main` at `c559186`.

- All 60 articles in `docs/help/en` checked against today's screens and `en.json` (after PRs 51, 57, 62, 63, 65, 70, 72) and corrected where they had drifted; each now has `updated: 2026-11-26`.
- **New front-matter field `roles`** (optional; owner, manager, staff, mechanic, driver, platform-admin), on every article, agreeing with its "Who can do this". Nothing in the code reads the front matter yet (no parser, schema or test), so nothing else changed; the README documents the field.
- **Two new articles:** `en/team/what-each-role-can-do.md`, `en/fleet/scan-a-qr-sticker.md`. `PENDING.md` emptied (the PR 62 quantity range message is now in all three articles).
- Notable fixes: approving a Moto Mangos request no longer switches the listing on (the shop does, since `20261123000100`); Free is for services only; Show all days is phone-only; staff, mechanics and drivers see different Price check content; deleting or moving a vehicle with bookings (unit lock rules).
- **App inconsistencies found, for the owner** (not fixed; listed in the PR): no way to retire a product though messages still mention it; long-stay breakdown text ignores a capped remainder; Replacement value 0 says "choose Free"; phase numbers in UI text; "four tabs" help for three-tab roles; Settings › Extras try-again message names "this vehicle"; an unknown coupon save error shows an error page; retired products offered in a vehicle's Product dropdown; new seasons start on Decrease; new coupons start with no channel ticked.

## Help articles for built screens (branch `docs/help-articles-built-screens`, 19 Nov 2026)

**Docs only: no code, migration or test changed.** Written from `main` at `b9e0b33`.

- **46 help articles** in `docs/help/en/<area>/<slug>.md` (English only; Thai after Korn's review), one task each, with front matter (title, summary, keywords in English and Thai script, screens, updated), short steps and a "Common problems" section quoting every refusal message from `en.json`. Areas: sign-in and device, team, locations, shop settings, fleet, products and prices, pricing and tax settings, seasons, price lists, coupons. A script checked every bold quote against `en.json` and every link.
- `docs/help/README.md`: index by area, the article format, and the rule that each PR changing a screen updates its article. `docs/help/PENDING.md`: what PR 51 will change (the number rule, coupon code messages, the coupon list's uses, the renewal cost, saving opening hours).
- **Written from the screens, not the spec, where they differ:** platform screens have no make or model (a product is known by its name) and no year bands (the panel was removed in Products stage A); a product can be restored but there is no button to retire one; booking rules have no screen yet, so they have no article. Not covered yet: the Moto Mangos tab, gear stock, product History, platform admin.
- **Spec: vehicle notes.** SPEC's units table and Vehicle record now have a notes field (fitted accessories). `platform.units.notes` already exists (text, up to 2,000 characters, since `20261110000500_platform_fleet.sql`); it is on the vehicle's Details form for owners and managers, shown on the vehicle page, and audited by the `units_audit` trigger. Still to build: show it on the staff app's bike card and make the Fleet search find it (Fleet search today matches product name, plate, frame and engine number). Listed under Phase 1b below.

## Next.js security upgrade (branch `security/next-upgrade`, 17 Nov 2026)

`next build` warned that the Next.js version is affected by a known security vulnerability.

- **Advisory:** GHSA-mfr8-8qww-v76h (CVE-2026-119790), **medium**, published 16 Nov 2026. Information disclosure across root params: a `'use cache'` function that reads a root param and is called both directly and through `unstable_cache()` can, in a race on a cold process start, have its result stored without root params and served to requests for other root param values. Affects `next` 16.3.0 to 16.4.4; **first fixed 16.4.5**.
- **Exposure:** the marketplace uses `'use cache'` (`cacheComponents: true`) but nothing in the repo calls `unstable_cache()`, so the affected path was not reachable.
- **Change:** `next` and `eslint-config-next` 16.4.2 → **16.4.5** in both apps, and the `next` peer range in `packages/db` (it pinned 16.4.2, which kept a second, vulnerable copy installed). Lockfile: only the `next`, `@next/*` and `eslint-config-next` entries change. Same major line; no code change. `npm audit` no longer lists `next`. The other `npm audit` findings (hono, body-parser, typescript-eslint, shadcn's tree) are left as they are.
- **Tests**, on this worktree's own local stack: typecheck and lint clean; unit 929 (marketplace 202, platform 364, core 363); database: marketplace 87, platform 556. In the full platform run, 4 lock-timing tests failed under load (timeouts in `availability`, `reservations`' cleanup hook, and a 620 ms wait where over 700 ms was expected in `tax-profile-in-use`); the three files pass when run alone (78, 68, 11). Browser, on a freshly reset and seeded database, 375 px and 1280 px, two workers: 142 tests, **135 passed, 7 skipped, 0 failed**. Production build of both apps on 16.4.5 succeeded with no vulnerability warning.

## Phase 2: plan only (branch `docs/phase-2-plan`, 16 Nov 2026)

**No code and no migration.** The plan is `docs/phase-2-plan.md`, written from `main` at `731d4e8`. **Approved by the owner on 16 Nov 2026:** all 17 recommendations of §10 and everything in §11, with three additions (online channels reach `reserve()` only through one server entry point that calls `offer()` first, tested in stage 3; a coupon never reduces the deposit and the total can't go below zero, tested in stage 7; no weekday or weekend rules, and stage 11 updates the spec's Phase 2 accept line). **All eleven stages are built (below): Phase 2 is complete with stage 11.**

- **Already built by stage D:** price lists, seasons, VAT, deposits and `quote()` steps 1 to 3 and 5 to 8.
- **Still to build:** the booking function (`reserve()`) with product locks, then unit locks sorted by their hash key, and a best-fit pick; the availability read; overbooking and the shortage rule; holds; booking rules (notice, cut-off, minimum days); `product_extras` and the pricer's included-quantity step; coupons and the returning-customer discount; the quote snapshot.
- **Six migrations, eleven stages, one PR each**, the booking core first.
- **Found while reading, to fix in stage 1:** `unit_blocks_guard` orders two unit locks by UUID where `lock_units()` orders by hash key. Nothing crosses today (only a hand-edited downtime row moves a block between units).
- **Not in any migration yet, though the spec lists them:** `allow_overbooking`, and the notice, cut-off and minimum-days columns.
- `docs/platform/SPEC.md`, `docs/INTEGRATION.md` and `docs/platform/MAPPING.md` are not changed; the plan's §12 lists what each will need.

## Phase 2, stage 1: the booking core (branch `platform/phase-2-stage-1-booking-core`, 16 Nov 2026)

The first build stage of Phase 2, of eleven (`docs/phase-2-plan.md` §2.1, §3.1 to §3.4, §4, §8). **Database only: nothing on any screen changes.** **On staging since 16 Nov 2026** (pushed with stage 2's; see "On staging" under stage 2); **not on live.** `docs/platform/SPEC.md` does not have this yet (the owner maintains it).

**The first test, before anything else: a rolled-back sub-transaction does give back its transaction-level advisory locks** (Postgres 17.11, the local stack). One session inside one open transaction; a second session trying each lock while it is still open:

- taken inside a savepoint that was rolled back: **free**;
- taken inside a PL/pgSQL block that raised: **free**;
- taken before the savepoint, and taken again inside it: **still held**;
- taken inside a PL/pgSQL block that finished: **still held**.

So `reserve()` is built as the plan designed it (pick, lock the picked units in key order, read again, undo and pick again), and the fallback (lock every candidate unit before picking) is not used. It is the first test of `tests/db/reservations.test.ts` and runs in CI.

**What changed**

- **One new migration, `20261116000100_platform_reservations`.** No earlier migration is touched.
  - **`platform.reservations`**: N units of one product at one place for one window, with a booking id shared by the rows of one call, a parent row for an extra, the window widened by the buffers in force, channel, mode and state. No money, no customer. Every member reads; nobody signed in writes it directly; grants written on purpose (`service_role` too); `updated_at` and audit.
  - **`unit_blocks.reservation_id`**: an allocation or a hold must belong to a reservation, downtime and a transfer to none (`unit_blocks_reservation_check`).
  - **`unit_blocks.created_by` is set in the database** from `auth.uid()` on insert (in the block guard) and can't be changed afterwards: a signed-in person may now update a block's unit, period and note only (column grants). Empty for the service role.
  - **`unit_blocks_guard` re-created** from its body in the database (`pg_get_functiondef`): a block moved between two units takes both locks through `lock_units()`, so in key order, where it took them in UUID order. The only other change is the `created_by` line.
  - **`platform_private.booking_roles()`**, mirrored by `apps/platform/lib/booking-permissions.ts`; a database test compares the two.
  - **`platform_private.lock_products_stock()`**: every (product, place) pair of a booking, sorted once by the same key `lock_product_stock()` uses.
  - **`platform_private.free_units()`**: active units of a product at a place with no block of any kind overlapping the widened window.
  - **`platform.reserve(p_tenant_id, p_request)`**: staff (`walk_in`, `phone`, a signed-in owner, manager or staff member) and online (`booking_page`, `marketplace`, `api`, the service role) through the same function and the same locks. Named units for staff; best fit otherwise. All lines or none. One `reserve` audit event per booking.
  - **`platform.cancel_reservation(p_tenant_id, p_booking_id | p_reservation_id)`**: blocks that have not started are deleted, one that has is ended now; one `cancel` audit event.
- **The stock functions that ask "does a booking hold this unit"** (`set_stock_quantity`, `report_gear_problem`, `resolve_unit_problem`, `product_stock`, `gear_unit_state`, `upcoming_bookings`, `units_guard`, `units_clear_downtime`) were read from the database against the new column. Each asks by a block's kind or period, so none changed.
- **Root `CLAUDE.md`** has the lock order (plan §4, §12). Types regenerated (`packages/db/src/database.types.ts`).

**Where this differs from the plan, or decides what it left open** (say if any should change)

1. **`unit_blocks.reservation_id` is "no action", not "on delete restrict".** Both stop a reservation being deleted from under its block. `restrict` would also stop a whole tenant being deleted in one statement (it refuses before the blocks are gone); "no action" checks at the end of the statement, as every other composite key here does.
2. **Two kinds of answer.** A refusal the caller can meet in normal use is `{ok: false, reason}`: `not_allowed`, `unavailable`, `unit_taken`. A request our own code could not have sent raises an error instead: `invalid_request`, `product_not_found`, `location_not_found`, `unit_not_found`, `not_reservable` (an item for sale). The plan listed only the first kind. Another shop's product, place or unit raises exactly what a made-up id raises.
3. **One reason more than the plan's list: `try_again`**, for the plan's "Postgres detects a deadlock and cancels one side; answered as a clean refusal the caller may retry once". No test has ever produced it.
4. **`cancel_reservation` has its own reasons**: `not_found` (also another shop's), `not_cancellable` (a row already `out` or `returned`). Cancelling again answers `ok` with nothing cancelled. Cancelling one row by its id cancels the extras that came with it.
5. **Unit locks are taken once for the whole booking, not line by line** (the plan's step 4 reads "for each line"). Every line is picked first, then all picked units are locked together in key order, then every line is read again. Line by line, a two-line booking could hold a unit of its first line while waiting for one of its second, out of key order.
6. **A request-mode booking is refused for now** (`invalid_request`): the plan's §11 says it holds no unit until the shop accepts it, and that state is not written in Phase 2. Online modes accepted: `instant`, `now`. Staff: `staff`.
7. **An extra's parent is the index of an earlier vehicle line** in the same request (`"parent": 0`). An extra is gear or a service; a vehicle can't be one.
8. **Units can be named only where a unit is a thing with a name**: a vehicle, or gear tracked unit by unit; one id per unit wanted. Naming a unit of counted gear is `invalid_request`.
9. **Two lines for the same product in one call never share a unit while their windows overlap**; lines that don't overlap can.
10. **`free_units()` has rules 1 and 2 of plan §3.3.** Rule 3 (a unit still out past its end) is stage 2's, as the plan's migration table has it.
11. **The service role may cancel any booking of the shop it names**, as the plan's table says ("Owner, manager, staff; service role"), not only online ones.
12. **The trigger function `unit_blocks_guard` lost its default execute grant** (revoked from `public`, `anon` and `authenticated`), like every later trigger function. Nobody could call a trigger function anyway.
13. **A reservation's rows are audited row by row and the booking once** (`reserve`, `cancel`), and each block still writes its own audit row as before. A five-helmet booking is seven audit rows. Say if the row-level ones should go.

**Tests**

- Database: 418 on the platform, all passing on a freshly reset local database (353 before). New: `reservations.test.ts` (60 tests, the unit-delete test added after the review) and 5 in `default-grants.test.ts`. The isolation harness has a fixture row, a forged row and a change to try for `reservations`. Eight older tests that wrote an "allocation" by hand now make its reservation first (`allocationFor` in `tests/db/helpers.ts`); what they assert is the same.
- **The accept races, 20 rounds each, in each of three shops** (Bangkok THB, New York USD with daylight saving, Saigon VND): staff against staff, online against online, staff against online, staff naming the unit against staff naming none, staff naming the unit against online, both naming the same unit. **360 rounds, every one with exactly one success**, the loser answered `unavailable` or `unit_taken`, and after each set the product has exactly two reservations, two blocks and two audit events a round.
- More races, in all three shops: twelve bookings for the last helmet (15 rounds); two bookings each wanting 2 of the same 3 helmets (30); two two-product bookings naming the products in opposite orders (45); a booking against a downtime on the unit it picks (45); against its unit being sold, retired or marked lost (54); against the quantity being lowered or a problem report (24); a cancel against a new booking (30). **603 race rounds in all.**
- **No deadlock on any path:** no call answered `40P01` or `try_again`, and Postgres' own count of detected deadlocks for the database (`pg_stat_database.deadlocks`) is the same after the file as before it.
- Also held: a booking overlapping downtime is refused by the pick (`unavailable`), by name (`unit_taken`) and by the constraint when written by hand as the service role; all or nothing with the blocked line first, in the middle and last, on both paths; every one of the five roles through both functions and by hand on both tables; another shop's five roles, a stranger and a signed-out visitor; cross-tenant refusals for `reserve`, `cancel_reservation` and `free_units`, each beside the same call with a made-up id; buffers; best fit; the lock order (a second booking waits on the product lock with no unit lock in hand; `lock_products_stock` takes keys in order; the guard's two unit locks in key order, which fails against the old body; a unit taken between the pick and its lock is left out and the booking picks again).
- Unit: 347 on the platform (345 before; `lib/booking-permissions.test.ts`, 2), 290 in `@mango/core`, 202 on the marketplace. Typecheck and lint pass for every workspace, the one-pricer (money) rule included.
- **The migration on a seeded copy of `main`'s database** (reset to the 60 migrations of `main`, the three demo shops seeded, then this migration): 3 shops, 16 products, 170 units and 263 audit rows before and after, with the same checksums over the products and the units. The demo seed has no blocks and no prices, so nothing had to move; D7's BSR prices are on staging only and were not loaded here.
- Browser: the full suite on a freshly reset and seeded local database, 375 px and 1280 px, two workers, run twice (before and after the review fix): 140 tests, 131 passed, 7 skipped, 2 failed, the same two both times, in `products-stage-d6.spec.ts` at desktop width ("tax profiles: one in use can't be removed" and "the rounding step changed in Settings"). CI passes all of them. The tax-profile one was traced: at phone width the test removes its "E2E VAT" profile at the end; the desktop run that follows looks for "Bring back" with `count()`, which does not wait for the page, finds nothing, never brings the profile back, and then waits its whole six minutes for a "Tax on this product" option that is not there. So it is a race in the test itself (a known issue below), not in this stage: no app code changed and the migration does not touch tax profiles. The second failure sits behind the first in the same settings queue. No new browser test: nothing on a screen changed.

**After the review of PR 36 (16 Nov 2026).** Two things fixed before merge, in the same PR. The migration had not left this machine, so it was edited in place.

- **A booking could deadlock with a unit being deleted.** Deleting a unit takes no advisory lock: it locks the unit's row, then the product's row (the count-clamping trigger). `reserve()` locked the product's row first and met the unit's row only at its block insert, the other way round. Now, right after `lock_units()` and before it reads again, it locks the picked units' rows `for key share` in id order. It holds no row lock at that point, so behind a delete it only waits; the unit is then gone from the read, and the booking picks again. The lock order in the root `CLAUDE.md` and in the migration's header says "unit rows, then the product's row".
- **The test:** three sessions. Someone's unsaved edit of the product; a unit delete that has removed the unit's row and waits for the product's row behind that edit; a booking that picks that unit. The booking is seen waiting for the delete with nothing locked or written, the delete goes through, no deadlock is counted, and the booking takes the other unit (two units) or answers `unavailable` (one unit). Against the function as first pushed, the test fails: the booking never waits on the unit.
- **An assertion that could not fail** (`bookings >= 0` in the downtime race) is replaced: per shop, the allocations in the database equal the bookings that answered ok, the downtime rows equal the other rounds, and there is no reservation without its block.

**Carried to stage 2** (from the review)

- Provably-waiting versions of the named-unit race and of the sold, retired or lost race: one side held in place and seen waiting, as the lock-order tests do, not only fired at the same instant.
- Drop the row-level audit rows for allocation and hold blocks (keep them for downtime, and for reservations), and add the unit ids to the `cancel` event.
- After an exclusion violation in `reserve()`, add the unit to `v_exclude` so the next attempt can't pick it again.
- Correct the "A downtime write, a unit status change" row of the plan's §4 table: a change between active and maintenance takes no unit lock (only selling, retiring and marking lost do).

**Carried to stage 3** (from the review)

- `bookOnline()` treats `55P03` (`lock_timeout`) the same as `try_again`.

**Carried to 3M** (from the review)

- Request mode needs its own state and its own migration before Moto Mangos books through the platform. `reserve()` refuses it until then.

**Before this goes to staging** (the owner's word each time, plan Q17): the migration adds a check that every allocation and hold has a reservation. Nothing could write either kind before this stage, so there should be none; the read-only count before the push must show 0 rows of `unit_blocks` with `kind` in (`allocation`, `hold`), or the migration stops there and changes nothing.

**Known issues and follow-ups**

- A product that has ever been reserved can't be deleted (the reservation's key to it), as a unit that has ever been booked can't. For a service this is new: the app should offer "retire" there when Phase 3 makes real bookings.
- `e2e/products-stage-d6.spec.ts`, the tax-profile test: its "Bring back" check uses `count()` without waiting for the list, so the second width of a local run can miss a removed profile and time out. Not touched here; it needs a waiting check (CI's retries hide it).
- A race test shows a race is closed for the timings it hit.
- Nothing on a screen calls `reserve()` yet. Stage 3 builds the one server entry point for online channels; Phase 3 the staff screens.

**Local set-up.** This worktree has its own stack, `Bike_Booking_phase2_s1` on ports 6132x; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack.

**Next:** stage 2, shortage, holds and the availability read (migration 2).

## Phase 2, stage 2: shortage, holds and the availability read (branch `platform/phase-2-stage-2-availability`, 16 Nov 2026)

The second build stage of Phase 2, of eleven (`docs/phase-2-plan.md` §3.2 to §3.5, §4, §8). **Database only, apart from one thing on a screen: the vehicle's Details form warns before a booked vehicle is moved.** **On staging since 16 Nov 2026** (62 of 62; see "On staging" below); **not on live.** `docs/platform/SPEC.md` does not have this yet (the owner maintains it).

**What changed**

- **One new migration, `20261116000200_platform_availability`.** No earlier migration is touched. Functions that existed are re-created from their bodies in the database (`pg_get_functiondef`) with the changes listed, and their grants restated.
  - **`tenants.allow_overbooking`** (off) and **`hold_minutes`** (15; 5 to 60). Every member reads them. Nobody signed in can write them yet: the Booking rules screen and `save_booking_rules()` are stage 3's, so until then only the service role can switch overbooking on.
  - **`platform.reserve()` re-created.** `"hold": true` makes a hold: rows `held` with `hold_expires_at`, blocks of kind `hold`. The shortage rule: with overbooking on, a signed-in member's booking that can't get all its units is saved with the ones it could get and `shortage` = the rest; online channels answer `unavailable` as before, on or off. Shortage demand is taken off what is free. Holds that have run out on the booking's products are released before its rows are written.
  - **`platform.confirm_hold()`**: `held` becomes `reserved`, the same blocks become allocations. A hold is confirmed by whoever could have made it: a member for the counter and the phone, the service role for online channels. After it has run out: `hold_expired`.
  - **`platform.assign_units()`**: fills a shortage with the best-fitting free units, or (with units named) sets the units a not-yet-collected reservation holds: staff's swap before pickup. Owner, manager and staff; not the service role.
  - **`platform.release_expired_holds()`** and its schedule: every minute with `pg_cron`, as the renewal job is. One `expire` event per booking.
  - **`platform.availability()`**: the read. For each product, place and window: `stock`, `free`, `shortage_demand`, `available`, and for a product with a listing the Moto Mangos figures `listingOffer()` needs. It runs as its caller under RLS and takes no lock. A service is `unlimited`; an item for sale answers what the ledger has on hand.
  - **`platform_private.free_units()` re-created**: a hold that has run out holds nothing, released yet or not; **the overdue rule** (a unit whose reservation is `out` and past its end is not free for any window).
  - **`platform.cancel_reservation()` re-created**: its event names the units each row held.
  - **`platform_private.booking_roles()`** gains `confirm` and `assign`; `apps/platform/lib/booking-permissions.ts` is its copy.
- **App:** the vehicle's Details form warns before a move and saves it through `move_unit()`; new messages `unit_busy` (a unit delete that met a booking in flight), `unit_has_bookings`, `bookingsChanged` and the warning, English and Thai, on the Thai review list. Types regenerated.
- **Root `CLAUDE.md`**: four lines under the lock order (releasing a hold, deleting a unit, which unit changes take the lock, moving a unit). **`docs/phase-2-plan.md` §4**: the "status change" row corrected, and rows added for a unit delete, the sweep, `move_unit()` and a direct move.

**The six items carried from stage 1 and the review of PR 36**

1. **The flaky `products-stage-d6.spec.ts` test is fixed.** Its "Bring back" check used `count()`, which reads the page as it is. It now waits for the tax-profile section's last element first, so a removed profile is always found and brought back. On a freshly reset and seeded database the file was run at phone width and then at desktop width, back to back: 7 passed and 1 skipped each time, the tax-profile test among them (it used to fail on the second).
2. **Provably-waiting versions of two races** (`reservations.test.ts`, "one side held in place, the other seen waiting"). The named-unit race, three ways round: a whole booking is made in one session and left unsaved; the second is seen in `pg_locks` waiting for the product's lock with no unit lock in hand; then it is refused (`unit_taken` or `unavailable`). The sold, retired and lost race, both ways round for each: the status change unsaved and the booking seen waiting for that unit's lock with its product lock in hand, then `unavailable`; and the booking unsaved and the status change seen waiting for the unit's lock, then `unit_has_future_blocks`.
3. **Audit.** Allocation and hold blocks are no longer audited row by row (the one trigger became three, each with a `WHEN`). Downtime, transfers and every reservation row still are. The `cancel` event has `lines` with each row's unit ids; `expire` and `assign` name their units too.
4. **After an exclusion or foreign-key violation, the units that are now taken join `v_exclude`**, so the next attempt can't pick them again and a line that named one answers `unit_taken`. Tested with a block written with the triggers off (so past the unit lock) and not yet saved.
5. **A unit delete takes the unit's lock, but it can't wait for it** (see "differs from the plan", 1).
6. **Decided: a unit put into repair or back takes no unit lock. A move to another product or place was decided the same way at first; the owner then decided that a booked unit's bookings move with it, which is built (below) and does take locks.** The reasons, which still hold for repair:
   - Neither checks anything a booking writes. A unit with bookings may go into repair (bikes break; Phase 3's today board flags the bookings), and nothing refuses a move. So whichever lands first, the result is the one the shop could also reach a second later: a booked unit that is in repair, or that moved. The lock would make one side wait and change no outcome. Selling, retiring and marking lost are different: each reads the unit's blocks and refuses, so each must see them settled, and each takes the lock.
   - Neither changes a key column of `units`, so its row lock does not conflict with the key-share lock a booking takes: it can neither stop a booking nor be stopped by one.
   - Taking it would add a path that takes unit locks out of key order: one statement that changes several units (an owner's bulk change through the API) would take them in whatever order it met the rows.
   - If a rule is ever added that reads a unit's blocks on such a change ("can't be moved while it has bookings"), the lock goes in with that rule. The plan's §4 table and the root `CLAUDE.md` say so.

**Item 6, the owner's decision (16 Nov 2026): a move stays allowed, and the bookings move with the unit.** Built on this branch, in the same migration (it had not left this machine or CI's throwaway databases, so it was edited in place, as stage 1's was).

- **What a move did before this** (checked on the local database: a Moto Mangos booking and a staff hold on product A, both units then moved to product B). Stock counts stayed right on both sides, because a unit is counted where it is and its blocks go with it. The reservation did not follow, so three things disagreed with where the unit was: the Moto Mangos counts (A still showed the booking held, B showed none); `assign_units()` by name (naming the unit the reservation already held raised `unit_not_found`); and a run-out hold on a moved unit, which only the minute sweep released. The app's "upcoming bookings" count on a product already followed the unit.
- **`platform.move_unit(tenant, unit, product, place)`**: every reservation that is `held`, `reserved` or `out` with a block on the unit that has not ended takes the new product and place. A row for several units is split: the moved unit's part becomes a row of its own for one unit, in the same booking; what the row is short of stays on the product it was booked on. One `move` event per booking, with the unit and where it went from and to. Owner and manager, and the service role. Finished, cancelled, expired and returned bookings stay where they were. The price does not move: Phase 3's order line keeps the quote snapshot.
- **Locks:** the product-and-location locks of where the unit is, where it goes and whatever its bookings name, sorted once; then the unit's lock; then rows. Root `CLAUDE.md` and the plan's §4 table have it.
- **A direct change of a booked unit's product or place is refused** (`unit_has_bookings`), for the service role too: `units_guard` re-created from the database with that one check. It reads the unit's blocks, so it takes the unit's lock, as selling and retiring do. A unit with no booking moves directly, as before. So a reservation that holds a unit always names that unit's product and place; a test helper asserts it after every move and race.
- **The warning before saving**, on the vehicle's Details form: "This vehicle has an upcoming booking. It will move with it to {destination}." / "This vehicle has # upcoming bookings. They will move with it to {destination}." (Thai: "รถคันนี้มีการจองที่กำลังจะมาถึง {count} รายการ การจองจะย้ายตามรถไปที่ {destination}"). The destination is the new product, the new place, or both. Both languages are on `docs/platform/thai-review-products.md`, with two error lines (`unit_has_bookings`, `bookingsChanged`).
- **The save checks the warning was true.** The form sends how many bookings it warned about and when it loaded the unit; `move_unit()` moves nothing if either has changed (`bookings_changed`, `stale`) and the form asks the person to reload.
- **Hold release is wider:** `expire_holds()` also releases a run-out hold whose block is on a unit of the products it was given, whatever product its reservation names. Such a hold is not under a lock the caller holds, so its rows are locked first and read again (reservations, then blocks, as a cancel takes them).
- **Not moved, for Phase 3** (orders and the today board):
  - **An overdue rental stays on the old product.** A reservation follows only while its block on the unit has not ended. A rental that is `out` and past its end has a block that has ended, so its row keeps the product and place it was booked on. The unit itself is still held back by the overdue rule wherever it is, so nothing can book it.
  - **An extra's reservation does not follow its vehicle to another place.** Helmets booked with a scooter are their own rows on their own units; when the scooter moves to another place, the scooter's row goes and the helmets' rows stay at the first place.
- **Decided here** (say if any should change): a rental that is `out` and not yet due follows (the bike is that product now); a place move changes where the customer collects and nothing tells the customer yet (Phase 3's orders and messages); the form's save is one call when the product or place changes: `move_unit()` writes the other fields in the same statement that moves the unit, so a refused field (a plate another vehicle has) undoes the move too.

**After the review of PR 37 (16 Nov 2026).** Eight items, all in this PR; the migration was edited in place again.

1. **`move_unit()` takes the unit's row without waiting** and answers `try_again`. A direct update of a unit locks its row and then waits for its lock (the guard); the move holds the lock by then, so waiting for the row was a deadlock. Test, three sessions: one holds the unit's lock, the move queues for it, a manager retiring the unit takes the row and queues behind the move; the first lets go, the move answers `try_again`, the unit is retired, and Postgres counts no deadlock. With the wait put back the test fails (one deadlock counted).
2. **`move_unit()` locks the products' rows `for no key update`**, the strength the unit's own update needs at the end. With `for share`, two moves of units of one product at two places each held share and each waited to raise it. Tests: one move unsaved and the second seen waiting for the row with both its product locks; and both at the same instant, 10 rounds a shop. With `for share` put back the second fails in its first round.
3. **The Details form saves in one call.** `move_unit()` takes the form's other fields (`p_details`) and writes them in the statement that moves the unit. The two-step save is gone. Tested in the database (a plate that is taken undoes the move) and in the browser (a colour and a move in one save).
4. **The key-share step in `reserve()` has its own test again.** One session holds the unit's row; the booking is seen waiting for a row with the unit's lock in hand; a third session takes the product's row `nowait` and gets it. With the step removed the third session fails ("could not obtain lock").
5. **`cancel_reservation`, `confirm_hold` and `assign_units` read the reservation's product again under the lock** and answer `try_again` if a move changed it, or split the booking, between their first read and the lock. Test: a move unsaved, each of the three seen waiting for the old product's lock, then `try_again`, then fine when sent again.
6. **PUBLIC can no longer execute anything in `platform_private`.** Letting the service role into that schema (for the read) had also opened the fourteen older functions there that PUBLIC could execute. They are revoked from PUBLIC; members keep the six they call, by their own grants. A test asserts the exact list the service role can execute (eight functions), that each is granted to it by name, and that PUBLIC has none.
7. **The "seen waiting for a product lock" checks are keyed to the session under test** (by the function it is running), in both test files.
8. **Docs:** downtime added to the run-out-hold known issue; the two things a move leaves behind (below); the `expire` event comment; a root `CLAUDE.md` line on the two guards locking the row before the unit lock.

**Where this differs from the plan or the brief, or decides what they left open** (say if any should change)

1. **The unit-delete trigger asks for the lock once and never waits.** A waiting lock there is a deadlock every time, not a fix: Postgres locks the unit's row before a `before delete` trigger runs, so the delete would hold the row and wait for the lock while a booking holds the lock and waits for the row. Tried on a scratch table before building: Postgres reported the deadlock. So when anything holds the unit's lock at that moment the delete is refused with `unit_busy` (`55P03`) and can be sent again; the app says "Someone is saving a booking or a block on this one right now. Please try again." A delete of several units in one statement can no longer cross a booking: it is refused at once, or it waits on a row holding nothing the booking still needs. The stock functions that delete units hold these locks already.
2. **Holds are released in the rows phase, not straight after the product locks** (the plan's step 3), and without unit locks. Until then the pick simply does not count a hold that has run out. Releasing first would either take a second batch of unit locks out of key order, or delete block rows before the unit rows are locked; each opens a cycle with a unit being deleted. Releasing only deletes blocks, under the product lock every writer of that reservation's blocks holds.
3. **A hold that has run out holds nothing from that moment**, for bookings and for the read, whether or not the sweep has run. The sweep only tidies up.
4. **Expiry is judged by the transaction's start time** (`now()`). A confirm that started before the expiry and waited for a lock is still in time; one that started after is refused.
5. **A line that names its units is never saved short.** A named unit that is busy answers `unit_taken`, overbooking or not; a named unit that is free but owed to a short reservation answers `unavailable`.
6. **A hold can be short too** (staff, overbooking on), and stops being owed when it runs out.
7. **Filling a shortage is first come, first served**: `assign_units()` gives a reservation the free units, up to its shortage, without asking which short reservation is older.
8. **`assign_units()` with units named never leaves a reservation with fewer units than it has**, so it can't create a shortage; and units can be named only where a unit is a thing with a name, as in `reserve()`.
9. **`confirm_hold()` answers `hold_expired` and leaves releasing to the sweep or the next booking**; `not_held` for a booking that is cancelled, collected or returned; `ok` with nothing confirmed for one confirmed already.
10. **`availability()` raises instead of answering a refusal**: `not_allowed` (42501) for someone outside the shop; `product_not_found` and `location_not_found`, the same for another shop's as for a made-up id; `invalid_request`.
11. **The Moto Mangos figures are per product, not per place** (a listing is per product), over the widened window, counting `reserved`, `out` and live `held` rows of channel `marketplace` in modes `instant` and `request`. Stage 3 builds the cap check on them.
12. **The service role may now look into `platform_private`** (schema usage), because the read runs as its caller and the server calls it. Each function there is still granted one by one; a test lists them.
13. **The window is widened by the product's own buffers only**, as in stage 1. The shop's default buffers are stage 3's.
14. **`release_expired_holds()` takes the product locks of every shop's expired holds in one sorted batch.** A run that Postgres ends to break a deadlock answers 0 and leaves it to the next minute. None has been seen.

**Tests**

- **Database: 509 on the platform, all passing on a freshly reset local database** (418 before). New: `availability.test.ts` (78 tests, 19 of them the move), 7 in `reservations.test.ts` (the provably-waiting races) and 4 in `default-grants.test.ts`. Six stage 1 tests were changed where this stage changes what they read on purpose: the `reserve` and `cancel` events' shape, `hold` no longer an unknown key, the grants of three helpers, and the unit-delete test's wait.
- **Holds:** made, confirmed (the same rows and blocks), cancelled, run out. A hold that has run out frees its unit at once for the read and for the next booking, which releases it; confirmed after it has run out it is refused, released yet or not. **In the New York shop across both clock changes of 2031** (made 01:50 before each): the expiry is 15 elapsed minutes later (03:05 on the wall in March, 01:05 in November), and the sweep releases it at that moment and not one second, or 59 minutes, before, in a session on New York time.
- **Overbooking:** off answers `unavailable` for staff and online and writes nothing; on saves a shortage for staff and still answers `unavailable` on all three online channels. **Shortage demand** is taken off availability, at the busiest moment and not as a sum; a unit that is owed can't be booked by anyone else, by name either. **`assign_units`** fills a shortage, in part when only part can be filled, moves a reservation, and is seen in `pg_locks` waiting for the product's lock with no unit lock in hand, and for a unit's lock with the product lock in hand.
- **Moving a booked unit:** both products' counts and Moto Mangos figures before and after; a place move; a row for four split three times, its shortage left behind; finished, cancelled and returned bookings stay; a direct change refused for owner, manager and the service role; `assign_units()` by name afterwards; the warning's count and the form's age checked; roles and another shop's things; a run-out hold on a unit moved past the guard; and four held-in-place tests (a booking of either product unsaved and the move seen waiting for a product lock with no unit lock; the move unsaved and a booking of either product seen waiting; a direct change seen waiting for the unit's lock, then refused).
- **The overdue rule** with a hand-set `out` state: the unit is free for no window until it is checked in; out and not yet due blocks its own window only.
- **The read:** stock, free and available against bookings, holds and downtime; buffers on both sides; units in repair, retired, sold or lost are not stock; a service, an item for sale, a second place, the Moto Mangos figures; it answers while another session holds the product's and the units' locks.
- **Roles and shops:** every one of the five roles through `confirm_hold`, `assign_units` and `availability`; the service role where it may and may not; a stranger and a signed-out visitor for all four new functions; another shop's booking, row, unit, product and place answered exactly like a made-up id, beside the same call with one.
- **Races, 10 rounds each in each of three shops** (Bangkok THB, New York USD, Saigon VND), most with the sweep running beside them: two holds for the last unit; a hold confirmed while it is cancelled; a hold that has run out confirmed while the sweep and a new booking arrive (never confirmed, released exactly once); a live hold confirmed against the sweep and a rival; a reservation moved to a unit a booking names; a shortage filled while a mechanic blocks the unit and a rival books; a booking, a cancel and a fill at once. **270 rounds here (60 of them moves: a move racing bookings of both products, and two moves from one product), 873 with stage 1's 603**, plus 20 held-in-place scenarios. **No deadlock:** no call answered `40P01` or `try_again`, and Postgres' own count of detected deadlocks did not move in either file.
- **Fragmentation, measured as the plan's Q2 asked:** 160 fixed-sequence bookings of 1 to 3 helmets on 20, 6 hours to 4 days long over 30 days: 126 booked, 34 refused, and **none of the 34 would have been allowed by a pool rule** ("one free at every moment"). On this measure nameless gear does not need re-packing.
- **Unit:** 347 on the platform, 290 in `@mango/core`, 202 on the marketplace. Typecheck and lint pass for every workspace, the one-pricer (money) rule included.
- **The migration on a seeded copy of `main`'s database** (61 migrations, the three demo shops seeded, then this one): 3 shops, 16 products, 170 units and 263 audit rows before and after, with the same checksums over the products and the units; no block, reservation or pricing row either side. Every shop reads overbooking off and 15 minutes; the second cron job is there.
- **Browser:** the full suite on that database, 375 px and 1280 px, two workers: 142 tests, **135 passed, 7 skipped, 0 failed** (stage 1 had 2 failing locally, both behind the test fixed here). New: `unit-move.spec.ts`, at both widths: the warning in the singular and the plural with the destination's name; declined, nothing moves; accepted, both bookings follow; a save that moves nothing asks nothing.
- **One intermittent failure while building, not seen again:** in one full run a held-in-place test (a booked unit marked retired) hit its 60-second limit. Typecheck, lint and the unit tests were running on the same machine at that moment, and these tests poll through `docker exec`. It passed alone five times in a row and in the two full runs since. The test now says at once if its held session ends early, where it would have polled to the limit.

**Known issues and follow-ups**

- **Overbooking can't be switched on from a screen yet** (stage 3's `save_booking_rules()`, stage 11's screen). Until then the shortage rule is reachable only where the service role sets the column, which is the tests.
- **The older stock checks still count a hold that has run out until the sweep removes its block** (at most a minute with `pg_cron`): `set_stock_quantity`, `report_gear_problem`, `resolve_unit_problem`, selling or retiring a unit, the gear counts of `product_stock`, and **downtime**: a downtime written over a run-out hold's window on that unit is refused by the exclusion constraint ("overlaps another block") until the block is gone. They ask by a block's kind or period. Bookings and the availability read do not have this lag. Where `pg_cron` is not on, the block stays until the next booking of that product.
- The stage 1 test for a unit delete stalled behind a product edit no longer shows that `reserve()` locks unit rows before the product's row (the delete holds the unit's lock now, so the booking meets it one step earlier). That step has its own test since the review of PR 37 (item 4 above).
- **`pg_cron` on live** is on the go-live checklist; this adds a second job, `platform-release-expired-holds`.
- The best-fit pick is written twice (in `reserve()` and in `assign_units()`), because `reserve()` is re-created as a minimal diff. Stage 3 re-creates `reserve()` again and can fold the two into one helper.
- A race test shows a race is closed for the timings it hit.

**Before this goes to staging** (the owner's word each time, plan Q17): nothing to count first. The migration adds two columns with defaults and no check on existing rows; staging has no allocation, hold or reservation.

**On staging since 16 Nov 2026; not on live.** Stage 1's and stage 2's migrations (`20261116000100_platform_reservations`, `20261116000200_platform_availability`) were pushed together to staging (`mango-works-staging`, `qafhmdxsodeqkeznafaq`) at 12:29 UTC, from `main` at `65cc20f`, with `npx supabase db push --db-url` (never `--linked`). Staging records 62 of 62. Live was not touched.

Why then: `main`'s deployment (`mango-works-platform.netlify.app`) has run stage 2's code since PR 37 merged, and its vehicle form calls `move_unit()`. Staging did not have the function, so changing a vehicle's product or location failed there until this push.

- **Read-only checks first**, in one read-only transaction; all six passed:
  1. 60 migrations on record, newest `20261115000200`, neither of the two, and none that sorts after them. The CLI's migration list showed the same: 60 matching the repo, the two not yet on staging.
  2. `unit_blocks` rows of kind allocation or hold: 0 (all 21 blocks are downtime).
  3. The trigger `unit_blocks_audit` existed under that name. None of the 16 new function names existed in `platform` or `platform_private`; no `reservations` table, no `reservation_id`, `allow_overbooking` or `hold_minutes` column.
  4. The two functions that existed and are re-created had `main`'s bodies, by MD5 of the stored source against the body in the last migration that wrote each: `unit_blocks_guard` `8269353f…` (from `20261113000300`), `units_guard` `51474742…` (from `20261114000100`). The other re-created functions (`booking_roles`, `free_units`, `reserve`, `cancel_reservation`) are made by the first of the two migrations, so they had no body on staging to compare.
  5. `pg_cron` 1.6.4 is on, with one job: `platform-renewal-notifications` (`7 * * * *`, active).
  6. `authenticator`: `session_preload_libraries=supautils, safeupdate`, `statement_timeout=8s`, `lock_timeout=8s`. Also `authenticated` `statement_timeout=8s`, `anon` `statement_timeout=3s`, `service_role` none.
- **The dry run** listed exactly the two migrations. The push applied both in about five seconds.
- **After, read-only:**
  - 62 migrations on record, newest `20261116000200`.
  - All three shops (`big-fleet`, `bsr`, `saigon-scooters`) read overbooking off and a hold of 15 minutes.
  - Two cron jobs, both active: `platform-renewal-notifications` and `platform-release-expired-holds` (`* * * * *`). The new job's first three runs (12:30 to 12:32 UTC) all succeeded.
  - The service role's execute list in `platform_private` is the expected eight, the same as `default-grants.test.ts`: `booking_roles`, `free_units`, `json_time`, `json_uuid`, `marketplace_peaks`, `norm`, `queue_renewal_notifications`, `shortage_demand`. The service role has usage on the schema; PUBLIC can execute nothing there.
  - The one audit trigger on `unit_blocks` is now three (insert, update, delete); `units_busy_on_delete` is on `units`; all 17 new functions exist.
- **Counts, the same before and after:** 32 products, 205 units, 21 blocks, 3,413 audit rows, 13 pricing rows (5 price lists with 150 days, 1 settings row), 3 shops; every other `platform` table the same too. The same checksums before and after over products, units, pricing rows, price lists and their days, the settings row, and over blocks and shops with the new columns left out. `reservations` is new and empty.
- **On the deployed site**, as BSR's demo owner (`mango-works-platform.netlify.app`, `main`'s deployment): the test vehicle `E2E-MWBPU6LZ7871` was moved from Honda PCX 160 to Honda NX500 and saved (12:31:27 UTC), then moved back and saved (12:31:59 UTC). Both showed "Saved". The vehicle's row is as it was apart from its updated time (same checksum). The vehicle had no blocks, so no booking moved with it and the warning was not shown; `unit-move.spec.ts` covers that case and was not run against staging.
- **Left on staging:** two audit rows for those two moves (3,415 in all), and the vehicle's new updated time.
- **Not run against staging:** the browser suite. CI ran all of it on a clean local database.

**Local set-up.** This worktree has its own stack, `Bike_Booking_phase2_s2` on ports 6232x; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. Every other local stack was stopped (not removed).

**Next:** stage 3, booking rules and `offer()` (migration 3): the rule columns, `save_booking_rules()`, `booking_inputs()`, `bookOnline()` with its test, and the Moto Mangos cap inside `reserve()`. Carried to it from the review of PR 36: `bookOnline()` treats `55P03` (`lock_timeout`) the same as `try_again`.

## Phase 2, stage 3: booking rules and `offer()` (branch `platform/phase-2-stage-3-booking-rules`, 16 Nov 2026)

The third build stage of Phase 2, of eleven (`docs/phase-2-plan.md` §2.3, §2.6, §3.6, §4, §8; the owner's answers in §10, Q5 with its addition). **No screen changes: database, `@mango/core` and one server module.** **On staging since 16 Nov 2026** (63 of 63; see "On staging" below); **not on live.** `docs/platform/SPEC.md` does not have this yet (the owner maintains it).

**What changed**

- **One new migration, `20261116000300_platform_booking_rules`.** No earlier migration is touched. Functions that existed are re-created from their bodies in the database (`pg_get_functiondef`, compared line by line with stage 2's text first: identical) with the changes listed, and their grants restated.
  - **The rule columns**, all empty to start ("not set" is no rule), each with its range held by the table: `locations.min_notice_hours` (0 to 720), `booking_cutoff_minutes` (0 to 1440), `min_days_advance` and `min_days_walkin` (1 to 365); `products.min_days_advance` and `min_days_walkin` (vehicles only; empty is the location's); `tenants.buffer_before_minutes` and `buffer_after_minutes` (the shop's default, 0 to 10080 like a product's).
  - **`platform.save_booking_rules(p_tenant_id, p_rules)`**: owners and managers. **The first writer of `allow_overbooking`, `hold_minutes` and the shop's default buffers**, which no signed-in person can write directly; also a location's four rules and a vehicle's minimum days. Only what is named changes, null clears a rule, all or nothing. Not the server's (revoked from the service role).
  - **`platform.booking_inputs(p_tenant_id, p_location_id, p_product_ids)`**: one read of everything the rules need: the location's time zone, hours, closures and rules; the shop's settings; each product's buffers in force, minimum days and listing. As its caller under RLS; every member, and the server.
  - **`platform.reserve()` re-created**: the shop's default buffers widen a vehicle that has none of its own; and **the Moto Mangos cap** (below).
  - **`platform.availability()` re-created**: the shop's default buffers, exactly as `reserve()` widens.
  - **`platform_private.booking_roles()`** gains `rules`; `apps/platform/lib/booking-permissions.ts` is its copy.
- **`@mango/core`**
  - **`booking-rules.ts`**: `bookable(rules, start, end, how, now)` answers `ok` or `outside_hours`, `too_short`, `too_soon`, in the location's time zone with no fixed offset; `offer(inputs, availability, pricing, request)` composes bookable, then available (with the Moto Mangos cap and mode), then `quote()`, so no caller gets a price for something it can't book. A product with no price answers `cant_be_priced` and carries no price at all, never zero.
  - **`time.ts` and `money.ts` are thin wrappers.** The rules are generic in `zoned.ts` (`fromWallClock`, `zonedDateTime`, `zonedParts`, `startOfZonedDay`, `addZonedDays`, `formatZoned`) and `currency.ts` (`toMinorUnits`, `fromMinorUnits`, `formatWholeAmount`, `currencyExponent`). The old names pass `Asia/Bangkok` and THB. The fixed UTC+7 arithmetic is gone.
  - `listing.ts`: `listingOfferFromPeaks()`, the same offer rule from the counts the availability read already takes, for one or several vehicles.
- **`apps/platform/lib/book-online.ts`: `bookOnline()`, the one server entry point for online channels.** It reads `booking_inputs`, `availability` and `pricing_inputs`, asks `offer()`, and calls `reserve()` only when the answer is bookable, available and priced. `lib/booking-inputs.ts` turns the rows into the rules' input and decides nothing. Nothing calls `bookOnline()` yet: Phase 8's booking page and 3M's `marketplace_api` will.
- **Root `CLAUDE.md`**: the sentence on a unit delete against a mechanic editing a downtime block, and a line on the listing's row. **`docs/phase-2-plan.md` §4**: item 3 says how the listing's row is taken. Types regenerated.

**The Moto Mangos cap inside `reserve()`** (channel `marketplace`)

- In the rows phase, after the products' rows: the listings' rows of the booking's products, in product-id order, `for no key update`. Under it, for each vehicle line:
  - a listing that is off or missing answers **`not_listed`**;
  - an advance booking (mode `instant`) must fit the units to offer (`instant_units + request_units`) **and** the Instant units, counting the Moto Mangos advance bookings that hold a vehicle in the window (`marketplace_peaks`, stage 2) and the call's own earlier lines: else **`cap_reached`**;
  - "Ride today" (mode `now`) is not counted and not refused by the cap.
- Gear and services booked with the vehicle have no listing and no cap. A refusal writes nothing.
- **Why the row lock is not `for share`:** the cap is per product, the advisory locks are per product and place. Two Moto Mangos bookings of one product for two places share no advisory lock, so with a shared row lock both would count the cap before either wrote. The listing's row makes them take turns. Tested held in place (the second booking is seen waiting for a row with its own product lock and unit lock in hand, then answers `cap_reached`) and as a race.

**The three items carried in**

1. **`bookOnline()` treats `55P03` (`lock_timeout`) the same as `try_again`.** `reserve()` does not catch it (tested: with another session holding the product's lock and a 300 ms lock timeout, the database raises `55P03` as it is); `bookOnline()` answers `{ok: false, reason: "try_again"}` with nothing written, and the same request goes through once the lock is free.
2. **No booking-page or marketplace path reaches `reserve()` without passing `bookable()`**, in three legs:
   - on a spy (`lib/book-online.test.ts`): a closed day, too little notice, too short a rental, nothing free, no price, not listed, the cap, request-only: each answers its reason and `reserve()` is never called;
   - on the database (`tests/db/booking-rules.test.ts`): the same refusals leave reservations, blocks and audit rows unchanged, counted before and after;
   - a static test over both apps: no file but `lib/book-online.ts` calls `reserve()` with the service role or names an online channel beside the call; the marketplace never calls it; no file with the service role imports a file that calls it; and the entry point itself calls `offer()` before its one `reserve()`. The detector is run on made-up files first (each way round is caught; a signed-in counter booking passes).
   - and in the database, as before: a signed-out visitor can't execute `reserve()`, a signed-in Moto Mangos customer is answered `not_allowed`, and so is a member of the shop naming an online channel.
3. **Docs from the re-check of PR 37:** the "review is not on PR 37" line is gone; root `CLAUDE.md` has the sentence on the unit delete and the downtime block.

**Where this differs from the plan or the brief, or decides what they left open** (say if any should change)

1. **A new refusal, `not_listed`**, in `reserve()` and in `offer()`: a Moto Mangos booking of a vehicle whose listing is off or missing, in any mode. The plan's step 5 reads "on a listed product" and names no answer for one that is not.
2. **The listing's row is taken `for no key update`, not `for share`** (plan §4), and all the products' rows come before any listing's row. Reason above.
3. **`reserve()` checks the cap for mode `instant` only, and it must fit the Instant units too.** A booking the listing would take only by request is refused there (`cap_reached`): request mode is 3M's. `offer()` does answer `request` as the mode; `bookOnline()` then answers **`request_only`** and does not call `reserve()`.
4. **`bookable()`'s fourth argument is `{channel, mode}`**, not the channel alone: "Ride today" is a mode of the Moto Mangos channel. **`offer()` takes `quote()`'s input** for the same lines as its pricing argument and throws if the two differ.
5. **The cut-off binds "Ride today" only** (contract §4.5): the location must be open now, and now must be no later than the cut-off before that day's closing. It is real minutes before the closing instant, so it is right through a night when the clocks change. A booking-page pickup later today is bound by the notice, not the cut-off.
6. **Which minimum days:** the walk-in minimum for "Ride today" and for the counter (`walk_in`); the advance minimum for the phone and every online advance booking.
7. **Staff are answered by `bookable()` but not bound by it.** Hours, closures and minimum days are checked for a staff channel (so Phase 3's screen can say why); notice is not. Nothing enforces it: staff call `reserve()` as themselves.
8. **The `api` channel is treated as the shop's own page** (the shop's notice only).
9. **An online advance booking can't start in the past**, with no notice set at all: it answers `too_soon`.
10. **A location that has saved no opening hours has no hours rule, for staff; online it can't be booked at all** (changed after the review, below); one that has saved some is closed on a weekday it left out. Two of the three demo shops have no hours.
11. **When several rules refuse, the answer is the first of: hours and closures, minimum days, notice.**
12. **`save_booking_rules()` writes a vehicle's minimum days as well as the shop's and the locations' rules** (the plan's §6 table), answers `not_a_vehicle` for gear or a service, and is not the service role's.
13. **The shop's default buffers apply side by side:** a vehicle with its own "before" and no "after" gets the shop's "after". Vehicles only.
14. **`bookOnline()` books one place per booking**, modes `instant` and `now`, and takes its database client and its clock as optional arguments so it can be tested. Under Vitest the `server-only` marker package is aliased to an empty file (`tests/server-only-stub.ts`).
15. **The static test reads `app/`, `components/` and `lib/` and the root files of both apps.** `scripts/` and tests are left out: the seed is run by hand with the service role, and stage 11's demo reservations will come from it.
16. **Extras are priced as lines of their own in `offer()`** until stage 4 builds the included quantity. "Ride today" does not read or lower the listing's ready count (3M).
17. **The best-fit pick is still written twice** (`reserve()`, `assign_units()`): the brief asked for minimal diffs, so stage 2's suggestion to fold them was not taken.
18. **`docs/platform/MAPPING.md` is not changed** (the plan's §12 lists it; the columns are built as it names them).

**Tests**

- **Unit: 357 in `@mango/core`** (290 before), **363 on the platform** (347 before), **202 on the marketplace** (unchanged). Typecheck and lint pass for every workspace, the one-pricer (money) rule included.
  - `booking-rules.test.ts` (44): every `bookable()` reason, with each place it can come from (pickup, return, now, the cut-off, a closure, a weekday left out); each channel's notice rule (Moto Mangos advance takes the stricter of shop and listing, both ways round; "Ride today" none; the booking page and the API the shop's; staff none); which minimum days apply to which channel; `offer()` in order (rules, stock, price), the cap and mode, "Ride today" past a full cap, gear with a scooter, and a product with no price answering `cant_be_priced` with no price in the answer, beside a free product that is priced at nothing.
  - **New York across both clock changes of 2026** (8 March, 1 November), every instant written in UTC so the test does not lean on the code under test: the same UTC time inside the hours one day and outside the next; the skipped hour and the hour that happens twice; a closed date that is 23 and 25 hours long; the cut-off at 16:00 on the shop's clock on both days, and as real minutes through the night of each change; 10:00 to 10:00 as one rental day over 23 and over 25 hours; 24 hours of notice not met by the same clock time after a 23-hour day. **And in Bangkok:** the Bangkok weekday against the UTC one, Songkran every year by the Bangkok date, the cut-off from each day's own closing time, both minimums.
  - `wrappers.test.ts` (10): each old name beside the code as it stood before (kept in the test as the reference), over some 8,900 instants from 2019 to 2035, every day of eight years at four times, and 40 amounts either side of zero with the ones that must throw: **the same answer every time, to the minute and to the baht.** `zoned-calendar.test.ts` (10): the generic functions in New York on both change days and in other zones.
  - `lib/book-online.test.ts` (15): the spy tests and the static test of item 2 above; `55P03`.
- **Database: 550 on the platform, all passing on a freshly reset local database** (509 before). New: `booking-rules.test.ts` (39) and 2 in `default-grants.test.ts`. Three stage 1 and 2 scenes were changed because they booked an unlisted vehicle through the Moto Mangos channel, which is now refused on purpose: the "online against online" race uses `api` for its second channel, one cross-shop scene lists its vehicle, and "who may book" expects `not_listed` there.
  - `save_booking_rules()`: every one of the five roles; another shop's five roles, a stranger, a signed-out visitor and the server; another shop's location or vehicle answered exactly like a made-up id, and left unchanged; 27 things it refuses; all or nothing; the audit rows; overbooking switched on through it and then used.
  - `booking_inputs()`: the whole answer pinned; every role, the server, and who is refused; cross-shop answers beside made-up ids.
  - The shop's default buffers in `reserve()` and in the read, side by side with a product's own; a later change moves no block.
  - The cap: not listed, off, full, by quantity, across two lines, with a hold and after it runs out, after a cancel, across two places, with gear, and never for "Ride today" or the shop's own channels.
  - `bookOnline()` against the database: each refusal leaves reservations, blocks and audit rows unchanged; the New York shop's own clock decides on the day the clocks go forward (2032); the real `55P03`.
- **Races: 120 rounds in this stage** (10 a shop in Bangkok THB, New York USD and Saigon VND, four races): two online bookings for the cap's last place at one place; the same at two places, where the bookings share no product lock; six at once for a cap of two; and a booking against the owner switching the listing off and a manager saving the scooter's rules. **Every round gave exactly the successes the cap allows.** With stage 1's 603 and stage 2's 270: **993 rounds.** **No deadlock:** no call answered `40P01` or `try_again`, and Postgres' own count of detected deadlocks did not move in any of the three files.
- **The lock was checked both ways.** With the listing's row taken `for share` instead (put into the local database by hand, then restored), the held-in-place test and the two-place race both fail: both bookings succeed and the cap is passed in round 0.
- **The migration on a seeded copy of `main`'s database** (reset to 62 migrations, the three demo shops seeded, then this one): 3 shops, 4 locations, 16 products, 170 units and 263 audit rows before and after, with the same checksums over products, units, locations and tenants (the new columns left out); no block, reservation, pricing row or listing either side. Every shop reads overbooking off, 15 minutes and no default buffer; no location has a rule.
- **Browser:** the full suite on that database, 375 px and 1280 px, two workers: 142 tests, **135 passed, 7 skipped, 0 failed**, the same as stage 2. No new browser test: nothing on a screen changed.

**After the review of PR 38 (16 Nov 2026).** Six items, all in this PR; the migration had not left this machine or CI's throwaway databases, so it was edited in place.

1. **"Ride today" is Moto Mangos' alone, and only for a pickup that is now.** It skips the notice and the cap, and nothing stopped any channel, or a pickup next week, from calling itself that.
   - `bookable()` throws for a channel and mode that don't go together (`assertHow()`): mode `now` on any channel but `marketplace`, a staff channel in an online mode, an online channel in mode `staff`.
   - A "Ride today" pickup must be within **15 minutes either side of now** (`RIDE_TODAY_GRACE_MINUTES`: time to fill in the form and for the request to arrive; contract §4.5, "from now"). Anything else answers a new reason, **`not_now`**, with the earliest and latest pickup.
   - `bookOnline()` refuses mode `now` on `booking_page` and `api` before it reads anything; `reserve()` raises `invalid_request` for it.
   - **Five probes, each answered `ok` before:** the booking page as "Ride today" to skip its notice; the API and the staff channels the same; Moto Mangos "Ride today" for next week (it skipped a 72-hour lead time); for later today, and for a pickup long begun, with the 15 minutes checked to the minute; and through `offer()` with the cap full (a real walk-in is offered, one for next week is not, and as an advance booking it meets the cap). The same on the database through `bookOnline()`, with nothing written by any refusal.
2. **`reserve()` has its own lock timeout, 6 seconds**, set on the function, shorter than the API's 8-second statement timeout, so a wait that runs out raises `55P03` and not `57014`. `bookOnline()` answers **`try_again` for `57014` from `reserve()` too** (several shorter waits can still add up to the 8 seconds); from one of its reads `57014` is an error, not an answer. **Tested through the API, not psql:** another session holds the product's lock for 9 seconds; a plain `reserve()` call and `bookOnline()`, both as the server through the API, come back after 6 seconds and before 8, the first with `55P03`, the second with `try_again`; nothing is written, and the booking goes through when sent again.
3. **`confirm_hold()` for a Moto Mangos hold takes the listing's row** (the products' rows first, then the listings', as `reserve()` does) **and judges the expiry once it holds it**, by the clock. Before, a confirm begun just before the expiry could still be in flight when a booking begun just after no longer counted the hold: both kept their place and the cap was passed by one. That needs the booking to be for another place of the same shop; at the same place the product lock already made them take turns. Tests: a confirm that began in time and reaches the row after the expiry answers `hold_expired` (a booking-page hold is still judged by when the call began); a confirm in flight at the expiry, with a new booking at a second place seen waiting for a row and then answered `cap_reached`; and the booking first. **With the lock taken out again both of the first two fail.** Every other hold is judged as stage 2 decided.
4. **The static test walks `packages/` too** (the service role's client is made in `packages/db`): a shared package that calls `reserve()` is a finding, by any client.
5. **A location with no opening hours saved can't be booked online**: `bookable()` answers `outside_hours` (its detail says `no_hours`) on every online channel, before any other rule. Staff are unaffected: for them no hours saved is still no hours rule. Tested in `@mango/core` and on the database (Saigon's shop, which has none: refused on all three online channels with nothing written, booked at the counter, and booked online once hours are saved). **Two of the three demo shops have no hours, so nothing can be booked online at them until they do.**
6. **Docs:** the currency-exponent note on the inventory below; this section's line on the timing-sensitive test (known issues); root `CLAUDE.md` and the runbook say production now publishes from the `release` branch.

This replaces items 5 and 10 of the list above where they differ, and adds a reason (`not_now`) to item 1's.

**Tests after the review, on a freshly reset database**

- **Unit: 363 in `@mango/core`** (357 before the review), **364 on the platform** (363), **202 on the marketplace**. Typecheck and lint pass for every workspace, the money rule included.
- **Database: 556 of 556** (550 before the review): `booking-rules.test.ts` is 45 tests (39).
- **Races: 150 rounds in this stage** (120 before the review; the fifth race is a hold confirmed at its expiry instant against a new booking at a second place, 10 rounds a shop), **1,023 with stages 1 and 2**. No call answered `40P01` or `try_again`, and Postgres' own count of detected deadlocks did not move.
- **Browser:** the full suite, 375 px and 1280 px, two workers: 142 tests, **135 passed, 7 skipped, 0 failed**.
- Each suite was run on its own, one after the other.

**Known issues and follow-ups**

- **The lock-timeout test is timing-sensitive under load.** It expects `reserve()` to give up between 5.5 and 8 seconds after it was sent, while another session holds a lock for 9. On a machine busy with other work (typecheck, lint or the browser suite at the same time) the API call can start late or the statement timeout can win, and the test fails without anything being wrong. Run the database suite on its own; if it fails alone, that is a finding.
- **The race for a hold confirmed at its expiry instant does not prove the fix by itself.** It depends on timing (it passes with and without the listing's row in `confirm_hold()`); the held-in-place tests are the proof.
- **`bookOnline()` needs the service-role key where it runs.** The runbook says that key is never on Netlify, because the app did not use it. Nothing calls `bookOnline()` yet; when Phase 8 or 3M gives it a caller, the key goes to the server environment (never the browser) and the runbook's table changes.
- **A location's rules and a vehicle's minimum days can also be written directly** by an owner or a manager, as every other column of those two tables can (their policies); the ranges are held by the tables. The shop's four settings can't: `save_booking_rules()` only.
- **Nothing on a screen saves a rule or calls `bookOnline()` yet.** Settings › Booking rules is stage 11; the booking page is Phase 8; `marketplace_api` is 3M.
- **`offer()` reads without a lock.** Stock and the cap can change between its read and `reserve()`, which has the last word: the caller then gets `unavailable` or `cap_reached` from `reserve()` instead.
- **Request mode** still needs its own state and migration before Moto Mangos books through the platform (carried to 3M from PR 36).
- A race test shows a race is closed for the timings it hit.

**Before this goes to staging** (the owner's word each time, plan Q17): nothing to count first. The migration adds nullable columns with no default and re-creates two functions; migrations `20261116000100` and `20261116000200` must be there in their merged form. Afterwards: every location and product reads empty rules, every shop reads empty default buffers, and counts of products, units, blocks and audit rows are unchanged.

**On staging since 16 Nov 2026; not on live.** The migration (`20261116000300_platform_booking_rules`) was pushed to staging (`mango-works-staging`, `qafhmdxsodeqkeznafaq`) at 15:15 UTC, from `main` at `9749bf4`, with `npx supabase db push --db-url` (never `--linked`). Staging records 63 of 63. Live was not touched.

- **Read-only checks first**, in one read-only transaction; all four passed:
  1. 62 migrations on record, newest `20261116000200`; `20261116000300` absent, and none that sorts after it.
  2. The migration re-creates four functions that existed, not two. Each had `main`'s body as of `65cc20f` (just before PR 38 merged), by MD5 of the stored source against the body in `20261116000200`, the last migration that wrote each: `reserve` `3a3a1865…`, `confirm_hold` `be90036c…`, `availability` `c62fd4ec…`, `booking_roles` `6a2a6bd5…`. The three new functions (`save_booking_rules`, `booking_inputs`, `json_int_between`) did not exist.
  3. None of the eight rule columns existed (four on `locations`, two on `products`, two on `tenants`), nor the check `products_min_days_vehicle_check`.
  4. Counts taken of every `platform` table (below).
- **The dry run** listed exactly this one migration. The push applied it in about eight seconds.
- **After, read-only:**
  - 63 migrations on record, newest `20261116000300`.
  - Every rule column is empty: 4 locations, 32 products and 3 shops, no value in any of the eight.
  - All three shops (`big-fleet`, `bsr`, `saigon-scooters`) read overbooking off, a hold of 15 minutes and no default buffers.
  - `save_booking_rules()` can be executed by `authenticated` only: not by the service role, `anon` or PUBLIC.
  - The four re-created functions now have this migration's bodies, by MD5 against `main`: `reserve` `d38413ff…`, `confirm_hold` `744aefe0…`, `availability` `ce99cff2…`, `booking_roles` `51a20ff2…`.
  - Both cron jobs are still active: `platform-renewal-notifications` (`7 * * * *`) and `platform-release-expired-holds` (`* * * * *`). The second ran at 15:15 and 15:16 UTC, either side of the push, and succeeded both times.
- **Counts, the same before and after:** 32 products, 205 units, 21 blocks, 0 reservations, 3,415 audit rows, 13 pricing rows (5 price lists with 150 days, 1 settings row), 3 shops, 4 locations; every other `platform` table the same too. The same checksums before and after over products, locations and shops with the new columns left out, and over units, blocks, pricing rows, price lists and their days, and the settings row.
- **Two of the three demo shops have no opening hours on staging, so they can't be booked online until hours are saved.** `big-fleet` (2 locations) and `saigon-scooters` (1 location) have no row in `location_hours`; `bsr` has all seven days. A location with no hours saved answers `outside_hours` on every online channel (decision 10 above); staff bookings are unaffected.
- **Not run against staging:** the browser suite. CI ran all of it on a clean local database.

**Local set-up.** This worktree has its own stack, `Bike_Booking_phase2_s3` on ports 6332x; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. Stage 2's stack was stopped (not removed).

**Next:** stage 4, the pricer's included quantity and the quote snapshot (`@mango/core` only, no migration).

## Phase 2, stage 4: the pricer's included quantity and the quote snapshot (branch `platform/phase-2-stage-4-pricer-snapshot`, 16 Nov 2026)

The fourth build stage of Phase 2, of eleven (`docs/phase-2-plan.md` §5.1, §5.2 (step 4's pricing only), §5.4, §8; the owner's answers in §10, Q9). **`@mango/core` only: no migration, no database change, nothing on a screen.** `docs/platform/SPEC.md` does not have this yet (the owner maintains it).

**What changed**

- **`quote()` step 4, the included quantity** (`packages/core/src/quote.ts`). A line for gear or a service taken with a vehicle names that vehicle's line and how many units come free with each one (`extraOf: { lineId, includedQuantity }`):
  - allowance = included per vehicle × the vehicle line's quantity; charged = max(0, quantity − allowance); list price = unit price × charged quantity.
  - The plan's examples are tests: a scooter with 2 helmets included, 3 taken at ฿50 a day for 7 days: 1 charged, ฿350; two scooters and 5 helmets: 4 included, 1 charged.
  - Quoted lines gain `parentLineId`, `includedQuantity` and `chargedQuantity`. A line with no parent reads 0 included and every unit charged, and is priced exactly as before.
  - Included units are not a discount: they are in no discount total. From the list price on, an extra is a line like any other: seasons on its charged units, discounts, its own tax rate, no deposit.
- **`lineTaxShares()`**: each line's share of its rate group's VAT, in proportion to what the line comes to, leftover minor units to the largest remainders, so the shares add up to the invoice's VAT lines exactly (Q9). VAT is still worked out once per invoice and rate; the invoice's figure is the one of record. Three lines of ฿350: VAT ฿68.69, shared 22.90, 22.90, 22.89 (line by line it would have been ฿68.70).
- **`lineDeposits()`**: each vehicle line's own deposit in the per-vehicle mode; `depositAmount()` is now their sum, the same figure as before.
- **`packages/core/src/quote-snapshot.ts`** (new; exported as `@mango/core/quote-snapshot`):
  - **`snapshotQuote(input, context)`** prices the invoice itself (it calls `quote()` on the input: review of PR 40, below) and turns it into plain JSON: keys in snake_case, every amount a string of digits in minor units (a season amount may lead with "-"; nothing else is signed), every instant an ISO string in UTC, and `version` 1. `context` adds what the pricer never needed: the currency and its exponent, `pricedAt`, each line's product name and type, the tax profile's id and name, each season's name, each coupon's id and code. A name that is missing is an error, not an empty field. An invoice with a line that can't be priced, or a line with charge rules, is refused.
  - **`readSnapshot(stored)`** reads it back with amounts as `bigint` and instants as `Date`. It takes the stored data and nothing else, so it can't look up a profile, a price list, a season or a coupon. It is strict about the shape and about each value on its own: a missing field, an unknown field, an amount that is a number, has a decimal point or a leading zero, a quantity under 1, an exponent outside 0 to 4, a tax rate outside 0 to 10000, or a currency that is not three capitals throws `SnapshotError`. It does not check that the lines add up: that is Phase 3's save check.
  - **`readSnapshotLine(stored)`** reads one stored line on its own, as an order line's `snapshot jsonb` keeps it. Each stored line carries the `version`, so it is upgraded and read without its invoice.
  - **Every field of §5.4, and three more** (review of PR 40). On each line: the version; currency and exponent; product id, name and type; start, end, the original pickup for a continuation, the time zone, the charged periods and their unit; quantity, included and charged; **the allowance per vehicle** (`included_per_vehicle`: what `extraOf.includedQuantity` was, empty for a line with no parent); the unit price with the pricer's basis; the list price; **the way of pricing as it was passed in** (the list's 30 totals, the hourly price, the long-stay rate, or the flat fee); each season (rule id, name, percentage, periods inside and in all, amount); the season total and price; each discount (id, source, the coupon's id and code, percentage or fixed and its value, what it took from this line); the discount total; the amount; taxable, rate, profile id and name, the shop's style; the tax share; the line's deposit. On the invoice: the totals; one entry per rate (rate, profile names, base, net, VAT, gross, style); the non-taxable part; credits; **every discount the invoice was priced with** (`discounts`: id, source, the coupon's id and code, percentage or fixed and its value, all lines or the lines it was aimed at, and what it took in total, a coupon that took 0 included); the deposit with its mode, its number and whether it came from the order, the customer or the shop; `priced_at`; `version`.
  - **It prices nothing itself.** It calls `quote()`, copies what went in and what came out, and takes the tax share and the line deposit from `quote.ts`. Its only sums are additions and one subtraction (a line's season total; what a discount took over its lines).
  - **Versions.** `UPGRADES[n]` turns a stored version n into n + 1 as it is read, in two parts: one for the invoice and one for a line, so a line stored alone takes the line part. A stored snapshot is never rewritten. A version newer than the code knows is refused, not guessed at, and so is an invoice whose lines don't carry its version.
- **`offer()` needed no change**: it passes `quote()`'s input through, so an extra with included units is priced that way (one new test). Stage 3's item 16 ("extras are priced as lines of their own until stage 4") is done for the pricer; stage 5's adapter fills `extraOf` from `product_extras`.
- Root `CLAUDE.md`: a new section, "Not tied to Supabase" (below). `packages/core/README.md` names the new module.

**Phase 3's columns, confirmed** (plan §5.4, "fixed now"). No column added or dropped. Each order-line column is a field of the stored line under the same name, and a test holds that:

| On each order line | From the snapshot line | Notes |
| --- | --- | --- |
| `list_price` | `list_price` | Unit price × charged quantity |
| `season_total` | `season_total` | Signed: negative when seasons lower the price |
| `discount_total` | `discount_total` | |
| `amount` | `amount` | |
| `tax_rate_bp` | `tax_rate_bp` | Empty for a line that is not taxable |
| `tax_profile_id`, `tax_profile_name` | the same | Empty for a line that is not taxable. Reference only |
| `tax_inclusive` | `tax_inclusive` | |
| `tax_amount` | `tax_amount` | The share; 0, not empty, for a line that is not taxable |
| `deposit` | `deposit` | Empty unless the mode is per vehicle and the line is a vehicle |
| `currency` | `currency` | The line also has `exponent` |
| `snapshot jsonb` | the whole stored line | With its `version`; read with `readSnapshotLine()` |

On each invoice: its totals, its rate groups and `snapshot jsonb` (the whole stored snapshot). **Phase 3's save check needs addition and comparison only**, and a test runs it on every pinned invoice: list price + season total = season price; season price − discount total = amount; a line's discounts add up to its discount total; each discount's amounts over the lines add up to its total on the invoice, and those totals to the invoice's discount; included + charged = quantity; the lines add up to each total; each rate group's base is its lines less its credits; net + VAT = gross; the groups' gross + the non-taxable part = the total; the lines' tax shares add up to each VAT line; the lines' deposits add up to the invoice's in the per-vehicle mode.

**Also in this stage**

1. **Four standing rules in the root `CLAUDE.md`** ("Not tied to Supabase": the owner plans to move from Supabase to Neon after Phase 3): all database access goes through `packages/db`; file storage sits behind one module; sign-in goes through one helper with no Supabase-only features; RLS uses the `my_tenant_ids()`-style helpers and not `auth.uid()` directly. What does not follow them yet is listed at the end of this section.
2. **The line saying the review is not on PR 38 is gone** from stage 3's section.
3. **The "other way round" `confirm_hold()` test is strengthened** (`apps/platform/tests/db/booking-rules.test.ts`). As it was, the confirm began after the expiry and the booking was at the same place, so it passed with or without the listing's row in `confirm_hold()` (checked: it passes with the lock taken out). Now:
   - the confirm's transaction begins **before** the expiry (the session prints that its `now()` is earlier) and gets to its work five seconds on;
   - a new Moto Mangos booking at a **second place** of the shop, begun after the expiry, takes the cap's one place and is left unsaved. It shares no product lock with the confirm, and it does not release the hold (another place's), so only the listing's row stands between them;
   - the confirm is **seen in `pg_locks` waiting at the listing's row** (it has that row's tuple lock and waits for a transaction), and `pg_blocking_pids` names the booking's session as the one it waits for;
   - the booking saves; the confirm answers `hold_expired`, judged by the clock after the expiry; one reservation is `reserved` (the new one), the hold is still a run-out hold, and Postgres counts no deadlock.
   - **With the fix removed it fails.** `confirm_hold()` was put into the local database without the listing block (the products' and listings' rows and `clock_timestamp()`), by hand, then restored from the migration's text. The test failed on three counts: the confirm answered without ever waiting at the listing's row; it was not waiting for the booking; and it answered `ok`, so the cap of one was passed by one. Restored, it passed five times in a row.
4. **Carried to stage 5** is below.

**Where this differs from the plan or the brief, or decides what they left open** (say if any should change)

1. **`includedQuantity` on a quoted line is how many of that line's units are free, never more than its quantity.** Two scooters with 2 helmets each and 3 helmets taken reads "3 included, 0 charged", not the plan's formula taken literally ("4 included"). So included + charged = quantity on every line, which Phase 3's save check can add up. The allowance is stored beside it, per vehicle (`included_per_vehicle`: 2), with the parent line's id, so adding a helmet later needs no look at `product_extras` as it is by then.
2. **The pricer does not default an extra's dates to its vehicle's.** A line's dates stay required; stage 5's adapter gives an extra its vehicle's dates. An extra with its own dates (helmets for 3 of the 7 days) is priced on them.
3. **What step 4 refuses** (`bad_input`): a parent that is not on the invoice, is the line itself, is not a vehicle, or is itself an extra; a vehicle as an extra; an included quantity that is negative or not whole; and **two lines of the same product naming the same parent**, which would each take the free units. These are checked before "can't be priced" is answered, so a wrong parent is `bad_input` even when another line has no price yet.
4. **A season on a line whose units are all included** still lists the rule, with an amount of 0.
5. **An older version still reads, tested two ways, because only version 1 exists.** A version 1 snapshot is written out by hand in the test: it reads to the satang, and it is exactly what the code writes today for that invoice, so the stored shape can't change without that test failing and a version being added. And the upgrade chain is run with made-up steps for a version 2 and a version 3 (a field added, then renamed): a version 1 snapshot comes out as version 3, a version 2 takes only the second step, and a gap in the chain is an error. The first real step is written with version 2.
6. **An early return has no invoice of its own**, so its pinned figures (฿1,500 of ฿3,000; ฿1,250 of ฿2,500) are tested the way Phase 3 will work them out: the period is rebuilt from **the stored snapshot of the period the return falls in**, and `earlyReturn()` is run on that. For a rental that was never extended or swapped that is the first booking's invoice; after an extension or a swap it is the continuation's invoice, whose line carries the rental's original pickup. (See "For Phase 3" below: what an early return leaves to be stored.) The swap and the cheaper bike are tested the same way, and the swap's own invoice is snapshotted too. One more test changes the shop's list after the snapshot: the shares still come from the list as it was.
7. **The stored keys are snake_case** (`list_price`, `tax_rate_bp`), as the plan's column list and the database's own rows are; what `readSnapshot()` returns is camelCase like the rest of `@mango/core`.
8. **A rate group stores `profile_names`**, a list: two profiles at one rate share a VAT line.
9. **Charge rules are not in the snapshot.** `RentalSpan.rules` is an empty type today (charge rules come after Phase 3). When they are built the line gains them and the version goes to 2. Until then `snapshotQuote()` refuses a line whose rules have any key, so they can't be dropped without anyone noticing.
10. **Nothing calls `snapshotQuote()` yet.** Phase 3 stores it. `offer()` and `bookOnline()` are unchanged.
11. **The older test files are not changed** (`quote.test.ts`, `rental-period.test.ts`): they are the proof that a line with no parent is priced as before. Their invoices are restated in `quote-pinned.fixtures.ts` so the snapshot is tested on the same ones.
12. **`snapshotQuote(input, context)` calls `quote()` itself** (the owner, 17 Nov 2026), where the plan had `snapshotQuote(input, quote, context)`; §5.4 of the plan now has the two-argument form. Given a quote from outside it could only check the line ids: a quote of three bikes beside an input of one was stored with the one's prices. Now the two can't disagree.
13. **The invoice has a `discounts` list of its own**, which §5.4 did not name (it does now, with the line's `version` and `included_per_vehicle`). A line lists only the discounts that took something from it, so a coupon's target lines, and a coupon that took 0, were nowhere.

**Tests**

- **Unit: 522 in `@mango/core`** (363 before; 480 before the review of PR 40, 506 after the first), **364 on the platform** and **202 on the marketplace** (both unchanged). Typecheck and lint pass for every workspace, the one-pricer (money) rule included.
  - `quote-extras.test.ts` (42): included quantity with one vehicle and with several; more included than taken; an extra priced each way (a flat fee per hour, day, week and month, by rental length, a fixed price); a free service; an extra with no price yet answering "can't be priced" even when all of it is included; in a currency with no decimals; included units in no discount total and no VAT base; seasons, a percentage and a fixed discount on the charged units; its own tax rate; no deposit; every refusal; and **every D2 and D3 pinned figure unchanged for lines with no parent** (31 invoices from D2, 8 from D3).
  - `quote-snapshot.test.ts` (116): **every pinned figure snapshotted, turned to JSON text, parsed, read back and compared to the satang** (43 invoices: D2's 31, D3's 8, and four of Phase 2's own: a scooter with helmets included and a free drop-off, a dong shop with a season and a fixed coupon, a dong shop with VAT on top, a New York shop across the night the clocks go forward). Every amount of the quote is compared with the same amount read back, not only the pinned ones.
  - **Tax shares add up to the VAT lines in every one of the 43**, and in 1,500 made-up invoices (a fixed sequence) in two-decimal and zero-decimal amounts, both tax styles, six rates, with percentage and fixed discounts and credits; more than 250 of them needed the leftover rule. In dong: ₫10,001 over three lines is 3,334, 3,333 and 3,334.
  - **A snapshot read back after the profile is renamed, re-rated and archived, the list repriced, the season deleted and the coupon archived is unchanged**: the changes are made in place in the very objects the snapshot was made from, the same booking priced again comes to ฿2,800 where it was ฿1,152, and the stored snapshot reads exactly as before.
  - The stored form (every amount a string of digits; the only numbers are counts, basis points, the exponent and the version); every field of §5.4 on a line, pinned whole; Phase 3's columns and its check by addition; versions; and what reading and writing refuse.
  - One more in `booking-rules.test.ts`: `offer()` with an extra's included units.
  - **The new tests fail when the code is wrong** (tried, then put back): with step 3 on the whole quantity, 25 tests fail; with the tax share rounded line by line, 5 fail.
- **Database: 556 of 556 on the platform, on a freshly reset local database** (the same count as stage 3: one test rewritten, none added).
- **Browser:** the full suite on a freshly reset and seeded database, 375 px and 1280 px, two workers: 142 tests, **135 passed, 7 skipped, 0 failed**, the same as stage 3. No new browser test: nothing on a screen changed.
- Each suite was run on its own, one after the other.

**After the review of PR 40 (17 Nov 2026).** The review is a comment on the PR. Its verdict: the pricer, step 4 and the tax shares are right; the snapshot lacked four things Phase 3 needs. Seven items and one decision of the owner's, all in this PR. Nothing is stored yet, so the shape changed in place and the version is still 1.

1. **Each stored line carries the `version`**, and `readSnapshotLine()` / `upgradeSnapshotLine()` read and upgrade a line stored alone. An upgrade step has an invoice part and a line part. Tests: every line of every pinned invoice reads alone exactly as it reads in its invoice; a line goes from version 1 to 3 by made-up line steps with no invoice; an invoice whose lines don't carry its version is refused.
2. **The allowance per vehicle is stored** on an extra's line (`included_per_vehicle`), empty for a line with no parent.
3. **`snapshotQuote()` refuses a line whose `span.rules` has any key.**
4. **The invoice lists every discount** it was priced with: id, source, the coupon's id and code, kind, value, all lines or the lines aimed at, and the total taken. A coupon that took 0 is there. A coupon's id and code are now needed for every coupon passed in, not only one that took something from a line.
5. **Step 4's checks run before "can't be priced"**, and the comment says so.
6. **The reader is tighter**: no leading zeros (and no "-0"), quantity ≥ 1, counts ≥ 0, exponent 0 to 4, rate 0 to 10000, currency three capitals, each refusal tested. Writing refuses the same values.
7. This section's item 6, the stage 5 carry and "For Phase 3" below.
8. **The owner's decision on the input and the quote not matching:** `snapshotQuote()` takes the input and the context and calls `quote()` itself.

**After the second review of PR 40 (17 Nov 2026).** All eight items of the first were closed; a second reader found four more, all in this PR.

1. **An upgrade step that drops or renames `lines` is an error.** It fell back to an empty list, so the invoice read as a valid one with no lines. A step must leave a list of line objects.
2. **`quote()` refuses a discount that names a line more than once** (`bad_input`). 10% on `["bike", "bike"]` took 20%, and a fixed amount named twice could take more than the line came to. It was so since stage D2; nothing built a list with a repeat. Checked before "can't be priced" is answered. The test is in `quote-extras.test.ts`, so `quote.test.ts` is still as D2 left it.
3. **The guard against two discounts sharing an id is tested.** `quote()` accepts them (each line lists the id twice); the snapshot names a discount by its id, so `snapshotQuote()` refuses.
4. **Each write-side refusal has one guard and one test that names its message**: a line the context says nothing about, a product type that disagrees with the priced line, a taxed line with no profile, a season or a coupon with no name to keep, the currency, the exponent, `pricedAt`, two discounts with one id, charge rules, an invoice that can't be priced. The currency and the exponent were checked twice (once in `buildSnapshot`, once as they are written), so taking either check out failed nothing: they are checked once now, as they are written, by the reader's own rules.
5. Also: **a season's name is looked up as the context's own key**, as a line's and a coupon's already were (a rule whose id is `constructor` got the name "Object").
6. **Each fix broken once, then put back:** 18 breaks, one guard at a time, and each failed at least one test.

**For Phase 3** (from the two reviews; none of it is built here)

- **Lines are never re-sorted, and their tax shares never recomputed, after storing.** Where two lines' remainders tie, the spare minor unit goes to the earlier line, so the same lines in another order give different shares (weights 5, 3, 5 and 3, 5, 5). The stored share is the one of record for that line; the order of the stored lines is the invoice's order.
- **A refund's credit note needs VAT figures of its own.** `earlyReturn()` and `settleSwap()` answer how much is left over, and nothing in `@mango/core` works out or stores the VAT in a refund. On a shop that adds tax on top, a line's `amount` is net, so the figure they give leaves out the VAT the customer paid: the refund must include it. That is pricer work (a rate group's VAT on the refunded amount, rounded once) and a stored document, so "no pricer change in Phase 3" does not hold for a refund. A credit kept, or "no charge", needs neither.
- **An early return's outcome is stored when it happens, never recomputed**: the return time, the period's list price, the used and unused parts, the money carried, the shop's choice and what became of it. Working it out again later would run `unitPrice()` on the stored prices with whatever the code is by then (charge rules, for one).
- **A vehicle line of more than one unit** holds several bikes in one amount, one tax share and one deposit. A swap or an early return of one of them, and a per-bike report, need that line's figures per unit, which is a division. Phase 3 decides: one line per unit, or a split made in `@mango/core`.

- **What `readSnapshot()` still does not check belongs in Phase 3's save check**, beside the adding-up. It checks the shape and each of the values listed above on its own, and no more:
  - **Unbounded numbers:** a discount's `percent_bp` (on a line and on the invoice) and the deposit's; the counts inside the unit price's basis (`hours`, `days`, `months`, `leftover_days`, `count`); a season's `adjust_bp`.
  - **Nothing across fields:** a line's currency and exponent matching the invoice's; a parent line that is on the invoice (and `included_per_vehicle` set exactly when there is one); `end` after `start`. The same goes for a percentage discount with no percentage, a taxable line with no rate, and two lines, discounts or rate groups with one id.
  - An amount has no length limit here; the column's type sets one.
- **A line's season amounts need not add up to its season total, so that sum must not be checked.** The season price is held at 0: two rules of −60% on ฿1,400 store −840 and −840 with a season total of −1,400 and a season price of 0. What does hold, and is checked, is list price + season total = season price.

**Carried to stage 5** (the owner's, 16 Nov 2026, and two found here)

- **`confirm_hold()`, `cancel_reservation()`, `assign_units()` and `move_unit()` get their own lock timeout, like `reserve()`'s 6 seconds**, so a lock wait that runs out answers `55P03` and not `57014`. **Staff callers of `reserve()` handle `55P03`** (today only `bookOnline()` does).
- Found here: **`pricing_inputs()` returns a product's tax profile name but not its id, and no product name.** The snapshot needs both. Stage 5 re-creates `pricing_inputs()` for extras; they can go in then, or Phase 3's caller reads them itself. **The id is the effective tax profile id: `coalesce(product's, shop default)`**, the same profile the name and the rate already come from (the join in `pricing_inputs()`), not the product's own column, which is empty for a product on the shop's default. Nothing else is missing: the product type, the profile's name, each season's name and the currency are there, and the exponent is `currencyExponent()` in `@mango/core`.
- Found here: stage 5's adapter (`lib/pricing-inputs.ts`) fills `extraOf` and gives an extra its vehicle's dates (item 2 above).

**What does not follow the four "Not tied to Supabase" rules yet** (found by searching, not a full audit; nothing here was changed)

- **Database access outside `packages/db`** (files that import `@supabase/*` themselves): both apps' `proxy.ts` and `app/auth/confirm/route.ts`; the marketplace's `lib/admin-queue.ts`, `lib/auth/sync-role.ts` and `lib/stations/merge.ts`; the platform's `scripts/seed.mts` and `scripts/load-bsr-pricing.mts`; both apps' `scripts/create-line-provider.mjs` (on `main` before this list; found by the lint rule's check, PR 45); and the test helpers (`tests/db/helpers.ts` in both apps, `e2e/shop-settings.ts`). **Since PR 45 ESLint refuses `@supabase/*` in `apps/`, type imports included**, except in these files (`supabaseAllowed` in each app's `eslint.config.mjs`).
- **File storage** is called directly in four marketplace files (`app/admin/actions.ts`, `app/vendor/actions/fleet.ts`, `app/vendor/actions/shop.ts`, `components/photo-picker.tsx`). The platform stores no file yet, so the one module does not exist: the first platform feature that stores a file creates it.
- **Sign-in** is called directly from each app's login form and its `auth/callback`, `auth/confirm` and `auth/signout` routes: there is no one helper yet.
- **RLS:** one platform policy calls `auth.uid()` directly (a member reading their own membership row, `20261110000100_platform_schema.sql`). The helpers themselves, the audit function and the "who did it" columns read `auth.uid()` too, and several tables have keys to `auth.users`: those are the places the move changes. The marketplace's own policies (the 27 older migrations) were not looked at.

**Known issues and follow-ups**

- The strengthened `confirm_hold()` test depends on timing in one place: the booking must hold the listing's row before the confirm's five seconds are up. It checks that itself and says so ("timing, run again") rather than report a false finding. It also waits to be clear of the minute's sweep, so it can take up to 20 seconds to start.
- `quote-pinned.fixtures.ts` restates the older tests' invoices; if a D2 or D3 figure is ever changed on purpose, both places change.
- A race test shows a race is closed for the timings it hit.

**Local set-up.** This worktree has its own stack, `Bike_Booking_phase2_s4` on ports 6432x, started with CI's service list (`supabase start -x studio,imgproxy,edge-runtime,logflare,vector,realtime,storage-api,postgres-meta,supavisor`): with stage 3's stack and another project's still running, the full list timed out on the analytics container. `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. Stage 3's stack was left running.

**Next:** stage 5, extras in the database (migration 4): `product_extras`, `save_product_extras()`, `pricing_inputs()` with extras, the adapter in `lib/pricing-inputs.ts`, and the carried list above. **Done: see stage 5, below.**

## Phase 2, stage 5: extras in the database (branch `platform/phase-2-stage-5-extras-db`, 17 Nov 2026)

The fifth build stage of Phase 2, of eleven (`docs/phase-2-plan.md` §5.2, §6, §8; the owner's answers in §10, Q16). **Database, the pricing adapter and the staff path to the booking functions: nothing on a screen changes** (the Extras tab and Settings › Extras are stage 6). **On staging since 17 Nov 2026** (64 of 64; see "On staging" below); **not on live.** `docs/platform/SPEC.md` does not have this yet (the owner maintains it).

**What changed**

- **One new migration, `20261117000100_platform_product_extras`** (migration 4 of the plan). No earlier migration is touched.
  - **`platform.product_extras`**: a gear or service product offered with one vehicle product, or with every vehicle (`product_id` empty). `included_quantity` (0 to 1000, free with each vehicle), `max_quantity` (**the most per vehicle**; empty for no limit, else 1 to 1000 and never below the included quantity), `sort_position`. One row per (vehicle or "every vehicle", extra). The vehicle must be a vehicle and the extra gear or a service: both types are held by the composite keys to `products`, so neither can drift. It holds no amount. Every member reads; nobody signed in writes it directly; grants written on purpose (`service_role` too); `updated_at`. A deleted product takes its links with it.
  - **`platform.save_product_extras(p_tenant_id, p_product_id, p_extras)`**: owners and managers. Replaces a vehicle's whole list in one call, in the order given; `p_product_id` empty is the "every vehicle" list. Rows that stay keep their id; all of it or none of it; one `extras_change` audit event when the list changed, none when it did not. Not the server's (revoked from the service role).
  - **`platform_private.extras_roles()`**, mirrored by `apps/platform/lib/extras-permissions.ts`; a database test compares the two.
  - **`platform.pricing_inputs()` re-created** from its body in the database (`pg_get_functiondef`), grants restated (members and the server, as before). Three additions:
    - `extras`: for each vehicle asked about, what is offered with it. **A vehicle's own row wins over the "every vehicle" row for the same extra**; that rule is in this one place. A retired extra is not offered. Any member gets it, so a mechanic or a driver gets the extras and still no prices.
    - on each product: `product_name`, and `tax_profile_id`, **the profile in force** (`coalesce(the product's, the shop's default)`), from the same joined row the rate and the name already come from.
    - the extras' own pricing rows and seasons come back beside the ones asked for, so one call prices a vehicle with what goes with it.
  - **`confirm_hold()`, `cancel_reservation()`, `assign_units()` and `move_unit()` have a 6-second lock timeout**, as `reserve()` has had since stage 3. A wait for a lock that runs out raises `55P03`, before the API's 8-second statement timeout can answer `57014`.
- **`apps/platform/lib/pricing-inputs.ts`, the adapter**
  - A line may say it is an extra of a vehicle's line (`extraOf: "<line id>"`). It then **takes its vehicle's dates unless it has its own** (stage 4's item 2), its vehicle's original pickup on a later period, and its included quantity from the database's rows for that vehicle. A product that is not offered with that vehicle has nothing free. `quote()` does step 4 with it; the adapter still does no arithmetic.
  - `extrasOf()` and `includedWith()` read the rows; `snapshotContextFor()` builds `snapshotQuote()`'s context (names, the profile in force by id and name, each season's name, the currency and its exponent) from the same rows.
  - `bookOnline()` passes each extra line's parent, so helmets booked online with a scooter are priced with the scooter's allowance.
- **`apps/platform/lib/staff-booking.ts` (new): the staff paths.** `reserveAsStaff()`, `confirmHold()`, `cancelReservation()`, `assignUnits()` and `moveUnit()`: a signed-in member's call to each booking function. A lock that could not be had in time (`55P03`, or `57014` when shorter waits added up) is answered `{ ok: false, reason: "try_again" }`, the same answer the functions give for a broken deadlock; any other error is thrown. `lib/try-again.ts` holds the two codes, and `bookOnline()` uses it too. The vehicle's Details form now moves a booked unit through `moveUnit()`; the other four have no screen yet (Phase 3 calls them).
- **Root `CLAUDE.md`**: two lines under the lock order (saving a vehicle's extras; the 6-second lock timeout and who answers `try_again`). **`docs/phase-2-plan.md` §4**: the `save_product_extras` row says how it is built. Types regenerated.

**Lock order of `save_product_extras()`**: no advisory lock; rows only.

1. The vehicle product's row, `for no key update`. For the "every vehicle" list there is no vehicle, so the shop's row instead (`for no key update`, as `save_booking_rules()` takes it).
2. The extra products' rows, `for key share`, in id order.
3. The list's own rows, in extra-id order; then the deletes, updates and inserts, in the same order.

A booking takes product rows `for share` and never a `product_extras` row, so a booking and a save can only take turns at the vehicle's row. `move_unit()` takes product rows `for no key update`: the same.

**Where this differs from the plan or the brief, or decides what they left open** (say if any should change)

1. **The four booking functions are not re-created.** The lock timeout is a setting on the function (`alter function … set lock_timeout = '6s'`), so their bodies and grants are exactly as stage 3 left them. The brief read "re-created functions are minimal diffs"; this is smaller than one. Only `pricing_inputs()` is re-created.
2. **`save_product_extras()` locks the extra products' rows between the vehicle's row and the links** (the plan's §4: "the vehicle product's row, then its extra links"). Deleting a product locks its row and then, by the cascade, its links; a save that held a link and then needed the product's row (its foreign key) would cross it. Taken in this order the save only waits.
3. **The "every vehicle" list is saved under the shop's row**, which the plan did not say. Without something to hold, two saves of that list at once could each insert into an empty list and leave both.
4. **`pricing_inputs()` returns more rows than it is asked for**: the extras' own pricing and seasons. Asked about a scooter alone it returns the scooter, its helmets and its delivery. Nothing asked for is missing. **Corrected after the review of PR 43:** not every caller looked products up by id. The adapter and the Pricing tab did; the Moto Mangos tab read the first row, and the Pricing tab's seasons card listed every season returned (both fixed, below).
5. **`max_quantity` is stored and returned, and nothing enforces it yet.** The plan has it bind online channels only (Q16); the place is `bookOnline()`, which has no caller, and `reserve()` does not read `product_extras` at all (so a booking never locks one). **It is per vehicle, "up to N per bike" (the owner, 17 Nov 2026):** for a booking, the most is `max_quantity` × the number of vehicles the extra is offered with, exactly as the included quantity is counted (2 scooters and a most of 2: up to 4 helmets). The column comment, the adapter and the plan's §5.2 and §7 say so, and stage 6's screen label is **"Most per vehicle"** (the plan had "most per booking"). **Not enforced in this stage, on the owner's word**, because it is not a one-line check: it needs each extra line matched to its vehicle's row in `bookOnline()`, a refusal reason of its own, and tests. **To do with the online channels, in stage 6 or stage 11:** `bookOnline()` refuses an extra line whose quantity is above `max_quantity` × its vehicle line's quantity; staff paths are never bound.
6. **A product that is not offered with a vehicle can still be priced as that vehicle's extra**, with nothing free: staff may add any gear to a bike. `bookOnline()` does not refuse it either (see 5).
7. **A retired extra stays linked and is not offered** (left out of the read). Retiring a helmet does not rewrite every vehicle's list, and bringing it back brings it back.
8. **No row-level audit on `product_extras`**: one `extras_change` event per save, with the list before and after, on the vehicle's id (or `every_vehicle`). `price_rule_products`, the other list of links, is the same. A product deleted with links leaves no extras event (the product's own delete is audited).
9. **Two kinds of answer, as in stage 1.** `save_product_extras()` raises: `only_owner_or_manager` (42501), `invalid_extras` (22023), `product_not_found` and `extra_not_found` (another shop's product is answered exactly like a made-up id), `not_a_vehicle`, `not_an_extra`. It answers the saved list.
10. **`57014` can still arrive, and is answered the same way.** Two `move_unit()` calls for one unit sent at the same instant each took one of the two product locks and waited for the other's, behind a third session: two waits of under 6 seconds added up to the API's 8. Found while writing the test, which now sends one at a time. The staff path and `bookOnline()` answer `try_again` for both codes.

**Tests**

- **Database: 588 of 588 on the platform, on a freshly reset local database** (556 before). New: `product-extras.test.ts` (29) and 3 in `default-grants.test.ts`. The isolation harness has a fixture row, a forged row and a change to try for `product_extras`. Changed on purpose: two `product-pricing` tests expect the new `extras` key, and the grants tests' pinned settings of the four functions now read `lock_timeout=6s`.
  - **`save_product_extras()`**: every one of the five roles; another shop's five roles, a stranger, a signed-out visitor and the server, with the shop's lists unchanged; another shop's vehicle or extra answered exactly like a made-up id, beside the same call with one; every member reads the table and nobody signed in writes it by hand; the list in the order given, rows that stay keeping their id, one event per change and none for the same list again; the "every vehicle" list as a list of its own; a deleted product taking its links.
  - **What it refuses** (20 cases, each leaving every row as it was): **a most below the included quantity**; a most of 0; a negative, fractional, text or over-1000 included quantity; an unknown key; no extra named; the same extra twice; not a list; more than 100; **an extra of the wrong type** (a vehicle, the vehicle itself, an item for sale, in a vehicle's list and in the shop's); a parent that is gear or a service; a good row beside a bad one. **The table holds the same rules** for a row written by hand as the server: each check and key by name, the type that can't be lied about, one row per vehicle and extra, and one per extra in the "every vehicle" list.
  - **`pricing_inputs()`**: **a vehicle's own row winning** over the "every vehicle" row for the same extra, with the rest of the shop's list still coming with it and a vehicle with no rows of its own getting the shop's list as it is; the extras' own prices beside the vehicle asked for; each product's name; **the tax profile in force by id** (a product on the shop's default reads the default's id while its own column is empty; one with its own profile reads that; one that is not taxable reads none); no extras for gear or a service asked about alone; a retired extra not offered; staff the same as the owner; a mechanic and a driver the extras and no price; the server; another shop's member, a stranger and a signed-out visitor nothing.
  - **`quote()` fed by the adapter gives stage 4's pinned figures from real rows**: a scooter with 2 helmets included, 3 taken at ฿50 a day for 7 days, the helmets with no dates of their own: 1 charged, ฿350, ฿1,750 in all with VAT ฿114.49; two scooters and 5 helmets: 4 included, 1 charged, ฿3,150; two scooters and 3 helmets: all 3 free. Also: the shop-wide allowance on a vehicle with no rows of its own, an extra with its own dates, a product not offered with the vehicle (nothing free), and the snapshot made through `snapshotContextFor()` carrying each product's name, the profile in force by id and name, and the allowance per vehicle.
  - **The lock order, held in place** (one side unsaved, the other seen in `pg_locks`): a booking of the scooter and its helmets unsaved, and the save seen waiting for a row with no advisory lock in hand; the save unsaved, and a booking seen waiting for a row with its two product locks and its unit locks in hand; a `move_unit()` unsaved and the save seen waiting; the save unsaved and the move seen waiting with its unit lock in hand. Each then goes through.
  - **The race: 30 rounds** (10 a shop in Bangkok THB, New York USD and Saigon VND): a save of the scooter's list, a save of the shop's list, a counter booking and an online booking of the scooter with helmets, a `move_unit()` of one of its two units and the read, all at the same instant. Every call answered cleanly, both lists were exactly what was sent, and each booking was whole or refused. **1,053 rounds with stages 1 to 3.** **No deadlock:** no call answered `40P01` or `try_again`, and Postgres' own count of detected deadlocks did not move.
  - **The four lock timeouts, through the API as signed-in staff, not psql**: another session holds the product's lock for 9 seconds; `confirm_hold()`, `cancel_reservation()`, `assign_units()` and `move_unit()` each come back after 6 seconds and before 8 with `55P03`, the staff path answers `try_again`, nothing is written (reservations, blocks, units and booking events compared), and the same call goes through when sent again. `move_unit()` is tried with the lock of the product the unit is on, and of the one it goes to. A fifth test does the same for `reserve()` from the counter.
  - **The new tests fail when the code is wrong** (put into the local database by hand, then the database reset): with the "own row wins" condition taken out of `pricing_inputs()`, that test fails (four extras where three are expected); with the timeout taken off the four functions, all four tests fail with `57014`, and `reserve()`'s still passes.
- **Unit: 379 on the platform** (364 before), **522 in `@mango/core`** and **202 on the marketplace** (both unchanged). Typecheck and lint pass for every workspace, the one-pricer (money) rule included.
  - `lib/pricing-inputs.test.ts` (5 more): the pinned figures through the adapter; an extra taking its vehicle's dates and original pickup, or keeping its own; the allowance of the vehicle on the parent line; what it refuses; the snapshot's context, in baht and in dong.
  - `lib/staff-booking.test.ts` (9): each of the five staff calls answering `try_again` for `55P03` and for `57014`, throwing any other error, and passing an answer on; what each sends; the extras role table.
  - `lib/book-online.test.ts` (1 more): helmets booked with a scooter priced as its extra, and all of them still sent to `reserve()`. The static test (no file but `book-online.ts` reaches `reserve()` for an online channel) passes with `staff-booking.ts` in the tree.
- **Browser:** the full suite, 375 px and 1280 px, two workers: 142 tests, **135 passed, 7 skipped, 0 failed**, the same as stage 4. No new browser test: nothing on a screen changed. The vehicle form's move, which now goes through `moveUnit()`, is covered by `unit-move.spec.ts`.
- **Order of the final run:** typecheck, lint and unit; then the database was reset and the database suite run on its own; then the demo seed and the browser suite on that same database (CI's order).

**After the review of PR 43 (17 Nov 2026).** The review is a comment on the PR. Its verdict: the lock order, the lock timeouts, RLS, audit and pricing are sound; two screens misread the wider `pricing_inputs()` answer once any extras row exists. Neither showed yet, because no screen can create an extras row before stage 6. Four items, all in this PR.

1. **The Moto Mangos tab found the vehicle's pricing by position** (`pricing.products[0]`). The rows come in product-id order and now include the vehicle's extras, so with a priced extra whose id sorts first, the "no price by rental length" warning was judged on the helmet's row. It now asks `pricingRowOf(inputs, productId)`, a new reader in the adapter; the Pricing tab uses it too.
2. **The Pricing tab's seasons card listed every season returned**, so it would have shown seasons that apply only to the vehicle's extras. It now lists `seasonsFor(inputs, productId)`: the seasons for every product and the ones that name this product. The price was always right (`seasonsOf()` scopes each season by product).
3. **`bookOnline()` throws a `RangeError` when a line's parent is not an earlier line**, before it reads anything, as `reserve()` requires. `quote()` takes any vehicle line as a parent, so a later one passed `offer()` and `reserve()` then raised a raw `22023`.
4. **Docs:** item 4 of the list above corrected; the stage 6 list below; root `CLAUDE.md` says the hold sweep runs from cron and has no lock timeout.

Also in the same push: **`max_quantity` is the most per vehicle** (the owner, 17 Nov 2026; item 5 above).

**Tests after the review**

- **Unit: 382 on the platform** (379 before the review), **522 in `@mango/core`**, **202 on the marketplace**. Typecheck and lint pass for every workspace, the money rule included. New: in `lib/pricing-inputs.test.ts`, a read whose first row is a priced helmet with an id that sorts before the scooter's (the scooter's row is found by id; the helmet's season is not one of the scooter's); in `lib/book-online.test.ts`, a parent that is a later line, the line itself, a line that isn't there, a negative or a fractional index, each a `RangeError` with nothing read.
- **Database: 589 of 589, on a freshly reset database, the suite run on its own** (588 before the review). New in `product-extras.test.ts` (30 tests): a priced service with an id that sorts before every other is linked to a vehicle priced by rental length; the real read's first row is the service's, the vehicle's row is found by id, and of three seasons returned (every product, this bike, the service alone) the bike's are two.
- **One run before that had 2 failures of 589, both in older lock-timing tests this PR does not touch** (`product-listings`: "save_listing waits for whoever holds the product's row", 405 ms; `recheck-followups`: "team changes in one shop still go one at a time", 475 ms; each expects over 700 ms of a 1.5-second hold). A commit was being made on the same machine during that run. The two files pass alone (51 of 51) and the whole suite passed when run again with nothing beside it. They are the same kind as the `tax-profile-in-use` test noted under the Next.js upgrade: the wait is measured after a poll through `docker exec`, so a slow poll eats into it.
- **Browser:** the full suite on a freshly reset and seeded database, 375 px and 1280 px, two workers: 142 tests, **135 passed, 7 skipped, 0 failed**.
- Race rounds are unchanged: 30 in this stage, 1,053 with stages 1 to 3; no deadlock counted.

**For stage 6** (from the review and the owner, 17 Nov 2026; none of it is built here)

- **A vehicle can opt out of a shop-wide extra: "Not offered for this vehicle"** (the owner's answer, 17 Nov 2026: yes). Today a vehicle's own row can only set its own included quantity and most; it can't say "not offered". This needs a column, for example `offered boolean not null default true` on `product_extras`, **added by stage 6 in a migration of its own** (this stage's migration is not changed): an own row with `offered = false` still wins over the "every vehicle" row and takes the extra out of `pricing_inputs()`'s list for that vehicle; `save_product_extras()` takes the flag; the Extras tab shows the shop-wide line with the switch.
- **`save_product_extras()` needs a lock timeout like the booking functions.** It waits for the vehicle's row behind a booking that holds it; with no timeout a stuck save ends as a raw `57014` from the API's 8 seconds. Stage 6 gives it `lock_timeout = '6s'` and its server action answers "try again" for `55P03` and `57014` (`lib/try-again.ts`).
- **History lines need each extra's name from the product's own delete event.** An `extras_change` event holds product ids only, and a product deleted with links leaves no extras event (item 8 above). To name a helmet that has since been deleted, the History line reads the name from that product's `delete` audit row; one that still exists is read from `products`.
- **The screen label is "Most per vehicle"**, and `max_quantity` is enforced for the online channels here or in stage 11 (item 5 above).
- **`release_expired_holds()` has no lock timeout, on purpose**: it runs from cron, not through the API. Root `CLAUDE.md` says so.

**Known issues and follow-ups**

- **The lock-timeout tests are timing-sensitive under load**, as stage 3's is: each expects a call to give up between 5.5 and 8 seconds after it was sent while another session holds a lock for 9. Run the database suite on its own.
- **`max_quantity` (the most per vehicle) is not enforced anywhere yet** (item 5 above): for the online channels, in stage 6 or 11.
- **`reserve()` still knows nothing of extras**: an extra line is an ordinary gear or service line with a parent. Included units hold stock like charged ones (plan §11), which needs no change there.
- **An extra's reservation still does not follow its vehicle to another place** (stage 2, "For Phase 3").
- Nothing on a screen saves or shows extras yet (stage 6).
- A race test shows a race is closed for the timings it hit.

**Before this goes to staging** (the owner's word each time, plan Q17): nothing to count first. The migration adds one empty table and one function, re-creates `pricing_inputs()` and sets a timeout on four functions. Migrations `20261116000100` to `20261116000300` must be there in their merged form, and `pricing_inputs()` on staging must have `main`'s body (the one from `20261115000100`). Afterwards: `product_extras` is empty; `pricing_inputs()` answers `extras: []` for every shop; the five booking functions each read `lock_timeout=6s`; `save_product_extras()` can be executed by `authenticated` only; counts of products, units, blocks, reservations, pricing rows and audit rows are unchanged.

**On staging since 17 Nov 2026; not on live.** The migration (`20261117000100_platform_product_extras`) was pushed to staging (`mango-works-staging`, `qafhmdxsodeqkeznafaq`) at 10:46 UTC, from `main` at `4d435d0`, with `npx supabase db push --db-url` (never `--linked`). Staging records 64 of 64. Live was not touched.

- **Read-only checks first**, in one read-only transaction; all six passed:
  1. 63 migrations on record, newest `20261116000300`, none at or after `20261117000100`. The CLI's migration list showed 63 matching the repo and this one not yet on staging; the dry run listed exactly this one.
  2. `pricing_inputs(uuid, uuid[])` had `main`'s body, by MD5 of the stored source against the body in `20261115000100`: `5da5271a…` both.
  3. `confirm_hold(uuid, uuid)`, `cancel_reservation(uuid, uuid, uuid)`, `assign_units(uuid, uuid, uuid[])` and `move_unit(uuid, uuid, uuid, uuid, integer, timestamptz, jsonb)` each existed once with exactly those arguments and no lock timeout; `reserve()` already read `lock_timeout=6s`.
  4. No `product_extras` table; no `save_product_extras` or `extras_roles` function.
  5. `authenticated` `statement_timeout=8s`, `anon` `statement_timeout=3s`, `service_role` none; `authenticator` `statement_timeout=8s`, `lock_timeout=8s`. As on 16 Nov.
  6. Postgres 17.11.
- **The push** applied the one migration in about four seconds.
- **After, read-only:**
  - 64 migrations on record, newest `20261117000100`.
  - `product_extras` exists, empty, RLS on, one policy: "Members read product extras" (select, `authenticated`), by `my_tenant_ids(extras_roles('read'))`. Table grants: `authenticated` select only; `service_role` all; `anon` none.
  - `pricing_inputs()` has the migration's body (MD5 `6c662a4f…`, the same as the file's). It answers `extras: []` for all three shops, and each of BSR's 13 product rows has `product_name` and `tax_profile_id`. **`tax_profile_id` is empty on every row on staging** (no priced product is taxable under a profile there), so a filled one was not seen on staging; the database tests cover it.
  - `confirm_hold`, `cancel_reservation`, `assign_units` and `move_unit` each read `lock_timeout=6s` in `pg_proc.proconfig`, with `reserve`. `save_product_extras` has none (stage 6).
  - `save_product_extras()`: `authenticated` can execute; `anon` and `service_role` cannot. `extras_roles()` the same. `pricing_inputs()`: `authenticated` and `service_role`, not `anon`.
- **Smoke test through the API, as BSR's demo users, then removed** (10:49 UTC):
  - Signed out, a save is refused (401). **As `staff@bsr.demo.test` a save is refused with `only_owner_or_manager` (403), as designed**, so the two saves were made as `owner@bsr.demo.test` and everything was read as staff.
  - Saved: "Drivers License Assistance" on Honda ADV 160 (2025-2026) with 2 included and at most 4; the same extra on the "every vehicle" list with 1 included. Staff read both rows.
  - `pricing_inputs()` as staff: the ADV 160 got one row, its own (2 included, most 4, `every_vehicle` false); Honda Click 160 got the shop-wide row (1 included, `every_vehicle` true). The extra's own product row came back beside the vehicles'.
  - `quote()` for the ADV 160, 3 days, no extras: the whole result was identical before the saves, with the extras saved, and after they were removed (total 90000 minor units, THB 900.00).
  - Both lists were saved empty again: `product_extras` has 0 rows and `pricing_inputs()` answers `extras: []`.
- **Counts, the same before and after** for every `platform` table (32 products, 205 units, 21 blocks, 0 reservations, 13 pricing rows, 3 shops), **except `audit_events`: 3,415 before, 3,419 after.** The four are the smoke test's `extras_change` events (two saves, two clears); audit rows are not removed by hand.

**Local set-up.** This worktree has its own stack, `Bike_Booking_phase2_s5` on ports 6532x, started with CI's service list. `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. The stacks of stage 3, stage 4 and the Next.js upgrade were stopped (not removed); another project's stack was left alone.

**Next:** stage 6, extras on screens: the Extras tab, Settings › Extras, History lines, Check a price with extras. **Done, except Check a price with extras (carried to stage 9): see stage 6, above.**

## Phase 2, stage 6: extras on screens (branch `platform/phase-2-stage-6-extras-screens`, 17 Nov 2026)

The sixth build stage of Phase 2, of eleven (`docs/phase-2-plan.md` §5.2, §7, §8; the owner's answers of 17 Nov 2026 under stage 5, "For stage 6"). **Migration on staging since 18 Nov 2026, 65/65** (see "On staging" below); **not on live.** `docs/platform/SPEC.md` does not have this yet (the owner maintains it).

**On staging since 18 Nov 2026; not on live.** The migration (`20261117000200_platform_extras_opt_out`) was pushed to staging (`mango-works-staging`, `qafhmdxsodeqkeznafaq`) at 02:40 UTC, from `main` at `b31abd7` (PR 45 squash-merged), with `supabase db push --db-url` (never `--linked`); the connection string was checked to name the staging project, and not live's, before each use. Staging records 65 of 65. Live was not touched.

- **Read-only checks first**, in one read-only transaction; all four passed:
  1. 64 migrations on record, newest `20261117000100`. The CLI's migration list showed 64 matching the repo and this one not yet on staging; the dry run listed exactly this one.
  2. The bodies the migration's guard expects, by MD5 of the stored source: `pricing_inputs(uuid, uuid[])` `6c662a4f…`, `save_product_extras(uuid, uuid, jsonb)` `d52de865…`.
  3. `product_extras` had no column named `offered` (its 11 columns as stage 5 left them).
  4. `authenticated` `statement_timeout=8s`, `anon` `statement_timeout=3s`, `service_role` none; `authenticator` `statement_timeout=8s`, `lock_timeout=8s`. As on 17 Nov. Postgres 17.11.
- **The push** applied the one migration in about four seconds.
- **After, read-only:**
  - 65 migrations on record, newest `20261117000200`.
  - `product_extras.offered` exists: `boolean`, not null, default `true`. `product_extras_not_offered_check` is there and validated: `offered OR (product_id IS NOT NULL AND included_quantity = 0 AND max_quantity IS NULL)`.
  - `save_product_extras()` reads `lock_timeout=6s` in `pg_proc.proconfig` (with its empty search path) and has the migration file's body (MD5 `01e347d3…` both). `authenticated` can execute it; `anon`, `service_role` and `public` cannot.
  - `pricing_inputs()` has the migration file's body (MD5 `2753d9bd…` both). `authenticated` and `service_role` can execute it, not `anon`.
  - Role timeouts as before the push.
- **Smoke test through the API, as BSR's demo users, then removed** (02:42 UTC). Saves as `owner@bsr.demo.test`, every read as `staff@bsr.demo.test`:
  - As staff, a save is refused with `only_owner_or_manager` (42501), as designed.
  - a) Saved "Drivers License Assistance" on the "every vehicle" list with 1 included; the answer carries `offered: true`.
  - b) Saved Honda ADV 160 (2025-2026)'s own row for it with `offered: false` (0 included, no most). Staff read both rows. `pricing_inputs()` as staff: **the ADV 160 got no row for it**; Honda Click 160 still got the shop-wide row (1 included, `every_vehicle` true). The extra's own product row came back beside the vehicles'.
  - c) `quote()` for the ADV 160, 3 days, no extras: the whole result was identical before the saves, with them in place, and after they were removed (total 90000 minor units, THB 900.00, as on 17 Nov).
  - d) Both lists were saved empty again: `product_extras` has 0 rows and `pricing_inputs()` answers `extras: []`.
- **Counts, the same before and after** (32 products, 205 units, 0 reservations, 13 pricing rows, 3 shops, 0 `product_extras` rows), **except `audit_events`: 3,419 before, 3,423 after.** The four are the smoke test's `extras_change` events (two saves, two clears); audit rows are not removed by hand.
- **Not checked here:** the Extras tab and Settings › Extras in a browser against staging.

**What changed**

- **One new migration, `20261117000200_platform_extras_opt_out`.** Stage 5's migration is not touched. An MD5 guard runs first: `pricing_inputs()` and `save_product_extras()` must still have the bodies `20261117000100` gave them, or it stops with nothing changed.
  - **`product_extras.offered`** (`boolean not null default true`): a vehicle's own row with `offered = false` is **"Not offered for this vehicle"**. It still wins over the "every vehicle" row for the same extra.
  - **`save_product_extras()` re-created** to take `offered` (its checks, answers and lock order as before), and given **`lock_timeout = '6s'`**, like the five booking functions.
  - **`pricing_inputs()` re-created**: an extra a vehicle opted out of is not offered with that vehicle, so nothing comes free with it.
- **The Extras tab** on a vehicle's page (`?tab=extras`): owners and managers add the shop's gear and services, set **Included free** and **Most per vehicle**, order and remove them, and switch a shop-wide extra off with **Not offered for this vehicle**. Everyone else who reads extras sees the same lists with no box, button or switch.
- **Settings › Extras** (`/[tenant]/settings/extras`): the list offered with every vehicle. Owners and managers edit it and see its History; **staff read it** (**Mark's decision**, 17 Nov 2026; the plan's §7 table had owners and managers only, and §12 now lists that edit). Mechanics and drivers see a vehicle's extras on its Extras tab, not here.
- **The Settings layout now lets staff in** (`lib/settings-access.ts`): owners and managers as before; staff for Settings › Extras alone, with no menu of sections. **Every other Settings page keeps its own `requireArea(slug, "settings")`**, now held by a test per page (below). A review focus in the PR.
- **`lib/extras-save.ts`, the save path**: the editor's form is checked, sent to `save_product_extras()` as the signed-in member, and the answer put in words: `only_owner_or_manager` is "Only an owner or a manager can change extras."; a lock not had in time (`55P03`, `57014`) is "try again" (`lib/try-again.ts`).
- **History lines** (`lib/extras-history.ts`): one line per save in the buttons' words ("added Helmet: 1 included, most 2 per vehicle", "set Rain gear to Not offered for this vehicle"), on the vehicle's History tab and on Settings › Extras. A product deleted since is named from its own delete event.
- **The labels**: "Most per vehicle" / สูงสุดต่อคัน everywhere. The stage 5 test that said "most-per-booking" is renamed.
- **Item 9, the most per vehicle, enforced in `bookOnline()`** (`lib/book-online.ts`). An extra line whose quantity is above its `max_quantity` × its vehicle line's quantity is refused with **`over_most_per_vehicle`** and the line's index, before `offer()` and before anything is reserved. `bookOnline()` is the only path to `reserve()` for every online channel (the booking page, **Moto Mangos** and the API), so all three are covered. **Not in `quote()` and not in `reserve()`**: staff use both, and staff are not bound (plan Q16, the owner: online only). An extra with no limit, or one not offered with that vehicle, is not bound; it is priced with nothing free (stage 5, item 6).
- **Lint:** the unused binding in `lib/extras-data.ts` is gone (the row is copied field by field).

**Where this differs from the plan or the brief, or decides what they left open** (say if any should change)

1. **"Check a price with extras" is deferred, carried to stage 9.** The plan (§7) has the Pricing tab's Check a price gain extras, the coupon code and the returning-customer tick "from the same component". Stage 9 (coupons on screens) adds the code and the tick to that component; doing extras now would rebuild the panel's inputs twice. Nothing a customer pays depends on it: `quote()` prices extras today (stage 5's pinned figures) and `bookOnline()` passes each extra's parent.
2. **The most-per-vehicle check runs before `offer()`.** A request that breaks both a rule (a closed day, say) and the most is answered `over_most_per_vehicle`. It is a fault in what was asked, cheaper to find, and its line is named.
3. **Two saves of one vehicle's list at the same instant, behind a held row,** can make the second wait longer than 6 seconds: it queues behind the first one's row lock and its own timeout starts again there. It then ends as `57014` from the API's 8 seconds, which the save path also answers "try again". The same kind as stage 5's item 10. The test sends the two one after the other.
4. **No Thai generator script is kept**: the lines were added to the review file once, from `th.json`.

**Tests**

- **Unit: 409 on the platform** (382 before), **522 in `@mango/core`**, **202 on the marketplace**. Typecheck and lint pass for every workspace, with no warnings.
  - `lib/book-online.test.ts` (1 more): above the most on each online channel (a Moto Mangos request is refused before its listing is looked at); two scooters and five helmets refused; at the most (1 and 2, 2 and 4) booked; no limit, or not offered, not bound; `reserve()` never called when refused.
  - `lib/extras.test.ts` (new, 15): the boxes to the payload (empty is 0 or no limit, 0 to 1000, a most below the included refused on its box); opt-outs as lines of their own; the editor's form read and refused; saved rows back to boxes; each refusal in words. The save path on a stand-in database: what is sent, the shop's list can't opt out, a wrong line sends nothing, staff's `only_owner_or_manager` and the two try-again codes. History changes: added, removed, changed, not offered, offered again, a new order, nothing. **The labels**: "Most per vehicle" and สูงสุดต่อคัน, "Not offered for this vehicle" and its Thai, no "most per booking" anywhere in English, every extras key in both languages with the same placeholders.
  - `tests/settings-access.test.ts` (new, 11): the Settings pages on disk are the ones listed; **one test per page** (eight) that its first check is `requireArea(slug, "settings")`, with nothing read, returned or redirected before it; Settings › Extras turns away mechanics and drivers; the sections each role gets.
- **Database: 594 of 595 on a freshly reset local database, the suite run on its own** (589 before; 6 new). The one failure is `tax-profile-in-use`'s "archive first, then making it the default: refused" (584 ms where over 700 were expected), a timing check this branch does not touch; the file passes alone (11 of 11). Stage 5's `product-extras.test.ts` now expects `offered: true` on each row `save_product_extras()` answers (two tests and the race's expectation); its 30 pass. New: `tests/db/extras-screens.test.ts` (6):
  - **the save path by role**: owner and manager save through `lib/extras-save.ts`; staff, mechanic and driver get "Only an owner or a manager can change extras." and nothing is written, for a vehicle's list and the shop's;
  - **opt-out in `pricing_inputs()`**: the shop offers a helmet and rain gear; one scooter opts out of the helmet; read as owner, staff and mechanic, that scooter gets the rain gear alone and another scooter both; the helmet priced as its extra has nothing free; switched back on, the shop's row applies again;
  - **the 6-second lock timeout**: another session holds the vehicle's row for 15 seconds; a raw call and the save path each give up after more than 5.5 and less than 8 seconds with `55P03` / "try again", nothing is written, and the save goes through once the row is free;
  - **the most per vehicle**: online above the most refused on the helmet's line for `booking_page`, `marketplace` and `api` (1 and 3, 2 and 5), with nothing written; two scooters and four helmets booked online (2 free, 2 charged); **staff at the counter book one scooter with five helmets.**
  - `default-grants.test.ts`: `save_product_extras` now reads `lock_timeout=6s` (stage 5 expected none).
  - Checked to fail when wrong: with the check in `bookOnline()` switched off, the unit test and the database test both fail.
- **Browser:** the full suite on a freshly reset and seeded database, 375 px and 1280 px, two workers: 164 tests, **153 passed, 7 skipped, 4 failed**. The four were 5-second waits on the phone project (a "Saved" note, a panel, two redirects) in `fleet.spec.ts` and `foundations.spec.ts`. This branch does not change `foundations.spec.ts`, and changes one assertion in `fleet.spec.ts` (a product's tab list, now with Extras, in "a manager adds a product…"; that test's failure came later, at a "Saved" note). The two files pass alone, **52 of 52**. Before that run, the first full run found 14 failures: the new spec's gear could not be deleted while it had stock (the spec now makes it with none), and four older specs did not know the Extras tab (below); the five specs then passed, **72 of 72**. New: `e2e/extras.spec.ts`, at 375 px and 1280 px: the owner on a boat's Extras tab (a most below the included refused with Save off, saved, read back, the History line, no sideways scroll); Settings › Extras (added to the list for every vehicle and its History line; on the boat, Not offered for this vehicle switched on, kept, and in History), holding a lock on BSR's list and putting it back; **staff** on both screens (the lists, "Only an owner or a manager can change extras.", no button, box or menu, no History) and a mechanic (the tab, not Settings › Extras); **one test per other Settings page** (Shop, Pricing and tax, Seasons, a new season, a season, Price lists, a new price list, a price list): the owner sees it, staff get "Page not found". `products-stage-d6.spec.ts` now expects five sections; `products.spec.ts`, `fleet.spec.ts` and `products-stage-c.spec.ts` expect the Extras tab.
- **Checked by eye at 375 px**, in Chromium through Playwright, signed in from `.env.local`: the Extras tab and Settings › Extras as the owner (a line with its two boxes and the error under the most, the History list) and as staff (read-only). No sideways scroll on any of the four.
- **Order of the final run:** typecheck, lint and unit; then the database was reset and the database suite run on its own; then the demo seed and the browser suite on that same database (CI's order).

**Known issues and follow-ups**

- **Check a price with extras**: carried to stage 9 (item 1 above).
- **The Thai lines need Korn's check**: 63 lines in `docs/platform/thai-review-products.md`, "Phase 2, stage 6", and a question at the top of that file: สูงสุดต่อคัน counts in คัน (land vehicles), where a boat is ลำ.
- **Known flakes, carried: `availability.test.ts`'s held-lock polls (one gave up after the review's fixes; passes alone) and `tax-profile-in-use`'s timing check** ("archive first, then making it the default: refused" expects the second call to wait over 700 ms of a held lock; it saw 584 ms in this stage's full run, 620 ms under the Next.js upgrade). The wait is measured after a poll through `docker exec`, so a slow poll eats into it. It passes alone. Not touched here. Suggested for stage 10 (review follow-ups): measure the wait from when the lock is seen held.
- **The other lock-timing tests are sensitive under load too**, as stage 5's are: in one run of `product-extras.test.ts` alone three of its held-lock tests failed once and passed on the next two runs. Run the database suite on its own.
- **Every member now has the Extras tab**, so a mechanic and a driver see a tab menu (Units, Extras) on a product where they had none. Intended (plan §7: every member reads extras); `products.spec.ts`, `fleet.spec.ts` and `products-stage-c.spec.ts` expect it.
- `bookOnline()` still has no caller (Phase 8's booking page, 3M's API), so `over_most_per_vehicle` has no screen words yet.

**After the independent review of PR 45 (17 Nov 2026; verdict: fix first).** All in this PR.

1. **The most per vehicle could be got round with a line of no parent.** `overMostPerVehicle()` skipped parentless lines, so an online caller could send the same helmet as a line of its own and exceed the limit. Now, when a vehicle line in the booking offers that extra with a limit, the extra's parentless units and its units attached to those vehicles are counted together against the sum of their mosts (each such vehicle line's `max_quantity` × its quantity, which is "max × the vehicle lines" counted by vehicle, as the attached check counts). Above it, `over_most_per_vehicle` with that line's index. Not bound: no vehicle line offers it with a limit (none offers it, or each opted out), or one offers it with no limit. Staff are still not bound.
2. Root `CLAUDE.md` says `save_product_extras()` has the 6-second lock timeout and its caller is `lib/extras-save.ts`; `lib/try-again.ts`'s header names it.
3. **Staff reading Settings › Extras is Mark's decision** (above); the plan's §12 lists the §7 edit.
4. A database test: an extra saved on a vehicle, then the product deleted; the vehicle's History entry is named from the product's delete event. The lookup moved to `lib/extras-names.ts` (`productNames()`, given a client) so the test runs the screens' own code; `getProductNames()` calls it.
5. `tests/settings-access.test.ts` strips comments before matching, so a commented-out `requireArea` fails it (a test of its own holds the stripping).
6. The read-only "every vehicle" list has no intro (it repeated the heading); `everyIntroRead` is gone from both languages and the Thai list (63 lines now).
7. A question for Korn at the top of `docs/platform/thai-review-products.md`: สูงสุดต่อคัน counts in คัน, boats in ลำ; keep คัน or a neutral word? The strings are not changed.
8. The browser note above is corrected: this branch changes one assertion in `fleet.spec.ts`.
9. **After the re-check:** `lib/extras-names.ts` imported `SupabaseClient` from `@supabase/supabase-js`, against the Neon rule; its client type now comes from `@mango/db/platform-server`. No other `@supabase` import was added on this branch. A lint rule now refuses `@supabase/*` in `apps/` (type imports too) outside the listed files (`packages/config/eslint/boundaries.mjs`, `next.mjs`).

**Tests after the review**

- **Unit: 411 on the platform** (409 before the review), 522 in `@mango/core`, 202 on the marketplace; typecheck and lint clean, no warnings. New: in `lib/book-online.test.ts`, the bypass (3 on a line of their own with one scooter; 2 attached and 1 on its own; the parentless line before the scooter's), within the most (2 on their own, 1 and 1, 4 with two scooters), opted out and no limit not bound; and `overMostPerVehicle()` across three vehicles (one with no limit frees it, one that doesn't offer it adds nothing, attached units counted only where the vehicle limits it). With the parentless count switched off, both tests fail. `tests/settings-access.test.ts` +1 (comments).
- **Database: 599 of 600, on a freshly reset database, the suite run on its own** (595 before; 5 new in `extras-screens.test.ts`, now 11): the bypass refused on all three online channels with nothing written; within the most booked; opted out of or no limit, a line of its own not bound; staff booking 5 helmets on their own line with one scooter, taken; the deleted extra's name. The one failure was `availability.test.ts`'s "a cancel, a confirm and an assign that chose their lock before a move…", a poll that gave up ("Never true"), the same `docker exec` timing kind as the flakes above; the file passes alone, 78 of 78.
- **Browser:** `e2e/extras.spec.ts` on a reset and seeded database, 375 px and 1280 px: **22 of 22**.

**Before this goes to staging** (the owner's word each time, plan Q17): `20261117000100` must be there in its merged form (the guard checks both bodies by MD5). Afterwards: `product_extras.offered` exists and is true on every row; `save_product_extras` reads `lock_timeout=6s`; `pricing_inputs()` answers as before for every shop with no opted-out row.

**Local set-up.** This worktree has its own stack, `Bike_Booking_phase2_s6`, started with CI's service list; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`).

**Next:** stage 7, coupons: the rules (`@mango/core` only).

## Phase 2, stage 7: coupons, the rules (branch `platform/phase-2-stage-7-coupon-rules`, 18 Nov 2026)

**`@mango/core` and docs only: no migration, no database, no screen, nothing in `apps/`.** From `main` at `b31abd7`. `quote()` is not changed by one line: it stays the only pricer, and nothing here multiplies, divides or rounds money (adding and comparing only).

**What was built: `packages/core/src/discounts.ts`** (exported as `@mango/core/discounts`)

- **`decideDiscounts(request)`**, a pure function. It takes the invoice as `quote()` takes it (its `couponsEnabled` is the shop's "Accept coupons" switch; its `discounts` are the staff's), each line's product type, the shop's currency, the booking moment, the location's time zone, the channel, the code given with the coupon it found and its uses so far (total and this customer's), the returning-customer settings and the customer's completed rentals (an input until Phase 3). It answers one of three things:
  - **decided:** the ordered discounts for `quote()`, whether the returning-customer discount is in them, what happened to the coupon, and the coupon's id and code keyed by discount id, ready for `snapshotQuote`'s context;
  - **refused:** one of the twelve reasons, with the discounts that still apply without the code, so a screen can say why and still show the price;
  - **can't be priced:** a line has no price yet, as `quote()` says it.
- **The order it fixes:** returning-customer discount (`returning_customer`), then the coupon (`coupon:<id>`), then whatever was passed in (staff and other), unchanged and in its own order. The staff discount is never blocked.
- **The first rule that refuses is the answer**, in this order: `coupons_off`, `unknown`, `not_active` (switched off or archived), `wrong_channel`, `too_early` / `expired`, `used_up`, `customer_used_up`, `not_these_products`, `wrong_dates`, `too_short`, `below_minimum`. With the switch off the code is not even looked at.
- **The code** is compared in upper case with every space removed, on both sides (`normalizeCouponCode`).
- **Valid dates** are the calendar day the booking is made, on the location's clock (`zonedDateString`), both ends included. No fixed offset: tested across both New York clock changes.
- **Which lines.** A line is the coupon's when its product is one of the coupon's, it starts inside the pickup dates and it is long enough (rental days on the location's clock). A percentage coupon names those lines; a fixed one is shared over them by the pricer's own proportional split, and the pricer already stops it at what they come to.
- **Minimum spend** (Mark, 18 Nov 2026): the price after seasons of the coupon's own lines, before any discount. Helmets beside a scooters-only coupon don't count; nor does the returning-customer or a staff discount lower it.
- **The returning-customer discount** applies to rental lines only: a vehicle or gear **priced by time** (by rental length or per period, the same test the season step uses). An item for sale, a service, and gear at a fixed price or free are left out. It needs the setting on and the shop's number of completed rentals; with no rental line on the invoice it is not given. The coupons switch does not stop it.
- **Not combined unless the coupon says so** (Q7). When they don't stack, the invoice is priced both ways with `quote()` and the customer gets the one that leaves less to pay.
- **A coupon never reduces the deposit and the total never goes below zero**: no change was needed in the pricer; both are now pinned by tests in every deposit mode.

**New from Mark on 18 Nov 2026, built here**

- **`with_season_discount`, "Can be used on season discounts"** (boolean, default true). When false, a line a season made cheaper is not one of the coupon's lines; a season that raised the price never rules a line out. With no line left the code is refused as `not_these_products`. In `decideDiscounts` it is `CouponSettings.withSeasonDiscount`.
  - **For stage 8:** a column on `coupons`, `with_season_discount boolean not null default true`, written by `save_coupon` and returned by `coupon_inputs`.
  - **For stage 9:** a tick on the coupon form, "Can be used on season discounts", on by default.
  - The plan's §12 lists the edit §5.3 needs.

**For Phase 3** (noted, not built)

- **A planned coupon kind: "every Nth period free"** (for example the 6th month free; Mark, 18 Nov 2026). It depends on period billing: an extension changes the count of periods, so it can't be decided on one invoice the way `percent` and `fixed` are. Not built in Phase 2; `kind` stays `'percent' | 'fixed'` until then.
- "Uses per customer" and "returning customer" run on passed-in facts until orders and customers exist (plan §2.5).
- **An extension's line should be judged on the rental's own pickup and length**, not the new period's: `rentalStart ?? span.start` for the pickup dates, and the days from the original pickup for minimum days. Today `decideDiscounts` reads `span` alone, which is right for a first booking, the only kind Phase 2 makes. Mark's lean; to confirm when Phase 3 builds extensions.

**Mark's decisions, 18 Nov 2026.** The plan did not say. The first three were built on the recommended option and Mark confirmed them as built the same day; the fourth came with the review of PR 47.

1. **A tie, when the coupon and the returning-customer discount don't stack and take the same: the returning-customer discount.** The coupon is not applied and nothing is used up (`coupon.applied: false`, `because: "returning_discount_is_better"`), so stage 8 writes no redemption and the customer keeps the code. The same answer when the returning discount is larger: the code is good, it is just not used. This is not a refusal, so the twelve reasons are unchanged.
2. **The `api` channel accepts no coupon** (`wrong_channel`). A coupon's channels are staff, booking page and Moto Mangos; staff covers `walk_in` and `phone`. `api` gets coupons when a coupon can tick it.
3. **Pickup dates and minimum days are judged line by line.** When a booking's lines have different dates, the coupon is taken only on the lines that start in its pickup dates and are long enough, and is refused (`wrong_dates`, `too_short`) when none do. With one set of dates, as every booking has today, it is the same as judging the booking.
4. **A coupon that takes 0 is not applied and uses no use** (Mark, 18 Nov 2026, after the review of PR 47). Its lines are free, or the returning-customer discount it stacks on already took them to nothing. The code is good, so this is not a refusal: the outcome is `coupon.applied: false`, `because: "takes_nothing"`, and stage 8 writes no redemption. A coupon that takes even one minor unit is applied and is a use.

**Smaller decisions, in the code's comments**

- "The larger" is judged on **what the customer pays** (the invoice total, each way), not on the two discount amounts, so tax added on top and a staff discount after them are counted.
- A line with both a cheaper season and a dearer one is out when `with_season_discount` is false: any season rule that lowers the price rules it out, judged by the rule's sign (review, item 2 below).
- A coupon whose lines come to nothing is not applied: see Mark's decision 4. (`quote-snapshot.ts` still says "a coupon on lines that came to 0 is still a use" in a comment; nothing reads it, and `decideDiscounts` no longer hands the pricer such a coupon.)
- A coupon or a returning-customer discount passed in beside the request is a programming error and throws: both are decided here, and there is one coupon per booking. So is a coupon in another currency than the shop's, and settings that could not have been saved (a day that is not a date, 0 days, a percentage over 100).
- **Totals never fall as days rise** holds with each discount in play. A coupon's own thresholds are the stated exception: reaching its minimum days or minimum spend can make the longer rental cheaper, which is the coupon doing its job. One test says so.

**Tests**

- **`discounts.test.ts`: 120 tests.** Every refusal reason, each at its boundary, and their order; the code in any case and spacing; the plan's worked example to the satang (฿3,000, 10% returning, ฿200 stacking: ฿2,500, VAT ฿163.55; not stacking: ฿2,700, VAT ฿176.64); a fixed coupon larger than its lines (zero, deposit unchanged) and a percentage coupon with a per-vehicle deposit; all four deposit modes against three coupons (12 tests: the fixed and per-vehicle deposits are the same amount, a percentage deposit moves only with the total); never below zero, alone, stacked and with staff discounts, on one line and several, two tax rates, tax included and on top, THB and JPY; a chosen-products coupon with included helmets and a service beside it; the returning discount skipping items for sale, services and fixed-price gear; the larger of the two both ways and on a tie; "Can be used on season discounts" on, off, a surcharged line, mixed lines, and a line with both kinds of season; valid dates, pickup day and rental days across both New York clock changes; JPY and VND, fixed and percentage, with a fixed coupon split over three lines in whole yen; totals never falling over 1 hour to 400 days from six starts (a month end, a leap day, New Year, both clock changes) for six combinations of discounts; **every pinned D2 and D3 figure unchanged when no discount applies** (41 of the 43 pinned invoices; the other two pass a coupon in themselves, which `decideDiscounts` refuses by design, and stay pinned in `quote-snapshot.test.ts`); `snapshotQuote` recording each decided discount (id, source, coupon id and code, kind, value, lines, amount per line).
- **Unit: 642 in `@mango/core`** (522 before), 411 on the platform, 202 on the marketplace. Typecheck and lint clean in every workspace. No database or browser test is touched.

**After the review of PR 47** (18 Nov 2026: merge as it is, no must-fix; these were asked for before the merge)

1. **A way the pricer refuses is not on offer.** When a coupon and the returning-customer discount don't stack, the invoice is priced both ways. If one way throws `credit_exceeds_base` (a credit carried to the invoice is larger than what that discount would leave), the customer gets the other; the error is thrown on only when both ways throw. The review's case is a test: a ฿1,400 week with a ฿1,200 credit, 10% returning and a ฿400 coupon gives the returning discount and ฿60 to pay, where it threw before.
2. **"Can be used on season discounts" judges the season rule's sign, not the rounded amount.** The ids of the rules with `adjustBp < 0` are collected from the invoice's season rules, and a line is out when one of them adjusted it. A ¥40 helmet for a day in a 1%-off season (¥0.4, so ¥0) is refused as `not_these_products`; it was accepted before.
3. **A coupon that takes 0 is not applied and uses no use** (Mark's decision 4, above). The outcome is `coupon.applied: false`, `because: "takes_nothing"`; the coupon is not in the discounts and not in the snapshot's coupons. Found by pricing the chosen list with `quote()` and adding what the coupon took.
4. **The two pinned invoices that pass a coupon in** (D2's 10% coupon, the dong shop's fixed coupon) are now also run through the code path: the same coupon as `CouponSettings`, found by its code, gives the same totals, tax groups, line amounts and pinned figures. The count of the others is pinned at exactly 41.
5. **"The larger" is not "the bigger discount"**, in two tests: a staff ฿450 after a ฿150 coupon finds only ฿350 left to take, so the ฿140 returning discount leaves less to pay (฿1,310 against ฿1,400); and with tax on top at 10% and 7%, ฿140 off the scooter saves ฿154 where ฿142 off the lock saves ฿151.94.
6. **A static test holds `discounts.ts` to adding and comparing**: with comments and strings stripped, any `*`, `/` or `%` in the file fails `discounts.test.ts`. The file's two patterns are built from strings for that reason.
7. **Tests after the review: 130 in `discounts.test.ts`, 652 in `@mango/core`.** Typecheck and lint clean.

**For stage 8** (from the review of PR 47; none of it is built here)

- **One code normaliser.** `save_coupon` normalises the code (upper case, spaces removed), accepts only A to Z and 0 to 9 after that, stores that form, and the lookup compares by equality. `normalizeCouponCode` in `@mango/core` and the database must not drift apart.
- **Uses leave out this booking's own redemption** when a held booking is priced again: otherwise a coupon's last use refuses the very booking that holds it.
- **The redemption's amount is read from the quote's lines by `discountId`** (what the coupon took, added up), and the column allows 0.
- **`not_active` needs the lookup to see archived coupons**: a lookup that hides them answers `unknown`. Decide then whether an archived code can be used again for a new coupon.
- **`reserve()` rechecks active and archived under the coupon's row lock**, with the count of uses.
- The `with_season_discount` column (above).
- A coupon with `applied: false` (`returning_discount_is_better` or `takes_nothing`) writes no redemption.

**Carried**

- **Extend the money lint to `packages/core`.** The rule that refuses `*`, `/` and `%` on amounts covers `apps/platform` only (`one-pricer.test.ts`). In core it has to let the pricer's own files through and hold every other file; until then `discounts.ts` is held by its static test (item 6 above).

**Next:** stage 8, coupons in the database (the three tables with `with_season_discount`, the returning-customer settings columns, `save_coupon`, `coupon_inputs`, redemption inside `reserve()`). **Done: see stage 8, below.**

## Phase 2, stage 8: coupons in the database (branch `platform/phase-2-stage-8-coupons-db`, 18 Nov 2026)

The eighth build stage of Phase 2, of eleven (`docs/phase-2-plan.md` §3.2, §4, §5.3, §6, §8). From `main` at `3c3b4bd` (PR 47 merged). **Database, the two booking paths and their tests: nothing on a screen changes** (Settings › Coupons, the returning-customer card and "Check a price" with a code are stage 9). **Migration on staging since 18 Nov 2026, 66/66** (see "On staging" below); **not on live.** `docs/platform/SPEC.md` does not have this yet (the owner maintains it).

**On staging since 18 Nov 2026; not on live.** Migration 20261118000100 pushed to staging, 66/66. The migration (`20261118000100_platform_coupons`) was pushed to staging (`mango-works-staging`, `qafhmdxsodeqkeznafaq`) at 08:15 UTC, from `main` at `165cb9e` (PR 48 squash-merged), with `supabase db push --db-url` (never `--linked`); the connection string was checked to name the staging project, and not live's, before each use. Live was not touched.

- **Read-only checks first**, in one read-only transaction; all passed:
  1. 65 migrations on record, newest `20261117000200`, none newer. The dry run listed exactly this one.
  2. The eight bodies the migration's guard expects, by MD5 of the stored source (`md5(prosrc)`, as the guard computes it): `reserve` `d38413ff…`, `cancel_reservation` `d9d02760…`, `confirm_hold` `744aefe0…`, `expire_holds` `93e204f2…`, `save_pricing_settings` `dbd61712…`, `pricing_inputs` `2753d9bd…`, `tenants_lock_currency` `4b545b4c…`, `currency_locked` `20c8317e…`.
  3. No table or function with "coupon" in its name. (`pricing_settings.coupons_enabled`, from an earlier migration, was already there.)
  4. `reserve()`, `cancel_reservation()` and `confirm_hold()` each read `lock_timeout=6s`.
- **The push** applied the one migration in about seven seconds.
- **After, read-only:**
  - 66 migrations on record, newest `20261118000100`.
  - The eight re-created functions have the migration's bodies: `reserve` `e0ca7239…`, `cancel_reservation` `858f50b0…`, `confirm_hold` `fb5aa3c6…`, `expire_holds` `ff6fa160…`, `save_pricing_settings` `f6eccceb…`, `pricing_inputs` `56d38b5a…`, `tenants_lock_currency` `4325072b…`, `currency_locked` `af9db486…`. The new ones too: `save_coupon` `c9e3304f…`, `coupon_inputs` `f22497a9…`, `coupon_uses` `7dda4ec5…`.
  - `reserve()`, `cancel_reservation()`, `confirm_hold()` and `save_coupon()` read `lock_timeout=6s`.
  - `coupons`, `coupon_products` and `coupon_redemptions` exist, each with RLS on and one policy, each empty.
  - `anon` has no privilege on the three tables and cannot execute `coupon_inputs()` or `save_coupon()`; real attempts as `anon` were all refused ("permission denied for schema platform"). `authenticated` has `select` only on the three tables. `save_coupon()` can be executed by `authenticated` only (not `service_role`, `anon` or `public`); `coupon_inputs()` by `authenticated` and `service_role`.
  - `pricing_settings` has `returning_enabled` (boolean, not null, default `false`), `returning_percent_bp` (integer, nullable, no default) and `returning_rentals_needed` (integer, not null, default `1`); the one row there reads `false`, empty, `1`.
  - Generated types: regenerated against staging (`supabase gen types typescript --db-url`, schemas `public,graphql_public,platform`), no difference from `packages/db/src/database.types.ts` on `main`.
- **Smoke test, read-only** (one read-only transaction as BSR's demo owner, rolled back): `coupon_inputs()` for a code that doesn't exist answered `{"coupon": null, "uses": null}`, no error. No coupon or booking was created.
- **Counts, the same before and after:** 3 shops, 32 products, 0 reservations, 1 `pricing_settings` row.
- **Not checked here:** nothing in a browser against staging (no screen uses this until stage 9).

**What changed**

- **One new migration, `20261118000100_platform_coupons`** (migration 5 of the plan). No earlier migration is touched.
  - **A guard first.** The eight functions it re-creates must still have the bodies `main` gave them, by MD5 of the stored source (as `20261117000200` does): `reserve()`, `cancel_reservation()`, `confirm_hold()` (added after the review, below), `expire_holds()`, `save_pricing_settings()`, `pricing_inputs()`, `tenants_lock_currency()` and `currency_locked()`. On a mismatch it raises before anything is changed. Each body was read from the database (`pg_get_functiondef`) and patched by a script that fails unless every edit matches exactly once; none was retyped.
  - **`platform.coupons`**: `currency`, `code`, `name`, `kind` (`percent` | `fixed`), `percent_bp` (1 to 10000), `amount` (more than 0), `all_products`, `valid_from` / `valid_to`, `pickup_from` / `pickup_to`, `min_days`, `min_spend`, `max_uses`, `max_uses_per_customer`, `channels` (any of `staff`, `booking_page`, `marketplace`; no `api`), `with_returning_discount`, `with_season_discount` (default true), `active`, `archived_at`. Only the number of the kind in force is kept.
  - **`platform.coupon_products`**: `tenant_id`, `coupon_id`, `product_id`. A deleted product takes its links with it.
  - **`platform.coupon_redemptions`**: `tenant_id`, `coupon_id`, `booking_id`, `customer_id` (empty until Phase 3), `amount` (more than 0; it was 0 or more before the review, below), `redeemed_at`, `released_at`. One live use per booking in a shop.
  - All three: parents by `(tenant_id, id)`, RLS, grants written on purpose (`service_role` too), `updated_at`, audit (a row event for every change to a coupon and every use; a coupon's product links are one `coupon_change` event, as a season's are), and a fixture row per tenant in the isolation tests.
  - **`platform_private.normalize_coupon_code()`**: the code's one normaliser (below).
  - **`platform.save_coupon(p_tenant_id, p_coupon)`**: owners and managers. Names only what is to change; a new coupon needs a code and a kind with its number. `"archived": true` archives, `false` brings it back. 6-second lock timeout, set with `alter function`. Not the server's.
  - **`platform.coupon_inputs(p_tenant_id, p_code, p_booking_id, p_customer_id)`**: one read, as its caller under RLS, of what `decideDiscounts` needs about a code: the coupon's settings, its product ids and its uses (in total and by one customer). Amounts are strings of digits.
  - **Three settings on `pricing_settings`**: `returning_enabled` (off to start), `returning_percent_bp`, `returning_rentals_needed` (default 1). `save_pricing_settings()` takes them and `pricing_inputs()` returns them in `settings`.
  - **`reserve()`** takes `"coupon": {"coupon_id", "amount", "customer_id"}`; **`cancel_reservation()`** and **the hold sweep** (`expire_holds()`, which `release_expired_holds()`, `reserve()` and `assign_units()` all run) give the use back. `reserve()` keeps its 6-second lock timeout and every guard it had.
  - **The currency lock** counts a coupon that holds an amount of money.
- **`@mango/core`**: `normalizeCouponCode()` rewritten to the database's rule, `isCouponCode()`, and `coupon-code.cases.ts`, the one list of cases both sides are tested against. The stale comment in `quote-snapshot.ts` is fixed (a coupon that would take 0 is not applied and is not a use).
- **`apps/platform/lib`**
  - **`coupons.ts` (new), the one feed**: `readCoupon()` (the read), `couponFoundOf()` and `returningCustomerOf()` (rows to `decideDiscounts`' input), `decideFor()` (builds the request and puts the decided discounts on the invoice for `quote()`), `couponUseOf()` (what the coupon took, added up from the quote's lines by `discountId`).
  - **`book-online.ts`**: a code (`couponCode`), the customer's completed rentals and id are inputs. Order: the reads, `decideDiscounts`, `offer()` (which calls `quote()` with the discounts), then `reserve()` with the coupon and its amount. It is still the only file that calls `reserve()` for an online channel, and still calls it once, after `offer()`.
  - **`staff-booking.ts`**: `bookAsStaff()`, a counter or phone booking priced with its coupon (`decideDiscounts` → `quote()` → `reserve()`); `reserveAsStaff()` passes a coupon when given one.
  - **`coupon-save.ts` (new)**: `saveCoupon()`, which answers `try_again` for `55P03` and `57014` and names the database's refusals. Stage 9's form calls it.
  - All database access is through the client from `@mango/db`; `quote()` is still the only pricer (the coupon's amount is read from the quote and added, nothing more).
- **Root `CLAUDE.md`**: coupon rows in the lock order, how a use is counted and given back, `save_coupon()`'s locks and timeout. **`docs/phase-2-plan.md`**: §4's `save_coupon` and hold-sweep rows say how they are built; §12 lists what §5.3 needs. Types regenerated.

**The code: one normaliser**

- Two steps and nothing else: the spaces and invisible characters in a fixed list are removed (tab, line breaks, space, no-break space, U+1680, U+2000 to U+200A, line and paragraph separator, U+202F, U+205F, the ideographic space, the byte order mark, the zero-width space, non-joiner, joiner and word joiner); then **a to z become A to Z**.
- **No locale's upper case is asked**, so the database and TypeScript can't disagree: a sharp s stays as it is (JavaScript's `toUpperCase()` would make it `SS`), full-width letters are not folded, the fi ligature and the Kelvin sign are left alone. Any such character is then refused by the next rule.
- `save_coupon()` accepts only **A to Z and 0 to 9, 1 to 40 characters,** after normalising (`invalid_code`), and stores that form. The table has the same check. The lookup compares by equality.
- 31 shared cases (no-break space, zero-width space, sharp s, full-width letters and digits, accents, a dotless i, Greek and Cyrillic look-alikes, an emoji, Thai, a quote) run through both functions: a unit test in `@mango/core`, and a database test that sends each code as hex and compares the stored form byte for byte.

**Lock order, as built** (root `CLAUDE.md`)

1. `reserve()`: product-and-location locks, unit locks, unit rows, product rows, listing rows (Moto Mangos), **the coupon's row `for update`**, then the sweep's reservations and blocks, then the inserts (the redemption with the reservations).
2. `cancel_reservation()`: product-and-location locks, unit locks, **the coupon's row**, reservations, blocks, the redemption.
3. The hold sweep: reservations, blocks, then the redemption's `released_at`. **No coupon row.**
4. `save_coupon()`: no advisory lock. The coupon's row, then its product links in product-id order.

**Where this differs from the plan or the brief, or decides what they left open** (say if any should change)

1. **An archived code can be used again** (the brief's recommendation). The code is unique among coupons that are not archived (a partial unique index). The lookup finds the live coupon first, else the one archived last, so an archived code still answers `not_active` and not `unknown`. Bringing an archived coupon back while a live one has its code is refused (`code_taken`).
2. **The hold sweep takes no coupon row** (the plan's §4 gave it none; the brief did not say). Inside `reserve()` the sweep runs with that call's own coupon row held; locking the swept holds' coupons there would be a second coupon lock out of id order, and two bookings could cross. It is safe without: a use is only ever added under the coupon's row, so a use given back without it can only make a count read high for a moment.
3. **A hold that has run out holds no use, swept or not.** `coupon_uses()` leaves out a redemption whose booking is only expired holds. Otherwise a coupon's last use would stay taken until the sweep reached that product (the sweep inside `reserve()` only covers the products being booked). An expired hold can't be confirmed, so the use can't come back to it.
4. **A booking cancelled in part keeps its use.** It is given back when nothing of the booking is left (every row cancelled or expired).
5. **`reserve()` also refuses a fixed coupon said to have taken more than its amount** (`coupon_not_valid`). The amount is the quote's and the database does not work it out, but a staff member calls `reserve()` as themselves, and this is the one bound it can hold. No such coupon, or another shop's, is `coupon_not_valid` too, before any lock.
6. **The currency recheck can't fail today.** `coupons` has a foreign key to the shop's `(id, currency)`, so a coupon can't be in another currency than its shop. `reserve()` checks it under the lock all the same, as asked.
7. **The currency lock counts a minimum spend as well as a fixed amount** (the plan: "a fixed-amount coupon"). Both are amounts of money in the shop's currency. A percentage coupon with no minimum spend holds none: the currency can still change, and the coupon follows the shop (`on update cascade`). An archived coupon still counts.
8. **A refused code refuses the booking**, on both paths (`coupon_refused`, with the reason), rather than booking at the price without it. Nobody is booked at a price they did not expect; the screen says why and the booking is sent again without the code.
9. **`customer_id` is carried now** (in `reserve()`'s coupon, `coupon_inputs()` and the redemption), so "uses per customer" is counted under the lock from the day customers exist. Until Phase 3 nobody sends one.
10. **Per customer, the refusal under the lock is `coupon_used_up`** (the plan gives `reserve()` two reasons only). `decideDiscounts` says `customer_used_up` before the transaction.
11. **Two kinds of answer, as in stage 1.** `save_coupon()` raises: `only_owner_or_manager` (42501), `invalid_coupon` and `invalid_code` (22023), `coupon_not_found`, `product_not_found` and `code_taken` (P0001; another shop's coupon or product is answered exactly like a made-up id). `reserve()` answers `coupon_not_valid` and `coupon_used_up`; a coupon it can't read at all is `invalid_request`.
12. **A coupon for chosen products must name at least one** (`invalid_coupon`): it could never be used. A retired product may stay linked.
13. **`save_coupon()` leaves the links that stay alone** (it deletes the ones no longer named and adds the new ones), where `save_price_rule()` deletes and re-inserts them all.
14. **Changed after the review (below): `reserve()` now refuses a coupon on the `api` channel.** As first built, the `api` channel was not rechecked in `reserve()`: the channel is one of the rules that ran before the transaction (`wrong_channel`), and nothing can change it meanwhile but a save, which the brief's list of rechecks does not include. Say if it should be.
15. **The one-coupon-per-booking index is per shop** (`(tenant_id, booking_id)`). Found by the isolation test: two shops' fixture rows with the same booking id.

**Tests**

- **Database: 644 tests on the platform** (600 before). On a freshly reset local database, the suite run on its own: **640 passed, 4 failed, all four in older lock-timing tests this PR does not touch** (`reservations`: three "held in place" tests that timed out; `product-listings`: "save_listing waits for whoever holds the product's row", 44 ms where over 700 ms is expected). **The two files pass when run alone: 107 of 107.** They are the load-sensitive kind recorded under stage 5 and the Next.js upgrade. New: `coupons.test.ts` (41), 3 in `default-grants.test.ts`, and the isolation harness has a fixture row, a forged row and a change to try for each of the three tables.
  - **The normaliser, TypeScript against SQL**: the 31 shared cases through both, byte for byte; `save_coupon()` storing that form and refusing the rest; the lookup finding a code however it is typed; the table's own check for a row written by hand.
  - **Who may**: `save_coupon()` by each of the five roles; another shop's five roles, a stranger, a signed-out visitor and the server refused, with the shop's coupons unchanged; owners, managers and staff reading the three tables and mechanics, drivers and outsiders seeing none; every direct write refused.
  - **Cross-tenant**: shop A naming shop B's coupon in `save_coupon()` and in `reserve()` (as a member and as the server), B's product in a coupon, and B's code in `coupon_inputs()`: each answered exactly like a made-up one, beside the same call with one, and B's rows untouched.
  - **`save_coupon()`**: every setting; only what is named changing; the kind's other number cleared; 35 malformed payloads each `invalid_coupon` or `invalid_code` with nothing written; a bad change leaving an existing coupon whole; each table check by name; the code unique among live coupons, an archived code used again, and the lookup finding the right row at each step; the audit events.
  - **`coupon_inputs()`**: every setting, an amount past what a JSON number holds arriving whole, uses in total and by customer, by role; real rows through the adapter and `decideDiscounts` (an archived or switched-off code is `not_active`, never `unknown`); **no coupon function multiplies, divides or rounds**.
  - **The returning-customer settings**: off to start, saved, carried by `pricing_inputs()`, kept when another setting is saved; what is refused; the table's checks.
  - **`reserve()`**: one redemption with the booking for the amount sent, from the counter and online; none without a coupon; refused under the lock with nothing written (switched off, archived, a fixed coupon taking more than its amount; the last use gone in total and by customer); a coupon that can't be read; a booking refused for stock using no use.
  - **A use given back**: by a cancel (and the last use had again); kept by a booking cancelled in part; held and kept by a confirmed hold; back at once when a hold runs out, for a booking of another product too; marked by the scheduled sweep and by the sweep inside `reserve()`.
  - **A held booking priced again** does not count its own use: `used_up` without its booking id, applied with it.
  - **Both paths end to end on real rows**: `bookAsStaff()` and `bookOnline()` at ฿300 a day for two days with a ฿200 coupon: ฿400, and the redemption holds 20000. **A coupon that is not applied writes no redemption** (the returning discount is better; it would take nothing). **A coupon archived, switched off or used up between the quote and `reserve()`** is refused under the lock with nothing written, both ways round.
  - **The lock order, held in place** (one side unsaved, the other seen in `pg_locks`): a save unsaved, and a booking seen waiting for a row with its product and unit locks in hand, then refused `coupon_not_valid`; a booking unsaved, and a save seen waiting with no advisory lock, and a second booking refused `coupon_used_up`; a cancel unsaved, and a booking that waits behind it and gets the use that came back.
  - **`save_coupon()`'s lock timeout, through the API**: another session holds the coupon's row for 9 seconds; the save comes back after 6 and before 8 with `55P03`, `saveCoupon()` answers `try_again`, nothing is written, and the same save goes through when sent again.
  - **The races: 120 rounds** (8 a shop for each of five races, in Bangkok THB, New York USD and Saigon VND): two bookings after a coupon's last use, staff against staff, online against online and staff against online: **exactly one succeeds, the other is `coupon_used_up` and wrote nothing**; two coupons with one use each, booked by four bookings naming two products in opposite orders: one booking per coupon; and bookings, a cancel, a hold that ran out, the sweep, a save and the read all at once: never more live uses than the coupon allows.
  - **The race rounds of stages 1 to 3 and stage 5 ran again in the same suite** (`reservations`, `availability`, `booking-rules`, `product-extras`). **No deadlock:** no call answered `40P01` or `try_again`, each file's own check passed, and Postgres' count of detected deadlocks for the database was **0** after the whole run and the reruns.
  - **The currency lock**: a fixed coupon and a minimum spend each lock it, archived too; a percentage coupon with neither leaves it free and follows the shop.
  - **The guard**: run against a function whose body was changed (in a transaction that is undone), it raises and names the function.
  - **The new race test fails when the code is wrong** (put into the local database by hand, then put back): with `for update` taken off the coupon's row in `reserve()`, "two bookings after a coupon's last use" fails in its first round with both bookings `ok`.
- **Unit: 435 on the platform** (411 before), **654 in `@mango/core`** (652), **202 on the marketplace** (unchanged). Typecheck and lint pass for every workspace, the money rule included.
  - `lib/coupons.test.ts` (17): the adapter; `decideFor()` and what `reserve()` is handed (a fixed coupon on its own line; a percentage over two lines beside the returning discount, added up by discount id; refused; not applied; no code); `bookAsStaff()`; `saveCoupon()`'s answers.
  - `lib/book-online.test.ts` (7 more): no code (the coupon is never read); a good code (`reserve()` handed the coupon and 900 of 9000); a fixed coupon larger than its lines (what it took, not its face value); six refusals with `reserve()` never called; not applied (no coupon sent); the returning discount with no code; `reserve()`'s two refusals passed on. The static test still finds `book-online.ts` the only file that calls `reserve()`.
  - `discounts.test.ts` (2 more): the shared cases; a to z alone.
- **Browser:** not run here: nothing on a screen changed. CI runs the full suite.

**After the review of PR 48** (18 Nov 2026, an independent review at `cdd321e`: "ready to merge once finding 1 is fixed"). All nine findings are fixed in this PR. The migration was on no database but the local one, so `20261118000100_platform_coupons` was edited in place and the local database reset; there is still one migration.

1. **Blocker: `confirm_hold()` could add a coupon use outside the coupon's row.** A hold that has run out holds no use (`coupon_uses()`), and `confirm_hold()` took no coupon row and judged a hold's expiry by when the call began (all but Moto Mangos holds). A confirm that began just before the expiry and a booking of another product that began just after it could both go through: two confirmed bookings on a coupon with one use. **Fixed:** `confirm_hold()` is re-created in this migration (and is in the guard). After its advisory locks and, for Moto Mangos, the products' and listings' rows, it takes the booking's coupon row `for update`, as `cancel_reservation()` does; then the reservations; then it judges the expiry by `clock_timestamp()`, for every channel. Its `lock_timeout` is still 6 seconds and its grants are as they were. Whichever of a confirm and a booking holds the coupon's row first, the other sees what it did: the booking counts the confirmed hold and is refused, or the confirm finds the hold expired.
   - **One behaviour changes on purpose:** a counter or booking-page hold whose confirm waits for a lock past the hold's expiry is now refused (`hold_expired`); before, only a Moto Mangos hold was judged that way. Stage 3's test that pinned the old rule ("a hold of the shop's own page is still judged by when the call began") now expects the refusal.
2. **`reserve()` wrote a use for a coupon amount of 0.** Now `invalid_request` for an amount under 1, and the column's check is `amount > 0`.
3. **`reserve()` took a coupon on the `api` channel**, and did not read the shop's "Accept coupons" switch. Now a coupon on `api` is `invalid_request`, and the switch is read again under the coupon's row: off, or never saved, is `coupon_not_valid`.
4. **The "staff against staff" race booked one product on both sides**, so the product's advisory lock made them take turns with or without the coupon's row. Now the two sides book two products.
5. **The parity test covered 15 of the 29 removed characters.** Now every code point in all 17 planes goes through both normalisers (a database test: the same 55 code points change, to the same bytes, and no other), and a unit test holds the TypeScript side to exactly the 26 letters and the 29 removed characters. Every invisible character in `coupon-code.cases.ts` and in `REMOVED` is a backslash-u escape; a test fails on a literal one. (They had been written as literal bytes.)
6. **A code Postgres can't hold threw instead of answering `unknown`** (a NUL: `22P05`; a lone surrogate: `PGRST102`). `readCoupon()` now sends a code only when it could be a coupon's (`isCouponCode(normalizeCouponCode(code))`); anything else is "no such coupon" with no read, and `decideDiscounts` answers `unknown`.
7. **A held booking priced again is looked up by the coupon id on its redemption** (`coupon_inputs()` with a booking id), when that coupon has the code given. Archived since, with its code used again for a new coupon, it is still the booking's own coupon and not the new one.
8. **A coupon with no limit is not counted under the lock**: `reserve()` calls `coupon_uses()` only when the coupon has `max_uses`, or `max_uses_per_customer` and a customer. `coupon_inputs()` still counts, for the screen.
9. **`saveCoupon()` answers `try_again` for a deadlock (`40P01`)** as well as `55P03` and `57014`. The booking functions catch a deadlock themselves; `save_coupon()` raises it.

**Decided differently from the review's wording** (say if either should change)

- **Finding 3, the switch off under the lock: `coupon_not_valid`**, not `coupon_refused` with `not_active`. `reserve()` has two coupon refusals (plan §3.2), and `coupon_not_valid` already means "it changed since the rules ran: send the booking again and the rules will say why", which is what happens: on the next try `decideDiscounts` answers `coupons_off`. `coupon_refused` is the app's answer for a rule's refusal, made before the transaction.
- **Finding 7: the booking's own coupon is preferred only when it has the code that was typed.** A different code typed for that booking is looked up by the code, so staff can still try another coupon on a held booking.
- **Finding 5: the full sweep is a test, not a script.** It takes about two seconds.

**The guard, and the functions' MD5s** (of the stored source)

| Function | `main`'s body (what the guard expects) | After this migration |
| --- | --- | --- |
| `platform.reserve(uuid, jsonb)` | `d38413ff072b5db4bd0470dd16d05532` | `e0ca7239cb2f8e2fabc9f3ae3dd717b7` |
| `platform.cancel_reservation(uuid, uuid, uuid)` | `d9d027600fd6ac40db35b9a4fb6d784e` | `858f50b095813dcacbce1694941dbd4f` |
| `platform.confirm_hold(uuid, uuid)` | `744aefe0ac56779f2ccc4c364af6be75` | `fb5aa3c61e7d12ddf0e76f93feaf082b` |
| `platform_private.expire_holds(uuid, uuid[], uuid[], timestamptz)` | `93e204f23400cf8292e3d45e323a94be` | `ff6fa160435d21f476daa3c553262859` |
| `platform.save_pricing_settings(uuid, jsonb)` | `dbd61712f2c4d2b00c99fffd861244e5` | `f6ecccebc42680ca2ba7b48c2c36892b` |
| `platform.pricing_inputs(uuid, uuid[])` | `2753d9bdbb7712ebefe027b68e8978b3` | `56d38b5ae5b33fdcf9ecddd80d0e3890` |
| `platform_private.tenants_lock_currency()` | `4b545b4c94e3d10b1172745cfd33f7fe` | `4325072baf78a6ffd19b702f56444ac4` |
| `platform.currency_locked(uuid)` | `20c8317efa611bd2ecc721fdde56e7ba` | `af9db486f48ae6f358e731dfff476c6c` |

New in this migration: `save_coupon()` `c9e3304f25b0291d2de692835e18ce8a`, `coupon_inputs()` `f22497a912c8fbde8a42e994f82e3cde`, `coupon_uses()` `7dda4ec5b9ef42934a63afff213a4ac3`.

**Two mutation checks** (the function changed by hand in the local database, the test run, the function put back and its MD5 compared)

- **Finding 1:** with the coupon's row taken out of `confirm_hold()`, "a confirm in flight across the hold's expiry" fails: the booking of the other product answers `ok` where `coupon_used_up` is expected. Put back: `fb5aa3c6…`, the migration's.
- **Finding 4:** with `for update` taken off the coupon's row in `reserve()`, the race fails at **Bangkok, staff against staff, round 0**, the first round run: both bookings `ok`. (Before the fix to the test, the staff rounds passed with the lock removed and the first failure was "online against online".) Put back: `e0ca7239…`, the migration's.

**Tests after the review**

- **Database: 654 of 654 on the platform, on a freshly reset local database, the suite run on its own** (644 tests before the review; 19 files). The run before it had 653 of 654: the one failure was stage 3's test that pinned the old expiry rule (item 1 above), since changed. In between, `booking-rules.test.ts` run alone once timed out in an older held-in-place test ("two bookings of one scooter model for two places") and passed 45 of 45 when run again: the load-sensitive kind already on the stage 10 list. **No deadlock:** Postgres' count for the database was 0 after the whole run, and after the run before it.
- **Unit: 439 on the platform** (435 before the review), **656 in `@mango/core`** (654), **202 on the marketplace**. Typecheck and lint pass for every workspace, the money rule included.
- New database tests, in `coupons.test.ts` (51, was 41), under "after the review of PR 48": the confirm in flight across the expiry (one live use); the other way round, and a confirm that waits for a lock past the expiry; an amount of 0; the `api` channel; the switch under the lock (never saved, on, off); the 17-plane sweep; a NUL and a lone surrogate, through the read and through both booking paths; a held booking whose coupon was archived and its code used again; the count skipped for a coupon with no limit. The guard test expects eight functions; `default-grants.test.ts` pins `confirm_hold()`'s grants and timeout as re-created.
- New unit tests: `readCoupon()` sending nothing for a code that could not be a coupon's, `decideFor()` and `bookAsStaff()` then answering `unknown` (3); `bookOnline()` the same (1); the sweep and the escapes in `discounts.test.ts` (2); `40P01` in the `saveCoupon()` test.

**For stage 9** (none of it is built here)

- Settings › Coupons calls `saveCoupon()` (`lib/coupon-save.ts`) and shows `try_again`, `code_taken`, `invalid_code` and the rest in words.
- **The list's "12 of 50" must come from `coupon_inputs().uses.total`**, not from a raw count of `coupon_redemptions` with `released_at` empty: that count still includes holds that have run out and not been swept, which no longer hold a use (review of PR 48).
- **The coupon form must not promise "uses per customer"** until Phase 3 sends a `customer_id`: nothing sends one today, so the limit is stored and never reached (review of PR 48).
- **`invalid_code` needs plain wording for the shop** ("Use only the letters A to Z and the numbers 0 to 9"): Thai characters and full-width digits land here (review of PR 48).
- The returning-customer card saves `returning_enabled`, `returning_percent_bp` and `returning_rentals_needed` through `save_pricing_settings()`; switched on with no percentage is `returning_percent_required`.
- "Check a price" with a code: `readCoupon()` then `decideFor()` then `quote()`, the same three calls the booking paths make. A held booking priced again passes its booking id.
- The form's tick "Can be used on season discounts" (`with_season_discount`), on by default.
- The form should show the code as it will be stored (`normalizeCouponCode`) and say when it can't be saved (`isCouponCode`).

**For stage 10** (from the review of PR 48; none of it is built here)

- **Fold full-width A to Z and 0 to 9 in both normalisers** (a fixed list, no locale), so a customer typing a code with an IME in full-width letters gets a match. The shared cases and the 17-plane sweep must move with it.
- **Test a shop's currency change racing `save_coupon()` and `reserve()`**: the tenant's row against the coupon's row, while the currency is still unlocked.
- **Consider counting any redemption in the currency lock**: `coupon_redemptions.amount` has no currency of its own, so a percentage coupon that has been used leaves amounts behind in the old currency if the currency then changes.
- The flaky lock-timing tests stay on the stage 10 list as before.

**For Phase 8** (from the review of PR 48)

- **Rate-limit code checks on the public booking page**: `not_active` against `unknown` tells a visitor that a code exists.
- **`customerId` and `completedRentals` on `bookOnline()` must come from the server**, never from the browser: they decide a discount and a coupon's uses.

**For Phase 3** (noted, not built)

- **`max_uses_per_customer` is enforced only once a `customer_id` is sent** (review of PR 48): the count is built and tested with ids passed in; Phase 3 sends the real one from both booking paths.
- **A held booking whose coupon was archived since** is priced again as `not_active` (the lookup finds its own coupon, archived). Whether a hold keeps a coupon that was archived after it was made is for the order editor to decide.
- **A stacking coupon with a credit still throws `credit_exceeds_base`.** When a coupon and the returning-customer discount do not stack, `decideDiscounts` prices both ways and drops the way the pricer refuses (stage 7, review item 1). When they do stack there is only one way, so a credit carried to the invoice that is larger than what the two discounts leave in its rate group is thrown on as `QuoteError`, and `bookOnline()` and `bookAsStaff()` do not catch it. No booking in Phase 2 carries a credit (a credit comes from a swap); Phase 3 must decide what the customer is told.
- `customer_id` on a redemption has no foreign key: there is no customers table yet.
- `booking_id` on a redemption is `reservations.booking_id`; Phase 3's order takes it over. An order with no reservation rows (items for sale only) keeps its use until it is given back by whatever cancels an order.
- A booking cancelled in part keeps the coupon and its stored amount; re-pricing what is left is the order's job.
- The plan's Phase 3 notes from stage 7 stand ("every Nth period free"; an extension judged on the rental's own pickup and length).

**Known issues and follow-ups**

- **The lock-timing tests are sensitive to load**, as stage 3's and stage 5's are. Run the database suite on its own.
- A race test shows a race is closed for the timings it hit.
- `docs/platform/SPEC.md`'s data model does not have the three tables or the settings columns (plan §12).

**Before this goes to staging** (the owner's word each time, plan Q17): nothing to count first. The migration adds three empty tables, three nullable-or-defaulted columns on `pricing_settings`, six new functions, and re-creates seven. Staging must be at 65 of 65 with `main`'s bodies; **the guard checks exactly that and stops with nothing changed if one differs.** Afterwards: the three tables are empty; every `pricing_settings` row reads `returning_enabled = false`, `returning_percent_bp` empty, `returning_rentals_needed = 1`; `reserve()`, `cancel_reservation()` and `save_coupon()` read `lock_timeout=6s`; `save_coupon()` can be executed by `authenticated` only; counts of products, units, blocks, reservations, pricing rows and audit rows are unchanged; `currency_locked()` answers as before for every shop.

**Local set-up.** This worktree has its own stack, `Bike_Booking_phase2_s8` on ports 6232x, started with CI's service list. `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. The stacks of stage 5 and stage 6 were stopped (not removed); another project's stack was left alone.

**Next:** stage 9, coupons on screens: Settings › Coupons, the returning-customer card, "Check a price" with a code (and with extras, carried from stage 6). **Done: see stage 9, below.**

## Phase 2, stage 9: coupons on screens (branch `platform/phase-2-stage-9-coupon-screens`, 18 Nov 2026)

The ninth build stage of Phase 2, of eleven (`docs/phase-2-plan.md` §5.3, §6, §7, §8). From `main` at `a7d68b5` (PR 48 merged, its migration on staging 66/66). **No migration**: screens, `apps/platform/lib`, messages, tests and docs only. Nothing on staging or live was touched; nothing was pushed to a database but the local one.

**What was built**

- **Settings › Coupons** (`/[tenant]/settings/coupons`, `/new`, `/[id]`), a sixth Settings section. Owners and managers; staff, mechanics and drivers get "Page not found" (each page's first check is `requireArea(slug, "settings")`, held by `tests/settings-access.test.ts`), and the database refuses them anyway (`save_coupon()`).
  - **The list:** code, name, value ("15% off", "฿200 off"), status (On, Off, Archived) and uses: "Used 12 of 50", or "Used 12" with no limit. **Uses come from `coupon_inputs().uses.total`** (`lib/coupons-data.ts`' `getCouponUses()`, through `readCoupon()`), never from a count of `coupon_redemptions`. Each live coupon has Edit, Switch off or Switch on, and Archive (asked first). Archived coupons come last, newest first, with View only. New coupon at the top.
  - **The form, in the brief's order:** code; name (the shop's own note); percentage or fixed amount in the shop's currency and exponent; all or chosen products; valid from and to (when the booking is made); pickup from and to; minimum days; minimum spend (its hint says it counts the coupon's own lines after seasonal prices); total uses; where it can be used (staff, booking page, Moto Mangos); "Can be combined with the returning-customer discount"; **"Can be used on season discounts"** (`with_season_discount`, on by default, hint: "Off: the coupon takes nothing off a rental that a season has already made cheaper.").
  - **The code** is shown as it will be stored ("Saved as SUMMER10") and said to be impossible as soon as it is typed (`codePreview()` uses `normalizeCouponCode` and `isCouponCode` from `@mango/core`, the database's own rule; a unit test runs stage 8's shared cases through it).
  - **Every refusal in words**, through `saveCoupon()` (`lib/coupon-save.ts`): `invalid_code` under the code box ("Use only the letters A to Z and the numbers 0 to 9, up to 40 of them (spaces are taken out). Thai letters and full-width characters (such as Ａ or ０) can't be used in a code."); `code_taken` names the clash (the live coupon with that code, by its name when it has one); `try_again` (40P01, 55P03, 57014) asks to save again; `only_owner_or_manager`, `invalid_coupon`, `coupon_not_found`, `product_not_found` over the form. The form's own checks come first (`lib/coupon-form.ts`), field by field.
  - **"Accept coupons" off:** a note at the top with a link to Settings › Pricing and tax; coupons can still be created and edited.
  - **History** on the list (the shop's coupons) and on each coupon's page, owners and managers: one action a line in the buttons' words ("Ann switched off SUMMER10", "Ann changed SUMMER10 from 10% off to ฿200 off", "Ann archived SUMMER10"), from the audit's row events and `coupon_change` (`lib/coupon-history.ts`). A new coupon's links are counted on its "created" line.
- **Settings › Pricing and tax:** a **Returning-customer discount** card (on or off, percentage, completed rentals needed, default 1), saved with the form's one Save through `save_pricing_settings()`. On with no percentage is refused on its box (`returningPercentRequired`, and the database's `returning_percent_required` maps to the same words). The "You will be able to create coupons in a later update" line is gone; the switch has a one-line hint instead.
- **Check a price** (`app/[tenant]/products/check-price.tsx`, moved out of the Pricing form so the New order screen can use it in stage 11):
  - **Extras** (carried from stage 6): for a vehicle, each extra offered with it that has a price, with a quantity and its included number; the breakdown has a line for each.
  - **A coupon code box** with Apply, and a **"Returning customer" tick** (its hint gives the shop's percentage and rentals needed, or says the discount is off).
  - The breakdown shows **each discount**: the returning-customer discount, then "Coupon CODE", each with what it took over every line.
  - **A note says what became of the code:** applied; refused, with the reason in words for every one of `decideDiscounts`' twelve reasons (naming the coupon's own dates, minimum days or spend where it has them); "not applied" for a coupon that would take ฿0; and when the two discounts don't stack, which one won and why ("the larger discount applies"), both ways round.
  - **Read-only:** the code is looked up with `coupon_inputs()` (`lookUpCoupon()`, a server action that reads and nothing else) and judged with `decideFor()` from `lib/coupons.ts`, the same path both booking paths use, on the staff channel. Nothing is reserved and no use is counted (a browser test reads the uses after).
- **Shared words for the booking refusals** a screen will show from stage 11 and Phase 3: `FormErrors.hold_expired` ("This hold has run out; make the booking again."), `coupon_not_valid` ("This coupon can't be used right now; send it again."), `coupon_used_up`; `bookingRefusalKey()` in `lib/coupon-words.ts`. No screen calls them yet.
- **Root `CLAUDE.md`:** "Saving a coupon" now says the caller answers `try_again` for `40P01`, `55P03` and `57014`.
- **English and Thai together:** 175 keys; every Thai line is on `docs/platform/thai-review-products.md` ("Phase 2, stage 9") for Korn.

**Decided here, not in the brief** (say if any should change)

1. **Extras in Check a price are built here.** The brief speaks of "the extras it already has", but stage 6 had carried them to stage 9; they were not there.
2. **Check a price is its own component** (`check-price.tsx`), so the New order screen can take it whole.
3. **A coupon needs at least one channel** (`couponNoChannels`). The database allows none, but such a coupon could never be used; a new coupon starts with none ticked (nothing is preset).
4. **An archived coupon is read-only, with "Bring back"** (save_coupon's `archived: false`); refused, with the clash named, while a live coupon has its code.
5. **Uses of an archived coupon whose code a newer coupon has taken are not shown** ("Uses: not shown (its code is used by a newer coupon)"). `coupon_inputs()` looks a coupon up by code, so it would answer with the newer coupon's count. A read by id needs a migration; suggested for stage 10.
6. **The returning-customer card is part of the Pricing and tax form** (one Save), not a form of its own. A percentage typed while the discount is off is kept.
7. **"Not combined unless it says so", the tie:** the note says the returning-customer discount "takes off at least as much" (Mark's stage 7 decision: on a tie, the returning discount).
8. **The coupon is judged on the staff channel** (`walk_in`) in Check a price: a coupon not ticked for staff is refused there ("can't be used by staff").
9. **"Today" for a coupon's valid dates is the moment Apply is pressed** (it was when the page opened until the review, item 5 below), on the shop's clock (the product's location is not known on the Pricing tab; the shop's time zone is used, as the sample rental already is).
10. **The coupons list makes one `coupon_inputs()` call per coupon.** Fine for tens of coupons; a list read with uses would need a migration.

**For Phase 3**

- **Add "Uses per customer" back to the coupon form** once both booking paths send a `customer_id`. It is left off now because nothing sends one, so a limit saved today would never be reached (stage 8's note). The column, `save_coupon()` and the count under the lock are built; the form never names `max_uses_per_customer`, so an existing value is left as it is.

**Tests**

- **Unit: 472 on the platform** (439 before), **656 in `@mango/core`**, **202 on the marketplace**. Typecheck and lint pass in every workspace, with no warnings; the money rule holds (Check a price only adds what `quote()` gave).
  - `lib/coupon-screens.test.ts` (new, 30): the form's every check, on its own box (Thai and full-width codes, a hyphen, 41 letters, 0% and 100.01%, ฿0, a yen decimal, dates in the wrong order, 0 and 1,001 days, 0 uses, no channel, no chosen product) and at its edges; the payload in THB and JPY, blanks as null, no `max_uses_per_customer`; a saved coupon back on the form and saved again unchanged; the code preview against stage 8's shared cases; every `save_coupon()` refusal placed and worded in both languages; the list's state and uses; every `decideDiscounts` reason and both "not applied" outcomes worded in both languages, with the coupon's own dates, days or minimum; the three booking refusals; every new string in both languages with the same placeholders, and no "later update" or "per customer" left; History lines from audit rows (created with its chosen products, switched off and on, the value, the uses, renamed, a new code, archived, brought back, every other setting); the returning-customer card (off to start, saved, refused, read back); **Check a price** with two helmets one included, a good code, the tick alone and with the shop's discount off, the coupon beating the returning discount, the returning discount beating a non-stacking coupon, a stacking coupon (both rows, returning first), a coupon that takes ฿0, and each of the twelve refusals with the price left as it was.
  - `tests/settings-access.test.ts`: the three coupon pages each start with `requireArea(slug, "settings")`; owners and managers get six sections.
  - `lib/pricing-settings.test.ts`: the draft and payload carry the three returning-customer settings.
- **Database: 654 of 654, on a freshly reset local database, the suite run on its own.** Unchanged in count: this stage adds no migration and no database test. **No lock-timing test failed in this run** (`tax-profile-in-use`, `reservations`, `product-listings`, `booking-rules` all passed).
- **Browser:** `e2e/coupons.spec.ts` (new), 375 px and 1280 px, **8 of 8**: create (a Thai code refused in words first, then a code typed in small letters with a space, shown and saved as stored), edit to a fixed ฿200 with 50 uses, the list's "Used 0 of 50", switch off and on, archive (asked first), the code used again by a new coupon, a third refused naming the code, "Bring back" refused while the new one has it, the History lines; the returning-customer card (on with no percentage refused, saved, read back) and the coupons-off note with its link; **Check a price** with a good code (its row, −฿280), the tick (the coupon wins: "the larger discount applies"), a ฿50 coupon against 10% (not applied, the returning row −฿140), a code refused as too short and an unknown one, and **no use counted** (read after); **staff** get "Page not found" on Settings › Coupons and the new-coupon form, with no form, no button and no Coupons section. Then the **full suite** on a freshly reset and seeded database, two workers: **168 tests, 160 passed, 7 skipped, 1 failed**: `products-stage-d6.spec.ts`' "a season…" on the phone, where the pickup was typed before the page had started and the price was read without the season. It passed **6 of 6** run alone (3 rounds, both widths); that step now types again until the price agrees, as the file's other Check a price steps already do. `products-stage-d6.spec.ts` expects six Settings sections; `e2e/shop-settings.ts` puts the returning-customer settings back too.
- **Checked by eye** at 375 px and 1280 px (screenshots in the PR report): the coupon list, the form, Check a price with a coupon applied over the returning-customer discount. No sideways scroll on any coupon screen (asserted in the spec).

**Known issues and follow-ups**

- The flaky lock-timing tests stay on the stage 10 list (none failed in this stage's database run; `tax-profile-in-use.test.ts` and the held-lock tests in `reservations`, `product-listings` and `booking-rules` are still load-sensitive).
- The Thai lines need Korn's check.

**After the review of PR 50** (18 Nov 2026, an independent review at `36a67b3`: no blockers). All fixed in this PR; no migration.

1. **Check a price could show a price that did not match its boxes.** Typed into before the page's scripts had started, a box kept (or lost) the text while the price was worked out from the defaults. **Fixed by keeping every box of Check a price disabled until the component has started** (`useSyncExternalStore`: false in the server's HTML and while the page starts, true once it runs), rather than reading the boxes into state on mount: it covers every input (the two radios, pickup, days or return, how many, each extra, the code, Apply and the tick) with one rule, and nothing can be typed that the price does not see. A browser test holds the page's scripts back 4 seconds, types Days and Pickup at once, and checks the boxes and the price agree (1 day from 1 Apr in a 20% season: 300 − 60 = 240). **With the fix switched off it fails at both widths** (in that run hydration put Days back to 7, so the typed value was lost; the reviewer's run kept the box at 1 with the 7-day price; the test checks both the box and the price). The retry-until-right loops are gone from `products-stage-d6.spec.ts` (both of them) and `coupons.spec.ts`.
2. **The coupon form's numbers have one rule** (`parseCouponAmount`, `parseCouponPercent` in `lib/coupon-form.ts`): a dot is the decimal point; a comma only between thousands in groups of three with digits on both sides ("1,234.56", "50,000"); "2,50", "12,5", spaces, underscores, a minus sign and any other comma are refused, with words that say to use a dot for decimals (`couponInvalidAmount`, `couponInvalidPercent`). Amount off, Minimum spend and Percentage off. `lib/seasons.ts` and `lib/money.ts`' `parseMinorUnits` are not changed (stage 10, below).
3. **More tests:** the form in KWD (0.005 saves as 5 and shows as 0.005; 1,000.250) and VND (whole dong; 50,000); commas, spaces, underscores, a negative and 19 digits; Check a price in the browser with two boats and five helmets, two included with each (4 included, 1 charged, 650 in all) and the shop's "every vehicle" row overridden by the boat's own (the lock keeps the shop's one each); a New York shop's coupon valid dates across both 2027 clock changes (unit); mechanics and drivers by address on the coupon list, the new form, a coupon's page and Pricing and tax, and staff on a coupon's page, each "Page not found"; **"Bring back" racing two creates of the same code** (`tests/db/coupon-screens.test.ts`, 10 rounds through `saveCoupon()`): one wins, the others are `code_taken`, one live coupon has the code (both sides won rounds: bring back 7, a create 3).
4. **Enter in "Find a product"** no longer sends the form, on the coupon form and the season form (the phone keyboard shows Search).
5. **"Today" for a coupon's valid dates is the moment Apply is pressed** (judged on the shop's clock by `decideDiscounts`), not when the page opened.
6. **An amount over 18 digits** (Amount off, Minimum spend) is refused on its box: "That amount is too long: 18 digits at most."
7. **History reads the newest 2,000 audit rows**, newest first; a coupon whose "created" row is older than those is named by its code now.

**Review tests**

- **Typecheck and lint** clean in every workspace, no warnings.
- **Unit: 480 on the platform** (472 before the review), **656 in `@mango/core`**, **202 on the marketplace**. `lib/coupon-screens.test.ts` is 38 (number rule, KWD, VND, 18 digits, New York clock changes).
- **Database: 654 of 655 on a freshly reset local database, the suite run on its own** (654 before; +1, `tests/db/coupon-screens.test.ts`). The one failure was `availability.test.ts`' "a downtime written on the unit it picked, not yet saved…", a held-lock test that timed out at 90 s, the load-sensitive kind already on the stage 10 list; this PR does not touch it, and the file passes alone, **78 of 78**.
- **Browser: the full suite on that database, seeded, 375 px and 1280 px, two workers: 178 tests, 171 passed, 7 skipped, 0 failed.** `coupons.spec.ts` is now 14 (7 at each width): the delayed-scripts test, the extras test and the roles test are new. The d6 season step that failed once before the review passed with no retry.

**For stage 10** (from the review of PR 50; not built here)

- **A `coupon_inputs` read by coupon id that takes a list of ids in one call.** It replaces the one-call-per-coupon list (`lib/coupons-data.ts`' `getCouponUses()`) and fixes "Uses: not shown" on an archived coupon whose code was used again. A migration.
- **One number-input rule across seasons, price lists and coupons.** Today `lib/seasons.ts` reads a comma as a decimal point and `parseMinorUnits` (`lib/money.ts`) drops commas, spaces and underscores, so "2,50" is 2.5% on a season and 250 baht on a price list, where the coupon form refuses it. Bring them onto the coupon form's rule (and the returning-customer card's percentage, which still uses `parsePercentBp`).
- **The shared form** (`components/action-form.tsx`): put focus on the first error after a refused save, and tie each box's error to it with `aria-describedby`.

**For stage 11**

- **A channel picker in Check a price, or on the New order screen**, so a shop can try a booking-page-only or Moto Mangos-only coupon. Check a price judges every code on the staff channel.
- **Out-of-date screen text:** the gear create form still says 'Prices come in a later stage…' (`general-forms.tsx:195`, `Products.general.pricesLater`). Fix it in stage 11.

**Local set-up.** This worktree has its own stack, `Bike_Booking_phase2_s9` on ports 624xx, started with CI's service list; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack.

**Next:** stage 10, review follow-ups (§3.8 and the items carried above). **Done: see stage 10, below.**

## Phase 2, stage 10: review follow-ups and migration 6 (branch `platform/phase-2-stage-10-review-followups`, 19 Nov 2026)

The tenth build stage of Phase 2, of eleven (`docs/phase-2-plan.md` §3.8, and the items the reviews of PR 48 and PR 50 carried here). From `main` at `b9e0b33` (PR 50 merged; staging at 66 of 66). **One migration, `20261119000100_platform_review_followups`.** **Migration on staging since 20 Nov 2026, 67/67** (see "On staging" below); **not on live.** **Done.**

**On staging since 20 Nov 2026; not on live.** Migration 20261119000100 pushed to staging, 67/67. The migration (`20261119000100_platform_review_followups`) was pushed to staging (`mango-works-staging`, `qafhmdxsodeqkeznafaq`) at 00:58 UTC, from `main` at `9622342` (PR 51 squash-merged), with `supabase db push --db-url` (never `--linked`); the connection string was checked to name the staging project, and not live's, before each use. Live was not touched.

- **Read-only checks first** (single `select` statements; the pooler does not take a read-only session option, so nothing but reads was sent); all passed:
  1. 66 migrations on record, newest `20261118000100`, `20261119000100` not among them. The dry run listed exactly this one.
  2. The three bodies the migration's guard expects, by MD5 of the stored source (`md5(prosrc)`, as the guard computes it): `normalize_coupon_code` `0c22d994…`, `tenants_lock_currency` `4325072b…`, `currency_locked` `af9db486…`. None of the seven new functions existed.
  3. Snapshot: 29 `platform` tables, every one with RLS on and at least one policy; table grants (none to `anon`); 110 functions in `platform` and `platform_private`, none executable by `public` or `anon`; row counts of every `platform` table.
  4. **Stored coupon codes: staging has no coupons**, so 0 would change and 0 would collide; nothing in the catalog depends on `normalize_coupon_code()` (0 dependents).
- **The push** applied the one migration in about four seconds (00:58:23 to 00:58:27 UTC). Output: `Applying migration 20261119000100_platform_review_followups.sql...`, `Finished supabase db push.`
- **After, read-only:**
  - 67 migrations on record, newest `20261119000100`.
  - All ten MD5s match PR 51's final table. The three guarded ones have the new bodies: `normalize_coupon_code` `c974d1ad…`, `tenants_lock_currency` `4ec30464…`, `currency_locked` `fe3d2da0…`. The new ones: `record_renewal` `7b742423…`, `save_location_hours` `029af139…` (with `lock_timeout=6s`), `coupon_inputs_by_id` `27e5d4ec…`, `platform_admins_no_truncate` `46da61d6…`, `unit_renewals_set_recorded_by` `5f339c0d…`, `platform_admins_audit` `b944c451…`, `platform_admin_events_keep` `0397f187…`.
  - `platform_admin_events` exists, empty, RLS on, one policy ("No signed-in user reads admin events", `select` for `authenticated`, `using (false)`); `select` for `service_role` only, no other grant. Its two triggers are there (`platform_admin_events_keep_rows`, before update or delete; `platform_admin_events_keep_all`, before truncate).
  - `platform_admins`: `TRUNCATE` held by the owner (`postgres`) only (`service_role` lost it, its other privileges are as before; `authenticated` `select`). `platform_admins_audit` (after row) and `platform_admins_no_truncate` (before truncate) are there.
  - `audit_events_tenant_id_fkey` is `ON DELETE RESTRICT`. `unit_renewals` has `unit_renewals_set_recorded_by` (before insert or update, per row) beside its audit and `updated_at` triggers.
  - Execute: `record_renewal()` and `save_location_hours()` by `authenticated` only; `coupon_inputs_by_id()` by `authenticated` and `service_role`; the three trigger functions by nobody; `normalize_coupon_code()` and `currency_locked()` as before (`authenticated`, `service_role`), `tenants_lock_currency()` by nobody. `public` and `anon` have none.
  - Against the snapshot, nothing else changed: the one new table (30, every one with RLS and a policy), the `platform_admins` grant above, the seven new functions and the three new bodies (117 functions, still none for `public` or `anon`).
  - Generated types: regenerated against staging (`supabase gen types typescript --db-url`, schemas `public,graphql_public,platform`), no difference from `packages/db/src/database.types.ts` on `main`.
- **Counts, the same before and after** (the migration writes no rows; `platform_admin_events` is new and empty): 3 tenants, 32 products, 205 units, 21 unit blocks, 0 reservations, 10 renewals, 8 renewal costs, 7 opening-hours rows, 0 coupons, 1 platform admin, 3,423 audit rows.
- **The demo seed must now run from `main`** (at or after `9622342`). The seed from before PR 51 inserted renewals as the service role, which `unit_renewals_set_recorded_by` now refuses (`recorded_by_required`). The seed was not run for this push.
- **Not checked here:** nothing in a browser against staging, and no function was called.

**What was built**

- **Migration 6** (`20261119000100_platform_review_followups`), the sixth and last of the plan's. It opens with the MD5 guard for the three functions it re-creates.
  - **`unit_renewals.recorded_by` is always the signed-in caller** (a before-insert-or-update trigger, `unit_renewals_set_recorded_by`). Whatever the client sends is overwritten; a caller with no user (the service role, a console, a job) is refused with `recorded_by_required` (42501); afterwards the column can't be changed, except to empty when that user's account is deleted.
  - **`platform.record_renewal(tenant, renewal)`**: a renewal and its cost in one transaction. It runs as its caller, so the tables' own policies decide (owners, managers, staff and mechanics record; a cost is for owners and managers); the function adds no rule of its own, only words for the refusals (`not_allowed`, `only_owner_or_manager`, `invalid_renewal`, `unit_not_found`). Members only: not the service role's.
  - **`platform.save_location_hours(tenant, location, hours)`**: a location's week replaced as one set, under the location's row, with a 6-second lock timeout. Every row is checked before anything is written. A day that does not change is not rewritten, so saving the same week again writes no audit row. Owners and managers; not the service role's.
  - **`platform.platform_admin_events`**: every insert, update and delete on `platform_admins` writes a row (the signed-in user if there is one, the database role, the operation, the old and new rows, the time). The service role reads it and nothing else; nobody has a grant to change it, and the table's own triggers refuse an update, a delete or a truncate even from a console.
  - **A tenant with audit rows can't be hard-deleted**: `audit_events`' foreign key to its shop is `on delete restrict` (it was cascade). Every tenant has an audit row from the moment it is created, so no tenant can be hard-deleted any more.
  - **`platform.coupon_inputs_by_id(tenant, coupon ids)`**: what `coupon_inputs()` answers, for a list of ids in one call, keyed by id. Runs as its caller (RLS decides), granted as `coupon_inputs()` is.
  - **`normalize_coupon_code()` folds full-width A to Z, a to z and 0 to 9** (U+FF21 to FF3A, U+FF41 to FF5A, U+FF10 to FF19) to the plain ones, in the same single `translate()` with a fixed list. A DO block after it rebuilds any index that depends on the function and stops the migration if any stored code would change or two live codes of a shop would become one.
  - **The currency lock counts any coupon redemption**, given back or not (`tenants_lock_currency()`, `currency_locked()`).
- **The app uses them.** `addRenewal` (fleet) calls `record_renewal()`; the two inserts are gone. `saveHours` (locations) calls `save_location_hours()`; the delete-then-upsert is gone. Settings › Coupons reads every coupon's uses in one call (`getCouponUses()` → `readCouponsById()`), so an archived coupon whose code a newer coupon has taken shows its own uses; "Uses: not shown" and its message are gone. The seed records its demo renewals as BSR's demo owner, through `record_renewal()`.
- **The TypeScript normaliser** (`normalizeCouponCode`, `@mango/core`) folds the same 62 characters from the same fixed list. The shared cases (`coupon-code.cases.ts`, now 34) and both 17-plane sweeps moved with it: 117 code points change (26 letters, 62 full-width, 29 removed), the same ones to the same bytes in both.
- **One number rule on every screen** (`lib/number-input.ts`): a dot is the decimal point; a comma only between thousands, in groups of three after a first group that does not start with 0, with digits on both sides; everything else is refused with one message that says so. Every parser reads through it: `parseMinorUnits`, `parseMoney`, `parseMultiplier` (`lib/money.ts`), `parsePercentBp` (`lib/seasons.ts`), the coupon form's amount and whole numbers, and `hoursToMinutes` (`lib/fleet.ts`). `parseCouponPercent` is gone (it was `parsePercentBp`'s twin).
- **The shared form** (`components/action-form.tsx`): after a refused save, focus goes to the first field with an error (a radio group's first choice; the message itself when the error has no field). Every error line has the id `<field>-error`, and its input names it in `aria-describedby` (with its help line) and is marked `aria-invalid`. The same wiring on the fields that draw themselves (quantity and label on stock, the tax profile's name and rate, the default tax profile, the pricing form's boxes and shared list, the deposit choices).
- **Lock-timing tests on gates** (`tests/db/helpers.ts`: `closedGate()`, `seenWaitingForLock()`): see "Flaky tests", below.
- **Docs:** `docs/platform/pg-cron-go-live-checklist.md` (new) has both scheduled jobs, the hold sweep's schedule, what it does and the checks after go-live; the runbook's verify step points to it. The Thai lines are on `docs/platform/thai-review-products.md` ("Phase 2, stage 10").

**Decided here** (the owner approved items 1 to 7 before the build; 8 to 13 came up during it: say if any should change)

1. **The currency lock counts any redemption: yes, and a use given back counts too.** `coupon_redemptions.amount` is what the coupon took off, in the currency of the day, with no currency column of its own. A fixed coupon or a minimum spend already locked the currency, but a percentage coupon with no minimum did not, so a shop whose only coupons were percentages could have changed currency and left every amount it had ever taken off standing in the old one. A use given back keeps its row and its amount, so it counts as well. **In practice the lock was already held by another row:** a coupon can only be used while "Accept coupons" is on, that switch lives in `pricing_settings`, and a `pricing_settings` row locks the currency by itself. Nothing in the app deletes that row, so today the new condition changes no outcome; it makes the lock rest on the amounts themselves and not on a settings row never being removed. The test removes the settings row by hand to show the use alone holds the lock.
2. **`platform_admin_events` is a table of its own**, not `audit_events` with an empty tenant: `audit_events` rows belong to a shop and are read by that shop.
3. **No tenant can be hard-deleted.** Tests remove theirs as the local superuser, audit rows first: the platform's in `apps/platform/tests/db/helpers.ts`, and the one marketplace test that makes a tenant (`admin-queue.test.ts`) in `apps/marketplace/tests/db/helpers.ts` (added after the review of PR 51: that test still deleted with the service role and did not look at the answer). Nowhere else.
4. **The service role can't record a renewal.** The seed, `fleet.test.ts` and `tenant-isolation.test.ts` record as a signed-in member.
5. **Seasons no longer read "12,5" as 12.5%, and price lists no longer read "1 400" or "1_400" as 1400.** See "Screens whose accepted input changed".
6. **The shared form's test is a browser test** (no new test dependency).
7. **The D5 red run used the narrow revert** (below): the full revert of `f90215d` conflicts in five files.
8. **`platform_admin_events` has one RLS policy, `using (false)` for signed-in users.** The repo's rule is that every platform table has a policy (`tenant-isolation.test.ts`); this one says in words that nobody signed in reads the rows. They have no grant either.
9. **`record_renewal()` and `save_location_hours()` are revoked from the service role by name.** A new function in `platform` is the service role's by default; `default-grants.test.ts` pins both as members' calls.
10. **`save_location_hours()` deletes the days no longer named and upserts the rest**, not delete-all-then-insert: the result is the same set, atomically, and an unchanged day writes no audit row.
11. **The one number rule also covers buffers typed in hours and the coupon form's whole numbers** (minimum days, total uses), not only amounts and percentages. "No box on the platform reads a comma its own way" was written here before it was true: the review of PR 51 found the odometer and about a dozen whole-number boxes still reading on their own. It is true since the fixes after that review (below), with the exceptions named there.
12. **A grouped number can't start with 0** ("0,500" is refused): someone typing a comma for a decimal point must never be read as five hundred.
13. **Every `pg_sleep`-held holder in `tests/db` is on a gate, not only the five files on the list:** `coupons.test.ts` (6) and four older files (`product-extras` 5, `product-pricing` 3, `recheck-followups` 2, `extras-screens` 1). One `pg_sleep` is left, on purpose: see "Found, not fixed".

**Found, not fixed: two bikes swapping models at the same instant deadlock** (the owner's decision; it needs a migration of its own)

- `recheck-followups.test.ts`, "two bikes swapping models at the same moment both finish: no deadlock", starts two sessions that each hold a key-share lock on the model they move to, pause 1.2 seconds, then move their bike. On a gate, both released at the same instant, **the test failed with a real `deadlock detected`** (one run of the full suite, 19 Nov 2026).
- **Why.** Moving bike A from model X to model Y takes two row locks on `products`, in this order: `units_product_not_retired` (a before trigger, from `20261113000200_platform_products`) locks the **new** model Y `for share`; then `units_clamp_product_counts` (an after trigger) locks the **old** model X `for no key update`. Bike B moving from Y to X takes them the other way round: X shared, then Y. `for share` and `for no key update` conflict, so when the two moves interleave each waits for the other. The Phase 1 fix this test was written for (the counts trigger's lock made no stronger than `for no key update`) removed the deadlock against the foreign key's key-share lock; the retired-model check added in the Products stage brought a stronger lock back on the same rows.
- **What a person would see.** Postgres ends one of the two moves with `40P01`; the other goes through. It needs two people moving two bikes between the same two models, in opposite directions, within the same few milliseconds: rare, and nothing is left half-written. The timed test passes because the two sessions never start at quite the same instant.
- **What was done here.** Nothing in the database (this stage adds one migration with a fixed list, and a lock-order change in two triggers is its own decision). The test is as it was on `main`, with its 1.2-second starting line and a comment that says why. **To decide:** take the two model locks in key order in one place (for example, the before trigger locks both the old and the new model, lowest id first), in a later migration, and then move the test to a gate.

**Screens whose accepted input changed** (stored values are untouched; every value a form shows from the database is written with a dot and no separators, and a test reads each one back through the same parsers)

| Screen and box | Was | Now |
| --- | --- | --- |
| Settings › Seasons: percentage | "12,5" was 12.5% | Refused. "12.5" as before |
| Settings › Pricing and tax: deposit percentage, returning-customer percentage; tax profile rate | A comma was a decimal point | Refused |
| Product › Pricing tab and Settings › Price lists: every amount (daily to monthly, each day, hourly, flat fee, deposit, long-stay); Settings › Pricing and tax: rounding step, deposit amount; Check a price | Spaces, underscores and commas anywhere were dropped: "1 400", "1_400" and "1,40" (as 140) were taken | Only "1400" and "1,400" forms. A comma must sit between thousands |
| Price lists: multipliers | Digits and a dot only | The same, and "1,000.5" is now taken (no multiplier is that large in practice) |
| Fleet: purchase price, sale price, renewal cost; the fleet CSV import's purchase price | As price lists: separators dropped anywhere | Only correct thousands commas |
| Product: buffer before and after, in hours | "0,5" was half an hour | Refused. "0.5" as before |
| Settings › Coupons: minimum days, total uses | Spaces, underscores and commas anywhere were dropped | Only correct thousands commas ("1,000") |
| Settings › Coupons: amount off, minimum spend, percentage | The rule already (review of PR 50) | The same, and "0,500" is now refused |
| Settings › Coupons: code | Full-width letters and digits were refused | Read as the plain ones ("ＳＵＭＭＥＲ１０" is saved as SUMMER10) |
| **After the review of PR 51:** | | |
| Fleet: odometer (the vehicle form, the odometer form, and its "lower reading?" question) | **A bug:** commas and spaces were dropped anywhere, so "12,5" was saved as 125 and "1 400" as 1400 | "12,5" and "1 400" are refused. "1,400" and "1,400.5" are taken. The question reads the box exactly as the save does |
| Fleet CSV import: odometer | The same dropping; any number of decimals, rounded | The rule, one decimal place at most ("12.34" is refused) |
| Fleet: vehicle year, minimum age, engine size; year bands; a model sent to the catalog (cc, year); Moto Mangos listing counts and lead time; Settings: renewal digest day | Whatever JavaScript reads as a number: "2e3" was 2000, "0x7E4" was 2020, "+2020" and "2020.0" were taken; "1,000" was refused | Those four are refused. A thousands comma is read where the range allows it |
| Fleet filter and CSV: year; admin catalog review: year from and to | Exactly four digits | The rule ("02020" is 2020) |
| Extras: included and most; gear and sale quantities; returning-customer rentals; the listing's live count | Digits only | The rule: a thousands comma and leading zeros are read; the same limits |
| Settings: renewal reminder days (a list) | Each item one to three digits | Each item by the rule. The list's own separators (comma, space, semicolon) are unchanged, so "12,5" is still the two days 12 and 5 |
| Rental gear, Report a problem: "How many" | A browser number box, held to the free count by the browser | A text box read by the rule; more than are free is refused by the save |
| Check a price: days, quantity, extras | "2e1" was 20 | Refused (no price is shown) |

The message for a refused amount or percentage is the coupon form's, now under the shared keys `invalidMoney` and `invalidPercent`. The refusals on price lists, multipliers and buffer hours did not say the rule; since the review of PR 51 they do (`Pricing.quick.invalid`, `Pricing.quick.invalidMultiplier`, `Pricing.grid.invalidDays`, `FormErrors.invalidHours`).

**Exceptions, on purpose:** Check a price keeps the browser's number boxes (they are never sent to the server; what is typed is still read by the rule). A box's `maxLength` can stop a comma form being typed at all: "2,020" does not fit a four-character year box. A hidden field, a search parameter and a number read from the database are not typed boxes and are read as before.

**Flaky tests: every session held open by `pg_sleep` is on a gate**

The cause was the same everywhere: a holder session kept its transaction open with `pg_sleep(n)`, and the test raced that clock with polls through `docker exec`. A gate has no clock: an advisory lock of its own class held by its own session; the holder waits at it after its writes, the test looks for as long as it needs, then opens it. **The table below is the first version's, on the author's machine. The review of PR 51 showed that version still depended on the machine** (each look was a blocking `docker exec`, and a failed test left its holder at the gate): see "After the review of PR 51" for what changed and the new counts.

| File | Holders moved to a gate | Tests | 20 runs in a row |
| --- | --- | --- | --- |
| `tax-profile-in-use.test.ts` | 6 | 11 | 20 of 20 green |
| `reservations.test.ts` | 11 | 68 | 20 of 20 green |
| `availability.test.ts` | 15 | 78 | 20 of 20 green |
| `booking-rules.test.ts` | 8, and the timed race | 45 | 20 of 20 green |
| `product-listings.test.ts` | 2 | 39 | 20 of 20 green |
| `coupons.test.ts` (not on the list) | 6 | 63 | 20 of 20 green, after one fix (below) |
| `product-extras.test.ts` (not on the list) | 5 | 30 | 20 of 20 green |
| `product-pricing.test.ts` (not on the list) | 3 | 47 | 20 of 20 green |
| `recheck-followups.test.ts` (not on the list) | 2 of 3 | 12 | 20 of 20 green |
| `extras-screens.test.ts` (not on the list) | 1 | 11 | 20 of 20 green |

- **The command**, per run, from `apps/platform`, against the local stack, one run at a time: `npx vitest run --config vitest.db.config.mts tests/db/<file>`, twenty times in a row per file (200 runs for the table, 18 and 19 Nov 2026).
- **`coupons.test.ts` was 17 of 20 on its first twenty.** All three failures were one test new in this stage (B5, "a coupon with no limit is not counted under the lock"), not a lock test: it compared every booking's state before and after, and the hold sweep, which runs every minute, expired an earlier test's hold in between. It now compares row counts. The twenty runs after that were all green.
- **Only how a test waits changed, not what it says happened.** Where a test measured the wait with a stopwatch, it now observes the same thing directly:
  - "it waited" (`> 700 ms`, in `tax-profile-in-use`, `product-listings`, `product-pricing`, `recheck-followups`): the call is seen waiting for a lock in `pg_stat_activity`, has not answered while the gate is closed, and answers once it is opened.
  - "it did not wait" (`< 2500 ms` in three `availability` tests, `< 900 ms` in `product-pricing`, `< 1000 ms` and `< 2000 ms` in `recheck-followups`): the call has answered while the holder is still at its gate with its locks.
  - "it gave up after its own 6 seconds, before the API's 8" (`coupons`, `booking-rules`): the answer is still `55P03` with "lock timeout", the holder is still holding when it comes, and the function's `lock_timeout=6s` is read from its definition. The stopwatch (5.5 to 8 seconds) is gone from these two; `product-extras` and `extras-screens` keep theirs, with the holder on a gate.
  - A fixed 600 ms pause before reading locks (`product-pricing`) is a poll until all three writers are waiting.
  - `booking-rules`' timed race against a hold's expiry runs again (three times at most) only when the sweep expired the hold first; `product-listings`' "a writer is never made to wait by the listing's row alone" is stronger than before (the writer answers while the row is held).

**After the review of PR 51** (an independent review at `2474a6e`: "merge after fixes", nothing wrong in the migration's design; fixed on this branch on 19 Nov 2026, as new commits)

- **A gate test that fails goes red; it no longer hangs the run.** A failed test left its holder at the gate with its row locks, the clean-up then waited behind them in a blocking call, and the timer meant to open the gate could never fire (the review watched a run sit for ten minutes). Now `tests/db/helpers.ts` keeps every gate it closes and registers an `afterEach` of its own that opens them all, waits for the sessions the test opened, and ends in the database any that is left. `deleteTenant()` runs in a session of its own with `lock_timeout = 5s`. **Proof:** with the product's row lock taken out of `save_product_pricing()`, "save_product_pricing waits for whoever holds the product's row" failed in 6 seconds ("Gave up after 5000 ms waiting for a session … to wait for a lock"); with it taken out of `save_product_extras()`, "the save waits for the scooter's row…" failed in 7 seconds. After each, `pg_stat_activity` had no session of the test's and nothing waiting. Both locks were put back (the functions' MD5s are as before).
- **The gate tests no longer depend on the machine's speed.** Every look at the database while a call is in flight was a new, blocking `docker exec` (a second or more each on a busy machine, during which the call being watched could not even be sent). Looks now go through one psql session that stays open for the file (`watch()`): about 10 ms each, never blocking. `holding()`, `until()` and `stillHolding()` live in `helpers.ts` (the ten files' own copies are gone). A look for a waiting call is bounded at 5 seconds, inside the functions' 6-second lock timeout. Files with gate tests set a 60-second test and hook timeout (`GATE_TIMEOUTS`).
  - **Ten runs in a row of each file**, one at a time, from `apps/platform`, `npx vitest run --config vitest.db.config.mts tests/db/<file>`, on a fresh reset. The machine was not idle (another project's local stack was running; a `docker exec` took 0.5 to 2.4 seconds):

    | File | Tests | 10 runs | Seconds per run (average, longest) |
    | --- | --- | --- | --- |
    | `tax-profile-in-use.test.ts` | 11 | 10 of 10 | 13, 19 |
    | `reservations.test.ts` | 68 | 10 of 10 | 85, 117 |
    | `availability.test.ts` | 78 | 10 of 10 | 120, 159 |
    | `booking-rules.test.ts` | 45 | 10 of 10 | 72, 99 |
    | `product-listings.test.ts` | 39 | 10 of 10 | 20, 29 |
    | `coupons.test.ts` | 63 | 10 of 10 | 102, 121 |
    | `product-extras.test.ts` | 30 | 10 of 10 | 71, 86 |
    | `product-pricing.test.ts` | 47 | 10 of 10 | 36, 44 |
    | `recheck-followups.test.ts` | 12 | 10 of 10 | 13, 17 |
    | `extras-screens.test.ts` | 11 | 10 of 10 | 27, 32 |

  - **Under load:** `tax-profile-in-use.test.ts` five times in a row with one CPU-burning process per core (8 of 8; the processor at 100%, a `docker exec` taking 4.3 to 5.9 seconds): **5 of 5 green**, 79 to 151 seconds a run, no timeout. The review's runs of the first version under a lighter load were 1 of 5, every failure a 20-second timeout.
  - **Seen once and not explained:** in one run of `coupons.test.ts` during this work (not one of the hundred above), "bookings, a cancel…, all at once, 8 rounds" failed in all three places at round 0, with every booking refused. The next run and the ten after it passed. That test sets a hold's expiry one second into the past by this machine's clock and reads it by the database's; the two were within 0.2 seconds when measured afterwards. Changed after CI's first run (below): the expiry is set from the database's clock.
- **`platform.platform_admins` can't be truncated** (migration 6, edited in place: it has only ever been applied to local stacks). `TRUNCATE` fires no row trigger, so with the service role's grant it emptied the table and recorded nothing. A before-truncate statement trigger raises `platform_admins_are_not_truncated`, and `TRUNCATE` is revoked from `service_role`, `authenticated`, `anon` and `PUBLIC`; only the owner holds it, and the trigger stops the owner. Test: `review-followups.test.ts`, "platform_admins can't be truncated…".
- **`record_renewal()` and `save_location_hours()` match digits as `[0-9]`.** `\d` takes any script's digits on this database, so a full-width cost or time passed the check and failed in the cast with a raw error. They are `invalid_renewal` and `invalid_hours` now (tested with full-width and Arabic-Indic digits). **No earlier migration uses `\d`:** all of them write `[0-9]` (the review said some did; they do not).
- **The marketplace's `admin-queue.test.ts`** removes its tenant as the local superuser, audit rows first, and throws if it could not. The marketplace's database tests: **87 of 87** locally (`npm run test:db -w @mango/marketplace`, on the same local stack).
- **The one number rule on every box** (decision 11, and the table's second half above). New: `parseDistance()` in `lib/distance.ts`, `parseWholeInRange()` in `lib/number-input.ts`, `typedWhole()` and `wholeNumber()` in `lib/fleet.ts` in place of `z.coerce.number`. `lib/number-input.test.ts` has 117 tests (73 before): twenty whole-number boxes and the odometer against the shared tables, and every stored value reading back.
- **Errors tied to their fields** where the review found them missing: the pricing form's quick boxes and day inputs; the type and vehicle-kind radio lists (a `radiogroup` inside the fieldset, which stays a `group` so the existing lookups hold); the category list. The product type's error could not show at all (its hook ran outside the form): it does now. After a refused save a marked group gives the focus to its checked radio, else its first field; when the only error is the form's own, its message takes the focus. `e2e/form-errors.spec.ts` has three tests at both widths: the refused save, a checkbox list, a radio list.
- **Words for three refusals** that showed "Couldn't save. Please try again.": `invalid_renewal`, `invalid_hours`, `location_not_found` (English and Thai, in `dbErrorKey()`).
- **CI's first run on these fixes (`e3d7ae9`) failed two database tests, 688 of 690**, and stopped before the browser tests.
  - `coupons.test.ts`, "finding 1: a confirm in flight across the hold's expiry…": **a mistake made in these fixes.** The new 5-second bound on a poll was applied to the wait for a hold that itself lasts 5 seconds, so on a fast machine the poll gave up before the hold was over ("Gave up after 5000 ms"). The wait for a hold's expiry now looks for the hold's length and ten seconds more (here and in `booking-rules.test.ts`' "a confirm in flight at the expiry instant", whose hold is 1 second). Both tests already set the expiry from the database's clock. The three places that still ran a hold out with `Date.now() - 1000`, the test machine's clock (`coupons.test.ts`: the "use is given back" tests and the eight-round test; `booking-rules.test.ts`: "its time runs out"), now use `clock_timestamp() - interval '1 second'`. What each test asserts is unchanged. One timed race in `booking-rules.test.ts` still sets expiries a few milliseconds ahead by the machine's clock, on purpose: it reruns when the sweep wins.
  - `recheck-followups.test.ts`, the swap test: the real deadlock. Skipped, with the bug named in a comment; see "For Phase 3, stage 1".
  - After both: `coupons.test.ts` 10 of 10 and `booking-rules.test.ts` 5 of 5, one run at a time; the full database suite on a fresh reset, **689 passed and 1 skipped** of 690.

**The D5 loose end** (the D5 worktree's `supabase/config.toml` change is hidden with `git update-index --skip-worktree`, like every stage's since: check it first if local tests there act strangely)

- In a scratch worktree at `main` (`b9e0b33`), a full `git revert --no-commit f90215d` conflicts in five files (`pricing-actions.ts`, `pricing-form.tsx`, `pricing-data.ts` and two test files): D6 rewrote the same code.
- So only the "a saved list reads as stored" behaviour was reverted: in `lib/pricing-form.ts`' `computeList()`, the saved values of filled days were not read (`const stored = storedDays(draft)` became an empty map), which is what `f90215d` added there.
- `e2e/products-stage-d6.spec.ts`, "the rounding step changed in Settings: a saved list reads as stored…", then **failed at both widths, for the right reason**: at "every day is the stored amount", day 3 was stored as 670.00 and shown as 660.00, filled in again with the new step. The scratch worktree was discarded; nothing of it was committed.

**Tests**

- **After the review of PR 51** (the lines below this one are the first version's): database **690 of 690** in 21 files on a fresh reset (one new test, the truncate; 610 seconds, 945 in the review's run of the first version); marketplace database 87 of 87; unit `@mango/core` 656, platform 599, marketplace 202; browser (184 at two widths, 7 of them skipped by their own conditions): two full local runs on a busy machine were not clean, 170 passed with 7 failed, then 176 passed with 1 failed; every failure was a timeout or a page that had not moved on within 5 seconds, each passed when run again (the last one 63 of 63 over three repeats of its two files), and none was in a test or screen this work changed. CI decides. `npm run db:types` twice: no diff. Typecheck and lint pass; the platform build passes.
- **Database** (`npm run test:db -w @mango/platform`, on a fresh `supabase db reset`): **689 of 689** in 21 files. New: `review-followups.test.ts` (18: `recorded_by`, `record_renewal()`, `save_location_hours()`, `platform_admin_events`, the audit foreign key), more in `coupons.test.ts` (`coupon_inputs_by_id()`, full-width codes, the currency races, the recheck, the uncounted coupon, the migration's guard and check), and the "review follow-ups" grants in `default-grants.test.ts`.
- **Unit** (`npm test`): `@mango/core` 656, platform 553, marketplace 202; all green (the first version of this line had the first and last counts swapped). New: `lib/number-input.test.ts` (73), the full-width cases in `coupon-code.cases.ts`.
- **Browser** (`npm run test:e2e -w @mango/platform`, phone and desktop): 175 passed, 7 skipped by their own conditions (tests written for one width only, and the timings page, which runs only when asked). New: `e2e/form-errors.spec.ts` (focus and `aria-describedby` after a refused save). Changed: `fleet.spec.ts` typed "1,5" hours and expected a save; it now expects the refusal, then saves "1.5". `coupons.spec.ts` has the reworded messages.
- **Types**: `npm run db:types` twice after the reset; the second run changes nothing. Typecheck, lint and the platform build pass.
- **Migration 6's own check** on the local database: 0 indexes depend on `normalize_coupon_code()` (none rebuilt), 0 other dependents, 0 stored codes change, 0 duplicates. The functions that call it (`save_coupon()`, `coupon_inputs()`) read it at call time and store nothing worked out by it ahead of time.

**For stage 11**

- **A channel picker in Check a price, or on the New order screen** (carried from stage 9).
- Settings › Booking rules is the first screen that will call `save_booking_rules()`; the opening-hours form on a location already saves through `save_location_hours()`.
- `app/[tenant]/settings/settings-form.tsx` and the login form are forms of their own, not the shared one: they did not get the focus-on-error behaviour. Bring them onto `ActionForm`, or give them the same, when stage 11 touches Settings.
- The coupon form's product picker and channel ticks show their error with an id and take the focus as a message; they are groups of checkboxes with no single field to mark.

- **CI does not run the marketplace's database tests** (`.github/workflows/ci.yml` runs `npm run test:db -w @mango/platform` only). They pass locally (87); add them to CI, or say why not.
- **A box's `maxLength` can stop a thousands comma being typed**: year (4), cc (5), lead time (3), sale quantity (6). The parsers read "2,020"; the boxes do not let it in. Widen them or leave it, as one decision.
- **The CSV import's odometer takes one decimal place**, as the form does; "1234.56" was rounded before and is refused now.
- **Forms of their own, not on the shared form** (no focus on error, no ids), beyond the two above: `products/moto-mangos-forms.tsx`, `team/member-row.tsx`, `fleet/import/import-form.tsx`, `admin/catalog/review-form.tsx`.
- **The radio lists announce their legend twice** to a screen reader (the fieldset's group and the radiogroup inside it share it). Move the role to the fieldset when the four browser lookups by `group` are changed with it.

**For a later migration** (each needs its own decision; none is in migration 6)

- **The swap deadlock, confirmed by the review of PR 51** ("Found, not fixed", above; **now assigned to Phase 3 stage 1**, which fixes it another way, see "For Phase 3, stage 1"; what follows is the review's sketch, kept for the record): with a pause placed between the two triggers, two sessions moving bike A from X to Y and bike B from Y to X ended with `deadlock detected` in `units_clamp_product_counts`, every time. **The fix:** in the before trigger (`units_product_not_retired`), when an active bike changes model, lock both model rows there, lowest id first, each in the mode it needs (`for no key update` on the old model, `for share` on the new). Two opposite moves then take turns. One statement that moves many bikes can still interleave with another; say so in the migration. Then move the swap test to a gate.
- **The service role can still delete a shop's `audit_events` and then the shop** (it holds `DELETE` and `TRUNCATE` on `audit_events`; the review did it in a transaction it undid). `on delete restrict` stops the accident, not the deliberate act. Goes with tenant offboarding (Phase 11, below): decide who may ever remove audit rows, and take the grants from everyone else.
- **`coupon_inputs_by_id()` puts no limit on the list of ids.** One query for the whole list, with the uses counted per coupon; fine for a settings list of a shop's coupons. Cap the list (or page it) before anything sends it thousands.

**For Phase 3, stage 1**

- **The swap deadlock is fixed there, and its test comes back as a gate test that must pass.** `recheck-followups.test.ts`, "two bikes swapping models at the same moment both finish: no deadlock", is **skipped** (`it.skip`, the only skipped database test) since CI hit the real deadlock in `units_clamp_product_counts` on `e3d7ae9` (19 Nov 2026): the test only ever passed when its 1.2-second starting line kept the two moves apart. Phase 3 stage 1 changes how a unit changes model (through `move_unit()` only, one unit per transaction, the stock trigger once per statement) and rewrites the test on a gate, both moves released at the same instant, with no deadlock allowed.

**For Phase 3** (carried, unchanged): "Uses per customer" back on the coupon form once both booking paths send a `customer_id`; a held booking whose coupon was archived since; a stacking coupon with a credit (`credit_exceeds_base`).

**For Phase 8** (carried, unchanged): rate-limit code checks on the public booking page; `customerId` and `completedRentals` from the server only.

**For Phase 10** (the Booqable import)

- **Booqable import must record renewals as a named importing user, or via a dedicated import function, since `unit_renewals` refuses a null `auth.uid()`.**

**For Phase 11** (the SaaS layer)

- **Tenant offboarding: no hard delete exists once audit rows exist; design deliberate closure/retention (archive, data export, anonymise) before self-serve sign-up.**
- `platform_admin_events` has no screen. A platform-admin audit viewer belongs with the audit log viewer already listed for Phase 11.

**Known issues and follow-ups**

- **Two bikes swapping models at the same instant can deadlock** ("Found, not fixed", above; confirmed by the review, with the fix under "For a later migration").
- **The waits on real time that are left, each said where it is:** the "confirm in flight across the hold's expiry" tests in `coupons.test.ts` and `booking-rules.test.ts` (a hold runs out on the database's own clock, and a confirm that has begun holds the booking's rows, so the expiry can't be set by hand afterwards: a hold of 5 seconds and of 1 second, then a bounded poll); the tests that prove a function's own 6-second lock timeout (the wait is the subject; the gate is opened only after the answer); the 1.2-second pause before Postgres' deadlock counter is read (the server's own statistics interval: being late can only hide a deadlock, never invent one); a 20 ms pause in `product-listings.test.ts` that separates two timestamps; and the swap test's 1.2-second starting line.
- A function with a 6-second lock timeout still needs its gate opened inside 6 seconds. That is the function's rule; the tests open the gate straight after the observation.
- `cron.job_run_details` grows by a row a minute once the hold sweep runs on live: the checklist asks for a decision at go-live.
- The Thai lines need Korn's check.
- `docs/platform/SPEC.md`'s data model does not have `platform_admin_events` or the two new functions (plan §12).

**Before this goes to staging** (the owner's word each time, plan Q17): staging must be at 66 of 66 with `main`'s bodies; **the guard checks the three functions and stops with nothing changed if one differs.** Count first: `select count(*) from platform.coupons where platform_private.normalize_coupon_code(code) is distinct from code` must be 0 (the migration checks it too, and stops if not). Afterwards: `audit_events_tenant_id_fkey` reads `ON DELETE RESTRICT`; `platform_admin_events` is empty, RLS on, one policy, select for the service role only; `record_renewal()` and `save_location_hours()` are executable by `authenticated` only; `currency_locked()` answers as before for every shop; counts of tenants, renewals, opening hours, coupons and audit rows are unchanged. **A script that inserts renewals with the service role (the demo seed before this branch) is refused from then on: run the seed from this branch.** **Done on 20 Nov 2026: see "On staging" above.**

**Local set-up.** This worktree has its own stack, `Bike_Booking_phase2_s10` on ports 6262x, started with CI's service list; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack. The stacks of stage 8 and stage 9 were stopped (not removed); another project's stack was left alone.

**Next:** stage 11, Check availability and price, Booking rules and the wrap-up. **Done: see stage 11, below.**

## Phase 2, stage 11: wrap-up (branch `platform/phase-2-stage-11-wrap-up`, 20 Nov 2026)

The last build stage of Phase 2 (`docs/phase-2-plan.md` §7, §8 stage 11, §9). From `main` at `9622342` (PR 51 merged). **No migration.** Nothing on staging or live was touched. **With this stage, Phase 2 is complete** once it merges.

**What was built**

1. **The Price check tab** (`app/[tenant]/new-order/page.tsx`, `lib/new-order.ts`, `lib/new-order-data.ts`). The tab and the page are called **Price check**, not New order (the owner, after his click-through on 20 Nov 2026: it read as a real order screen); the route stays `/new-order` and the tab key `new-order` until the real New order screen arrives in Phase 3 stage 9. Headed **Price check**, with a note that nothing is booked or held and no coupon use is counted. A plain GET form: location (when there are several), pickup, return, and **Booked from**: the counter (walk-in, mode staff), your booking page or Moto Mangos (both mode instant). Each vehicle, gear and service shows "N of M free" from `availability()` and, when it can't be booked, why, from `bookable()` in `@mango/core` with `booking_inputs()`: too short, too soon (notice, online only), closed at the pickup or the return, no opening hours (online), not listed on Moto Mangos, none free, and "none free; overbooking is on, staff could save a shortage" at the counter. Owners, managers and staff tap **Price** for `CheckPrice` with the saved price row, the chosen dates and **the chosen channel** (a coupon's channels are judged by it). Mechanics and drivers see the counts and no prices: **they now have the Price check tab** (`lib/roles.ts`: mechanic Dashboard, Price check, Maintenance; driver Dashboard, Orders, Price check), on the owner's answer that they see counts without prices (20 Nov 2026). Tests: `lib/new-order.test.ts` (10), `lib/coupon-screens.test.ts` (+3, the channel), `e2e/new-order.spec.ts` (4 at each width), `e2e/foundations.spec.ts` (the tabs).
   - `CheckPrice` takes `priced` (the Pricing tab's draft, or a saved row), an optional return and a channel; `lib/pricing-preview.ts`' `checkPrice()` takes a channel (walk-in when not given). The coupon note says "can't be used on your booking page" or "on Moto Mangos" where it said "by staff" for every channel.
2. **Settings › Booking rules** (`settings/booking-rules/`, `lib/booking-rules.ts`, `-data.ts`, `-save.ts`), a seventh Settings section. The shop (Allow overbooking, Hold length, Time free before and after, in hours), each location (minimum notice, cut-off before closing, minimum days booked ahead and walk-in) and each vehicle's own minimum days (blank: the location's). One Save, one call of `save_booking_rules()`. Owners and managers; everyone else "Page not found" (`requireArea`, `tests/settings-access.test.ts`). Every refusal in words, and "try again" for `57014` and `55P03` (the function takes rows only and has no lock timeout; root `CLAUDE.md` has a lock-order bullet for it now). Tests: `lib/booking-rules.test.ts` (7), `e2e/booking-rules.spec.ts` (5 at each width); the roles are held by the existing `tests/db/booking-rules.test.ts`.
3. **Bookings on the unit page** (`fleet/units/[id]/unit-bookings-panel.tsx`, `lib/unit-bookings.ts`, `-data.ts`): a read-only **Bookings** section for every member, read through `unit_blocks` and `reservations` under RLS: held (until when), booked, out, overdue, returned, and the last five that are over. The Downtime section now lists downtime and transfers only. Tests: `lib/unit-bookings.test.ts` (2), `e2e/unit-bookings.spec.ts` (owner and mechanic, each width). Out and returned come from test rows only until Phase 3.
4. **The Moto Mangos notice line**: under Lead time, "Bookings need N hours: your shop's minimum notice." when the shop's notice (the strictest of the locations where the vehicle has active units) is longer than the lead time as typed (`lib/listing-settings.ts`' `shopNoticeLine()`, `lib/booking-rules-data.ts`' `getShopNoticeHours()`). Tests: `lib/listing-settings.test.ts` (+2), `e2e/booking-rules.spec.ts` (1 at each width).
5. **Extras' `max_quantity` for online channels: enforced in `bookOnline()`; moves into the booking core in Phase 3.** `bookOnline()` has refused an extra line above `max_quantity` × its vehicle line's quantity since stage 6 (`lib/book-online.ts`, `over_most_per_vehicle`); nothing changed here. The owner (20 Nov 2026) moves the rule into the booking core with Phase 3's `create_order`; see below. (The first version of this entry said it was not built: wrong, corrected after the review of PR 63.)
6. **The demo seed** (`scripts/seed.mts`' `seedBsrBookings()`). As BSR's signed-in owner: a helmet (gear, 10) and a hotel delivery (service) through `create_general_product()`; day prices through `save_product_pricing()`; a helmet included with the busiest scooter through `save_product_extras()`; "Accept coupons" on; two coupons through `save_coupon()` (WELCOME10, 10%, staff and booking page; MOTO200, 200 off, Moto Mangos only, 2 days at least); overbooking on with a 60-minute hold through `save_booking_rules()`. As BSR's staff, through `reserve()` (walk-in): two scooters and two helmets, every bike of the smallest model and one more (a shortage), and a hold. Bookings at 12:00 on the location's clock; ties between models broken by name, so a fresh database always picks the same two. **No direct insert as the service role** for any of it. Safe to run again; the hold is made again whenever none is live (re-run the seed just before trying holds). Clean on a fresh `supabase db reset` and on a second run.
7. **Leftovers carried to stage 11**
   - **Years take four digits only** (`parseYear()` in `lib/number-input.ts`): the unit form, year bands, the year sent to Moto Mangos, the fleet filter, the CSV import and the catalog review. "2,024" and "02024" are refused. The other boxes whose `maxLength` stops a thousands comma (engine size 5, lead time 3, sale quantity 6) are left as they are: the decision was for years.
   - The gear create form's "Prices come in a later stage…" is now `Products.general.pricesAfterSave`: "Once it is saved, set its price on its Pricing tab. Selling items comes with orders."
   - **Settings (shop details) is on `ActionForm`** (`errorText` lets a form give its own namespace's words). **The login form** marks both fields, ties them to the message and focuses the first after a wrong password (it signs in from the browser, so it can't use a server action). The four other forms of their own (`moto-mangos-forms.tsx`' listing switch, `team/member-row.tsx`, `fleet/import/import-form.tsx`, `admin/catalog/review-form.tsx`) have whole-form refusals only, and now take the focus to them (`components/focused-alert.tsx`). Tests: `e2e/form-errors.spec.ts` (+2 at each width).
   - **The radio lists announce their legend once**: the role moved to the fieldset on the gear type and vehicle kind lists, with the four browser lookups.
   - **CI runs the marketplace's database tests** as their own job (`marketplace-db`, `permissions: contents: read`).
8. **The accept suite**: `packages/core/src/phase-2-accept.test.ts` (64: 50 pricing; the never-falls property from 1 hour to 400 days, five plays, from every week of two years (Bangkok and New York in turn) and four named edges, and a season over part of the rental with the list price and each discount step asserted on its own (plan §9.1); New York; VND), `apps/platform/tests/db/phase-2-accept.test.ts` (4: the three races for the last unit, 8 rounds each, and downtime) and `apps/platform/tests/phase-2-accept-suites.test.ts` (10), which checks that the two name every clause and that the spec's line has no weekend and no pricing modes. The click-through list for staging is in the PR description.
9. **SPEC**: the Phase 2 accept line drops "weekend" and "in both pricing modes" (Q14).
10. **Help**: `en/price-check/price-check.md`, `en/booking-rules/set-booking-rules.md`, `en/fleet/bookings-on-a-vehicle.md`; tabs per role, the coupon refusals and Check a price updated; every bold quote checked against `en.json`. PR 59's articles (merged into this branch) have the notice line and say catalog approval lists the model until the next platform migration; `docs/help/PENDING.md` lists what changes when that migration lands. (PR 51's entries were applied by PR 60.)
11. **Thai**: 79 new or changed lines on `docs/platform/thai-review-products.md` ("Phase 2, stage 11") for Korn.

**Catalog approval switches the Moto Mangos listing on.** The owner (20 Nov 2026): it must not; the shop switches it on itself. It is set in the database, so it is not fixed here (no migration in stage 11). **Fixed in Phase 3 stage 1** (`20261123000100`).

**Tests**

- **Unit** (`npm test`): `@mango/core` 719 (656 before; +63, the accept suite), platform 637 (599; new: `new-order`, `booking-rules`, `unit-bookings`, `phase-2-accept-suites`, the year and channel cases), marketplace 202. Typecheck and lint clean in every workspace; the platform build passes.
- **Database**, on a fresh `supabase db reset`, the suite run on its own: platform **693 passed, 1 skipped** (the swap test, skipped since stage 10), 22 files (+1, `phase-2-accept.test.ts`); marketplace **87 of 87**.
- **Seed**: clean on the fresh reset, and on a second run.
- **Browser** (`npm run test:e2e`, production build, 375 px and 1280 px, two workers, on the freshly reset and seeded database): **203 passed, 7 skipped** (their own conditions), **0 failed**. New: `new-order.spec.ts`, `booking-rules.spec.ts`, `unit-bookings.spec.ts`; changed: `form-errors.spec.ts` (+2), `foundations.spec.ts` (the tabs), four radio-group lookups. Two earlier full runs failed only in the new tests, on test bugs since fixed (the rules helper put back retired or deleted vehicles; a count read from the row's text).
- **Types**: `npm run db:types` twice; the second run changes nothing.

**Next platform migration**

- Nothing waiting. (`review_catalog_request()` switching a listing on was fixed in Phase 3 stage 1, `20261123000100`.)

**For Phase 3 (create_order core)**

- **Enforce extras' `max_quantity` for online channels in the booking core** (the owner, 20 Nov 2026). It is enforced in `bookOnline()` since stage 6 (`over_most_per_vehicle`); Phase 3 moves the same rule into the booking core (`create_order`), so every online path gets it from one place: an extra line above `max_quantity` × its vehicle line's quantity is refused on every online channel; staff are never bound.
- The real New order screen (Phase 3 stage 9) takes the `/new-order` route and the tab back; the Price check either moves to a route of its own or becomes New order's first step: a decision for that stage.
- Out, returned and overdue on a real pickup and return; the unit page's Bookings section then shows them from real rows.
- Carried: "Uses per customer" once both booking paths send a customer; a held booking whose coupon was archived since; a stacking coupon with a credit.

**Staging seeded** on the owner's word, 20 Nov 2026, from `c8c52f3` (before the review follow-ups; the seed's behaviour is the same since, it now signs in with the publishable key). Pre-checks: 67 of 67 migrations; BSR with its owner and staff; 12 vehicle models with bikes; no reservations, no WELCOME10 or MOTO200, no demo helmet or delivery. Made: the bookings of two Honda PCX 160 and two helmets (23 to 26 Nov), one Yamaha Fino and one more short (27 to 29 Nov), a hold on a PCX 160 (30 Nov to 2 Dec; it ran out at 20:54 Bangkok on 20 Nov), the helmet and the delivery with their prices, the PCX's two extras, both coupons; "Accept coupons" and overbooking on, a 60-minute hold. Every count outside BSR unchanged; still 67 migrations. **For the next time:** add the `STAGING_*` variables to `apps/platform/.env.local` beside the local ones (the seed reads them with `--staging` only, so nothing local is replaced). Read-only pre-checks: `npx supabase migration list --db-url "$STAGING_DB_URL"` (67 applied), then `psql "$STAGING_DB_URL"` in a read-only session (`PGOPTIONS="-c default_transaction_read_only=on"`) for BSR, its two members, its vehicle models with bikes, its reservations by state and the two coupon codes (the selects are in PR 63's description). The seed makes the bookings only when BSR has **no `reserved` row** (a live hold alone means they will be made), a hold whenever none is live, a coupon only when its code is not taken (live, off or archived), the helmet and the delivery only when no live product has that name, prices only where there are none, extras only when the busiest scooter has none. Then `npm run seed:staging -w @mango/platform` from the repo root.

**Known issues**

- **A stuck test process from another session** (a single `product-extras.test.ts` run started 17 Nov 2026, 1.4 seconds of CPU since) is left running on this machine: not this worktree's, so not stopped.
- On the dev server (`next dev`), a few phone-width tests that wait 5 seconds for a page to move on fail now and then; on the production build they pass.
- The Thai lines need Korn's check.

**Local set-up.** This worktree has its own stack, `Bike_Booking_phase2_s11` on ports 627xx, started with CI's service list; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` and `apps/marketplace/.env.local` name the same stack.

**Next:** Phase 3.

## Products, stage D4: the pricing database (branch `platform/products-stage-d4-database`, 15 Nov 2026)

The fourth build stage of pricing, of seven (`docs/products-redesign.md` §9.2, "As built in stage D4"; decision 29). **The first with a migration.** Nothing on any screen changes in this stage. `docs/platform/SPEC.md` does not have this yet (the owner maintains it).

**On staging since 15 Nov 2026; not on live.** Staging records 59 of 59. Live stays at 53 of 53 and gets this with the five before it only from `main`, by the runbook.

- **Pushed** on the owner's instruction on 15 Nov 2026 at 09:34:08 UTC (16:34 in Bangkok), finished 09:34:14 UTC, from the PR's branch at `a4ba484` with `supabase db push --db-url`, once CI was green on every check. The dry run before it listed exactly one pending migration (`20261115000100`). The PR was merged straight after (`0046249`), as the owner had arranged, because `main`'s deployment reads the dropped deposit column until then.
- **Before and after, read-only:** 3 shops, 32 products, 205 vehicles and 3,243 audit rows, the same on both sides. Staging had no deposit on any product, so the move carried nothing and no shop got a settings row. After: the seven tables with RLS on and one policy each, read-only for a signed-in person and nothing for a signed-out one, the seven functions, and no deposit column on products.
- **The pages' own reads, run on staging as the demo owner and the demo mechanic** (read-only, rolled back): the shop, its 23 products, the product page's read for all 17 vehicles, the deposit, units and History for the owner; products and no pricing row for the mechanic.
- **Browser tests against staging.** They could not sign in at first: staging refused the demo password, which turned out to be recorded nowhere. The ten demo users were reset to `DEMO_PASSWORD` through the auth admin API, with no full re-seed (`docs/RUNBOOK-GO-LIVE-PLATFORM.md` › Staging has where the password comes from and what that means for the demo data). Then, on the PR's deploy preview, at 375 px and 1280 px: `foundations.spec.ts` (22), `products.spec.ts` (10) and `products-stage-d4.spec.ts` (2), 34 of 34 passed. On `mango-works-platform.netlify.app` after the merge, desktop width: `products-stage-d4.spec.ts` and `products.spec.ts`, 6 of 6 passed. The deposit round trip (typed, saved, reloaded, changed, in the History, cleared) is in those. None failed, so nothing had to be read as drift from the seed.
- **Left on staging by the tests, and put back:** the deposit test saved the demo shop BSR's first product deposit, which made BSR a settings row on "per product" (15 Nov 2026, 09:52 UTC); the test then removed the product. Before that BSR had no settings row, which is "none" (staging had none at all after the push). On the owner's instruction that one row was removed by hand on 15 Nov 2026 at 10:06 UTC, the only way back to "no row": setting it to "none" through the app would have left a row, and a shop with a row is not switched to "per product" by its first deposit. Staging again has no settings row, no pricing row and no deposit; the audit trail keeps the three events.
- **Not run against staging:** the rest of the browser suite (fleet, gear stock, lists, drag, scan, settings). CI ran all of it on a clean local database.

**What changed**

- **One new migration, `20261115000100_platform_product_pricing`.** No earlier migration is touched.
  - Seven tables: `pricing_settings`, `tax_profiles`, `price_templates`, `price_template_days`, `product_pricing`, `price_rules`, `price_rule_products`. RLS on; grants written on purpose (`service_role` too). Owners, managers and staff read; mechanics and drivers get no row; nobody signed in writes them directly.
  - The save functions, each checking the caller with `platform_private.pricing_roles()`: `save_pricing_settings`, `save_tax_profile`, `save_price_template`, `delete_price_template`, `save_product_pricing`, `save_price_rule`.
  - `platform.pricing_inputs()`: the one read that feeds `quote()`. It runs as the caller and does no arithmetic.
  - Ways of pricing per product type as a check; a list kept complete (30 days, never lower than the day before, equal allowed) whoever writes it; composite tenant keys on every parent; `updated_at` and audit.
  - **The deposit moved** from `products` to `product_pricing`; the two columns are dropped and `products_general_fields_check` is put back without them. A shop with deposits on products is set to "per product"; every other shop has no settings row ("none").
  - The currency lock (`tenants_lock_currency`, `currency_locked`) counts any pricing row, price list or settings row. The only two functions whose bodies named the deposit (found in the database, not by reading migrations).
- **`@mango/core`:** multipliers are millionths (six decimal places) where they were ten-thousandths.
- **The app, as little as possible:** the deposit is still typed on the vehicle form and now saved through `save_product_pricing` (`saveDeposit` in `app/[tenant]/fleet/actions.ts`); `lib/fleet-data.ts` reads it from `product_pricing`; the History reads a product's pricing rows as its own, saying only the deposit until the Pricing tab words the rest. New: `lib/pricing-inputs.ts` (the database's rows to `quote()`'s input), `lib/pricing-permissions.ts` (the app's copy of who may read and write prices), and `@mango/core` as a dependency of the platform app.
- **The guard against a second pricing path:** a lint rule in `apps/platform/eslint.config.mjs` refuses multiplying, dividing or taking a remainder of anything named as money; `lib/one-pricer.test.ts` tests the rule; a database test holds that no pricing function multiplies, divides or rounds; another prices real rows through `pricing_inputs`, the adapter and `quote()`.
- **Types regenerated** (`packages/db/src/database.types.ts`). `docs/platform/MAPPING.md`: the deposit and price-table targets.

**Decided here, not specified by the owner** (all in §9.2 "As built"; say if any should change)

- **A product's own prices are saved with the product** (`save_product_pricing` with `own_list`), not through `save_price_template`, which is for shared lists only. This is what keeps the lock order: the product's row, then the list's, then the pricing row.
- **The 30 days of a list and a season's product links are audited as one named event each** (`template_change`, `price_rule_change`), not row by row: the design said `audit_row` on all seven tables, which would write thirty rows for one save. The other five tables are audited row by row.
- **`rounding_step` may be empty** (not chosen yet). The migration can't know a currency's sensible step, and the root rules forbid a constant; the app suggests one when a shop first sets prices.
- **A shop's settings row is made on the first save**, and no row means no tax, no deposit and coupons off.
- **A list's kind can't be changed once made; a tax profile is archived, never deleted; a season can be switched off or deleted.**
- **Until the shop's settings have a screen (stage D6), a shop that enters its first product deposit is set to "per product"**, which is how every deposit worked before this stage. Without this, a deposit typed after the migration would do nothing until D6.
- **Creating a product with a deposit is two steps** (the product, then its pricing). If the second fails the product just made is taken back, so the form can be sent again.
- **The lint rule covers `apps/platform` only.** The marketplace keeps its whole-baht pricing until 3M.
- **A settings row alone locks a shop's currency**, since its rounding step and deposit amount are in that currency. So does a price list with no product on it.
- **This worktree has its own local database** (`Bike_Booking_stage_d4`, ports 5932x). The change to `supabase/config.toml` is local only (`git update-index --skip-worktree`), not committed.

**The data move, on a local copy** (reset to the migration before, three shops added by hand, then this migration): 7 products, 4 with a deposit (฿2,000 and ฿5,000 in THB; ¥0 and ¥9,007,199,254,740,993 in JPY), one shop with none. After: 4 pricing rows, each with the same amount and currency, no other row; the two shops with deposits on "per product", the third with no settings row; product and audit counts unchanged.

**Tests**

- Database: 342 on the platform, all passing locally (294 before; 47 new in `product-pricing.test.ts`, 1 new in `tenant-isolation.test.ts`). Four older tests were changed in how they reach the deposit (`fleet.test.ts`, `products.test.ts`, `products-stage-b.test.ts`, `tenant-isolation.test.ts`); what they assert is the same, except that "a general product stores no deposit" is now `deposit_vehicles_only` from the function and `product_pricing_deposit_vehicle_check` from the table. The isolation harness has a fixture row, a forged row and a change to try for each of the seven tables.
- `product-pricing.test.ts` holds: the role table (database and app compared); reads by role, by another shop, a stranger and a signed-out visitor; no direct writes, the owner included; every save function and what it refuses; ways of pricing per type, by the function and by the table; own and shared lists; six-decimal multipliers; equal neighbours allowed and a fall refused, by the function and by hand; the audit rows and named events with who did it; `pricing_inputs` by role, and a month priced through it at ฿3,000 with VAT ฿196.26; grants, RLS and search paths; no arithmetic in any pricing function; the currency lock; the lock order (a save waits for the product's row; while it is held no writer holds a lock on a pricing row or a list); five races (two saves of one list, twelve first saves of one product's pricing, a product moved to a list being deleted, twelve first saves of a shop's settings, a season saved while its product is deleted).
- Unit: 244 on the platform (228 before: `lib/pricing-inputs.test.ts`, 12; `lib/one-pricer.test.ts`, 4), 284 in `@mango/core`, 202 on the marketplace. All passing. Typecheck and lint pass for every workspace.
- Browser: `e2e/products-stage-d4.spec.ts` (a vehicle's deposit typed, kept, in the History, cleared), at 375 px and 1280 px. It and the two older product specs (`products.spec.ts`, `products-stage-b.spec.ts`) pass locally run one at a time: 15 passed, 1 skipped as on `main`. Run in parallel on this machine, beside five other local database stacks, seven timed out on page loads; none did one at a time. The rest of the browser suite was left to CI.

**For Phase 3, noted:** an invoice must keep its own copy of each rate, profile name and tax style it was worked out with; `pricing_inputs` gives today's.

**Next:** D5, the Pricing tab: the tab, "Check a price", the Products list's price column, History lines and the Thai review list. The deposit field moves there from the vehicle form.

## Products, stage D5: the Pricing tab (branch `platform/products-stage-d5-pricing-tab`, 15 Nov 2026)

The fifth build stage of pricing, of seven (`docs/products-redesign.md` §9.12, §9.15). **No migration**: everything reads and writes through stage D4's functions. `docs/platform/SPEC.md` does not have this yet (the owner maintains it).

**What changed**

- **A Pricing tab on every product page**, after Units or Stock and before Moto Mangos. Owners and managers edit; staff see the same, read only; mechanics and drivers have no tab (and the database gives them no row).
  - **How it is priced:** only the ways the product's type allows (vehicles: by rental length or flat fee; rental gear: also fixed; services and extras: flat fee, fixed or free; items for sale: fixed).
  - **Flat fee:** one amount per hour, day, week or month. **Fixed price**, **Free**.
  - **By rental length:** this product's own prices (six quick-entry boxes: hourly, daily, weekly, 2 weeks, 3 weeks, monthly; days 1 to 30 fill in equal steps to the rounding step; every day editable by hand, with Reset; "Same price every day"), or a shared price list (a multipliers list asks for this product's base price and shows the resulting amounts). A total lower than the day before is named on the day, in words, and Save waits; equal neighbours save.
  - **Long-stay daily rate** for rentals of 31 days or more.
  - **Deposit**, moved here from the vehicle form (vehicles only). **Tax** (shop default, another profile, or not taxable; hidden while the shop has no profile). **Replacement value** (gear). **Seasons** that apply, read only.
  - **Check a price:** a sample rental by number of days or by dates, and a quantity, priced by `quote()` from what is on screen, saved or not: list price and how it was worked out, seasons, VAT lines, total, deposit.
- **Price lists** (Products › Price lists): the shop's shared lists with the products on each; New price list (Amounts or Multipliers of a base price, chosen once), edit, delete. Delete is refused while a product uses the list (`price_list_in_use`), in words. Saving a list that products use asks first and names them. A multipliers list shows its amounts at a sample base price.
- **The Products list** shows each product's price beside its stock line ("฿300 / day", "฿200 / week", "฿150", "Free", "No price yet") for owners, managers and staff.
- **The Moto Mangos tab** says when a listed motorbike has no price by rental length ("it won't be offered on Moto Mangos"; open item 9 (a)).
- **History:** one line per price change in the field's words (first price, a box, a day, the hourly price, a flat fee, how it is priced, a shared list moved to or edited, base price, long-stay rate, deposit, tax, replacement value).
- **No money arithmetic in the app.** Lists are filled by `fillPriceList`, multipliers resolved by `resolvePriceList`, prices by `quote()`; the app only parses and formats amounts as digits (`lib/money.ts`). The one-pricer lint rule passes. Saves go through `save_product_pricing`, `save_price_template` and `delete_price_template` only.
- New: `lib/pricing-form.ts`, `lib/pricing-preview.ts`, `lib/pricing-history.ts`, `lib/pricing-data.ts`; `app/[tenant]/products/pricing-*.tsx`, `price-list-form.tsx`, `price-lists/`. About 220 new Thai lines in `docs/platform/thai-review-products.md` for Korn.

**Decided here, not specified by the owner** (say if any should change)

- **Price lists live under Products for now** (`/products/price-lists`), linked from the Products list and the Pricing tab. Stage D6 can move them under Settings. Staff read them.
- **One Save for the whole tab.** "Check a price" sits outside it and prices the unsaved form.
- **The rounding step when the shop has none:** ฿10 for THB (the design's figure), one major unit for any other currency. Multipliers fill to four decimal places.
- **Editor-only details are read straight from the tables** (under the same row-level security): how each day of a list got its value, which tax choice a product has, the shop's lists and profiles. Prices themselves come from `pricing_inputs()`. That read did not need to change, so no migration.
- **A day with a quick-entry price is read only in the grid** (change it in its box). Typing in a box replaces a hand-typed value on the same day. Reading a list back, daily and monthly are always boxes, so a list loaded with every day by hand keeps every day.
- **The deposit card** shows on a vehicle while the shop has no settings or charges per product: blank is the shop's amount, 0 is no deposit for this one. Any other shop choice is one line saying what the shop charges. A shop's first product deposit still sets it to "per product" (as in D4) until Settings exist.
- **Replacement value for gear** is on the tab now (open item 7, as recommended).
- **History:** a day's "by hand" cannot be told from the audit (it keeps values, not how each was set), so a single day changed reads "changed the 10-day price", without "(by hand)". Box prices are told by their day (1, 7, 14, 21, 30). A shared list's hourly price and name changes are not on each product's History. A change of how it is priced names the way, not the period.
- **The price is on each row's second line**, after the stock ("3 vehicles in the fleet · ฿300 / day"), not a column of its own: the row layout has no room for one at 375 px.
- **Duplicate no longer copies the deposit:** prices are not copied with a product.
- **The sample rental** starts tomorrow at 10:00 on the shop's clock, 7 days, quantity 1, in the shop's time zone (not a location's: the tab has no location).
- **A staff member on a service** sees only its Pricing tab.

**Tests**

- Unit: 286 on the platform (244 before; new `lib/pricing-form.test.ts` 26, `lib/pricing-preview.test.ts` 8, `lib/pricing-history.test.ts` 8), 284 in `@mango/core`, 202 on the marketplace. Typecheck and lint pass for every workspace.
- The preview's figures pinned through `quote()`: a month and 14 days from 1 Jan at ฿3,000 and ฿100 a long-stay day = ฿4,400; 14 days = the list's two-week price; a month = ฿3,000 with VAT ฿196.26; 3 of 7 days in a −20% season off a ฿200 daily fee = ฿160 off; a multipliers list at a ฿100 base.
- Browser: `e2e/products-stage-d5.spec.ts` replaces `products-stage-d4.spec.ts` (the deposit left the vehicle form): own prices entered, the fall refused and reset, equal neighbours, Check a price, saved, reloaded, History, the price on the list, the deposit cleared; a flat fee and the role check (staff read only, mechanic and driver no tab); a shared multipliers list made, used with a base price, delete refused while used, then deleted; the ways offered for a service and an item for sale, 0 refused; Thai at 375 px. 9 passed and 1 skipped (Thai is phone only), at 375 px and 1280 px, against a production build on the local database.
- Older specs updated for the new tab and the price on the list (`products`, `products-stage-b`, `products-stage-c`, `gear-stock`, `fleet`): all pass run one file at a time, except `fleet.spec.ts`'s search for "pcx", which fails locally because this machine's shared database holds leftover "PCX copy" products from earlier interrupted runs. CI starts from a clean database.
- No database tests changed: nothing in the database changed.
- **Not run against staging.** Note for when it is: the deposit test saves BSR's first product deposit, which gives BSR a settings row on "per product", as the D4 test did.

**Review fixes (15 Nov 2026, after the review of PR 29).** No migration.

- **Check a price and a shop with no settings row.** The CI failure at `products-stage-d5.spec.ts:146` was not a clock or a pricing fault: ฿9,000 was the right total (2 × (฿3,000 + 15 × ฿100) for 45 days from 16 Nov). The test's "4,000" was the deposit line, 2 × ฿2,000, which only showed on a database where BSR already had a settings row; on a clean one the preview said ฿0, although saving the first product deposit sets the shop to "per product". The preview now prices the sample the way Save will (`previewInputs` in `lib/pricing-preview.ts`).
- **The D5 browser test no longer depends on the date or on what an earlier run left.** Every "Check a price" gets a fixed pickup (1 Jan 2027, 10:00), so 45 days is always a month and 14 days; the Total (฿8,800 for two) and the Deposit (฿4,000) are each read from their own row.
- **A saved list reads as it is stored.** The days that were filled in used to be thrown away on load and filled in again with the rounding step of the day, so after a change of step the grid and Check a price would have shown amounts that are not the ones stored and charged, and any Save would have rewritten the list (on a shared list, repricing every product on it). Now a list read back keeps each filled day's saved value (`ListDraft.stored`); only the days between the boxes on either side of a box the owner changes are filled in again (`withBox`). This holds for a product's own prices and for the shared-list editor.
- **A save that leaves the prices alone sends no days.** The deposit alone, or a shared list's new name, no longer rewrites the 30 rows (`sameAsSaved`; `save_product_pricing` and `save_price_template` already keep what is not sent).
- **Amounts read from the tables are strings of digits** (`value::text`, `hourly::text` in the query), as `pricing_inputs()` sends them, never JSON numbers. A shared list's days are read with their list (an embedded read), so the API's 1,000-row limit can't drop a day of the 34th list.
- **Local set-up.** In a worktree with its own local stack, `supabase/config.toml` (project and ports) and `apps/platform/.env.local` must name the same stack: the database tests reach the database through the container named in `config.toml`, the app through `.env.local`. In this worktree they did not, which is why the database tests failed here and the browser run used a database with leftovers. `fleet.spec.ts`'s "pcx" search passes on a clean database.

- **Tests after the fixes:** 297 unit tests on the platform (11 new), 284 in `@mango/core`, 202 on the marketplace; 342 database tests; the full browser suite on a freshly reset and seeded local database: 119 passed, 5 skipped (each runs at one width only), none failed. A new browser test saves a list in the Saigon demo shop (dong, no decimals), changes the shop's rounding step in the database, and checks that the grid, Check a price and a save of the deposit alone all keep the stored days.

**Follow-ups from the review (not done here)**

1. **One table of per-currency defaults** in place of the two `currency === "THB"` checks (`lib/pricing-form.ts` `suggestedStep`: ฿10; `price-list-form.tsx`: the sample base price of 100). The figures are the design's; a currency check in code is against "Built for any country".
2. **`parseBase` in `pricing-form.tsx` is a second money parser** with other rules than `parseMinorUnits` ("1 000" saves, but hides the resulting amounts). Use `parseMinorUnits`. Guard the server action's reading of the form: a hand-made draft (a day 31 typed by hand, no `list`) throws instead of returning a form error.
3. **"A shop's first product deposit sets it to per product" is a second call** (`save_pricing_settings`) after the prices are saved. If it fails, the form shows an error although the prices were saved. One transaction, or say what was saved. Stage D6's Settings screen may remove the need.
4. Nits:
   - a season's amount is negated in the component to show "−" (`pricing-form.tsx`, Check a price): the pricer could return the sign and the size;
   - a season's dates show as ISO text ("2027-04-01"), not in the viewer's format;
   - `formatMinor` passes a decimal string to `Intl.NumberFormat.format` through a cast: fine on Node 24 and today's browsers, worth a line on the oldest browser supported;
   - after a save, "Check a price" can still say "saved or not" when what was typed ("300") differs from what is read back ("300.00");
   - the products on shared lists (`getSharedLists`) are read in one query, so past 1,000 priced products the names under a list would be cut short (the prices would not);
   - History reads `product_pricing` amounts from the audit rows as JSON numbers (exact below 2^53);
   - no browser test opens a duplicate's Pricing tab to show it starts empty;
   - the shared-list editor's "reads as stored" is covered by unit tests only; the browser test uses a product's own list.

All of these are closed: 1 to 3 and the first two nits in stage D6, the rest in "Pricing follow-ups before Phase 2" below (16 Nov 2026).

**Next:** D6, Settings: pricing and tax (rounding step, tax profiles and the default, include or exclude tax, the deposit choice, the coupons switch) and Seasons; perhaps the price lists screen moved under it.

## Products, stage D6: Settings (branch `platform/products-stage-d6-settings`, 15 Nov 2026)

The sixth build stage of pricing, of seven (`docs/products-redesign.md` §9.12, §9.15, and "As built in stage D6" there). **One migration**, reviewed by Fable before it was written. On staging since 16 Nov 2026 (60 of 60); not on live, which stays at 53 of 53 (see "On staging" below). `docs/platform/SPEC.md` does not have this yet (the owner maintains it).

**What changed**

- **Settings has four sections**, owners and managers only (a sub-nav on every Settings page): Shop (as before), **Pricing and tax**, **Seasons**, **Price lists**.
- **Pricing and tax** (`/settings/pricing`): the rounding step (blank uses the currency's default; saved prices never change), "Our prices include tax" or "Tax is added on top", the default tax profile, the deposit choice (No deposit, a percentage of the order, a fixed amount per order, per vehicle with an optional shop amount) and "Accept coupons" with its "later update" line. One Save, through `save_pricing_settings`. Opening the page writes nothing; the first Save makes the shop's settings row and, because any row fixes the currency, the page says so and asks first.
- **Tax profiles** on the same page: add, change name or rate (a rate change on a profile in use names the products it reprices and asks first), remove from use, bring back. Removing a profile a product uses is refused, and the error names the products (retired ones included) so the owner can move them. One tap adds "VAT 7%" as the default in Thailand. All through `save_tax_profile` (and `save_pricing_settings` for the default).
- **Seasons** (`/settings/seasons`): the list with dates in the viewer's format, "every year", Increase or Decrease and a percentage, all products or chosen ones (searchable), on or off, delete. Through `save_price_rule`.
- **Price lists moved** from `/products/price-lists` to `/settings/price-lists` (Mark, 15 Nov 2026). The old addresses redirect (`next.config.ts`). Staff no longer open them; the Products list's and the Pricing tab's links show for owners and managers only.
- **The deposit is the shop's choice.** The automatic switch to "per product" on a shop's first product deposit is gone (the second `save_pricing_settings` call, the deposit field for a shop with no settings row, `previewInputs` and its test, the "first deposit" help). A vehicle's own deposit is asked only on "per vehicle"; on another choice it is kept, not charged, and shows again on a switch back (Mark). The Pricing tab's deposit card then says what the shop charges, with "Change in Settings". Check a price reads the same choice Save does; unit tests cover all four modes.
- **Season lines in a product's History**, on each product a season covers (`lib/season-history.ts`): added (its change and dates), percentage changed, dates changed, renamed, switched off or on, removed. One save is read as one change.
- **One per-currency defaults table** in `@mango/core` (`currency.ts`): the rounding step and the sample base price. THB ฿10 and ฿100; any other currency one major unit and 10 (Mark). It replaces both `currency === "THB"` checks (D5 follow-up 1).
- **D5 follow-ups 2 and 4:** `parseBase` goes through `parseMinorUnits`; the pricing actions read a posted draft field by field (`readPricingDraft`, `readListDraft`) and answer a hand-made one with a form error instead of throwing; a season's amount is shown from the pricer's direction and size (`adjustmentParts` in `@mango/core/season`), its dates in the viewer's format. Follow-up 3 (the second call) is gone with the automatic switch.
- **The migration, `20261115000200_platform_tax_profile_in_use`**, replaces three functions of D4, each a minimal change of its body, same signatures, grants restated: `save_tax_profile` takes the profile for update, then refuses to archive it (only when it goes from not archived to archived) while any `product_pricing` row names it (`tax_profile_in_use`) or it is the shop's default; it locks no settings or pricing row. `save_product_pricing` takes the profile it names for share after the price list and before the pricing row. `save_pricing_settings` takes the default it names for share after the settings row. A rename of an archived profile and a rate change still work.
- About 130 new Thai lines in `docs/platform/thai-review-products.md` for Korn, with one term to settle (ประเภทภาษี here, รายการภาษี in two D5 lines).

**Decided here, not specified by the owner** (say if any should change)

- **Settings › Pricing and tax is one form with one Save**, and tax profiles are separate small forms beside it, each saving on its own.
- **A blank rounding step is saved as "not chosen"** (null), not as the currency's default, so a later change to the per-currency table reaches the shop.
- **"Per vehicle"** is the screen's word for "per product" (only vehicles carry a deposit). The shop's amount for a vehicle with none of its own is optional; blank is none.
- **A percentage deposit** goes from 0.01% to 1,000% (the database's range); a fixed amount per order must be above 0.
- **A season names chosen products from the whole list**, retired ones shown only when already chosen. A season with chosen products must name at least one.
- **The one-tap profile is stored as "VAT 7%" in every language**: it is the shop's data, which the owner can rename. It is made the default at once; if that second save fails, the page says the profile was added but not made the default.
- **Season lines on History read every season of the shop** (the audit rows of `price_rules`, up to 1,000), since a season for all products names none.
- **Pricing tab cards are named regions** (for screen readers, and so tests can find "Seasons").
- **The rounding-step browser test of PR 29 moved** to `products-stage-d6.spec.ts`, in BSR instead of Saigon (no settings row may be made there), and changes the step on the Settings screen instead of in the database. It asserts the same: a saved list reads as stored after the step changes, Check a price charges the stored amount, a save that leaves the list alone (now the long-stay rate, since the deposit needs "per vehicle") rewrites no day, and a box changed refills only the days around it.
- **Browser tests that change BSR's settings, or read a total that depends on them, take turns** (a lock file across workers and both widths, `e2e/shop-settings.ts`) and put every setting back through `save_pricing_settings` as the owner, pass or fail.

**For later stages (Mark, 15 Nov 2026)**

1. **Phase 2: every order line keeps a snapshot** of the tax rate, the tax profile's name and id, whether prices included tax, the tax amount, the list price, each season adjustment, the discounts, the deposit and the currency. An order never reads a profile again: a later change of rate, name or tax style, or a removed profile, never alters an order.
2. **D7: the import names only tax profiles that are not archived**, and a check query after the load proves it (the load does not go through `save_product_pricing`, so nothing else stops it). The import sets BSR's deposit choice explicitly.
3. **Open: the currency lock on any settings row.** Any `pricing_settings` row fixes a shop's currency (D4; Mark keeps it). Revisit before self-serve sign-up, when a new shop may open Settings before it has chosen its currency for good.

**Read-only check before any push to staging, and later to live.** Rows that name an archived tax profile, defaults that name one, and shops with a product deposit but no settings row. Any count above zero: stop and tell Mark. No backfill is written.

```sql
select
  (select count(*) from platform.product_pricing pp
     join platform.tax_profiles tp on tp.id = pp.tax_profile_id
   where tp.archived_at is not null) as pricing_rows_on_archived_profile,
  (select count(*) from platform.pricing_settings s
     join platform.tax_profiles tp on tp.id = s.default_tax_profile_id
   where tp.archived_at is not null) as defaults_on_archived_profile,
  (select count(distinct pp.tenant_id) from platform.product_pricing pp
   where pp.deposit is not null
     and not exists (select 1 from platform.pricing_settings s where s.tenant_id = pp.tenant_id)
  ) as shops_with_deposit_but_no_settings;
```

| Database | When | pricing rows on archived | defaults on archived | shops with a deposit, no settings |
| --- | --- | --- | --- | --- |
| Local, this worktree (reset and seeded) | 15 Nov 2026, before the browser run | 0 | 0 | 0 |
| Local, this worktree | 15 Nov 2026, after the full browser run | 0 | 0 | 0 |
| Staging | 16 Nov 2026, before the push | 0 | 0 | 0 |
| Staging | 16 Nov 2026, after the push and the D6 browser run | 0 | 0 | 0 |
| Live | Not run: D4 to D6 are not on live | | | |

**Tests**

- Unit: 332 on the platform (297 before; new `lib/pricing-settings.test.ts` 9, `lib/seasons.test.ts` 13, `lib/season-history.test.ts` 7, and in `pricing-form.test.ts` the draft readers and the per-currency step; `pricing-preview.test.ts` loses `previewInputs` and gains the four deposit modes), 290 in `@mango/core` (284 before; `currency.test.ts`, `adjustmentParts`), 202 on the marketplace. Typecheck and lint pass for every workspace; the one-pricer lint rule passes.
- Database: 353 on the platform, all passing on a freshly reset and seeded local database (342 before; 11 new in `tax-profile-in-use.test.ts`: the refusal, retired products counted, a rename and a rate change while in use, renaming an archived profile still named, the default still refused, both orders of archive against a product save, both orders against set-default, the lock order of a waiting product save, the archive locking no settings or pricing row, and grants). In `product-pricing.test.ts` only the header comment and the lock-order block's title changed; its tests pass unchanged.
- Browser: `e2e/products-stage-d6.spec.ts` (7 tests: Settings sections and access, old price-list address, deposit modes, tax profiles, rounding step, a season, the first-save warning, Thai), at 375 px and 1280 px. The full suite on a freshly reset and seeded local database: 136 tests, 122 passed, 7 skipped (each runs at one width only), 7 failed on page loads that timed out (in `drag-reorder`, `products-stage-b`, `products-stage-c` and `fleet`'s stickers, none of them touched by this stage); those 7, run again on their own with two workers, all passed. This machine runs about 40 other local database containers; D5 saw the same timeouts. CI runs the suite on a clean database.
- Read-only counts after the browser run, locally: 0, 0, 0. What the run left: BSR has a settings row on the defaults and the archived "E2E VAT" profile; Saigon and big-fleet have no settings row.

**Local set-up.** This worktree has its own stack, `Bike_Booking_stage_d6` on ports 6032x; `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack.

**On staging since 16 Nov 2026; not on live.** Staging records 60 of 60. Live stays at 53 of 53 and gets this with the six before it only from `main`, by the runbook.

- **Read-only counts first**, in a read-only transaction on staging (`mango-works-staging`, `qafhmdxsodeqkeznafaq`): pricing rows that name an archived tax profile 0, defaults that name one 0, shops with a product deposit but no settings row 0. Staging then had no settings row, no tax profile and no pricing row at all, and 59 migrations on record (newest `20261115000100`).
- **Pushed** on the owner's instruction on 16 Nov 2026 at 00:15 UTC (07:15 in Bangkok), from `main` at `1146bb1` (PR 30 merged), with `supabase db push --db-url`. The dry run before it listed exactly one pending migration, `20261115000200_platform_tax_profile_in_use.sql`.
- **After, read-only:** staging records 60 migrations, newest `20261115000200`. The three functions are the new ones (`save_tax_profile` holds the `tax_profile_in_use` refusal; `save_product_pricing` and `save_pricing_settings` take the profile for share), each still security definer, open to a signed-in member and closed to a signed-out visitor.
- **Live was only read** (the CLI's migration list for the linked project, `mfaqydyoweerlqsgwnay`): 53 migrations, newest `20261112100000`; `20261115000200` is not there.
- **Browser tests against staging**, `products-stage-d6.spec.ts` on `https://mango-works-platform.netlify.app` (main's deployment, with stage D6): 11 passed, 3 skipped, none failed, in 8.1 minutes. Skipped: the Thai check at desktop width and the first-save warning at phone width (each runs at one width), and **the first-save warning at desktop width too**, because on staging the big-fleet shop's currency is already fixed, so the note it looks for is not shown. That warning is therefore checked by CI's clean database only, not on staging.
- **BSR's settings were put back.** After the run BSR has one settings row on the defaults: rounding step not chosen, prices include tax, no default profile, no deposit, coupons off. It had no row before; since stage D6 a row on the defaults works exactly like no row. Also left, as the runbook says: one archived tax profile in BSR, "E2E VAT" (7%). Nothing else: no test product, no pricing row, no price list and no season remain, and Saigon and big-fleet have no settings row. The three counts are 0, 0, 0 again.
- **Signing in to staging:** the main checkout's `apps/platform/.env.local` holds two `DEMO_PASSWORD` lines. Staging takes the first; a run that used the second was refused at the login page (one read-only test, nothing written). The API client in `e2e/shop-settings.ts` also needs staging's own `NEXT_PUBLIC_SUPABASE_URL` and anon key in the environment for a run against staging; `.env.local` has the URL (`STAGING_SUPABASE_URL`) but not the anon key, which was read from the project's API keys for this run and written nowhere.
- **Not run against staging:** the rest of the browser suite, the D5 spec included. CI ran all of it on a clean local database.

**Next:** D7, BSR's four lists, once Mark has supplied the amounts, base prices and the list for each product (with the tax-profile check and the explicit deposit choice above).

## Products, stage D7: BSR's price lists and test prices, on staging (branch `platform/products-stage-d7-bsr-test-prices`, 16 Nov 2026)

The seventh and last build stage of pricing (`docs/products-redesign.md` §9.11). **No migration.** A script, `apps/platform/scripts/load-bsr-pricing.mts`, and data on **staging only** (`mango-works-staging`, `qafhmdxsodeqkeznafaq`). Live was not touched and stays at 53 of 53.

**10 of the 25 scooters are priced.** The other 15 are not on staging and were skipped on Mark's instruction; none was created. **A load on live must look for those 15** (listed below).

**Before the load**

- **Staging: 60 of 60 migrations**, newest `20261115000200_platform_tax_profile_in_use`, every one matching the repo (the CLI's migration list against `STAGING_DB_URL`).
- **`.env.local` fixes** (values written nowhere):
  - The main checkout's `apps/platform/.env.local` had two `DEMO_PASSWORD` lines. Each was tried against staging as BSR's demo owner: the first signs in, the second is refused. The second line was removed; the sign-in works with what is left.
  - `STAGING_ANON_KEY` was added to the same file, read from the staging project's API keys. It is a public key, and still not committed; `.env.example` names the variable.
  - **Every checkout was checked.** Five others held the same two lines (`drag-reorder`, `gear-stock-rework`, `lists-mobile-polish`, `products-stage-a`, and the `Bike Booking-ui-refresh` folder). On Mark's instruction the stale second line was removed from each, and nothing else in them was changed; the line left is the same as the main checkout's. `products-stage-c-db` and `products-stage-c-tab` have one line, the right one. `products-stage-d4`, `-d5` and `-d6` have one line with another value and no staging variables (their own local stacks).

**What the script does** (`npm run load:bsr-pricing -w @mango/platform`, reads only; `-- --load` to write)

- Signs in as BSR's demo owner with the anon key and writes only through `save_price_template`, `save_product_pricing` and `save_pricing_settings`. No service key and no table write.
- Its target is `STAGING_SUPABASE_URL` and `STAGING_ANON_KEY`, nothing else; it refuses the live project's address and a local one.
- **Safe to run again:** a shared list is found by its exact name and updated; a product's pricing is saved over itself. Run four times on 16 Nov 2026: the first made the four lists, the later ones updated them, and staging still has four.
- Products are matched by name (case and outer spaces ignored), never created. Where BSR's product on staging has another name than Mark's, the script holds the mapping (`productNames`), so a re-run matches the same products. The 15 skipped scooters are named in the script too (`notOnStaging`): a scooter with no product that is not one of them fails the checks.
- No arithmetic on money: every figure is written out in the script as Mark gave it, turned into minor units by `parseMinorUnits`, and priced by `quote()`.

**Loaded on staging, 16 Nov 2026**

- **Four shared price lists in BSR, kind Amounts**, named "300–3000", "350–3500", "400–4000" and "500–5400": days 1 to 30 in THB from Booqable at a base price of 100, every day stored as loaded (`manual`), equal neighbours kept (days 28 and 29 of 300–3000; days 21 and 22 of 350–3500), no hourly price.
- **Long-stay daily rate** (31 days or more), per product, as Mark wrote them: 300–3000 → ฿100.00, 350–3500 → ฿116.67, 400–4000 → ฿133.33, 500–5400 → ฿180.00.
- **Deposit ฿2,000** on each scooter.
- **BSR's settings:** deposit "per vehicle" (`per_product`) and prices include tax, set explicitly. The rounding step (not chosen), the default tax profile (none) and the tax profiles were not sent and are as they were. No product was given a tax profile.
- **Not touched:** BSR's bigger bikes (CB300R, CB500X, CRF300L, Forza 350, NX500, Z250, Hunter 350, WR155, GTS300); Mark prices those by hand. Saigon and big-fleet.

**These are test prices.** The four lists are BSR's real ones; which scooter is on which is round-robin in the order of Mark's list, whether or not the product exists yet:

| List | Scooters, by position in the list of 25 |
| --- | --- |
| 300–3000 | Benelli Leoncino 250, **Honda ADV160**, **Honda Giorno**, **Honda Spacy**, **Yamaha Aerox**, Yamaha GT, Kawasaki Z250SL |
| 350–3500 | Benelli TNT135, Honda Click 125, Honda Lead, Honda Zoomer-X, **Yamaha Fino**, Yamaha Mio 115 |
| 400–4000 | **Fazzio**, Honda Click 150, **Honda PCX**, **Yamaha Nmax**, Yamaha Freego, Yamaha Qbix |
| 500–5400 | GPX 250, **Honda Click 160**, **Honda Scoopy**, Ryuka Infinity 250, Yamaha Grand Filano, Yamaha TTX |

In bold: the ten that are priced on staging.

**Five are matched to a product with another name** (Mark, 16 Nov 2026), each keeping its own place in the turn of lists:

| Mark's name | Product on staging | List |
| --- | --- | --- |
| Fazzio | Yamaha Fazzio | 400–4000 |
| Honda ADV160 | Honda ADV 160 (2025-2026) | 300–3000 |
| Honda PCX | Honda PCX 160 | 400–4000 |
| Honda Scoopy | Honda Scoopy (New Gen) | 500–5400 |
| Yamaha Aerox | Yamaha Aerox 155 (2nd Gen) | 300–3000 |

**Not on staging, skipped (15).** Not created; a load on live must look for them: Benelli Leoncino 250, Benelli TNT135, GPX 250, Honda Click 125, Honda Click 150, Honda Lead, Honda Zoomer-X, Ryuka Infinity 250, Yamaha Freego, Yamaha Grand Filano, Yamaha GT, Yamaha Mio 115, Yamaha Qbix, Yamaha TTX, Kawasaki Z250SL.

**Checks after the load** (reads only, as the owner; the script runs them every time)

| Check | Result |
| --- | --- |
| Four lists, one of each name, kind Amounts, no hourly price, 30 days each, every day equal to Mark's figure | Pass |
| Products on the right list, with its long-stay rate and a ฿2,000 deposit | **10 of 25**, all ten right; 15 skipped on purpose, none missing unexpectedly |
| Products in BSR that name an archived tax profile | 0 (no product names any profile) |
| `quote()` through `pricing_inputs`, one product per list, pickup 1 Apr 2027 10:00 at BSR's main location | Pass, below |
| Settings as the pricer reads them | Deposit per product, prices include tax, rounding step not chosen, no default tax profile |

| List | Product | 1 day | 7 days | 30 days | 45 days |
| --- | --- | --- | --- | --- | --- |
| 300–3000 | Honda ADV160 (Honda ADV 160 (2025-2026)) | ฿300 | ฿1,400 | ฿3,000 | ฿4,500.00 |
| 350–3500 | Yamaha Fino | ฿350 | ฿1,500 | ฿3,500 | ฿5,250.05 |
| 400–4000 | Fazzio (Yamaha Fazzio) | ฿400 | ฿1,800 | ฿4,000 | ฿5,999.95 |
| 500–5400 | Honda Click 160 | ฿500 | ฿2,200 | ฿5,400 | ฿8,100.00 |

Each matches the list; 45 days is the day-30 price and 15 long-stay days (April has 30 days, so 45 days from 1 April is one month and 15 days). The deposit on each quote is ฿2,000. No season applies to any of the four.

**Where this differs from §9.11, on Mark's D7 instructions**

- **The lists are Amounts, not multipliers** (§9.11 recommended multipliers). No product has a base price.
- **The long-stay rates are rounded, not cut off:** ฿116.67 where §9.3 has ฿116.66 (฿133.33 is the same either way). They are written in as given and never derived.
- **Which product is on which list is a test mapping**, not BSR's.

**Left on staging:** the four lists, ten pricing rows, BSR's settings row now on "per vehicle", and the audit rows of four runs. A browser run that reads BSR's deposit choice (`e2e/shop-settings.ts`) puts back what it finds, which is now "per vehicle".

**Tests:** typecheck, lint and Prettier pass on the platform workspace with the script in it. No app or database code changed, so no test was added; the script's own checks are its test.

**Next**

1. The 15 scooters not on staging: nothing more to do there. At go-live, check that each is a product on live before its prices are loaded.
2. Live gets BSR's real prices at go-live (`docs/RUNBOOK-GO-LIVE-PLATFORM.md` › Staging), not this load.

## Pricing follow-ups before Phase 2 (branch `platform/pricing-follow-ups`, 16 Nov 2026)

What was left open by the reviews of PR 29 (D5) and PR 30 (D6). **No migration.** Nothing on staging or live was touched.

**The rounding-step browser test does catch the bug it was written for**

- **PR 29's code before the fix** (`aeca494`, the commit before `f90215d`), in a scratch worktree, with the test as PR 29 wrote it (`ed0b7c8`: Saigon, the step changed in the database; the Settings screen the D6 version uses did not exist yet): **failed at both widths**, at "every day is the stored amount". Day 2 was stored as 483333 and shown as 500000 (phone) and 490000 (desktop): filled in again with the new step.
- **The test as it is now** (`products-stage-d6.spec.ts`), on `main` with only the fix switched off (the saved values of filled days not kept on load, one line of `draftFromSaved`): **failed at both widths**, day 3 stored 670.00 and shown 660.00.
- **On `main` as it is** (`d5a22a8`): **passed at both widths.**
- Nothing was changed because of this. The scratch worktree is removed.

**What changed**

- **A first product price or a first price list warns that it fixes the shop's currency**, as Settings › Pricing and tax does: the same note on the page and the same question before the save, on a product's Pricing tab and on "New price list", while `currency_locked` is false for the shop. The same two texts (`Settings.pricing.firstSaveNote`, `firstSaveConfirm`), so no new Thai. As on Settings, the question is asked by the screen; the database's rule is unchanged.
- **D5 follow-ups 1 to 3 and the first two nits** were closed in D6 (checked in the code: no currency check left, one money parser, draft readers, no second call, the season's sign and dates). **The rest are closed here:**
  - Check a price says "saved or not" only when a Save would send other prices: what was typed ("300") is the saved "300.00", and a list typed in the boxes is the same list read back (`sameAsSavedDraft` in `lib/pricing-form.ts`).
  - `formatMinor` formats an amount of up to 15 digits as a number, which every browser does exactly; only a larger one is passed as a decimal string, which needs ES2023's `Intl.NumberFormat` (Chrome 106, Safari 15.4, Firefox 116). An older browser would round such an amount on screen only.
  - The products under a shared list are read with their list (`getSharedLists`), so the API's 1,000-row limit cannot cut the names.
  - History reads the audit rows' before and after as text and keeps a whole number past 2^53 as its digits (`parseExactJson` in `lib/history.ts`), for a product's pricing rows, its price lists and the seasons.
  - A browser test opens a duplicate's Pricing tab: it starts empty, and the original keeps its price.
  - A browser test covers the shared-list editor: after the rounding step changes it shows every day as stored, a new name alone rewrites no day, and a changed box fills in again only the days around it.
- **From the review of PR 30:**
  - The lock-order database test polls until the product save is waiting on a lock (`pg_stat_activity`), instead of sleeping 600 ms.
  - A stale browser-test lock file expires in 30 seconds, not 10 minutes (the waiting test's timeout is 6 minutes). The holder touches its file every 5 seconds, so a live holder is never robbed however long it runs (`e2e/file-lock.ts`, unit-tested in `tests/file-lock.test.ts`).
  - The first-save warning test decides whether to run from the database (a settings row, or `currency_locked`), not from the page, and a skip prints why. Before, a missing note made the test skip; now it fails.

**Decided here, not specified by the owner** (say if any should change)

- **The warning on the Pricing tab shows for any save while the currency is open**, also one that only chooses "not priced": every save there makes the product's pricing row, and any row fixes the currency.
- **The first-save browser test declines every question**, so it saves nothing in big-fleet and can run again on the same database. The accepted path is the ordinary save, which the other tests cover in BSR.
- **Left as it is:** the open item of D6, whether any settings row should fix a shop's currency at all (Mark keeps it; revisit before self-serve sign-up).

**Tests**

- Unit: 345 on the platform (332 before; the lock file 5, `sameAsSavedDraft` 4, `formatMinor` at any size 1, audit rows read exactly 3), 290 in `@mango/core`, 202 on the marketplace. Typecheck and lint pass for every workspace, the one-pricer (money) rule included.
- Database: 353 on the platform, all passing on a freshly reset local database (the same 353; the lock-order test changed how it waits).
- Browser, the full suite on a freshly reset and seeded local database, 375 px and 1280 px: 140 tests, 132 passed, 7 skipped (each runs at one width only), 1 failed on a page load that timed out (`drag-reorder.spec.ts`, "the drag library is fetched in reorder mode only", phone; not touched here). Run again on its own it passed at both widths. D5 and D6 saw the same timeouts on this machine. 140 is 136 plus the duplicate test and the shared-list editor test at both widths.
- After the run: no settings row outside BSR, no pricing row, no price list; BSR has its one settings row on the defaults.

**Local set-up.** This worktree uses the stage D6 stack (`Bike_Booking_stage_d6`, ports 6032x): `supabase/config.toml`'s change is local only (`git update-index --skip-worktree`), and `apps/platform/.env.local` names the same stack.

## Products, stage D3: rental-period maths (branch `platform/products-stage-d3-rental-periods`, 15 Nov 2026)

The third build stage of pricing, of seven (`docs/products-redesign.md` §9.15 and §9.19). **`@mango/core` and docs only: no migration, no screen, nothing in `apps/`.** Phase 3 builds the orders, the screens and the atomic database step; the money for extending, swapping and returning early is worked out here.

**What was built** (pure functions, money as `bigint` minor units)

- **`@mango/core/rental-period`:**
  - `extensionPrice`: the new period of an extended rental, priced as a continuation: today's price for the whole rental to the new end, less today's price to the current end. With "keep the last period's discount" it also gives where the charged price starts.
  - `swapAmounts`: at the swap time, the new bike's remainder, the money paid toward the unused part of the old bike, and what each pricing option comes to: remainder of the period (with and without the customer's discount, both shown to staff) and prorated difference.
  - `settleSwap`: the new period's charge against the money carried over. When the carried money is more (a cheaper bike), the rest is kept as credit, refunded, or left with the shop, by the shop's choice.
  - `earlyReturn`: a swap to nothing, under the same three choices.
  - `carryDiscount`: the one discount ratio, the amount charged ÷ the price before the staff discount, after seasons.
- **`continuationPrice`** in `@mango/core/rental-price`, and **a `quote()` line can carry the rental's original pickup** (`rentalStart`). The new period of an extension or a swap then goes through the one pricer like any line: seasons on its own days only, discounts, and VAT on its own invoice.
- **The deposit is not in any of it.** The functions take no deposit and return none.
- **Design:** decision 28 and §9.19 (the discount ratio, prorated difference unscaled, the deposit on a swap shown as a top-up or a release).

**The owner's figures, pinned by tests**

| What | Figure |
| --- | --- |
| Swap at the two-week point, ฿3,000 paid | Bike B's remainder ฿1,800, paid remainder ฿1,500, extra **฿300** |
| The same with ฿2,500 paid against ฿3,000 | Paid remainder ฿1,250; **฿250** keeping the discount, **฿550** without |
| The swap's own invoice | Pays ฿300 with VAT ฿19.63; ฿250 when the discount is kept |
| Month 13; a year, a month at a time | **฿3,000**; **฿36,000** |
| A month extended by 14 days | **฿1,400** (14 × ฿100), not the two-week price |
| Swap to a cheaper bike (฿3,500 paid, B to A) | −฿300: nothing to pay, and ฿300 kept as credit, refunded, or no charge |
| The kept ฿300 on the next extension | A ฿3,000 month comes to ฿2,700, VAT on ฿2,700 |
| Early return on 15 Jan, ฿3,000 paid | ฿1,500 as credit, refund or no charge; ฿1,250 when ฿2,500 was paid |
| Prorated difference | (3,500 − 3,000) × 17 ÷ 31 = ฿274.19, the same with or without a discount |
| The deposit | In no swap, settlement, return or extension result; the swap invoice's total and VAT are the same whatever the deposit setting |

**Decided here, not specified by the owner** (say if any should change)

- **A part-used day counts as used.** A swap or return at 15:00 on day 15 has 15 started days used on the old bike, and the new bike's remainder is its period price less its 15-day price.
- **The unused share comes from the old bike's prices as passed in.** Phase 3 passes the prices the period was billed from (the snapshot the design gives each period), so a later change to the old bike's list does not move the share.
- **In a later period of a rental, "used" is measured inside that period.** Swapping on day 14 of month 2 uses 14 long-stay days of the old bike (฿1,400 of its ฿3,000), and the new bike's remainder is its two months less its month and 14 days.
- **On a cheaper bike the carried money first pays for the new period**; only what is left over is credit, refund or no charge.
- **Under "no charge" the leftover stays with the shop** and is reported as its own figure, so the books can show it.
- **A period charged more than its price before discount is refused** (a surcharge is not a discount ratio).
- **Extending a fixed-price or free line costs nothing more**; extending a flat fee costs its own added periods.
- **The prorated-difference option counts days**, also on a list priced in months.

**Not in this stage:** "no charge" and "manual amount" need no function (0, and what staff type). The swap settings, the atomic swap, credit balances, refunds and credit notes are Phase 3.

**Tests**

- Unit: 284 in `@mango/core` (244 before; 40 new in `rental-period.test.ts`), 202 on the marketplace and 228 on the platform, all passing. Typecheck and lint pass for every workspace.
- No database or browser tests: nothing they cover changed.

**Next:** D4, the database: the tables of §9.2, RLS, the save functions and the deposit's move. This is the first stage with a migration.

## Products, stage D2: the pricer (branch `platform/products-stage-d2-pricer`, 15 Nov 2026)

The second build stage of pricing, of seven (`docs/products-redesign.md` §9.15). **`@mango/core` and docs only: no migration, no screen, nothing in `apps/`.** Nothing calls `quote()` yet; the Pricing tab (D5) is the first caller.

**What was built** (pure functions, money as `bigint` minor units, no float, no currency named)

- **`@mango/core/quote`: `quote()`, the one pricer.** One call prices the lines billed together, which is one invoice. For each line: the unit price (D1) × quantity, season rules, discounts. Then VAT once per rate group, and the deposit beside the price. It answers "can't be priced" for a product with no price, never zero.
- **`@mango/core/season`:** date-range percentage rules, up or down, every year or one year, for all products or named ones. Only the charged periods inside the range are adjusted; each charged day belongs to the calendar day it starts on at the location; one rounding on the line, satang kept; two rules on the same day are added, not compounded. Time-priced lines only (by rental length, flat fee per hour, day, week or month).
- **Discounts:** a list of already-decided discounts, each a percentage or an amount off all lines or named ones, applied in the order given. A percentage is taken on each line. An amount is shared out over its lines in proportion, to the satang, so each tax-rate group loses its exact share before VAT.
- **The "Accept coupons" switch:** a discount marked as a coupon is refused (`coupons_off`) when the shop's switch is off, before anything is priced. A staff price or any other discount is not stopped by it.
- **VAT, the accountant's rules (decision 27):** worked out once per invoice and rate group, rounded once, in both shop styles. Lines carry a rate and no tax amount. What is not taxable is in the total and in no VAT line.
- **A swap credit reduces the VAT base** of the new invoice: one function, `creditVatBases`, and one paragraph in §9.7.
- **Deposits:** none; a percentage of the order total after discounts, tax included; a fixed amount per order; per product (vehicles only, with the shop's amount for a vehicle with none). The order's setting wins over the customer's, which wins over the shop's. Never taxed, never in the total or the VAT base.
- **Design:** §9.7 rewritten for the tax decisions, Q7 marked answered, decision 27 added, and the Phase 3 notes on documents for swaps and early return (a credit stays a credit; a refund creates a credit note).

**Pinned by tests**

| What | Figure |
| --- | --- |
| ฿3,000 at 7%, prices include VAT | VAT ฿196.26, net ฿2,803.74 |
| ฿3,000 at 7%, VAT on top | VAT ฿210, total ฿3,210 |
| Three lines of ฿350, 7% included | VAT ฿68.69 on the invoice (not 3 × ฿22.90) |
| ฿500 staff discount on ฿3,000 | VAT on ฿2,500: ฿163.55 |
| ฿200 off ฿1,400 and ฿300 | ฿164.71 and ฿35.29; the 7% group is then ฿1,235.29, VAT ฿80.81 |
| Swap: ฿1,800 less a ฿1,500 credit | Pays ฿300, VAT ฿19.63; with the first invoice ฿215.89, the VAT on ฿3,300 |
| Season: 3 of 7 days at 20% off ฿1,400 | ฿120 off, ฿1,280 |
| Season: 2 of 7 days at 20% off ฿1,500 | ฿85.71 off, ฿1,414.29 |
| Deposit: 30% of ฿12,600 | ฿3,780; ฿3,600 after a ฿600 discount; ฿4,044.60 with VAT on top |
| Deposit: per product | 2 × ฿2,000 + ฿5,000 + the shop's ฿1,500 = ฿10,500; a helmet adds nothing |

**Decided here, not specified by the owner** (say if any should change)

- **Discounts apply in the order given, each on what the one before left.** Two 10% discounts on ฿3,000 leave ฿2,430, not ฿2,400. Phase 2 decides which discounts may be combined at all; this only fixes the arithmetic when they are.
- **A discount can't take more than its lines come to**, and seasons can't take a line below zero.
- **A coupon while the switch is off is an error, not ignored**, so a caller can't show a price that silently left it out.
- **One line that can't be priced means the whole quote is not priced**; the answer names the lines.
- **A percentage deposit is taken on what this invoice charges**, which is the order total after discounts with tax. On a swap invoice that would be after the credit; whether a swap changes a deposit at all is already a Phase 3 question (§9.13, item 12).
- **A product's own deposit of 0 means no deposit for it**; only a product with none set uses the shop's amount.
- **A zero-rated profile (0%) keeps its own VAT line of nothing; "not taxable" has no line.**
- **A credit larger than the amount it is set against is refused.** A negative amount (a cheaper bike, an early return) is handled before the pricer by the shop's choice of credit, refund or no charge.
- **The swap credit's VAT rule is built here**, ahead of the swap maths (D3), because the accountant's rule is a tax rule and belongs with the tax step.
- A season on a flat fee per week or month goes by the day each period starts on.

**Not in this stage:** included quantities (step 4 of the pricer, Phase 2); the database function that feeds `quote()` and the guard against a second pricing path (they come with the first callers, D4 and D5).

**Tests**

- Unit: 244 in `@mango/core` (182 before; 62 new in `quote.test.ts` and `season.test.ts`), 202 on the marketplace and 228 on the platform, all passing. Typecheck and lint pass for every workspace.
- No database or browser tests: nothing they cover changed.

**Next:** D3, the rental-period maths (a continuation, a swap, an early return).

## Products, stage D1: price lists and months (branch `platform/products-stage-d1-price-lists`, 15 Nov 2026)

The first build stage of pricing, of seven (`docs/products-redesign.md` §9.15; the design itself is PR 23). **`@mango/core` only: no migration, no screen, nothing in `apps/`.** Nothing calls the new functions yet; D2 (`quote()`) is the first caller.

**What was built** (all pure functions, money as `bigint` minor units, no float, no currency named)

- **`@mango/core/price-list`:** quick entry (hourly, daily, weekly, two weeks, three weeks, monthly) filled to the 30 days of a list at the shop's rounding step, each day marked entered, filled or edited by hand; "same price every day"; what stops a list being saved (30 days, every total above zero, no total lower than the day before, **equal neighbours allowed**); the two kinds of list, amounts and multipliers of a base price (a multiplier is a whole number of ten-thousandths; `base × multiplier` rounds half up to one minor unit).
- **`@mango/core/rental-price`:** the list price of one unit for one rental, with how it was worked out. Flat fee per started hour, day, week or month; fixed price; free; and by rental length: under 24 hours with an hourly price, every started hour capped at the 1-day total; **30 days or fewer from the list; from 31 days, whole months at the monthly price plus leftover days at the product's long-stay daily rate** (monthly ÷ 30 when the product has none), leftover days never more than one more month.
- **`@mango/core/rental-days`:** `rentalDays` takes the location's time zone (a day is then 24 hours on the clock there, so a night when the clocks change is one day) and a charge-rules argument that accepts only "no rules" until they are built. New: `rentalHours`, `isUnderOneDay`, `rentalMonths` (date to date from the pickup date; a month without the date uses its last day and the anchor does not drift).
- **`@mango/core/zoned`:** wall-clock time in any time zone through `Intl`, no fixed offset, no new dependency.
- **The marketplace's fill is unchanged to the baht.** `fillDays` now does its arithmetic through the platform's function with whole baht and a step of 10; its existing tests pass untouched, and a new test fills every published BSR price set both ways and compares.

**The owner's figures, pinned by tests** (list 300–3000, ฿100 a long-stay day, from 1 Jan 2027)

| Rental | Price |
| --- | --- |
| 14 days | The list's two-week price |
| 1 month + 14 days | ฿4,400: ฿1,400 for the 14 days |
| 45 days | ฿4,400 |
| 60 days | ฿6,100 (฿6,000 from 1 Jan 2028, a leap year: two months are then 60 days) |
| A year, and month 13 | ฿36,000, and ฿3,000 |
| 28, 29, 30 days from 1 Feb | The list's price for 28, 29, 30 days; never more |
| 31 days from 1 Feb | ฿3,300 (a month and 3 days) |
| Satang | 350–3500 at ฿116.66: a month + 14 days = ฿5,133.24. 400–4000 at ฿133.33: ฿5,866.62. ฿100 × 1.1666 = ฿116.66 exactly |

The swap extras (฿300, ฿250, ฿550) are stage D3's.

**Decided here, not specified by the owner** (say if any should change)

- **A 31st day that starts before the first month is complete costs the monthly price.** In a 31-day month, a bike collected 1 Jan 10:00 and returned 31 Jan 12:00 has 31 started days but no whole month yet (that is 1 Feb 10:00). The month rule alone would charge 31 × the long-stay rate, which at a low rate is less than 30 days cost. It is charged the monthly price: not less than 30 days, not more than the month it is about to become.
- **Days and months are counted on the wall clock at the location** when a time zone is given (the design's §3.1). Without one, `rentalDays` counts 24 elapsed hours as before, which is what the marketplace passes today; the two agree wherever there is no daylight saving.
- **Hours are elapsed time** (every started 60 minutes), also across a clock change.
- **A week is 7 started days; a flat-fee month is every started date-to-date month** (1 Jan to 2 Feb is two).
- **A flat fee per day has no month rule:** 45 days is 45 × the fee. Only "by rental length" has months and a long-stay rate.
- **The test lists are quick-entry fills, not BSR's real tiles**, which arrive before the last stage. The pinned figures depend only on BSR's 14-day and 30-day totals and extra-day amounts.
- No `n` literals in the source (the apps compile these files at a lower language target); tests use them.

**Tests**

- Unit: 182 in `@mango/core` (111 before; 71 new in `price-list.test.ts`, `rental-price.test.ts`, `zoned.test.ts` and `rental-days.test.ts`), 202 on the marketplace and 228 on the platform, all passing. Typecheck and lint pass for every workspace.
- Among the new ones: Honda Click 125i's 30 days worked by hand; every half-up boundary of the step and of a multiplier; a zero-decimal (JPY) and a three-decimal (KWD) currency; the list price for 1, 7 and 27 to 30 days from every start date over two years; the price never falling as days rise, across month ends, a leap year and both New York clock changes.
- No database or browser tests: nothing they cover changed.

**The two tax questions with Korn** (tax per line; credit notes for swap credits and refunds) do not touch this stage.

**Next:** D2, `quote()`: seasons, the discount step and the coupons switch, tax, deposits.

## Products, stage D: pricing, design only (branch `platform/products-stage-d-pricing`, 15 Nov 2026)

**No code and no migration on this branch.** The design is `docs/products-redesign.md` §9, written from `main` at `dc4d8ee` and **approved by the owner on 15 Nov 2026 (decision 26)**. The build follows in the stages of §9.15, one PR each, starting with D1 (price lists and months, `@mango/core` only).

- **Owner's decisions, three rounds on 15 Nov 2026 (decisions 24 and 25).** From BSR's real Booqable data: templates are multipliers; equal neighbouring totals are allowed and a falling one refused; an import keeps Booqable's exact amounts, satang included; four templates only. In stage D: flat fee per period, fixed price and tiered lists (amounts, or multipliers of a base price); quick entry with editable filled-in days; seasonal percentage rules on the part of a rental inside a date range; four deposit choices with order and customer overrides; tax profiles, a default, non-taxable products, prices including or excluding tax; a coupons switch and the pricer's discount step.
- **Second round:** a month is date to date, anchored on the original pickup date; whole months at the monthly price and leftover days at a per-product long-stay daily rate; pickup-day, return-day and weekday charge rules as shop settings, off by default (BSR uses none); and, for Phase 3, rental periods, several rentals per order, Extend rental and Swap bike (§9.19), whose maths the pricer carries from stage D.
- **The design:** seven tables written only through functions and hidden from mechanics and drivers; one pricer, `quote()` in `@mango/core`, in a fixed eight-step order, with two more pure functions for a continuation and a swap; seven small build stages (§9.15), then Phase 2, Phase 3, and the charge rules after Phase 3 and before 3M.
- **Conflicts with the spec, the contract and earlier decisions are in §9.14.** The largest: the month rule replaces "beyond 30 days, the 30-day total ÷ 30" (spec, contract §4.2, the 7 Nov decision), makes a long rental's price depend on its start date so `dayPrices[30]` no longer covers it, and does not match Booqable's totals past a month; charge rules change the contract's "a day is every started 24 hours" for a shop that switches one on; dates move from the order to the rental and a line gains a list price and a charged price.
- **Settled at approval:** the list prices 30 days or fewer and the month rule starts at 31; a missing long-stay rate is the monthly price ÷ 30, with leftover days capped at one more month; extending uses today's prices at both ends, with "keep the last period's discount"; a season day belongs to the calendar day it starts on; rental-period maths is in stage D; early return is a Phase 3 swap to nothing.
- **With Korn:** tax per line on a Thai tax invoice, and credit notes for swap credits and refunds. Neither blocks a maths stage; the first could change the tax step in D2 only.
- **Going ahead as recommended unless the owner says otherwise:** the other items of §9.13 (ways of pricing per type, replacement value now and `product_extras` in Phase 2, staff not bound by minimum notice, a warning for a listed product with no price, a new shop starting with no tax, the prorated-difference swap option by days).
- **BSR's four lists:** the owner supplies every daily amount, the base prices and the list for each product before the last build stage. The maths stages do not wait.
- **Not seen by Claude:** BSR's Booqable account (the figures are the owner's reading of it). Booqable's help text for two of the four charge rules contradicts itself, so those rules are designed from their names, with worked examples for the owner to confirm.
- `docs/platform/SPEC.md`, `docs/platform/MAPPING.md` and `docs/INTEGRATION.md` are not changed; §9.14 lists what each will need.

## Products, stage C: the Moto Mangos tab (branch `platform/products-stage-c-tab`, 15 Nov 2026)

PR 2 of stage C, of two. The Moto Mangos panel moves from a motorbike's Details tab to its own tab, with the listing part reworked. The design is `docs/products-redesign.md` §5.11. Platform only; **no migration** (the database is PR 21's). `docs/platform/SPEC.md` does not have this yet (the owner maintains it).

**What changed**

- **The Moto Mangos tab**, after Units (Details, Units, Moto Mangos, History), at `?tab=moto-mangos`. Motorbikes only, owners and managers only. The panel moved over in its order; Details keeps the product form, Duplicate and Delete.
- **The listing part:** the switch saves by itself (`save_listing` with the switch alone); Instant units, Request units, Walk-ins and the new **Lead time (hours)** (0 to 720, empty for none, with a help line) are saved under one Save, sending only what changed; "Offering N of M bikes for advance booking" follows the typing; the line that the listing does nothing until Moto Mangos reads from the platform stays.
- **Wording, as Mark asked:** "Total units listed on Moto Mangos can not exceed the number of units in your inventory"; "Walk-ins can not exceed the number of units in your inventory" (both live on the page, in the server action, and as the mapping of the database's `more_units_than_active`); the picker's "Select" is "Connect"; the label "Select your make and model from the list" stays.
- **Links:** the dashboard's "Moto Mangos reviews" lines and the mango on Fleet and Products rows open the tab, keeping the way back; old `#moto-mangos` links land on the tab.
- **History:** "switched Moto Mangos on" and "… off"; "changed lead time from 12 to 24 hours" (and "set …", "removed …"); one line for a retire or a disconnect of a listed product.
- **Thai:** 16 new or changed texts, plus the tab's 41 unchanged ones for context, in `docs/platform/thai-review-products.md` under "Products, stage C: the Moto Mangos tab".

**Decided here, not specified by the owner** (all in §5.11; say if any should change)

- **The two messages are worked out by the app.** The database refuses both with one code (`more_units_than_active`); a new message key, `more_walk_ins_than_active`, is chosen by comparing the counts with the active vehicles, so no migration was needed. The old message ("Instant plus Request units, and Ready now, can't be more than the model's active vehicles") is gone in both languages.
- **Save waits while a count is too high** (the button is disabled and the reason shows under the counts), so the message is never shown twice. Without JavaScript the server says the same.
- **"Connect" on Change model too**, since it is the same picker.
- **The switch's line** reads "On. The switch saves as soon as you press it." (or "Off. …").
- **The mango is a link** for owners and managers (the only people who see it), 44 px to tap, not in Reorder mode. It wasn't a link before, and the dashboard linked to the product page, not to `#moto-mangos`: no live link used the anchor, so the old-anchor redirect is for bookmarks and anything typed or pasted.
- **History, one action, one line:** for a retire or a disconnect, the listing's row and its `listing_off` of the same moment are left out, so the retire reads only "Retired: … → …" and the disconnect only "disconnected this product from Moto Mangos". The switch is said only by `listing_on` and `listing_off`; the listing row's "Listed on Moto Mangos" line is gone (old rows from before stage C still read that way). A lead time saved together with a count is a bullet under that save ("Lead time (hours): 12 → 24"), so one Save is still one line.
- **"inventory"**: a stage A test kept the word off every screen. Mark's two sentences use it; the test now allows exactly those two.
- **Approval in the browser test is by merging** into an entry already on the list (as `fleet.spec.ts` does), so runs against staging don't leave new entries on the shared Moto Mangos list.
- Stage B's "Change model or disconnect" browser test moved into the new spec file, rewritten for the tab.
- **After PR 20 (dragging) merged (15 Nov 2026):** main merged into this branch. Both list pages take main's drag layout unchanged; the mango is re-added there as a link to the tab, not a link in Reorder mode, and still hidden in Reorder mode on phones (main's `cell.reorderMango`). The Walk-ins help text now reads "Bookings that are ready for immediate pickup today (overrides the lead time)" (owner's wording), in English and Thai (ไม่ใช้เวลาจองล่วงหน้า, the lead time field's own words), in both tests and both rows of the Thai review list. The old sentence is nowhere in the repo.
- This worktree has its own local database (`Bike_Booking_stage_c_tab`, ports 5832x); the change to `supabase/config.toml` is local only (`git update-index --skip-worktree`), not committed.

**Tests**

- Unit: 219 on the platform (new: `lib/listing-settings.test.ts`, 5; the History reader's listing cases rewritten and two added in `lib/products.test.ts`; the old `listingSchema` test removed), 111 in `@mango/core`, 202 on the marketplace. All passing.
- Database: 294, all passing locally (none changed; no migration).
- Browser: `e2e/products-stage-c.spec.ts`, 5 tests at 375 px and 1280 px, all passing locally: the whole tab (Connect, switch, counts, both messages, lead time, Change model, Disconnect, History lines), review rejected then approved, no tab for a car, a helmet, staff, a mechanic or a driver, old anchors with the mango and back link, and screenshots in light and dark. Changed to go through the tab: `fleet.spec.ts`'s Moto Mangos click-through, `products.spec.ts`'s tabs and Duplicate tests; stage B's Change model and Disconnect test moved to the new file. The whole suite ran locally (96 passed, 3 skipped as on `main`); the 7 that failed were the tests still expecting the panel on Details, fixed and re-run green, plus `fleet.spec.ts` "one line per product", which failed only on products a failed run had left behind and passes on clean data.
- Typecheck and lint pass for every workspace.

**Not built here**

- The shop's minimum notice (`locations.min_notice_hours`): Phase 2.
- Counting real Moto Mangos bookings against the cap: Phase 3.
- Staff changing the walk-ins count: a one-word migration in `listing_roles('walk_ins')` when wanted; the tab would then need a staff view.

## Dragging to reorder (branch `platform/drag-reorder`, 14 Nov 2026)

Fleet and the Products list can be reordered by dragging, in Reorder mode. The design and what was decided is `docs/products-redesign.md` §5.8 ("As built"). Platform only. No migration (`move_product` already takes "before or after any product"). `docs/platform/SPEC.md` does not have this yet (the owner maintains it).

**What changed**

- **A drag handle on each row in Reorder mode**, at the row's outside (right) edge, after Move up and Move down: small and quiet to see, 44 px to hold. Only the handle starts a drag. Mouse: press and move 8 px. Touch: hold a quarter of a second, then drag; a quick tap does nothing and a finger that moves sooner scrolls the page. Keyboard: Space, arrows, Space (Escape cancels), with announcements for screen readers in English and Thai.
- **One order, one move:** a drop saves through the same action and database function as the arrows. Fleet and the Products list share the order and general products take part. A Fleet group drags as one block (its line is shut in Reorder mode). The arrows stay, and work without JavaScript.
- **New dependency, approved by Mark (14 Nov 2026):** `@dnd-kit/core` 6.3.1 and `@dnd-kit/sortable` 10.0.0, exact versions. Confirmed on React 19.3.0 by building and running before it was installed here (a throwaway project, then `next build` and the browser tests).
- **Loaded only in Reorder mode**, which only owners and managers reach: 47.8 kB minified, 15.9 kB gzipped (14.4 kB with Brotli), measured from this build, in its own file. A browser test checks that the two lists as they normally are, and staff, do not fetch it.
- **Wording:** 7 new texts and 1 changed (`Lists.reorder.help`), English and Thai, listed in `docs/platform/thai-review-products.md` under "Dragging to reorder".
- **Tests:** 9 unit tests in `lib/drag-order.test.ts`; `e2e/drag-reorder.spec.ts` at 375 px and 1280 px (mouse, simulated touch, keyboard, reloads, the loading rule).

**Decided here without being asked**

- **On a phone in Reorder mode the Moto Mangos mango is hidden** and its column goes to the name. With the handle added, names were cut to "Yamaha …" and two Yamahas could not be told apart. Desktop keeps the mango; outside Reorder mode nothing changed.
- **Rows move up and down only**; the row being dragged gets a shadow. **Enter** also picks up and drops (the library's default); the brief asked for Space, which works.
- **A refused save is silent:** the list goes back to the saved order, with no message. The arrows behave the same way today.
- **The browser test for dragging runs once** (in the phone project) and opens 375 px and 1280 px itself, in the `big-fleet` demo shop: the order is shop-wide, so two copies side by side would reorder the same shop under each other. It adds one rental-gear product and removes it, and resets the shop to A to Z at the end.
- **No `@dnd-kit/modifiers`:** "up and down only" is four lines of our own, to keep to the two approved packages.

**After Mark's phone test (15 Nov 2026): passed, with two changes**

- **The handle moved to the row's outside (right) edge**, after the arrows, on both lists.
- **The line above the list in Reorder mode** is his sentence: "Select and drag to move anywhere on the list, or use the arrows to move one row at a time".
- **The mango is still hidden on a phone in Reorder mode.** Moving the handle changes the order of the three controls, not their width: two arrows and the handle are 132 px either way. With the mango's 44 px column back, a name gets about 85 px at 375 px wide ("Yamaha …"); without it, about 137 px. Desktop shows the mango.

**Known issues and what was not tested**

- **Touch was simulated**, with real touch events in desktop Chromium. It passed six runs in a row, so it is not flaky here. Not covered, and for a real phone: how the quarter-second hold feels, iOS Safari's long-press behaviour on the handle (selection, callout menu), haptics, and the page scrolling by itself when a row is dragged to the edge of the screen.
- **Keyboard at machine speed:** keys sent with no pause at all (under 50 ms apart) can arrive before the library has measured the list, and the move is skipped. A person can't type that fast; the tests leave 150 ms between keys.
- **The two packages' last release was December 2024** (§5.8). If they stop working with a later React, the arrows still do the job and the handle can be removed in one file.

**Next:** Mark's click-through on a real phone (the list is in the PR).

## Products, stage C: the database part (branch `platform/products-stage-c-db`, 14 Nov 2026)

PR 1 of stage C, of two. Moto Mangos listings move from columns on `products` to their own table, `platform.product_listings`. The design is `docs/products-redesign.md` §5.10 and decision 23 (the owner's eight answers of 14 Nov 2026). Platform only: nothing in `apps/marketplace`. **Nothing a shop sees changes in this PR**: the Moto Mangos panel stays on the Details tab until PR 2. `docs/platform/SPEC.md` does not have this yet (the owner maintains it).

**What changed**

- **One new migration, `20261114000200_platform_product_listings`.** No earlier migration is touched. The table (RLS on; members read; the service role granted on purpose; nobody signed in writes it directly); the data copied (a row for each product that is listed, has a count above zero or has a ready-updated time); the five columns dropped from `products`; `products_vehicle_fields_check` re-created; a guard, `updated_at` and audit triggers on the new table; `listing_on` and `listing_off` events; `platform.save_listing()`; and the five functions that named the old columns re-created (`products_guard`, `products_retire_guard`, `units_clamp_product_counts`, `review_catalog_request`, `disconnect_listing`). The list of five is from the database: every function whose body names one of the columns.
- **One new setting:** `lead_time_hours` (0 to 720; empty = none of its own). Stored and validated; no screen sets it until PR 2.
- **Lock order everywhere: the product's row, then the listing's row.** The table of writers is in §5.10.
- **`@mango/core` `listing`** (`packages/core/src/listing.ts`): the lead time rule (the stricter of the shop's minimum notice and the listing's lead time; either may be missing) and the cap and mode rules, pure, with 25 unit tests. Nothing calls it yet.
- **The app, as little as possible:** `lib/fleet-data.ts` reads the listing beside the product under the names the screens already use; `saveListing` calls `save_listing`; the History tab reads the listing's audit rows as the product's own, in the same words.
- **Types regenerated** (`packages/db/src/database.types.ts`).

**Decided here, not specified by the owner** (all in §5.10; say if any should change)

- **A shop changes a listing only through `save_listing()`; the table gives signed-in people no insert, update or delete.** This is how "product row, then listing row" is kept: a direct update locks the listing's row before anything can lock the product's. The function runs with its owner's rights and checks the caller itself.
- **Who may change what is one function, `platform_private.listing_roles(action)`**, with two actions: `settings` (the switch, instant and request units, the lead time) and `walk_ins` (the walk-ins count). Both are owner and manager. Adding staff to `walk_ins` is a one-word migration; nothing else needs to change in the database.
- **`save_listing` takes only what is to change**, as a list of named settings, so PR 2's switch can save by itself and a lead time of "none" can be told from "not mentioned".
- **A product that was never listed gets no row for saving "off, zero, none"**, and a vehicle leaving or a retire makes no row either.
- **Lead time is 0 to 720 hours** (the old marketplace's range for notice).
- **Disconnect keeps the lead time**; it still switches off and zeroes the three counts.
- **Approving a request whose product the shop retired meanwhile now goes through**, leaving that product off Moto Mangos. Before, the retire rule refused the whole review, so the Moto Mangos admin could not approve the entry at all.
- **The ready-updated time is set by the database** whenever a walk-ins count above zero is saved (the browser sent it before), also when the same count is saved again.
- **`listing_on` and `listing_off` are written by a trigger on the table**, so every path writes them (a save, an approval, a rejection, a retire, a disconnect), with whoever did it as the actor. The History tab leaves them unsaid for now, because the listing's own row already says "Listed on Moto Mangos: No → Yes"; PR 2 gives them their words.
- **One small visible difference in History:** retiring or disconnecting a listed product shows two lines (the product's change, and the listing going off) where it showed one. Nothing else on any screen changed.
- **The migration is `20261114000200`**, the next number after the gear rework's.
- **This worktree has its own local database** (`Bike_Booking_stage_c`, ports 5732x), so resets here don't touch other sessions' databases. The change to `supabase/config.toml` is local only (`git update-index --skip-worktree`), not committed.

**For the marketplace switch-over (3M), noted as asked:** the old marketplace lets a model's notice replace its shop's, so a model can have a shorter notice than its shop. On the platform the stricter of the two applies. A legacy model with a shorter notice than its shop takes the shop's at 3M and can drop out of a search it is in today, so the "search results identical before and after" check must expect it. Written into `docs/platform/MAPPING.md` on the `notice_h` row.

**For Phase 3:** an order from Moto Mangos must store how it was made (instant, request or now); the booking function checks the cap under the product-and-location lock. §5.10 has the detail.

**Tests**

- Database: 294, all passing locally (251 before; 39 new in `product-listings.test.ts`, 4 new in `default-grants.test.ts`). The seven older files that set or read a listing were changed only in how they reach it (the new table and `save_listing`); two assertions changed in substance: a general product with `marketplace_listed` or `instant_units` is no longer a case (the columns are gone; the table's key refuses a listing on a helmet instead), and the isolation test's "can't list another shop's product" now expects `save_listing` to refuse with 42501.
- Unit: 111 in `@mango/core` (25 new in `listing.test.ts`), 213 on the platform (3 new, on the History reader), 202 on the marketplace (untouched). All passing.
- Browser: the whole suite at 375 px and 1280 px on a local production build against a database built from scratch with all 58 migrations and the demo seed: 97 passed, 3 skipped (the two timing measurements and one manual-order test, skipped as on `main`), none failed. No browser test was changed: the panel, Change model, Disconnect, the lists and the History behave as before.
- The data move, on a local copy shaped like staging (16 products, 14 with a listing setting of some kind, including "counts but not listed" and "a ready-updated time only"): the settings read line for line the same from `product_listings` after the migration as from `products` before; product, unit and audit counts unchanged.
- Typecheck and lint pass for every workspace.

**Not built here**

- PR 2 (screens): the Moto Mangos tab, the lead time field, the "Offering N of M" line, the switch saving at once, words for `listing_on` and `listing_off`, the Thai review list. No new text was added in this PR, so there is nothing new for the Thai review.
- The shop's minimum notice (`locations.min_notice_hours`): Phase 2, by the owner's answer.
- Counting real Moto Mangos bookings against the cap: Phase 3 (orders).

**Known issues**

- `review_catalog_request` locks the list entry, then the products; deleting a product locks the product, then updates its pending entry. The two can meet in a deadlock, which Postgres ends by refusing one of them. It was so before this PR and is not changed here.
- Root `CLAUDE.md` does not have the lock order yet (`docs/products-redesign.md` §8 puts it there once Phase 2 builds the booking locks).

**On staging, not on live (14 Nov 2026).** Staging records 58 of 58. Live stays at 53 of 53 and gets this with the four before it only from `main`, by the runbook.

- **When:** pushed on 14 Nov 2026 at 15:37:55 UTC (22:37 in Bangkok), finished 15:38:03 UTC, from this branch at `b3af3e7`, once PR 21's CI was green on every check, as the owner asked ("only when this PR is ready to merge"). With `supabase db push --db-url`, after a dry run at 15:37:47 UTC that listed exactly one pending migration (`20261114000200_platform_product_listings.sql`).
- **Staging's data came through unchanged.** The same counts and checksums before and after: 32 products, 205 units, 21 blocks, 15 year bands, 1 stock movement, 3,190 audit rows (none added: the copy is not a change anyone made). Staging had two products with listing settings, both BSR's, both with counts and neither switched on: they are the two rows of `product_listings`, with the same checksum over product, switch, the three counts and the ready-updated time as the columns had.
- **Staging matches a fresh build:** its `platform` and `platform_private` schemas, dumped with their grants, are line for line identical to the local database built from the migration files (5,171 lines each; the only differing lines are pg_dump's own random session token).
- **Until PR 21 merges, the platform site's main deploy runs the old code against staging:** it still asks `products` for the dropped columns, so Fleet, Products and every product page fail there. PR 21's deploy preview runs the new code against staging (its login page answers; it was not clicked through after the push: the same code passed the browser suite against the same schema locally and in CI). Merge PR 21, or use its preview, to use staging.

## Rental gear: the stock rework (branch `platform/gear-stock-rework`, 14 Nov 2026)

The owner's testing of the Rental gear Stock tab found it confusing. Reworked to his eleven points; the design is `docs/products-redesign.md` §5.9. Rental gear only: items for sale are as they were. Platform only. On staging; **not on live**. `docs/platform/SPEC.md` does not have this yet (the owner maintains it).

**What changed**

- **Details tab** (everyone who can open the product), top to bottom: the name and description for owners and managers; then large tiles (In stock, Available now, In repair; Lost only when above zero); "Change quantity" with a −/+ stepper and a "Save quantity" button that appears when the number changed; one "Report a problem" button; the "Out of service" list; Delete last, for owners and managers.
- **Report a problem** is one dialog, a bottom sheet on a phone: What happened (In repair, Lost, Damaged for good), How many or Which unit, Date it happened, Expected back (In repair only), Notes.
- **Stock tab:** one row per unit with its name or label and a status chip; a hint about "Track each unit on its own" for counted gear. Labels are edited here.
- **Statuses:** In repair (in stock, not available), Lost (not in stock), written off (gone for good, kept in the History with its day and notes). "Damaged" for a unit that can come back is now "In repair" everywhere, the History included.
- **Each unit out of service has its own record:** day, expected-back day and notes, edited on its own line.
- **Permissions:** every existing rule kept. New: writing off as damaged is for owners and managers. All of it is in one place, `lib/gear-permissions.ts`, mirrored by `platform_private.gear_roles()`; a database test compares the two. Owner-set permissions are not built.
- **One new migration, `20261114000100_platform_gear_stock_rework`**, on top of Stage B's, which is untouched. No new table: three columns on `platform.units`; `report_gear_problem()`, `update_unit_problem()` and `resolve_unit_problem()` in place of Stage B's four stock functions, which are dropped; `product_stock()` answers `in_repair` where it said `damaged`. Every new function starts closed and is granted to `authenticated` on purpose; `default-grants.test.ts` lists them.
- **Wording:** 89 new or changed texts in English and Thai, listed in `docs/platform/thai-review-products.md` under "Rental gear, the stock rework". The confirmation before removing a unit is the owner's sentence.

**Second round, after the owner's click-through (14 Nov 2026).** Steps 1 to 5, 7, 8, 10 and 12 passed as built. Changed, with no migration and nothing on staging:

- "Write off" and "Write off as damaged" are "Remove from stock" on every button, in the confirmation ("Remove from stock? This cannot be undone. …") and in the History ("removed 1 from stock as damaged"). The stock-blocked message on Delete follows. Function and audit names are as built.
- Product details is the first card on the Details tab; the stock cards follow; Delete stays last.
- Under "Date it happened" and "Expected back", in the dialog and when editing a line: "For information only. It does not affect stock quantities."
- The Stock tab's hint says the switch is under Product details on the Details tab, and links there for owners and managers.
- Done from this chat's own worktree (`.claude/worktrees/gear-stock-rework`), by the owner's rule of the same day.

**Decided here, not specified by the owner** (all in §5.9):

- Staff and mechanics now get the Details tab for gear (they had only Stock), because the tiles, the dialog and the list are there. They do not see the name form, the stepper or Delete.
- Every unit out of service gets its own line, tracked or not, so "Back in use", "Found" and "Remove from stock" act on one line and no longer ask "how many".
- "Expected back" is information: a repair no longer ends by itself at that time. Someone presses "Back in use".
- "Report a problem" takes only units that are in use and that no booking holds now or later. Before, "Mark lost" could take a unit that was damaged.
- A unit in repair can't be marked lost in one step: put it back in use, then report it lost.
- Whoever may mark a unit a certain way may edit its line (so a mechanic edits a repair's line, not a lost unit's).
- "Date it happened" can't be in the future; "Expected back" can't be before it.
- Tracked gear: the dialog reports one unit at a time.
- More than one location: the cards repeat under each location's name.
- An edited line is recorded in the History ("changed the details of a unit in repair").
- `ActionForm` gained three optional props (`quiet`, `showSubmit`, `onOk`); nothing else that uses it changed.

**On staging, not on live (14 Nov 2026).** Staging records 57 of 57. Live stays at 53 of 53.

- Pushed from this branch on the owner's instruction with `supabase db push --db-url`, after a dry run that listed exactly one pending migration (`20261114000100`).
- Staging's data came through unchanged: 196 units, 21 blocks and 29 products before and after, with the same checksums over the units (id, status, label, product, location) and the blocks (id, unit, kind, start). Staging had one gear product (BSR's Helmet "M", 20 units, 6 damaged, none lost): the 6 are now In repair with 13 Nov 2026 as their day, and its counts read 20 in stock, 6 in repair, 14 available. No vehicle carries a record. The audit log gained 6 rows, one for each of those units.
- **Staging matches a fresh build:** its `platform` and `platform_private` schemas, dumped with their grants, are line for line identical to the local database built from the migration files (4,749 lines each).
- The conversion's other paths (a damaged unit with an end time, with a note, with a later block behind it; a lost unit) were checked on local data before the push: the end time became Expected back, the note became the notes, the block became open-ended except where a later block stood in the way, and lost units stayed lost. Unit and block counts were the same before and after.
- **Until this PR merges, the platform site's main deploy runs Stage B's code against staging:** the Products and Fleet lists work, but a gear product's Stock tab shows no damaged count and its damaged and lost buttons fail, because the functions they call are gone. Items for sale and vehicles are not affected.

**Tests**

- Database: 251, all passing locally (28 new in `gear-stock-rework.test.ts`; Stage B's damaged and lost tests moved there and were rewritten).
- Unit: 191 on the platform, all passing (20 new in `gear-stock.test.ts`).
- Browser: `gear-stock.spec.ts`, two tests at phone and desktop width, passing locally. The whole browser suite passes locally with two workers; at the default worker count this machine times out on "Delete product" redirects, and `fleet.spec.ts` "one line per product" fails when its phone and desktop runs overlap (both pass alone). Neither touches code changed here.

**Known issues and follow-ups**

- A unit booked for later can't be reported in repair or lost. Moving its booking to another unit belongs with orders (Phase 3).
- The Fleet and Products list rows are being polished on another branch; this branch changed nothing in them (the lists read `in_stock` and `lost`, whose names did not change).
- Thai: the 89 texts need a native check, "Out of service" (งดใช้งาน) and "Remove from stock" (นำออกจากสต็อก) first.
- The owner asked for these permissions to be changeable in Settings (click-through, steps 13 to 15). Not built: `lib/gear-permissions.ts` and `gear_roles()` are ready for it.

## Fleet and Products lists on a phone (branch `platform/lists-mobile-polish`, 14 Nov 2026)

Platform UI only: no migration, nothing pushed to staging or live, nothing in `apps/marketplace`. The product page's Details and Stock tabs are untouched (another branch, `platform/gear-stock-rework`, is reworking the Stock tab).

**What changed**

- **Every row is two lines and the same height**, on Fleet and on all three Products tabs (`components/fleet/list-bits.tsx` `rowGrid`). Line 1: the kind icon, the name on one line with "…" when too long (the full name is a tooltip and on the product page), the edit pencil. Line 2: the summary ("2 vehicles · 1 available" on Fleet; "3 vehicles in the fleet" for a vehicle, "18 in stock, 2 lost" for gear or an item for sale, a dash for a service on Products) and the Moto Mangos mango. Both lines have a fixed height, so a long name or many tags can't make a row taller. Fleet keeps its chevron at the end of the row.
- **Tags:** no kind or category tags on a phone. On a wide screen (640 px and up) the kind and categories follow the summary, cut off where the line ends. "Retired" is now words at the start of the summary, at every width.
- **The Moto Mangos mango** (motorbikes only, owners and managers only, as the chip was): colour = on Moto Mangos; colour with an amber dot = in review; grey = not on Moto Mangos. Named for screen readers and as a tooltip ("On Moto Mangos", "In review for Moto Mangos", "Not on Moto Mangos"). It replaces the listing chip everywhere it was (the two lists). Assets: `apps/platform/public/brand/moto-mangos-mango-{colour,grey}-{48,96}.png`, cropped square from the owner's two images; their background was already fully transparent (no white edge), but the figure itself was about 1% see-through (alpha 252), so it was made fully opaque.
- **"Add vehicle"** is inside the opened Fleet line, under its vehicles; the product page's Units tab already had it.
- **Reorder mode:** the always-on Move up and Move down buttons are gone. "Reorder" above each list (owners and managers, `?reorder=1`) shows small, quiet arrows on each row (44 px to tap), hides the pencil, stops a Fleet line opening and the Products name being a link, and offers "Reset to A–Z" and "Done". The arrows sit in their own last column, with a marked place for a drag handle (`MoveButtons` in `components/fleet/order-controls.tsx`).
- **Sort:** A–Z, By type and My order above each list, in the address (`?sort=az|type`). A–Z and By type are views of one list and never change the other list or the saved order; My order is the shared manual order (A to Z while the shop has none) and is the default. **"By type" is kind, then category**, in the order of `lib/vehicle-kinds.ts`: Motorbike (Scooter, Touring, Adventure, Sport, Classic, Off-road), Car, Off-road, Boat or jet ski, Other. A product with several categories sorts under its first; one with none after its kind's categories; then A to Z. On Products, general products come after the vehicles: Rental gear, Items for sale, Services.
- **Filter chips** above each list, scrolling sideways on a phone: All, then only the kinds and categories the shop has (on Products' General tab, the general types). A kind gets its own chip only when the list holds more than one kind, so a motorbike-only shop sees Scooter, Touring, Adventure… The chips keep the search and the search keeps the chip. The Kind and Category dropdowns in Filters are gone (the chips replace them); the kind still works from an address (`?kind=car`).
- **Row colours:** the alternating brown shading is gone; rows are split by the theme's border colour, which works on light and dark.

**Honda Spacy shows a boat (investigated on staging, read only).** Its saved kind is Boat: staging's audit trail (row 913) shows it was created that way on 11 Nov 2026 at 13:06 UTC by a signed-in person, with make Honda, model Spacy, no engine size and no transmission, and never changed since (its five later changes are manual-order moves). It was created between commit `aedbb20` (19:48 +07, a motorbike needed an engine size and a transmission) and `2154111` (20:55 +07): a motorbike without those couldn't be saved then, and Boat could. The icon code is right: a boat shows a boat, a missing kind shows Other. That rule has been gone since the 13 Nov rework, so nothing in the code needs changing; `rowIcon` in `lib/product-list.ts` now holds the mapping, with tests. **To fix the record:** open Honda Spacy, choose Motorbike and Scooter, Save (not done here: it is staging data).

**Appearance bug (fixed).** On a phone set to dark, Light and Dark did nothing and Match device turned the app light. Cause: the root layout puts `dark` on `<html>` only when the saved choice is Dark, and a script in `<head>` adds it for Match device on a dark phone, on a full page load only. Choosing an appearance re-renders the layout without a reload, and React rewrites `<html>`'s class only when its own server value changes. Match device → Light: the server value was the same (no `dark` either way), so the script's `dark` stayed. Light → Dark: `dark` was already there, so nothing changed on screen. Dark → Match device: the server value lost `dark`, so the app went light on a dark phone. Fix: `components/theme-sync.tsx` sets the class from the choice and the device every time the choice changes, and follows the device while Match device is on. After a reload it was always right.

**Decided here without being asked** (say if any should change)

- **"Needs changes"** (Moto Mangos turned a request down) shows the grey mango with a small red dot, named "Moto Mangos needs changes". The instruction named three states; the old chip had four.
- **The mango is for owners and managers only**, like the chip before it. Staff, mechanics and drivers see no Moto Mangos state.
- **Reorder** opens the whole list in My order: from A–Z or By type, or with a search on, the button goes to the unfiltered list in My order. `?reorder=1` on a filtered or other-sorted list is ignored.
- **The sort is not remembered** between visits (it is in the address only); My order is the default.
- **"Filters (n)" leaves out the chip:** the count is only what is in the Filters panel.
- **The full name** is in a tooltip on the row (desktop) as well as on the product page.
- **The kind tag** shows on wide screens on both lists (Fleet showed categories only before).
- **Unchanged:** "Showing 11 of 15" on the Vehicles tab counts the shop's products on all tabs, as before.

**After the owner's click-through (14 Nov 2026, second round).** All eight checks passed; three changes:

- **Back link returns to where you came from.** A product page opened from Fleet says "‹ Fleet" and returns to Fleet with the same search, chips, sort, the lines that were open, and the scroll position; from the Products list it says "‹ Products" and returns there as it was. Opened any other way: "‹ Products", to the Products list. The list's address travels in `?back=`; `backTarget` in `lib/product-list.ts` accepts only this shop's `/fleet` or `/products` (with its query), and anything else (another site, `//host`, another shop, another page, a fragment, over 4,000 characters) falls back to Products. The product page's tabs and "Duplicate" keep it, and so does the "Add vehicle" page opened from a Fleet line. `components/fleet/list-return.tsx` adds the opened lines (`open=`) on a plain click and keeps the scroll position for the browser tab (session storage; without it, the list opens at the top).
- **"Add vehicle"** is a solid brand-colour button with its + icon, 44 px tall: the only solid button in an opened line.
- **Fleet groups:** a product's line and its vehicles share one background; the next group has the other shade, by turns (`--group-alt`: #ececee light, #2b2b30 dark; neutral greys, not brown). Vehicles sit inset under their product, with a 2 px brand-colour line down the left and slightly smaller text. Lines stay one height; Reorder mode and the drag-handle spot are unchanged. The Products list keeps one background.

**Decided here without being asked (second round):**

- Only lines someone opened go in `open=`; lines open anyway (a search, a filter, 12 lines or fewer) are not listed, which keeps the address short. A line someone closed among those opens again on return.
- The scroll position is kept per browser tab, not in the address.
- The "Add vehicle" page's back link returns to the list too (Fleet otherwise, as before). The product page's own "Add vehicle" (Units tab) and the Stock tab's link to Product details are unchanged.
- A link opened in a new tab (Ctrl or Cmd click) still carries the list's search, chips and sort, without the opened lines.
- The accent line is the brand colour at 60%, also down the "No vehicles yet" note and the "Add vehicle" strip, so the whole group reads as one.
- `BackLink` gained a `data-back` marker for tests.

**Tests**

- Unit: `lib/product-list.test.ts` (sort, By type, chips, the row icon including the Spacy case, the mango) and `isDarkTheme` in `lib/preferences.test.ts`.
- Browser (375 px and 1280 px): `e2e/lists-mobile.spec.ts`: rows two lines and equal height on Fleet and Products, long names and year ranges on one line (cut short on a phone), the icon by saved kind, the mango and its name, tags hidden on a phone, no alternating shading, "Add vehicle" inside the opened line, Reorder mode, the sort, the chips with the search, the appearance on a dark and a light device and after reloads, and screenshots of Fleet and the three Products tabs in light and dark (attached to the run). Updated: `fleet.spec.ts`, `products.spec.ts` and `products-stage-b.spec.ts` (the mango instead of the chip, chips instead of the dropdowns, Reorder mode for the manual order).
- **Run locally (14 Nov 2026):** typecheck, lint and 189 unit tests pass. The browser suite on a local production build: everything this branch touches passes at both widths. Two Stock tab tests (`stock: staff mark helmets…`, `tracked gear…`) fail locally only because the shared local database had another branch's migration applied (`20261114000100_platform_gear_stock_rework`, from `platform/gear-stock-rework`); this branch has no migration and doesn't touch that tab. `print stickers` failed once of three runs (the page is unchanged here). CI, which builds its database from this branch, is the check.
- **After merging `main` with PR 18 (14 Nov 2026):** conflicts only in this file, the Thai review file (kept both sections) and a test's header comment. Typecheck, lint, unit tests (202 + 206 + 86) and database tests (251) pass. The full browser suite: 92 passed, 3 skipped, 1 failed: the Fleet test's "kind=car shows nothing" step, because another test adds a temporary car to the same shop meanwhile. The step now checks that the shop's motorbikes are filtered out instead; it passed 4 of 4. The two Stock tab failures noted above are gone (the local database and the branch now agree).
- **Second round, run locally (14 Nov 2026):** typecheck, lint, unit tests and the Fleet, Products and lists browser specs pass at 375 and 1280 px (61 tests). New: `lib/product-list.test.ts` (back target, `withBack`, `open=`); `e2e/lists-mobile.spec.ts` (group shades alternate and are neutral, vehicles inset with the line, Add vehicle solid and 44 px, back link from Fleet with sort, opened line and scroll, through the tabs and Duplicate, from "Add vehicle", from the Products list, and the fallback for odd addresses); screenshots now include Fleet with its lines open. Older tests now allow `?back=` on a product's address.
- **Working note:** this branch was built in its own worktree (`.claude/worktrees/lists-mobile-polish`) because another session was editing the main checkout at the same time.

## Products, stage B (branch `platform/products-stage-b`, 13 Nov 2026)

General products: rental gear, items for sale, services. Built to `docs/products-redesign.md` §5.7 with the owner's twelve confirmations of 13 Nov 2026 (decision 21 there). Platform only: nothing in `apps/marketplace`. On staging; **not on live**. `docs/platform/SPEC.md` does not have this yet (the owner maintains it).

**What changed**

- **One new migration, `20261113000300_platform_products_stage_b`.** The Stage A migration is untouched. It adds: unit rules per type; the unit status `lost`; `products_general_fields_check` (a general product stores no buffers and no deposit); the stock functions; the two lock helpers; the table `stock_movements`; `products.sort_position` with `move_product()` and `reset_product_order()`; and `change_listing_entry()` and `disconnect_listing()`. Details in `docs/products-redesign.md` §5.7 "As built".
- **Create page:** "New product" opens with two choices, Vehicle and General. Vehicle is the form as it was. General asks for the type (Rental gear, Item for sale, Service or extra), a name and a description; gear and items for sale get a quantity per location, a service none. No kind, licence class, minimum age, buffers or deposit on it.
- **Products list:** All, Vehicles and General tabs. A general row shows its type and stock ("18 in stock, 2 lost"; a dash for a service), with the same edit pencil and tag area as every other line. The kind, category and Moto Mangos filters are on All and Vehicles only.
- **General product page:** Details, Stock and History. Stock is the quantity per location. "Change quantity": owners and managers. "Mark damaged" and "Back in use": owners, managers, staff and mechanics. "Mark lost": owners, managers and staff; a mechanic is refused. "Found, back in use" and "Write off" for a lost unit: owners and managers (first built as "Back in stock" and "Remove for good"; renamed in the second round, below). Tracked gear ("Track each unit on its own") shows one line per unit with an optional label and the same actions on the line. An item for sale shows what is on hand and its stock history. A service has Details and History only.
- **Moto Mangos panel:** a product on an approved list entry has "Change model" (the same Make, then Model dropdowns and a Select button) and "Disconnect" (asks first; switches the listing off and clears the entry). Owners and managers only; both audited and in the product's History.
- **Manual order, step one:** one order per shop, shared by Fleet and the Products list. "Move up" and "Move down" on each line, "Reset to A–Z" (asks first) above the list while the shop has its own order. A to Z by default; a new product goes to the bottom of a custom order; owners and managers only, everyone else sees the saved order; the buttons are gone while a search or filter is on. General products take part. No dragging: proposed as a follow-up in `docs/products-redesign.md` §5.8 (dnd-kit; the library needs the owner's approval).
- **Wording:** 123 new texts in English and Thai (the second round changed or added 24 and removed 8); the Thai ones are listed in `docs/platform/thai-review-products.md` under "Stage B" for Korn or BSR's admin. `Products.type.service` changed from "Service" to "Service or extra".

**Existing bookings made through Moto Mangos, when a model is changed or disconnected: left exactly as they are.** Neither function touches a vehicle or a block, so a booked vehicle stays booked for its dates. The panel says how many bookings on the product's vehicles have not ended, and the Disconnect confirmation says they stay. Refusing while bookings exist was the other choice; it would stop a shop coming off Moto Mangos while one booking was outstanding. Orders don't exist until Phase 3, so this is tested with hand-made booking blocks. **To carry into Phase 3:** an order keeps its own copy of what the customer booked (make, model, years), because the product may point at another list entry, or none, by pickup day.

**Decided here without being asked** (say if any should change)

- **A mechanic may mark gear damaged.** The instruction lists "Mark damaged" for owners, managers and staff and says a mechanic is refused on lost. The design's table (§4.2) and the database's downtime rule let a mechanic mark damage, so only "Mark lost" is kept from mechanics. One line in `lib/roles.ts` and one in each function if it should be staff only.
- **"Lost" is on screen for gear only.** The database takes the status for any unit; a vehicle's status control is unchanged in this stage.
- **Disconnect** also clears the make, model, engine size and transmission that were copied from the list entry, sets the listing quantities to zero, and is refused while a request for the product is still waiting for review. **Change model** keeps the listing switch and its quantities.
- **A general product stores no deposit either** (the instruction named buffers). The deposit is per vehicle in the design.
- **Limits:** 1,000 units of one gear product in one location; 100,000 of an item for sale.
- **Lowering a quantity** removes free units, unlabelled ones first, and refuses with the lowest quantity it could reach ("2 units are damaged or booked, so the quantity can't go below 2").
- **Deleting:** a gear product goes once its quantity is 0 and no lost unit is left; an item for sale once nothing is on hand (its stock history goes with it).
- **"Mark damaged" can take a "back in use on" time**, and there is a "Back in use" action to undo it. Damage is stored as downtime, as for a vehicle.
- **The first move saves the whole shop's order** as it is on screen, with the one change. On Fleet, which shows vehicles only, a move passes over any general product that sits between two lines.
- **Tabs are views, not filters:** the order can be changed on All, Vehicles and General. A search or any filter turns the buttons off.
- **A to Z is now the same on both lists** (numbers in order, case ignored). The Products list sorted slightly differently before ("PCX 10" came before "PCX 2").
- **A service, for someone who doesn't set the shop up,** shows its description and "You can view this product but not change it."
- **No "Duplicate" on a general product**, and **no demo general products in the seed**: the click-through adds them.
- **Not built, though the design mentions it:** a `sku` column for items for sale (§5.5), and categories for gear (§1.2). Neither was in the confirmations.
- **Names:** the migration is `platform_products_stage_b` (the design said `platform_gear_units`; it now carries the order and the Moto Mangos functions too). `set_quantity_out()` became `mark_units_damaged()` and `mark_units_repaired()`.

**Stage A's tests**

- Stage A's browser tests (`e2e/products.spec.ts`, `e2e/fleet.spec.ts` and the rest) and unit tests are unchanged and pass.
- Stage A's database tests are unchanged and pass, with one file touched: `tests/db/tenant-isolation.test.ts`. That harness fails by design until a new table has a fixture, so `stock_movements` got its fixture, payload and change, and the table list one more name. The fixture needs a second product per shop (an item for sale), so one existing assertion, "still shows members their own tenant", now compares the distinct shop ids it sees instead of the exact list. Nothing else in it changed.
- `tests/db/default-grants.test.ts` gained a block, as asked: `stock_movements` is select and insert for members and nothing for signed-out visitors, and each of the 21 new functions is listed with who may run it.
- **The loosened assertion still catches a leak, checked by opening one.** On the local database, a policy letting any signed-in user read every row was added to `products`, then `units`, then `stock_movements`, and `product_stock()` was made to skip row-level security, one at a time. Each made tests fail (7, 8, 6 and 2 of the 67 in the two files), "still shows members their own tenant" among them for products and units; with the leaks removed all 67 pass.
- Two of Stage A's database tests shaped the migration: "a unit can't claim a type its product doesn't have" expects the foreign key's refusal, so the gear half of the unit rule is a trigger that runs after the keys (`units_gear_fields`), not a check; and "nothing is named after models" is why the function is `change_listing_entry`.

**Tests (all passing locally, 13 Nov 2026)**

- Database: 227, unchanged by the second round (185 before; 40 new in `products-stage-b.test.ts`, 2 in `default-grants.test.ts`). Run on a database built from scratch with all 56 migrations, and again on one migrated from Stage A with demo data. New: unit rules per type; quantity up and down by role; the refusal when units are blocked; damaged and lost by role; restore and remove; the ledger (append-only, never below zero, who did it); the manual order (role, per-shop isolation, persistence, new at the bottom, reset); change model and disconnect (role, isolation, audit, bookings untouched); another shop refused everywhere; and the stock ledger and stock counts shop against shop for every role, reading and writing (owner's request, 13 Nov). Races: twelve writers, six lowering a quantity while six block units, three rounds; two people setting different quantities at once; twelve staff marking the last free helmet damaged.
- Unit: platform 175 (145 before; 30 new in `lib/general-products.test.ts`, 8 of them in the second round), marketplace 202, core 86.
- Playwright: 81 passed at 375 px and 1280 px, 3 skipped (the two timing measurements, and the desktop twin of the manual-order test). New, at both widths: Vehicle or General and one product of each general type; the three list tabs; staff mark 2 damaged and 1 lost, a mechanic isn't offered "Mark lost", a driver nothing, the owner confirms the loss; tracked gear with labels; Change model and Disconnect; the manual order on the Products list and on Fleet, kept after a reload, new product at the bottom, off under a search, read-only for staff, Reset to A–Z.
- `npm run typecheck && npm run lint && npm test` from the root: clean.

**Second round, after the owner's click-through of PR 17 (14 Nov 2026)**

Everything passed except the Stock tab, where the owner could not tell how "Remove for good" and "Back in use" related. Changed, wording and layout only:

- **Three states, each under its own heading** with its count and one line of help: In use, Damaged, Lost. The actions that belong to a state sit under its heading; Damaged and Lost appear once something is in them. Tracked gear lists each unit under the heading of the state it is in.
- **Labels.** Damaged: "Back in use". Lost: "Found, back in use" (was "Back in stock") and "Write off" (was "Remove for good"). The owner's suggested wording was used as given.
- **Help lines.** "In use: available to rent. Mark a unit damaged while it is cleaned or repaired, or lost if it is missing." "Damaged: not available to rent, but still counted in your stock. Mark it back in use when it is ready." "Lost: not available to rent and not counted in your stock. Mark it found to put it back in use, or write it off to remove it permanently."
- **"Write off" asks first:** "Write off? This cannot be undone. The unit leaves this product's stock counts for good and can't be marked found again. The History keeps a record."
- **History uses the buttons' words**: "marked 2 damaged", "put 2 back in use", "marked 1 lost", "marked 1 found, back in use", "wrote off 1"; and for tracked gear one line per unit ("wrote off unit GoPro 3").
- **Permissions: exactly as they were. Database: not changed.** No migration, nothing pushed to staging. Function names and audit action names are as built; only the words shown changed.

What the round found and fixed beside the wording:

- **A tracked unit that was written off had no line left in History.** Its row is deleted, and History looked units up by the rows that exist. History now reads a tracked product's unit lines from the audit trail by product, so a written-off unit keeps its lines and its label. The same change puts "Mark damaged" and "Back in use" on a tracked unit into History, which were not shown before.
- **A screen-reader fault introduced and caught in this round:** the Damaged and Lost headings shared an id with a field below them, so each part was announced as "2" or "1". The browser test that looks parts up by name failed on it; the ids are now distinct.

Decided here without being asked:

- **"Mark lost" stays under In use for counted gear** and takes a damaged unit only when no other is free, as before. For tracked gear it is also on a damaged unit's own line.
- **The unit's state chip on a tracked line reads "In use"** (was "Available"), to match the heading.
- **The confirmation says the unit "leaves this product's stock counts"**: a lost unit is already out of "in stock", so what it leaves is the "lost" count. Say if the sentence should name that.
- **Thai for "Write off" is ตัดจำหน่าย**, the accounting term. It is flagged in the Thai review file as the word to check first.

Tests in this round: 8 new unit tests (the labels, the three help lines, the confirmation, History's words, and tracked-unit history from audit rows); the two Stock browser tests rewritten around the three states, checking each heading, its help line, exactly which buttons sit under it for each role, the confirmation text, and History. Docker Desktop was not running at the start of the day; it was started and the local database rebuilt from scratch (56 migrations) and seeded before the runs.

**Demo data carried across.** A database at Stage A (55 migrations) was seeded with the three demo shops, given two listed products and three downtime blocks, and migrated. Per shop, before and after: products 5 / 11 / 0, vehicles 150 / 20 / 0, year bands 15, listed 2, blocks 3, renewals 8, purchase records 20, audit rows 177 / 86 / 5, and checksums over every product (id, name, make, model, list entry, categories, listing, type, tracking, buffers, deposit, retired), every vehicle (id, product, plate, status, type, odometer, frame, year) and every block: identical. All 16 products are still vehicle / unit and all 170 units vehicle units.

**On staging, not on live (13 Nov 2026).** Staging records 56 of 56. Live stays at 53 of 53 and gets PR 13's, Stage A's and this migration only from `main`, by the runbook, after stage C.

- Pushed from this branch on the owner's instruction with `supabase db push --db-url`, after a dry run that listed exactly one pending migration (`20261113000300`).
- Staging's data came through unchanged: the same counts and checksums before and after (big-fleet 9 products and 150 vehicles, bsr 20 and 26, saigon-scooters none; year bands, listings, blocks, renewals, purchase records and audit rows the same). All 29 products are vehicle / unit and all 176 units vehicle units.
- **Staging matches a fresh build:** its `platform` and `platform_private` schemas, dumped with their grants, are line for line identical to a database built from the migration files (3,655 lines each).
- The demo seed was not re-run: it did not change.
- Until this PR merges, the platform site's main deploy runs Stage A's code against staging. That works: the migration only adds to what Stage A reads.

**Not truly tested**

- The full browser suite ran on a local production build with a local database, and in CI; not against the Netlify preview.
- A real phone: phone width in a desktop browser only. Thai wording: key and placeholder parity only.
- Anything that needs an order: a booking made through Moto Mangos is a hand-made block here.
- The live push: not done, by instruction.

**Found on the way**

- Ports 3300 and 3310, which the browser tests and an earlier session used, were held by servers from other checkouts. The tests ran against this checkout's own server on port 3320.
- One write of `messages/en.json` failed once with "Invalid argument" (the folder is in OneDrive) and worked on the second try. Both files were checked afterwards.

**Next:** the owner's click-through of the preview; then stage C (`product_listings` and the Moto Mangos tab), and dragging (§5.8) if the library is approved. (Dragging was approved and built on 14 Nov 2026: see "Dragging to reorder" above.)

## Products, stage A (branch `platform/products-stage-a`, 13 Nov 2026)

The first build stage of the products redesign. The design and the owner's decisions are in `docs/products-redesign.md` (PR #15, docs only). Platform only: nothing in `apps/marketplace`, nothing pushed to staging or live. `docs/platform/SPEC.md` does not have this yet (the owner maintains it).

**What changed**

- **`platform.models` is `platform.products`** (migration `20261113000200_platform_products`), with `units.model_id` → `product_id` and `model_year_bands` → `product_year_bands`, and their constraints, indexes, triggers, policies and trigger functions renamed to match. PR 13's migration (`20261113000100`) is untouched.
- **A product has a `type`** (vehicle, gear, sale_item, service) **and a `tracking` mode** (unit, bulk, consumable, none). Only the pairs that make sense are accepted, the type can never change, and every existing row is a vehicle tracked by unit. Make, model and kind are required for a vehicle and must be empty for anything else (`products_vehicle_fields_check`), so those three columns are no longer NOT NULL.
- **A unit carries its product's type** (`units.product_type`), kept equal by a composite foreign key. Only vehicles and gear can have units.
- **Functions re-created: ten, not the fifteen the design guessed.** Read from the database, these name the old table or column in their bodies: `products_guard`, `products_retire_guard`, `products_withdraw_request`, `units_clamp_product_counts`, `units_product_not_retired`, `tenants_lock_currency`, `currency_locked`, `import_fleet`, `review_catalog_request`, `submit_product_to_catalog`. Two more were only renamed (`products_keep_catalog_outcome`, `products_default_category`). `units_guard`, `unit_blocks_guard`, `catalog_requests` and the reminder queue never named the table and are unchanged.
- **`submit_model_to_catalog(p_model_id)` is `submit_product_to_catalog(p_product_id)`**: dropped and created again (a parameter name can't be changed in place), with its grant restated. `import_fleet()` reads `product_id` from each unit and answers `{"products": n, "units": n}`.
- **Audit rows written before today were relabelled** from entity `models` to `products` (and `model_year_bands` to `product_year_bands`), so a product's history is found in one place. Nothing else in those rows changed. Say if the old label should have been kept.
- **Grants:** no new table. The renamed tables keep their grants; the migration restates them under the new names, because `default-grants.test.ts` looks for each reachable table's grant by name.
- **Screens.** New **Products** list (`/[tenant]/products`: one row per product with type, kind, categories, vehicles in the fleet and the Moto Mangos chip; search and filters in the address). The product page has three tabs: **Details** (the form, the Moto Mangos panel, retire and delete), **Units** (its vehicles, "Add vehicle", year bands) and **History**. **Fleet** keeps the vehicle-unit list, the unit page, stickers and import. "Products" is in the menu before "Fleet", for every role.
- **The create form is a kind and a name** (second round, below). The first version of this stage had one make-and-model type-ahead here; the owner's click-through removed it. The linked dropdowns, "Manually enter" and "Choose from the list instead" are gone either way.
- **History tab** (owners and managers): who changed what on the product, its vehicles and its year bands, newest first, the latest 100. It is the first screen that shows the audit trail to a shop.
- **Old addresses redirect:** `/fleet/models/[id]` and `/fleet/models/new`; `/fleet/units/new?model=` still works beside `?product=`.
- **Wording:** "product" in place of "make & model" and "model"; "Add vehicle" in place of "Add to inventory" and "Add product to inventory" (the owner chose those two names on 13 Nov, before the redesign: say if "Add vehicle" should go back). Thai uses สินค้า, provisional; every new or changed Thai line is in `docs/platform/thai-review-products.md` for Korn or BSR's admin.
- **Kept from the fleet rework:** categories (several per product, required for motorbikes and cars), retire and restore, the delete rules, the rejected-model flow with its two next steps, the Moto Mangos tip on the create form and the panel on the product page.

**Second round, after the owner's click-through (13 Nov 2026)**

Stage A passed except for the create form. Changed on the owner's instruction:

- **Create form:** headed "Product details". The kind ("What kind of product is it?"), one line for the product name (placeholder "e.g. Honda PCX 160", required), then categories and the rest. The type-ahead and the make, model, engine size and transmission inputs are gone from it.
- **Names are unique ignoring case and all spacing** (`products_name_idx` now on the name with every space removed, in lower case; before, lower case and trimmed only). "Honda PCX 160" and "honda pcx160" are one name.
- **Make, model, engine size and transmission stay as columns, nullable.** Migrated demo data keeps its values. A motorbike no longer needs engine size and transmission to be saved: `products_required_specs_check` (from `20261111000500`, which is on live and so can't be edited) is dropped by the Stage A migration. A make and a model come together or not at all.
- **Moto Mangos panel:** sending a motorbike for review now asks for make, model, engine size and transmission at that moment, all four required, with the model years and note as before. The make and model start from the product's name; a rejected product's form holds what was sent before. `submit_product_to_catalog()` takes the four with the request and saves them on the product and the request in one transaction; without all four it answers `specs_required` and saves nothing. "Did you mean" suggests list entries from the name until the product has a make. Choosing an approved model from the list, the rejected-model buttons and the listing switch work as before; "Edit and send again" now opens the review form (`#send-for-review`).
- **On a list entry, or waiting on one, the kind is fixed**: the Details form shows the name and categories, not the kind chips (the database already kept the entry's kind).
- **Tip on the create form:** one text for motorbikes, saying the model is chosen or sent for review from the product page. It no longer speaks of a list on this form.
- **Off-road has Dirt bike** beside ATV and UTV (`dirt_bike`; Thai รถวิบาก, for approval). The motorbike category "Off-road" is unchanged.
- **The Stage A migration was amended in place** (not on `main` or live), on the owner's instruction: the vehicle-fields check, the dropped specs check, the two indexes and the submit function. Nothing from an earlier migration was edited.
- **Staging, by hand, exactly this:** in one transaction, `products_vehicle_fields_check` was dropped and re-added with the new rule; `products_required_specs_check` was dropped; `products_own_make_model_idx` and `products_name_idx` were dropped and re-created; `submit_product_to_catalog` (5 arguments) was dropped and the 9-argument one created with its grant. The statements were cut from the migration file itself. The migration stays recorded as applied (55 of 55). This differs from earlier rounds, where a migration was taken back whole and pushed again: taking back the rename of every fleet table was the larger risk, and the result is the same. Checked: staging's `platform` and `platform_private` schemas, dumped with their grants, are line for line identical to a database built fresh from the amended migration (1,622 lines each); staging's data counts and checksums are identical before and after; no duplicate names stood in the way. The demo seed was re-run: nothing added. Live is untouched.
- **Left as it was:** the CSV import still takes `make` and `model` per row and, for a motorbike that isn't on the list, still asks for `cc` and `transmission`. It is the bulk path and was not part of this change; say if it should take a name only too. The unit form still has a Make dropdown above the Product one; a product with no make is chosen from the Product dropdown directly.
- **docs/products-redesign.md** (merged with PR #15, brought in from `main`): decision 3 (the type-ahead) is marked superseded by new decision 17; the create-form and type-ahead paragraphs are rewritten; decision 18 and §5.7 record the Stage B direction and plan (not started).

**Third round, after the owner's second click-through (13 Nov 2026)**

- **The "Vespa GTX300" report** (sent to Moto Mangos without seeing the details form). Staging's audit trail shows the product was created with a name only at 05:32 UTC and sent at 05:39 with make Vespa, model GTX300, 300 cc and automatic: the engine size and transmission can only have come from the review form, so the form was on screen and was filled in. It sat open inside the panel with the make and model already filled from the name and the button reading "Switch on and send for review", which did not read as a separate step. Fixed by the new panel order below: the form is closed until "Don't see your bike above?" is opened, and nothing can be sent before that. Browser test: the send button and the year field are hidden, and "Sent" never shows, until the line is opened; the server refuses a request without all five details.
- **Review form: "Year of your bike"**, one required year, beside make, model, engine size and transmission. The shop no longer enters a year range. `submit_product_to_catalog()` takes `p_year` in place of `p_year_from` and `p_year_to` and refuses without it; the request is stored with that year as both ends of its range. **The range is set at approval**: `review_catalog_request()` takes `p_year_from` and `p_year_to` (left out, the bike's year stands), and the Moto Mangos admin page shows "The shop's own bike is a 2023" with first and last model year to set before approving. No table changed: `public.bike_catalog` already had both year columns.
- **Moto Mangos panel, top to bottom:** the logo; "List it on Moto Mangos"; one picker, "Select your make and model from the list" (the approved list, A to Z, with years); "Don't see your bike above? Send us the details and we'll get it added", which opens the review form; then "Listing": the switch and the instant, request and ready-now counts, disabled with a line saying why until the product is on an approved entry (a model selected, or a request approved).
- **Buffers are typed in hours**, decimals allowed ("0.5", "1,5"), up to 168; stored in minutes as before (`buffer_before_minutes`, `buffer_after_minutes`: no migration). What was saved in minutes reads back to the nearest hundredth of an hour.
- **Retire product and Delete product** are the last things on the product page.
- **No make or model on the platform's screens.** Removed: the make and model line under a product's name, the engine size and transmission beside it, the Make dropdown on Add vehicle and on stickers (each is one Product dropdown, A to Z by name), the make, engine-size and transmission filters, group-by and sort on Fleet, the make and model search on Products (it searches the name), the "Make" line on a vehicle's page, the list of makes and models on the import page, and make, model, engine size, transmission and list entry in a product's History. A product without a make shows nothing in its place. "Model year" on a vehicle reads "Year". The only place the five are asked is the Moto Mangos review form; the database columns stay, nullable.
- **CSV import takes a product name per row** (`product`, required): a name the shop has puts the vehicle on that product, ignoring case and spacing; a new name creates the product, with `vehicle_type` (blank is motorbike) and `category` (required for a motorbike or a car). No make, model, cc or transmission column; `model_year` is `year`; `name` is gone. The page tells the shop to put the make, model and years in the name or description if it wants them. `import_fleet()` in the database is unchanged: it simply receives no make or model.
- **Fleet is one line per product**, A to Z by name, no group headings: the product's name, "N vehicles · M available", "Open product" and "Add vehicle". A line opens to its vehicles. One search box finds a product by name or a vehicle by plate, frame or engine number. Filters: show, product, kind, category, status, location (with more than one), year. A retired product is not in the product dropdown.
- **Create-form placeholder:** "e.g. Honda CB500X 2022-2024".
- **Duplicate** on the product page opens the create form with the product's kind, categories, description, online-booking tick, buffers, deposit, minimum age and licence class, and its name filled in and selected. It copies no vehicles and no Moto Mangos listing. Saved under the same name it is refused, as any duplicate name is.
- **The Stage A migration was amended in place again** (not on `main` or live): only the two functions above. **Staging, by hand, in one transaction, exactly this:** `review_catalog_request(uuid, boolean, text, uuid)` dropped and the six-argument one created with its grant; `submit_product_to_catalog` (nine arguments) dropped and the eight-argument one created with its grant. Texts cut from the migration file. Afterwards staging's `platform` and `platform_private` schemas with their grants are line for line identical to a fresh build (1,628 lines each), its data counts and checksums unchanged, the migration still recorded as applied (55 of 55), the demo seed re-run with nothing added. Live untouched.

Decided here without being asked (say if any should change):

- **"Did you mean" is gone** from the panel. The owner's order has one picker and one review form; a third way to choose would have sat between them.
- **The listing counts moved** from the Details form into the panel's "Listing" part, with the switch. They were the "listing settings" the owner placed there.
- **The year-band panel is gone from the product page.** Fleet no longer splits a product by year band, so the setting had nothing to act on. The table and its data are kept.
- **Fleet lines start closed** when more than 12 vehicles would show, and open when a search or filter is on. The Moto Mangos chip is on the Products list only. The remembered last view (a cookie) is gone with group and sort.
- **"Available"** is an active vehicle that no block (downtime, later a booking) holds at this moment.
- **A new product from the CSV needs its kind and category** in the row, because the name alone can't say what it is.
- **The demo seed** (`scripts/demo/bsr-fleet.csv`) is in the new shape. The seed then puts each demo product on the Moto Mangos list entry its name starts with, as a shop would with the picker, so the demo still shows listed-ready products.
- **A product's page shows no make or model even when it is on a list entry.** The panel's line "On the Moto Mangos list as Honda Forza 350 (2023)" is the one place it is named.

Still depending on make and model, and left alone (nothing a shop sees):

- `products_guard` copies make, model, engine size and transmission from the list entry onto a product put on it; `review_catalog_request` on reject keeps a product linked if the shop has another of its own with the same make and model; `products_own_make_model_idx` still stops two own products with the same make and model where both have one. All three only act on products that have been through the Moto Mangos panel.
- Staging and demo products keep the values they had.
- `lib/catalog-match.ts` (used by the Moto Mangos admin page to offer merge targets), and `ownModelSchema` and `exactPresets` with their unit tests, are no longer used by any shop screen. Kept; removable in a tidy-up.
- The marketplace adapter switch (3M) will read a listed product's make, model and specs through its list entry, as planned.

**Fourth round, after the owner's third click-through (13 Nov 2026)**

Items 3 to 7 of the third round passed. Changed now (no migration and nothing on staging needed changing this round):

- **The Moto Mangos panel shows for motorcycles only**: the kind Motorbike, with any of its categories (Scooter, Touring, Adventure, Sport, Classic, Off-road). It is hidden, not greyed, for the Off-road kind (ATV, UTV, Dirt bike), Car, Boat or jet ski and Other; the product form then takes the page's width. The tip on the create form and the Moto Mangos chip follow the same rule, as before. **No listed product can lose its panel:** a product is listed only on an approved list entry, an entry is always a motorbike, and the database keeps a product's kind equal to its entry's, so a product on the list is always a Motorbike. Checked on staging: 0 products that are not motorbikes are listed or on a list entry, and 0 list entries are not motorbikes. Nothing had to be changed.
- **Listing texts.** "Set bike quantities per booking type", then three lines, each with its field: Instant units ("Future bookings that receive instant approval"), Request units ("Future bookings that require your approval"), Walk-ins ("Bookings that are ready for immediate pickup today (overrides the lead time)"). The old sentence is gone. The field was labelled "Ready for walk-ins now".
- **The list picker is two dropdowns**: Make, then Model with the years it covers, the second filtered by the first and disabled until a make is chosen. Its legend is still "Select your make and model from the list"; the button reads "Select". This is the Moto Mangos list only; the rest of the platform still has no make or model.
- **Delete only, and only when empty.** "Retire product" is gone from the product page. "Delete product" is always there, last on the page. With any vehicle left, whatever its status, it shows a pop-up, "This product still has vehicles. Remove all its vehicles first.", and does nothing. **The database already refused this** and still does: a vehicle points at its product (`units_tenant_id_product_id_type_fkey`), so a delete with any vehicle left fails for everyone, the service role included; the server turns that refusal into the same sentence. No new rule was needed, so no migration change. The retired status stays in the database (`products.retired_at` and its rules), and a product that is already retired still shows its "Retired" note with "Restore product", so it is not stuck.
- **Fleet lines carry the same tags as the Products list**: Retired, the Moto Mangos chip (owners and managers; motorcycles), and the categories. One shared component draws both.
- **The edit pencil** replaces "Open product" on Fleet and is added beside the title on the Products list. It is a link named "Edit product: <name>", 44 px square, with a focus ring. On the Products list the title is also a link to the product; the whole row is no longer one link.

Can a product be undeletable? Today, no: no vehicle has bookings yet, so every vehicle can be deleted and then its product. From Phase 3, a vehicle with bookings can't be deleted (past orders need it), so its product can't be either until the planned "Remove for good" step exists. The pop-up says the same sentence in that case; it does not yet say that a vehicle with bookings can only be retired. That wording belongs with Phase 3.

Decided here without being asked:

- A product that is already retired keeps "Restore product" (there is no other way back from that state on screen).
- The pop-up is the browser's own message box, like the confirmations already used on these pages.
- The retired-product browser steps (retire, see it under "Retired", restore) are gone with the button. The rules are still tested in the database and unit tests.

**Not built: manual order (drag to reorder, item 7).** The owner asked to be told before building if it looked risky or too big for this PR. It is both, for one part: long-press and hold-and-drag on lines that are also buttons (a Fleet line opens on a tap and holds links), working alike on phone and desktop, with a browser test for touch dragging that doesn't flake. The repo has no drag library, and adding one needs the owner's say (root CLAUDE.md). Proposed split: first the dependable part (a `sort_position` on the product, one function to move a product or reset to A–Z, owner and manager only, both lists reading the one order, "Move up" and "Move down" on each line, "Reset to A–Z", new products at the bottom, off while a search or filter is on), with its database and browser tests; then dragging on top of that, either hand-written or with a small library the owner approves. Waiting on the owner's choice.

**Demo data carried across.** A database built at `main` (54 migrations) was seeded with the three demo shops, given two listed products and three downtime blocks, and migrated. Per shop, before and after: products 5 / 11 / 0, vehicles 150 / 20 / 0, year bands 15, listed 2, blocks 3, renewals 8, purchase records 20, audit rows 174 / 89 / 5, and checksums over every product's id, name, make, model, list entry, categories and listing, and every vehicle's id, product, plate and status: identical. All 16 products came out as vehicle / unit and all 170 units as vehicle units.

**Decisions and notes**

- Existing database tests whose assertions changed, not just a name: a vehicle without a kind (or with a make and no model) now fails `products_vehicle_fields_check` where a missing make failed NOT NULL; and "a motorbike needs engine size and transmission" became "specs are optional on a product", because the owner changed that rule.
- TypeScript names inside the app (`getModel`, `saveModel`, `FleetModel` and the like) were left: they are internal, and renaming them would have doubled the diff with no change a user or the database sees. The `Fleet.model.*` message keys kept their key names for the same reason; their texts say "product".
- The Moto Mangos listing fields (instant, request and ready-now counts, the switch) are still on the product and on the Details tab. They move to `product_listings` and their own tab in stage C.
- The deposit is still on the product and readable by every member, as before. It moves to `product_pricing` in stage D, where mechanics and drivers stop seeing prices.
- This worktree runs its own local Supabase (`Bike_Booking_products_a`, ports 563xx) so it does not disturb the other two. Its `supabase/config.toml` change is local only (`git update-index --skip-worktree`).

**Tests (all passing locally, 13 Nov 2026)**

- Database: 185 (fourth round: a product with any vehicle left, whatever its status, can't be deleted by anyone, the service role included; a retired product with a retired vehicle is no exception; it goes once its last vehicle is gone, for owners and managers only; another shop can't delete it). Run on a database rebuilt from scratch with all 55 migrations.
- Unit: platform 145, marketplace 202, core 86.
- Playwright: 72 passed at 375 px and 1280 px, 2 skipped (the timing measurement). Fourth round: no panel for a car, a boat or a dirt bike; the two-dropdown picker; the new listing texts; the delete pop-up with a retired vehicle left; the pencil's name, size and focus; the tags on a Fleet line.
- `npm run typecheck && npm run lint && npm test` from the root: clean.

**On staging, not on live (13 Nov 2026).** PR 13's migration (`20261113000100_platform_fleet_rework`) and PR 16's (`20261113000200_platform_products`) are both on staging: staging records 55 of 55. **Neither is on live**, which stays at 53 of 53; live gets them only from `main`, by the runbook, after stage C.

- Pushed from this branch on the owner's instruction with `supabase db push --db-url` after a dry run that listed exactly one pending migration (`20261113000200`); staging already had PR 13's.
- Staging's data came through unchanged: per shop, the same counts and checksums before and after (big-fleet 9 products and 150 vehicles, bsr 18 and 26, saigon-scooters none; year bands, listings, blocks, renewals, purchase records and audit rows the same). All 27 products are vehicle / unit and all 176 units vehicle units; no function is left naming `models`; the reminder queue function runs.
- The demo seed was re-run on staging (`npm run seed:staging`): everything was already there, nothing added.
- PR 16's Netlify preview (`deploy-preview-16--mango-works-platform.netlify.app`) was opened signed in as the BSR demo owner at phone and desktop width: the Products list, the new-product form with its suggestions, a product's Details, Units and History tabs, and Fleet all load. That pass only read; it saved nothing.
- Until PR 16 merges, the platform site's main deploy and any other branch's preview still run the old code against staging and will fail on the fleet pages, because the table they read was renamed.

**Not truly tested**

- The full browser suite was not run against the Netlify preview, only the read-only pass above. The suite ran on a local production build with a local database, and in CI.
- A real phone: phone width in a desktop browser only. Thai wording: key parity only.
- The live push: not done, by instruction. It follows the runbook after stage C.

**Found on the way**

- A product address that isn't an id (`/products/abc`) gave "Something went wrong"; it is "Page not found" now. The old model page had the same fault.
- Port 3300, which the browser tests use, was held by a server from the `Bike Booking-ui-refresh` checkout. A first test run was pointed at it for about two minutes before this was noticed and stopped; it may have left a few test rows in that checkout's local demo database (local only). The tests were then run against this worktree's own server on port 3310.

**Not built here (later stages):** gear, services and items for sale on screen, quantities, the `lost` status (B); the Moto Mangos tab and `product_listings` (C); prices (D).

## Products redesign: design review (branch `docs/products-redesign`, 13 Nov 2026)

Docs only: `docs/products-redesign.md`. No code, no migration, nothing applied to local, staging or live.

- The owner approved a brief to replace "Make & model" and "Add to inventory" with one Products list (four types: vehicle, rental gear, item for sale, service), a Fleet view beside it, and Moto Mangos controls on a product tab. The document is the design for it: tables, availability, pricing, screens, permissions, audit, build stages, tests.
- **Proposed, not decided:** rename `platform.models` to `products` with a type and a tracking mode; store quantity-counted gear as nameless `units` rows so the one exclusion constraint covers it; move the Moto Mangos columns to a new `product_listings` table; pricing as a method on the product plus shareable price templates; extras as products linked to a vehicle product.
- **PR 13's migration (`20261113000100`):** the review recommends keeping it unchanged and building forward with new migrations. It is still not on live; the proposal is to push it with the follow-ups in one go after the first three stages.
- **Second version (13 Nov 2026):** the owner accepted the review's five disagreements and answered its questions; all 16 decisions are in the table at the top of the document and worked into each section. Among them: rename to `products`; one type-ahead of known models on the create form; no preset products and free-text names; one product per size until after the pilot; the instant and request split stays; only owners and managers switch Moto Mangos or change gear quantities, staff mark units lost or damaged, mechanics and drivers see no prices (so prices get their own table, `product_pricing`); lead time is the stricter of shop notice and listing lead time; the order deposit is the sum of each vehicle's; tiered prices come from anchors (1, 7, 14, 21, 30 days) with every filled day editable; สินค้า for "product", provisional.
- **Second round of answers (13 Nov 2026):** items for sale are in the database from stage A, entered with a name and stock from stage B, priced in stage D and sold from Phase 3; the stored "price per day" mode is dropped, with a "same price every day" fill helper in its place; owners, managers and staff may mark a unit lost, mechanics may not; staff see prices and can't change them.
- **Still open for the owner** (§7): only whether BSR's Booqable templates are multipliers or fixed amounts (importer, Phase 10). The spec edits are listed in §8; `docs/platform/SPEC.md` is not changed here.
- **Stage A** (§5.6 of the document) is approved and built on its own branch, `platform/products-stage-a`.
- Found on the way: `apps/platform/CLAUDE.md` says the exclusion constraint is "on allocations/downtime"; it is on `unit_blocks`. Not changed (docs-only review of the design, and the owner keeps that file in step with the spec).

## Fleet rework: Make & model, Add to inventory, kinds and categories (branch `platform/fleet-rework`, 12 Nov 2026)

Owner's request after the click-through: "Add model" and "Add bike" did the same job and read alike. Built to the owner's instruction in chat; `docs/platform/SPEC.md` in the repo does not have this text yet (the owner maintains it).

- **Two buttons, one job each.** "+ Make & model" (top of Fleet) adds a kind of vehicle. "+ Add to inventory" (just above the list) adds one vehicle of a make & model the shop already has, and **never creates a make & model**: its dropdowns list the shop's own only, with a link to "+ Make & model" that comes back afterwards. Each model row has a labelled, outlined “+ Vehicle” button (44 px tall) left of the arrow that opens the inventory form with that model chosen.
- **The old "Add my own" page is gone** (`/fleet/own-model`): typing a make and model in is part of the Make & model form.
- **Kind first.** The form starts with Motorbike, Car, Off-road, Boat or jet ski, Other, and reshapes: a motorbike is picked from the Moto Mangos list or typed in; everything else is typed in; engine size and transmission are required for motorbikes only (unchanged rule). The kinds are the database's vehicle types (`atv` reads "Off-road", `boat` reads "Boat or jet ski"). Dirt bikes are motorbikes, category off-road.
- **Categories: one list in the code**, `apps/platform/lib/vehicle-kinds.ts`, changeable with no migration (the database only checks the key's shape). First guesses: motorbike scooter, touring, adventure, sport, classic, off-road; car sedan, SUV, pickup, van, hatchback, convertible; off-road ATV, UTV; boat jet ski, speedboat, pontoon. Required for motorbikes and cars, optional for the rest, none for Other. Labels are in the messages; a key with no label shows as the key made readable.
- **Categories are stored on the model** (`platform.models.categories`, a list: a model can have several, e.g. Adventure and Touring). Motorbike keys are the types Moto Mangos files a bike under, so "Send to Moto Mangos" no longer asks for the type. A model on a list entry takes the entry's type unless the shop picks its own; existing models were filled that way. A typed-in motorbike with no category is asked for one before it can be sent.
- **Helpful tip** on the add form, motorbikes only, right under the make and model: a lightly tinted box with a lightbulb. One text for a model picked from the Moto Mangos list, another for one typed in (the owner's wording). No toggle there: listing stays on the model page, and does nothing until Moto Mangos reads from the platform (after Phase 3). The Moto Mangos mark (inline SVG copied from the marketplace refresh) is still used for the review markers.
- **Review results reach the shop.** New `platform.models.catalog_approved_at`, set by `review_catalog_request()` on approve and merge (the shop can't write it). The dashboard shows a "Moto Mangos reviews" block for owners and managers, the Fleet list a marker beside the model, and the model page a line: "not added" for as long as the rejection stands, "added" for 14 days (`reviewNewsDays`). No email or LINE yet (Phases 3 and 6).
- **"Bike" is "vehicle"** in every platform text except the Moto Mangos panel and the catalog admin (Moto Mangos lists motorbikes). Thai already used the general word (รถ), so only new lines changed there: `docs/platform/thai-review-fleet-rework.md` lists them for the owner's approval.
- **CSV import:** new optional `category` column (required for a new motorbike or car that isn't on the list; several are separated by a semicolon, `adventure; touring`); `vehicle_type` also accepts "Off-road", "jet ski" and the like; the page lists each kind's categories from the code. The import still creates makes & models: it is the bulk path.
- **Fleet list:** a "Kind of vehicle" filter and a "Category" filter (a model matches on any of its categories); each model's heading line shows all its categories. A make & model with no vehicles yet still shows when only those filters are on. Model titles have no underline at rest (underline on hover, ring on focus).
- **Pencil** beside a model's name: a plain 44 px icon button, no box, soft tint on hover, focus ring.
- **Migration `20261113000100_platform_fleet_rework`:** the two columns, a trigger that defaults the categories from the list entry, the review function and `import_fleet()` replaced in place. No new table or API-reachable function, so no new grants; `default-grants.test.ts` passes. On local and staging; **not on live**.
- **Tests:** `lib/vehicle-kinds.test.ts` (kinds, categories, labels in both languages, CSV category, kind filter, review news); `tests/db/fleet-rework.test.ts` (9); the fleet Playwright tests follow the new flow, plus a new one for the two buttons, the row +, and the kind filter.
- **Test helper:** database tests now pick this checkout's own database container (by `project_id`), because a second checkout of the repo can run its own beside it.

Second round, after the owner's click-through (12 Nov 2026, evening):

- **Several categories per model.** The form's category field is a row of checkbox chips (44 px, real checkboxes); "required" for motorbikes and cars means at least one, checked on the server. Stored in the list's own order, without repeats.
- **The migration was changed in place** (`category text` became `categories text[]`), on the owner's instruction, because it was not on live or `main`. Local was rebuilt. **Staging had the first version applied**, so it was taken back there by hand (the old trigger, trigger function and two columns dropped; the migration marked as not applied) and the new version pushed, together with `20261112100000_marketplace_station_osm_refresh` from `main`, which staging did not have yet.
- "Not in the list?" and "Choose from the list instead" are outlined buttons, 44 px tall.
- The Moto Mangos card became the helpful tip; the row + became "+ Vehicle"; model titles lost their underline; a category filter was added to the Fleet list (the owner's note mentioned the filter; there was none for categories before).
- The branch has `main` merged in (PRs #12 and #14); `docs/PROGRESS.md` was the only conflict.

Third round (owner's second click-through, 12 Nov 2026, late):

- **Bug: a model could be saved with no category.** Cause: `saveModel` skipped the category check for a model picked from the Moto Mangos list when no chip was ticked ("as Moto Mangos files it") and let the database fill in the list's type, so the form never refused it. A typed-in motorbike or car was already refused. The exception is removed: a motorbike or a car needs at least one category, list model or not, with the message under the chips. `e2e/fleet.spec.ts` unticks a list model's chip and expects the refusal (it saved before the fix). The database default stays for the CSV import, where a list model with no `category` cell takes the list's.
- **Leaf green buttons.** New tokens `--leaf` and `--leaf-soft` in `app/globals.css` (text and outline #336600: 6.89:1 on white, 6.22:1 on the hover tint; dark theme #a3d977). "Manually enter" (was "Not in the list?") sits beside the line "Don't see your bike in the list?"; "Choose from the list instead" has the same look. The "Pick from the Moto Mangos list" label is gone.
- **Rejected models: what to do next.** Beside the reviewer's note: one line and two buttons. "Edit and send again" goes to the details form; the send button then reads "Send for review again". "Choose a model from the list instead" goes to a new picker of the whole approved list ("Use this model"), which is there for every own motorbike.
- **Resubmitting needed no migration.** A rejected model goes back to being the shop's own; `submit_model_to_catalog()` makes a new request, and the trigger from `20261112000400` clears the rejection on the model once it is on that request. The old reason is kept on the old request (`bike_catalog.review_notes`, status rejected) and in the audit log, not on the model; `tests/db/fleet-rework.test.ts` checks this. The shop has no screen for that history yet.
- **Approved means listed.** The owner's text says "switch it on and we'll review it first... It goes live once approved", so `review_catalog_request()` now sets `marketplace_listed = true` when it approves or merges a request (in the fleet-rework migration, changed in place again; nothing from `20261112000400` was touched). The shop can switch it off. The control is still the send form (first and last model year, a note), with the button "Switch on and send for review".
- **Moto Mangos panel** on the model page is headed by the logo (`apps/platform/public/moto-mangos-logo.png`, copied from the marketplace), on a white plate so it reads on the dark theme.
- **Fleet list look.** Each make & model is one card: a header row in the light mango tint (dark text, AA) with a kind icon in a fixed 44 px box (a photo instead when the model has one with a web address; none do until Phase 3 uploads them), the title and pencil, then chips: Moto Mangos status for owners and managers (green Listed on Moto Mangos, amber In review, red Needs changes, grey Not listed; motorbikes only), the categories, and a dark count badge. Rows under it alternate with a very light cream. The old "Added / Not added to Moto Mangos" markers are replaced by the chips; the dashboard block is unchanged.
- Staging: the first second-round version of the migration was taken back by hand again and the new one pushed (see the report).

Fourth round, deleting and retiring (owner, 12 Nov 2026, night):

- **What was already there:** a vehicle can be deleted by an owner or manager unless anything on its calendar points at it (downtime now, bookings from Phase 3); sold and retired vehicles leave the default list ("Show: Sold and retired" brings them back); a make & model can be deleted when it has no vehicles; every insert, update and delete is in the audit trail with who did it.
- **Retire instead.** When deleting a vehicle is refused, the message says why and shows a "Retire instead" button (not for one that is already sold or retired). It is refused in turn while the vehicle has a block still to come.
- **Restore.** A retired vehicle has a plain "Restore" button (back to active).
- **Confirmations.** Choosing Retired or Sold in the status form asks first and says what will happen. Deleting already asked.
- **Retiring a make & model.** New `platform.models.retired_at`. "Retire make & model" shows on its page once none of its vehicles is in the fleet (all sold or retired, or it has none); it asks first. A retired model leaves the fleet list (it is under "Show: Sold and retired", with a "Retired" chip) and the "Add to inventory" form, comes off Moto Mangos (`marketplace_listed` goes off and can't be switched on), and takes no vehicle that is in the fleet, new or restored, until "Restore make & model". The database enforces all of it (`models_retire_guard`, `units_model_not_retired`).
- **Deleting a model that waits for review withdraws the request** (owner's decision): the request is closed as rejected with the note "Withdrawn: the shop deleted the model." (`models_withdraw_request`). A model on an approved list entry leaves the entry alone.
- All of this is in `20261113000100_platform_fleet_rework`, changed in place again (not on `main` or live); nothing from `20261112000400` was touched. No new table or API-reachable function, so no new grants.
- Found on the way: the status choices on a vehicle's page kept showing the old status after a button changed it; they now redraw.
- Tests: `tests/db/fleet-rework.test.ts` (retire rules, listing off, no vehicles on a retired model, who may and the audit row, refused delete, withdrawn request); a Playwright test for the whole flow; the fleet-view unit test covers where a retired model shows.

Fifth round (owner's click-through, 13 Nov 2026):

- **Deleting a vehicle clears its downtime records.** The owner could not delete DEMO-004 on staging: it had five downtime records that ended days before (left by test runs), and any block, however old, stopped the delete. A `units_clear_downtime` trigger now deletes a vehicle's downtime with it (in the fleet-rework migration, changed in place). Bookings still stop it: an allocation, hold or transfer keeps the foreign key, and the app then offers "Retire instead". Until Phase 3 there are no bookings, so today every vehicle can be deleted.
- **This supersedes the fourth-round line** "a vehicle can be deleted unless anything on its calendar points at it".
- **Delete vehicle** is the last thing on the vehicle's page, under Purchase and sale, a solid red button; "Retire instead" appears to its right when a delete is refused. The warning says it is permanent and what is erased (purchase and sale details, tax and insurance, downtime, odometer history).
- **Buttons renamed:** "+ Make & model" is "+ New Product"; the row's "+ Vehicle" is "+ Add product to inventory"; the separate "+ Add to inventory" button above the Fleet list is gone (the form is still reached from each row and from a model's page). Page titles and other texts still say "make & model" and "Add to inventory".
- The grey chip reads "Not on Moto Mangos" (was "Not listed", which did not say of what).
- Text for a model not on the list now ends "Or select the model if already in the list below."

Open, for the owner:

- **Deleting a vehicle that has bookings (from Phase 3).** The owner wants vendors to be able to remove any vehicle for good while past sales history stays. A real delete can't do both: it erases the vehicle's own records and would leave past orders pointing at nothing. Proposed for Phase 3: "Remove for good" marks the vehicle as removed (never shown again, not restorable from the app, plate free to reuse) and keeps the row for past orders and reports. Needs a column and every vehicle query to leave removed ones out. **Moved to Phase 1b** (Phase 3 plan, draft 2, 19 Nov 2026).
- **"Edit" button beside Save on the make & model page:** not built; the page is already an edit form. Waiting for the owner to say what could not be changed.

Known limits and open points:

- **A retired make & model still counts** in the "N makes & models" line at the top of Fleet and still appears in the fleet filters' model dropdown.
- **Sold vehicles have no Restore button** (only retired ones, as asked); the status form can still set one back to active.
- **Moto Mangos files a motorbike under one type.** A model with several categories is sent with the first one in the list's order (Scooter, Touring, Adventure, Sport, Classic, Off-road), so "Adventure and Touring" goes as Touring. Phase 3 (or the owner) should decide whether the shop picks the main one or Moto Mangos takes several.
- A motorbike on a list entry can be given a category different from the list's. Nothing uses the difference yet; Phase 3 should decide which one Moto Mangos search reads.
- Removing a category from the list leaves models that have it unchanged; the form then asks for a new one on the next save.
- The review block has no "dismiss": a rejection shows until the model is sent again or put on a list entry.
- The local dev server (`next dev`) is too slow for the long Playwright tests; they were run against a local production build, as CI does.

## Marketplace UI batch (branch `marketplace/ui-refresh`, 12 Nov 2026, not merged)

Done (items 1 to 5 of the owner's batch):

- **Moto Mangos look.** Tokens in `app/globals.css` (hex, so `lib/design-tokens.test.ts` checks WCAG contrast): mango primary with **near-black text** (white on mango fails AA), leaf green accents, cream background (palette updated to the logo, see below), `--link` (dark mango) for mango-coloured text. Nunito 800 headings (Thai falls back to the system font). Mango badge drawn in `components/brand/logo.tsx` and `app/icon.svg` (the favicon; `favicon.ico` removed); speed-line and leaf accents. The shared header is restyled for admin and vendor too; they show their area name as a pill.
- **Page titles and descriptions, Thailand-wide** (owner approved, 12 Nov 2026), English and Thai: "Motorbike rental in Thailand", "Rent a {name} in Thailand", "{shop} – motorbike rental", root title "Moto Mangos – Motorbike rental in Thailand". The Thai is listed for native review in `i18n/machine-translated.ts` (`thaiNeedsNativeReview`).
- **Bike types** are multi-select toggles; none = any type. URL: repeated `type=` (old one-type links still work). Adapter: `SearchQuery.types` (docs/INTEGRATION.md updated); `current-db.ts` passes one type to `search_offers` and filters several in code, so no migration.
- **Book ahead / Ride today.** "Search bikes" → "Check availability & prices". The home form has two paths: Book ahead (dates) and Ride today (`now=1`, only bikes ready now; no dates). "Get your bike now" text is gone from the customer site and the vendor help text. docs/marketplace/SPEC.md (Home, Filters rows) updated.
- **24-hour times**: a 00:00–23:30 list in 30-minute steps (`TIME_OPTIONS`), default 10:00 for pickup and return; picking a pickup date sets the return to the next day.
- **Place search (item 2).** The station dropdown is replaced by a place search with suggestions (city, area, landmark, airport; any country), "Use my location", and an optional "Near a train station" list. Google Places API (New) through our own routes (`/api/places/autocomplete`, `/api/places/[placeId]`, `lib/places.ts`) with the server-only `GOOGLE_PLACES_SERVER_KEY`: one session token per search, 3 characters and a 300 ms pause before a request, Place Details asks for `location` only (Essentials SKU; `displayName` would be Pro), chosen places cached per server instance for 6 hours (Google allows 30 days), 60 requests a minute per caller. If Places fails or answers 429, the form shows the station list and "Use my location" instead (`e2e/place-search.spec.ts`).
- **Station refresh from OpenStreetMap.** Migration `20261112100000_marketplace_station_osm_refresh` adds `osm_id`, `osm_last_seen_at`, `osm_missing_since` to `public.stations` (no new table or function; grants restated; `default-grants.test.ts` passes). Netlify scheduled function `refresh-stations` (03:00 UTC on the 1st) → `POST /api/cron/stations` (Bearer `CRON_SECRET`) → Overpass → merge by OSM id (`lib/stations/osm.ts`, `merge.ts`, `refresh.ts`). Seeded stations link by name within 400 m; a same-name station within 400 m of one we have is an interchange platform and isn't added; vanished stations are switched off, never deleted, and switched back on if they return; stations an admin switched off stay off; nothing is switched off if Overpass returns under half of the linked stations. Dry run on real OpenStreetMap data (12 Nov 2026): 181 of 182 seeded stations linked ("Sena Ruam" not found, left as is), 60 new (mostly SRT commuter and Maeklong line halts).
- **Seed dates relative to today**: the seeded booking K7Q4ZP now runs from 2 days ago to 12 days on (Bangkok), so `e2e/customer.spec.ts` "dates show the total…" and the two DB tests that use it no longer fall into the past (`tests/db/helpers.ts` → `bangkokDay()`).
- New keys in all 10 customer languages. The other eight are unreviewed machine translations, and the Thai awaits a native speaker's check; both lists are in `apps/marketplace/i18n/machine-translated.ts`.
- **Sort**: "Recommended" (ranking score, 20% distance) stays the default when a place is chosen (owner, 12 Nov 2026); "Distance" is in Sort.
- **Logo palette, logo, hero, search tabs** (owner, 12 Nov 2026, second pass):
  - Navy is gone. Tokens now follow the logo: `--mango` #f8920a (sampled from the wordmark), `--ink` #0b1220 near-black for text and headings, `--leaf` #3f7f00 accent (`--leaf-bright` #68a800 is the logo's leaf, decorative only), white cards on warm cream. The header is white, and the footer is near-black. The favicon was recoloured to match. AA is checked in `lib/design-tokens.test.ts`, which now also covers the tab colours and tints. That test's token regex had lost its `\s` escape and only matched by luck; fixed.
  - Logo: `public/logo.png` is the owner's "04 Helmet Mango" PNG (710×290), shown in the top bar on the left. It links to the language's home (`/`, `/th`, …) with the alt text "Moto Mangos – motorbike rental in Thailand". The drawn SVG logo component was removed.
  - Hero: the H1 stays real text. A subline under it replaces the old intro line: "Compare bikes, prices and deposits from local shops. Get the best bike at the best price." (`Customer.subline`). Thai is flagged for native review; the other eight languages are machine-translated and listed. `<title>` and the meta description are unchanged.
  - Book ahead / Ride today are now two large tabs at the top of the search box (the ARIA tabs pattern: arrows, Home, End, roving focus; at least 56 px tall). Each tab swaps a tinted card: leaf-soft for Book ahead, mango-soft for Ride today. The active tab is filled in its colour and has a notch pointing at the card; the inactive one is outlined. The URL and state are unchanged (`now=1`, `from`/`to` only for Book ahead).

Open:

- **Vendor opening hours still use the old time input** (`<input type="time">` in `app/vendor/settings/forms.tsx`), not the 24-hour list: the vendor screens are hidden and not built on. Mango Works replaces them.
- **Station refresh not run against real Overpass end to end yet**: on 12 Nov 2026 overpass-api.de answered 502 and the mirror timed out (twice). The write path is tested (`tests/db/stations-refresh.test.ts`) and the merge was dry-run on real data. First real run: after deploy, or by hand with `curl -X POST -H "Authorization: Bearer $CRON_SECRET" <site>/api/cron/stations`.
- **Check the station refresh after its first monthly run** (1st of the month, 03:00 UTC): open Netlify → Logs → Functions and look for the route's "Station refresh {…}" line (counts added, linked, switched off) or "Station refresh failed". The scheduled function waits only 25 s (its limit is 30 s; the route's is 60 s and Overpass often needs 30-40 s) and assumes the route keeps running after it stops waiting. **If the route times out**, split the work by region: one Overpass request per area in `STATION_AREAS` (`lib/stations/osm.ts`), one area per run or per call, instead of one large area at once.
- **Migration only on local**: not on staging or live. Live gets it only from `main`.
- **Titles in the other eight languages** still say Bangkok (only English and Thai were changed, as asked).
- **Google keys are set in Netlify** (owner, 12 Nov 2026): place search works on deploy preview 12 (real suggestions checked). Quotas and the budget alert (checklist steps 4 and 5) are the owner's to confirm.

Later, Moto Mangos (owner, 12 Nov 2026; not built):

- **Suggest our own shop locations first, Google second.** As the customer types, match the text against our shops' names, areas and towns (free, from the shop list we already have). Call Google Places only when nothing of ours matches, to cut Places cost. Keep the 3-character, 300 ms and session-token rules for the Google calls.

Google Cloud checklist (owner; keys set in Netlify on 12 Nov 2026, kept for reference):

1. APIs enabled: Places API (New) and Maps JavaScript API only.
2. Server key (`GOOGLE_PLACES_SERVER_KEY`): API restriction = Places API (New) only. Application restriction: none (Netlify has no fixed IP); it never reaches the browser.
3. Browser key (`NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`, map only): API restriction = Maps JavaScript API; website restriction = the site and deploy-preview domains.
4. Quotas (Google Maps Platform → Quotas, Places API (New)): per-day caps on Autocomplete and Place Details/Get Place. Google's free-tier sizing is 10,000 ÷ 31 ≈ 322 a day each; raise when traffic grows. Also lower the per-minute caps if offered.
5. Budget with alerts at e.g. 50%, 90%, 100% of a small monthly amount. Budgets only alert; the daily quotas are what stop spending.
6. Put the key in Netlify → Site configuration → Environment variables only (scopes: Builds and Functions; the home page is built ahead, so redeploy after setting it). Never in the repo or chat.

## Live at 53 of 53 migrations (12 Nov 2026, evening)

Asked: push PR #12's one migration (`20261112100000_marketplace_station_osm_refresh`) to live. The dry run listed four, because **PR #11's three migrations had merged to `main` but had never been pushed to live**. Stopped, reported, and on the owner's go pushed all four together, in order.

| Migration | On live it |
| --- | --- |
| `20261112000200_platform_lock_strength` | Replaces three platform functions (no data) |
| `20261112000300_marketplace_catalog_requester_private` | Makes `requested_by_shop_id` unreadable to the public: 21 readable catalog columns, was 22 |
| `20261112000400_platform_reject_reason` | Adds two columns and a trigger on `platform.models` (no rows) |
| `20261112100000_marketplace_station_osm_refresh` | Adds `osm_id`, `osm_last_seen_at`, `osm_missing_since` to `public.stations` and a unique index on `osm_id` |

- **From** `main` at `f0f7f19`, with `npx supabase db push --linked`, after a fresh backup (`C:\Users\markw\mango-live-backups\2026-11-12_1738`: roles, schema, data) and a dry run listing exactly these four. No errors.
- **Live records 53 of 53.**
- **Runbook checks (read-only):** row counts of all 24 `public` tables identical before and after (A1/B2); catalog defaults 25 of 25 (B3); private catalog columns readable by the public 0, now checking all four (B4); readable catalog columns **21** for anon and for authenticated (B5); platform still empty (B6); vehicle types and the hourly job unchanged (B7, B8); C1 to C5 identical to the earlier runs; grants fingerprint (C6) identical before and after.
- **No-default-grants expectations on live:** defaults for new `public` tables, sequences and functions are still empty for anon, authenticated and service_role; 39 tables reachable by anon or authenticated, the same set as before (no new table); no function in `public` or `platform` is executable by everyone beyond the closed list; no table without RLS.
- **Through live's API as the public (anon key, reads only):** 37 of 38 queries answer 200 and the private-column probe is refused, as before. 35 of the 36 dry-run queries are byte-identical to the dry-run answers. The one that differs is `stations` read with every column: the same 182 rows, now with the three new columns (all empty until the first refresh runs).
- **Station list:** `station_list()` returns the same answer as before, byte for byte (182 stations). The marketplace home page and `/search` return 200.
- **New station columns exist:** `osm_id text`, `osm_last_seen_at timestamptz`, `osm_missing_since timestamptz`, all nullable; 0 of 182 rows have an `osm_id` yet.
- Not done here: nothing on Netlify or Google was touched, and whether the scheduled station refresh runs was not checked. PR #13's migration (`20261113000100`) is not on `main` and not on live.
- `checks.sql` still says "22" for B5 with a note that it is 21 once `20261112000300` is applied; that is now the case on live.
- The runbook's `rollback.sql` undoes the first 21 platform migrations only. It would not have been the way back for these four; a failure here would have needed a forward fix or the backup.

## Re-check follow-ups (branch `platform/recheck-followups`, 12 Nov 2026)

Four follow-ups from the second look at the Phase 1a review. Three migrations. They merged with PR #11 but **were not on live until the push of 12 Nov 2026 recorded below** (live stayed at 49 in between).

| # | What | Migration | Test |
| --- | --- | --- | --- |
| 1 | **Lock strength.** `set_member_role`, `remove_member` and the counts trigger took a full row lock (`FOR UPDATE`), which also waits for every foreign-key check on that row. A team change waited behind any open insert in the shop (3.6 s behind a 4 s downtime insert), and two bikes swapping models deadlocked. Now `FOR NO KEY UPDATE`: still one at a time, no longer in the way of foreign keys | `20261112000200_platform_lock_strength` | `recheck-followups.test.ts` › 1 (4 tests; the first and third failed before) |
| 2 | **Marketplace admin queue** lists only requests from marketplace shops (`requested_by_shop_id is not null`). A platform shop's request is decided in the platform's `/admin/catalog`, which also unlinks or relinks the shop's models. The query moved to `apps/marketplace/lib/admin-queue.ts` so it can be tested | none | `apps/marketplace/tests/db/admin-queue.test.ts` (3 tests; 2 fail without the filter) |
| 3 | **`requested_by_shop_id` is private.** Taken out of the catalog columns anon and signed-in users may select: 21 readable now, 4 private (`request_note`, `requested_by_tenant_id`, `review_notes`, `requested_by_shop_id`). No marketplace or platform query selected it with those roles: vendors only insert it, the "Shops read their own requests" policy uses it inside the database, and the admin pages use the service role | `20261112000300_marketplace_catalog_requester_private` | `recheck-followups.test.ts` › 3 |
| 4 | **A rejected request says why.** New on `platform.models`: `catalog_rejected_at`, `catalog_reject_reason`, set by `review_catalog_request()` on reject, shown on the model page ("Moto Mangos reviewed this model on … and didn't add it", with the reviewer's note). Cleared when the model is sent again or put on a catalog entry. A trigger stops the shop writing them. `bike_catalog.review_notes` stays private. The admin's note field now says the shop will see it | `20261112000400_platform_reject_reason` | `recheck-followups.test.ts` › 4 (5 tests), and a step in the own-model Playwright test |

Decisions and notes:

- **Why a column on the model, not the audit row:** after a reject the model is unlinked from the catalog entry, and the audit row names the entry, not the model, so there was nothing to join on. The audit log is also owners and managers only. The audit row still records the note.
- **No new grants were needed** under the no-default-grants rule: no new table, the two new columns sit on `platform.models` (granted on purpose in `20261110000500`), functions were replaced in place and keep their grants, and the one new function is a trigger function in `platform_private` with everything revoked. `default-grants.test.ts` passes.
- **The 36 public read queries** were run again on a copy of live's data (from the 12 Nov backup) with all 52 migrations applied: answers byte-identical to the dry run's.
- `review_catalog_request` still takes `FOR UPDATE` on the catalog entry. Not changed: the re-check named the three above, and nothing takes a foreign-key lock on a waiting request in a way that matters. Say if it should follow.
- The marketplace admin can still open a platform shop's request by its direct address (`/admin/catalog/<id>`); only the queue hides it. Left as is.
- Thai texts for the new lines are mine and need a native check, like the others.
- Not covered by a test: that a real API call never waits behind other kinds of open inserts (bikes, models); the test uses a downtime insert, and the lock is the same one.

## Platform migrations on live (12 Nov 2026)

Done by `docs/RUNBOOK-GO-LIVE-PLATFORM.md`, from `main` at `02f5a26` (PR #8 merged).

- **Pre-flight (read-only):** 27 migrations on live, `pg_cron` 1.6.4 and `btree_gist` 1.7 available and not installed, nothing in the way, row counts as on the dry-run copy.
- **Backup:** `C:\Users\markw\mango-live-backups\2026-11-12_1112` (`roles.sql`, `schema.sql`, `data.sql`), outside the repo. The schema file is identical to the copy the dry run used. Owner: keep a second private copy.
- **Applied:** `npx supabase db push --linked`, 21 migrations, no errors. Live records 48 of 48.
- **Verified (B1 to B8, C1 to C5):** all as expected. Every marketplace table has the row count it had before; the 25 catalog entries got the defaults; the public reads 22 catalog columns and none of the 3 private ones; the platform is empty (0 shops, 0 members, 0 admins); the hourly job `platform-renewal-notifications` is scheduled and active; RLS is on for every `public` and `platform` table and no platform policy is open.
- **Dashboard (owner):** `platform` added to Exposed schemas (`platform_private` is not); "Automatically expose new tables" turned off.
- **After the dashboard change:** the grants fingerprint (C6) is unchanged (anon/public 135, authenticated/platform 45, authenticated/public 135, same hashes), so the switch altered no existing grant. C1 to C5 again: identical.
- **Through live's API as the public (anon key, reads only):** the dry run's 36 public queries (22 tables, the catalog as each page asks for it, stations, search, shop and model functions) returned answers byte-identical to the dry-run copy; a private catalog column is refused. Every `platform` table and function answers "permission denied for schema platform" (the schema is exposed and the public has no way in; no rows), and `platform_private` answers "Only the following schemas are exposed: public, graphql_public, platform".
- **How live was read:** the CLI has no SQL command, so checks ran through the CLI's own temporary login in a session set to read-only (a write was tried first and refused).
- Not done: the signed-in marketplace click-through (vendor fleet, admin catalog) is the owner's. The dry run's 21 service-role queries were not repeated on live (public key only).
- Still open before the platform app can point at live: a way to create the first shop and first platform admin there, and the platform URL in live's Auth redirect list. Netlify still points every platform context at staging.

## No default grants on new tables (branch `platform/no-default-grants`, 12 Nov 2026)

Live no longer exposes new tables automatically, but local and CI databases still granted everything by default, so a migration that forgot its grant would have passed every test and failed on live.

- **What the dashboard switch did on live** (read from `pg_default_acl`): for objects `postgres` creates in `public`, anon, authenticated **and service_role** lost SELECT, INSERT, UPDATE, DELETE on tables, USAGE and SELECT on sequences, and EXECUTE on functions. It left TRUNCATE, REFERENCES, TRIGGER, MAINTAIN on tables and UPDATE on sequences.
- **Migration `20261112000100_platform_no_default_grants`:** removes every default for those three roles on new tables, sequences and functions in `public`. Local and CI now behave like live; on live it only removes the leftovers above. Nothing that exists changes. `platform` keeps its own defaults for service_role and never had any for anon or authenticated.
- **Rule from now on:** a migration that creates a table in `public` grants on purpose, to service_role too (`grant select on public.thing to anon, authenticated; grant all on public.thing to service_role;`). In root `CLAUDE.md`.
- **Test** `apps/platform/tests/db/default-grants.test.ts` (runs in CI's "RLS + Playwright" job): the defaults give the API roles nothing; a new table or sequence is closed until granted; every table in `public` or `platform` that anon or authenticated can reach has a `grant` statement in a migration (the 23 marketplace tables from before the switch are a closed list); no function in `public` or `platform` is executable by everyone (the 35 marketplace functions from before the switch are a closed list). Shown to fail on a table granted outside a migration and on an open function, and to pass again when they are removed.
- **Functions, known limit:** Postgres lets PUBLIC execute every new function, on live too, and that default can only be removed for all schemas at once, which would also hit extensions. So functions keep the existing rule (`revoke all on function ... from public, anon`, then grant), now enforced by the test above instead of by a default.
- **On live since 12 Nov 2026** (PR #9 merged; pushed from `main` at `b6fc97c` with `npx supabase db push --linked`, the dry run listing only this migration). Live records 49 of 49.
  - Grants fingerprint (C6) before and after the push: identical (anon/public 135, authenticated/platform 45, authenticated/public 135, same hashes). No existing grant changed.
  - C1 to C5 again: identical to the earlier runs.
  - Live's defaults for what `postgres` creates in `public` are now empty for anon, authenticated and service_role on tables, sequences and functions (only `postgres` itself is listed). `platform` keeps its defaults for service_role only.

## Go-live runbook for the platform migrations (12 Nov 2026)

Prepared and dry-run before the go-live above: `docs/RUNBOOK-GO-LIVE-PLATFORM.md`, with `docs/runbook-go-live-platform/checks.sql` (read-only checks and expected results) and `rollback.sql` (emergency undo). Live was only read (migration list and a `pg_dump` copy through the CLI); the copy of its data was deleted after the dry run.

- Live has 27 migrations; 21 are pending (3 from Phase 0, 18 from PR #8). Migrations reach live only by hand, `npx supabase db push --linked` from `main`. Nothing touches the database on merge.
- Live's schema is identical to a local database built from the first 27 migrations (no drift).
- Dry run on a copy of live's schema and data: all 21 applied; every marketplace table, `auth.users` and `storage.objects` kept the same rows and checksums; 57 marketplace read queries returned identical answers before and after, with `platform` exposed and not.
- The marketplace's own tests need the seed's fixed IDs and accounts, and the seed would not load on top of the copy of live's data, so they ran on the seeded local database built by the same 48 migrations: 81 passed (platform 115, unit 144 + 102 + 86).
- `rollback.sql` was tested on the copy from three states; each time the schema and data came back identical to live's. It refuses to run once the platform holds a shop.
- **Order matters on the dashboard:** exposing `platform` before the schema exists makes the API return 503 for every request, the marketplace's too. Expose it only after the migrations are applied and checked.
- After "Automatically expose new tables" is turned off on live, a migration adding a table to `public` must grant access on purpose; local and CI still grant by default, so a missing grant would pass tests and fail on live.
- Netlify's variables were not read (no access from the repo).
- Open before the platform app can point at live: a way to create the first shop and first platform admin there (only the demo seed does it today), and the platform URL in live's Auth redirect list.

## Platform Phase 1a: independent review fixes (same branch and PR #8, 11 Nov 2026)

An independent review of Phase 1a found six things that had to be fixed and three small ones. All nine are fixed. Each has a database test in `apps/platform/tests/db/review-fixes.test.ts` that was run against the database before the fix (it failed, including the real races: a shop left with no owner, a sold bike with a future block, two admins both deciding one request) and after (it passes).

| # | Finding | Fix | Migration |
| --- | --- | --- | --- |
| 1 | An approved catalog entry is public, but a shop's request note, which shop asked, and the admin's review note could be read on it by anyone | Signed-out visitors and signed-in users may select a list of columns that leaves those three out. Approving clears the note and the shop from the entry (the audit row keeps them). Platform admins read waiting requests, with the note and the shop's name, through `platform.catalog_requests()` | `20261111000700_platform_catalog_private_fields`, `20261111001100_platform_review_gaps` |
| 2 | `platform_private.audit()` wrote a row for any tenant it was handed | It refuses unless the caller is the service role or a database job, a member of that tenant, or a platform admin | `20261111000800_platform_audit_caller_check` |
| 3 | Two owners demoting or removing each other at the same instant left a shop with no owner | Team changes for one shop queue behind a lock on the tenant's row; the membership is read again after the lock | `20261111000900_platform_owner_lock` |
| 4 | A bike could be sold at the same instant someone added a block to it; a block could be moved onto a sold bike or stretched into the future on one | Selling or retiring takes the same per-bike lock as block writes, then checks. The "bike is in the fleet" check runs when a block is changed too: on a sold or retired bike a block may only be shortened | `20261111001000_platform_sold_units_blocks` |
| 5 | `review_catalog_request` also decided marketplace shops' requests; two admins could both decide one request; a reject failed with a raw error when the shop had re-added the same make and model | It takes only a platform shop's request and locks it while deciding. On reject, a model whose return would make a duplicate stays linked (unlisted) and the function says so; the admin page shows a notice. Approve, merge and reject each write one audit row. It now returns `{decision, kept_linked}` | `20261111001100_platform_review_gaps` |
| 6 | A model's instant / request / ready-now counts could stay higher than its active bikes after a bike left | A trigger on bikes clamps the counts down (never up) when a bike leaves a model's active set (status change, model change, delete), and writes an audit row (`clamp_booking_counts`) with before, after and which bike. Request units give way before instant units | `20261111001200_platform_clamp_booking_counts` |
| 7 | "End downtime" from a stale page could re-extend a block someone had already ended | The update only matches a block that is running right now; otherwise the page says it was already ended | none (app) |
| 8 | An old bike form could overwrite a newer odometer reading | The details form carries the bike's `updated_at`; a save is refused with "changed by someone else, reload" when it has moved on | none (app) |
| 9 | A shop's own model accepted 1 to 20000 cc, the catalog 50 to 2500: a 49 cc moped saved, then failed with a raw error when submitted | Both accept 1 to 20000 cc. Out of range gives "Enter an engine size from 1 to 20000 cc." under the field; the database's refusal maps to the same message | `20261111001300_platform_cc_range` |

**After the owner's click-through (12 Nov 2026): downtime on the bike page**
- "End now" from a stale tab did refuse to write, but its message sat inside the row that then disappeared, so nothing was shown. The bike page now reloads with a notice: "That downtime was already ended or removed by someone else."
- A new downtime couldn't be added after ending one without a reload. "From" was filled with the time the page was opened, which by then lay inside the block just ended. "From" now starts blank, and blank means now, taken from the server when it is saved.
- Even after a reload it could be refused within the same minute: the old block ended at, say, 10:30:45 and the new one was typed as 10:30. Ending a downtime, and starting one "now", both use the start of the current minute. A downtime started and ended within one minute is removed, not kept.

**Rules for later phases that come out of this**
- **Phase 2 must compute availability from `units` and `unit_blocks`, never from the stored counts alone.** `instant_units`, `request_units` and `ready_now` are a shop's setting. They are kept within the active bikes, but a bike in a block is still "active".
- **Lock order:** code that needs the lock of more than one bike in one transaction takes the per-bike advisory locks in sorted `unit_id` order. The block guard does (a block moved from one bike to another).
- **A column added to `public.bike_catalog` is not readable by the public** until it is added to the column grant on purpose.

**Changed for the marketplace: nothing it uses.** Its public and vendor queries name their columns and use none of the three private ones; its admin pages use the service role. All 81 marketplace database tests pass with the new grant. The catalog's engine-size limit is wider (1 to 20000); the marketplace's own vendor form still checks 50 to 2500.

**Known limits**
- A model kept linked to a rejected entry (fix 5) can't be listed and can't be sent again from the screen. It is rare (the shop re-added the same make and model while waiting); the model page says why. Tidying it up means deleting one of the two.
- Fix 2 is tested through direct SQL as a signed-in user (the `platform_private` schema is not reachable through the API, so it could not be reached that way before either).
- The race tests (3, 4, 5) fire the two calls at the same instant several rounds each. They failed every run before the fixes and pass every run after, but a race test can only show a race is closed for the timings it hit.
- Not built, by decision: see "Before Phase 2" below.

### Before Phase 2

Review findings deferred, to do before or with Phase 2:
- **Non-atomic pairs:** a renewal and its cost, and opening hours (delete then upsert), are two writes. Make each one RPC or transaction.
- **`unit_blocks.created_by` and `unit_renewals.recorded_by` are client-settable.** Set them in the database from `auth.uid()`.
- **Preset copies drift:** a model's copy of its catalog entry's make, model and specs isn't updated when an approved entry is edited or un-approved.
- **Audit gaps:** log changes to `platform_admins`; keep audit rows when a tenant is deleted (or block hard tenant delete).
- **Phase 2 multi-bike bookings must take per-bike locks in sorted order** (the rule above).
- **pg_cron on live:** the migrations enable the hourly reminder job where `pg_cron` is available, so it will start on live when Phase 1a's migrations are applied there. Expected; put it on the go-live checklist.

Tests after these fixes: 102 platform unit, 115 platform database, 81 marketplace database, 58 Playwright (29 at 375 px, 29 at 1280 px).

## Platform Phase 1a follow-ups (same branch and PR #8, 11 Nov 2026)

Ten requests from the owner after trying Phase 1a. Where they differ from the Phase 1a notes below, these are the current state. Migration `20261111000200_platform_fleet_followups.sql`.

**Decisions that change the spec** (owner, 11 Nov 2026; `docs/platform/SPEC.md` still has the old wording and needs the same edits at its next export)
- **Odometer:** a lower reading is no longer refused for anyone who may update the odometer. The app asks "Are you sure?" first; the audit log records who changed it, from what, to what. (Spec: "a reading lower than the last one needs a manager override".) Drivers still can't change a bike at all.
- **Borrowed units removed:** the `borrowed` status and the active-from / active-to window are gone. (Spec: "Borrowed units (sub-rentals) with an active window".) Nothing else depended on them: no query, rule or screen read them.
- **"First registered" removed** from the data model, screens and import. Before the column was dropped, its year was copied into the new `model_year` where a bike had one.
- **Tax and insurance pulled forward from Phase 1b:** the renewal log (minimum), reminder settings and dashboard items are built now. Service schedules, odometer alerts, keys, GPS, the unit timeline and profit stay in 1b.
- **Scheduled jobs:** the hourly reminder queue uses Supabase Cron (`pg_cron`), the scheduler the spec names. It is the repo's first scheduled job. The migration enables the extension where it is available and skips the schedule where it isn't.

**Built**
- **Bug fixed: the distance unit "reverted" after saving.** The save always worked. The form was left to the browser to submit, and React then reset it, so the dropdown showed the value the page first loaded with until a reload. The settings form is now submitted by script like the others. The same class of bug existed on the Fleet filter form ("Reset view" left old values on screen) and is fixed by redrawing the form when the view changes.
- **Fleet list, grouped.** By model (default), each split into the shop's own model-year bands, newest first; "Unknown year" for bikes with no year, "Other years" for a year outside every band, one group for all years when a model has no bands. Each group shows make, model, year band, bike count and a status breakdown, and opens with its arrow. Expand all, collapse all. Group by model, make, location, status or none. Filters: make and model (linked), engine size range, transmission, status, location, model year, plate or frame search. Sort: make and model, engine size, bike count, plate, odometer, purchase date (owners and managers only). The view lives in the address, so it can be bookmarked, and the last view is remembered per person per device (a cookie, like the other per-device choices). "Next service due" is not offered as a sort: that data arrives in Phase 1b.
- **Model-year bands:** `model_year_bands`, edited on each model's page by owners and managers; a year can sit in one band of a model only (database rule).
- **Make, then model, everywhere a model is chosen** (add bike, add model, Fleet filters, sticker filters): two linked dropdowns from the catalog. Choosing a catalog model the shop doesn't have yet creates the shop's model on save. "Add a make or model" covers what the catalog lacks: the shop uses it at once and a platform admin reviews it (the existing catalog-request path, renamed).
- **CSV import** now takes `make, model, model_year, name` instead of `model, catalog`. Where the catalog has several generations of a model, the model year picks the one whose years include it. `name` is optional: the shop's own model name.
- **Status:** one control per bike (active, maintenance, retired, sold), each with a line saying whether the bike can be rented. The duplicate beside the odometer is gone. Staff and mechanics are offered active and maintenance only.
- **Selling:** choosing Sold only changes the status (still refused while the bike has a block ending in the future), then lands on the one "Purchase and sale" section at the bottom, where every purchase and sale field is viewed, edited and saved. The separate "Mark as sold" panel with its own price fields is gone.
- **Tax and insurance:** `unit_renewals` (kind, provider, reference, start, expiry; everyone reads, staff and mechanics record, owners and managers delete) and `unit_renewal_costs` (owners and managers only, like purchase prices; a cost locks the currency too). The bike page shows "Road tax expires" and "Insurance expires" from the latest record of each kind, highlighted when due or expired. Reminder settings per shop: days before expiry (default 45, 30, 14, 7) and an optional monthly digest day (1 to 28). Dashboard: a renewal shows from the shop's first reminder day, under Upcoming with its date (Today and Tomorrow when it is that close), and under Late once expired. Only the current record of each kind counts; sold and retired bikes are left out.
- **Notification outbox:** `notification_outbox` plus `queue_renewal_notifications()`, run hourly. It queues one message per reminder day reached (only the nearest one for a record added late), one "expired", and one monthly digest, each exactly once, by the calendar date at the bike's location. **Nothing sends them yet** (see below).
- **Print stickers:** a button on the Fleet page opens a list with a checkbox per bike, select-all for what the filter shows, make and model filters, newest first or by plate. Printing shows only the ticked stickers. The bike page keeps "Print this sticker", which opens the list with that bike ticked.
- **Demo data:** BSR renewals in every state (insurance expiring 30 days after the seed runs, one in 5 days, road tax 3 days overdue), and a third shop, Big Fleet Demo (`/big-fleet`, `owner@big.demo.test`), with 150 bikes in 5 models, three year bands each, two locations and mixed statuses.

**What statuses and downtime do to availability today** (asked by the owner)
- Nothing computes availability yet: that is Phase 2, and there are no bookings until Phase 3. What exists today:
- **Active** is the only status counted as rentable stock: a model's Instant, Request and Ready-now counts can't exceed its active bikes.
- **Maintenance** therefore already takes the bike out of those counts, and the status text says it can't be rented. Phase 2's availability function must count active bikes only for this to hold for bookings; that is how the spec defines it.
- **Retired and Sold:** refused while the bike has a block ending in the future; afterwards no new block can be added; left off the sticker list and the dashboard.
- **Scheduled downtime** is a `unit_blocks` row. The database already refuses any other block on that bike for overlapping times, whatever its kind, so from Phase 2 a booking can't land on it.

**Sending by email or LINE: what the codebase can do**
- Nothing. There is no email sender, no LINE client, no outbox and no job runner anywhere in the repo, in either app. Sign-in emails are sent by Supabase itself. The spec puts jobs + outbox + email in Phase 3 and LINE in Phase 6.
- So reminders are queued, not sent, and no sender was built. The outbox rows hold facts (bike, kind, expiry, days before), not text, so the Phase 3 sender can word them per language and choose recipients. Until then the dashboard is the only place a reminder is seen.

**Tests** (all passing locally, 11 Nov 2026)
- Unit: 91 platform (new: fleet view incl. 150 bikes, import by make and model, renewals and reminder settings), 144 marketplace, 86 core.
- Database: 84. New: the four new tables in the isolation harness (fixtures, cross-tenant read/insert/update/delete), year bands, renewals and cost visibility by role, reminder settings, the queue (once each, nearest reminder only, location date, expired, digest, sold bikes skipped), lowered odometer with its audit row, removed columns and status.
- Playwright: 50 (25 at 375 px, 25 at 1280 px). New or rewritten: grouped fleet, the 150-bike shop, status and odometer confirmation, renewals to dashboard, bands, adding a make, sticker picker with print media, the settings bug.
- Tests updated because the rule changed: the two that expected a refusal on a lowered odometer; the Phase 0 dashboard test (tab counts are no longer zero).

**Not truly tested**
- The hourly schedule itself: the queue function is tested directly; that `pg_cron` fires it each hour is checked only by seeing the job listed on local and staging.
- Printing on paper and scanning a printed sticker (as before); the print layout is tested with the browser's print styles.
- 150 bikes on a real phone: tested at 375 px in a desktop browser, and the page loaded within the test's limit.
- Thai wording of the new text (key parity only).

**Surprises**
- The "reverted to kilometres" bug was a display bug: the database had the right value all along.
- Models with no bikes had dropped off the first version of the grouped list; the browser test for adding a make caught it.
- The catalog's entries are per generation (CB500X 2016–2018, 2019–2021, 2022–2023), so "make then model" can list the same model name more than once, told apart by years. Year bands are the shop's own and separate from those.

**Scan QR on the Maintenance tab (owner request, 11 Nov 2026; QR scanning was planned for Phase 5)**
- A camera button sits beside the plate search. It opens the camera, reads a bike's sticker and opens that bike. Only the sticker's token is used, so a sticker printed with another address (a preview, an old domain) still opens the bike on the site the person is signed in to, and a code that isn't a sticker is never followed.
- It reads codes on Android, iPhone and laptops with a camera. Chrome on Android has a code reader built in. Safari on iPhone and Firefox don't, so there each camera frame is decoded on the device by the `jsqr` library (owner OK, 11 Nov 2026; Apache-2.0, no dependencies of its own), which is downloaded only on those browsers and only when the scanner is opened. Nothing is uploaded.
- Tests: the token rule (unit). In Playwright the stand-in camera plays a file showing a QR sticker (`e2e/fake-camera.ts`): one test reads that code for real from the camera frames with `jsqr`, as an iPhone would; others cover the right bike opening, a foreign code refused, the camera turned off on close, and the message when a browser has no camera access. Not tested: a real phone camera reading a real printed sticker, and Safari itself (the tests run in Chromium with its own reader removed).
- Stickers hold the address of the site they were printed from. Print the real ones from the final domain, not from a deploy preview: the in-app scanner copes either way, but a phone's own camera app follows the printed address.
- Playwright: 58 (29 at 375 px, 29 at 1280 px).
- CI (11 Nov 2026): for some hours GitHub's runners could not look up Ubuntu's package servers, so installing Chromium's system packages (mostly fonts) failed before any test ran. The install step now falls back to Chromium without them (`.github/workflows/ci.yml`); all 58 Playwright tests pass that way. Known issue: while such an outage lasts the step spends about 10 minutes timing out first.

**Spec rules that changed** (`docs/platform/SPEC.md` is not edited here: the owner keeps the spec in a separate document and re-exports it after merge)

From the catalog and listing decision (11 Nov 2026):
- **(a) A model no longer needs a catalog entry.** The spec says "a model can't be saved without a catalog entry, so cc and transmission are always filled in". Now a model is either on a preset (an approved catalog entry) or is the shop's own, with its make, model and specs stored on the model.
- **(b) Required specs.** Vehicle type: always. Engine size (cc) and transmission: required for motorbikes only; optional for cars, ATVs, boats and "other" (a shop may add them). An earlier version the same day also required a transmission for cars; the owner withdrew that.
- **(c) Moto Mangos listing and approval.** Approval appears only when a shop wants a model on Moto Mangos. A model on an approved entry can be switched on directly. One of the shop's own is matched to a suggested entry ("Did you mean…") or sent to the platform admin, who approves it (it becomes a preset for every shop), merges it into an existing entry, or rejects it. Only a model on an approved entry can be listed. The spec's "a missing catalog entry goes to the platform admin for approval" now applies at listing, not when a bike is added.
- **(d) Writes to one bike's `unit_blocks` queue behind each other** (a transaction-level advisory lock per bike), on top of the exclusion constraint. The spec's review decision asks for "check + insert inside one function under a per-location-and-model advisory lock" before Phase 2; the per-bike lock is in place now and Phase 2's booking function takes the same one.

From the earlier follow-ups the same day (details further down): a lowered odometer is confirmed, not refused; borrowed units and "first registered" are removed; the tax and insurance log, reminder settings and dashboard items were built ahead of Phase 1b; the hourly reminder queue uses Supabase Cron.

**Shops' own vehicles and one list for Moto Mangos (owner decision, 11 Nov 2026; built)**

This replaces the spec rule "a model can't be saved without a catalog entry" and the open decision recorded just below. Migrations `20261111000300_platform_own_models.sql` and `20261111000400_platform_unit_block_lock.sql`.

- **One list, two uses.** The approved entries of the vehicle catalog are the presets in the management system's make and model dropdowns, and they are the list Moto Mangos uses. There is no second list to keep in step: approving an entry makes it a preset for every shop at once.
- **Presets first.** Make, then model, from the presets is the default path everywhere. "Not in the list? Add my own" is the link underneath.
- **A shop's own make and model** is saved straight away with no approval, for any vehicle (motorbike, car, ATV, boat, other). A model now carries its own make, model, vehicle type, engine size and transmission; a model on a preset takes them from the preset (the database copies them, so they can't drift).
- **Required specs** (owner, 11 Nov 2026, final): vehicle type always; engine size and transmission for motorbikes only. For cars, ATVs, boats and "other" both are optional. The same rule holds in the Add my own form, the model edit form, CSV import and the database (`models_required_specs_check`; migrations `20261111000500` and `20261111000600`, the second withdrawing a short-lived rule that cars need a transmission).
- **No duplicates within a shop:** the same make and model of the shop's own can't be added twice, ignoring case and spacing (database rule). Adding something that is exactly a preset is refused with a link to the preset. Models on presets are not affected: the catalog has one entry per generation, and a shop may keep two models on one entry (owner, 10 Nov).
- **Listing on Moto Mangos is the only place approval comes up.** Each model page has a Moto Mangos box:
  - on a preset: "On the Moto Mangos list as …" and a "List this model on Moto Mangos" switch;
  - the shop's own: close matches are suggested ("Did you mean: Use Honda PCX 160 (2026)"), which links the model to the preset in one click; or "Send to Moto Mangos", which puts it in the platform admin's list;
  - waiting: the shop keeps using the model meanwhile;
  - not a motorbike: Moto Mangos lists motorbikes only for now.
- **The admin's list** (`/admin/catalog`) now offers Approve (it becomes a preset for everyone), Merge into an existing entry (every model waiting on it moves to that entry, closest matches listed first), or Reject (the model goes back to being the shop's own, unlisted).
- **Only a model on an approved preset can be switched on for Moto Mangos** (database rule). The switch is stored now and takes effect when the marketplace reads the platform (Phase 3M).
- **CSV import:** a make and model that matches a preset goes on it; one that doesn't becomes the shop's own, with new optional columns `vehicle_type`, `cc` and `transmission` (required for a motorbike). The old "this make isn't in the catalog" errors are gone.
- **Risk to know:** a shop that types "Hodna PCX 160" as its own gets its own model. Nothing blocks a typo at entry; it is caught when the shop goes to list it, by "Did you mean". Exact matches (any case or spacing) are blocked at entry.

**The availability lock under a real race (found and fixed, 11 Nov 2026)**
- While rerunning the tests, the four-way "who gets the bike" race sometimes hung for 20 seconds. Cause: with the exclusion constraint alone, simultaneous overlapping writes for one bike wait on each other in a circle; Postgres cancels one with "deadlock detected" and the API layer retries it, so losers could spin instead of being refused. Earlier runs passed because the requests happened not to overlap closely enough.
- Fix: writes to one bike's blocks queue behind each other (a transaction-level advisory lock on the bike, taken in the trigger). The exclusion constraint is still the rule. Phase 2's booking function takes the same lock, as the review decision asks.
- The test is now twelve simultaneous writers, five rounds, exact outcome every time (one success, eleven clean overlap refusals, within 5 seconds), plus "different bikes don't wait on each other" and "ending a block while another is added".

- **Platform admins land on their page.** Signing in as a platform admin with no shop used to show "You're not in a shop yet" (found by the owner). They now go straight to the catalog requests; an admin who also works in a shop gets a link beside the shop list.

- **Catalog reviews are audited.** Approve, merge and reject each write an audit record under the shop that sent the entry (who decided, the entry, the note, and for a merge the entry it went into). Before, only the entry's own status, note and review time recorded the decision.

Tests: 95 platform unit, 93 database, 50 Playwright, passing locally and against the PR #8 deploy preview.

**Second round of owner feedback (11 Nov 2026, later the same day)**
- **Current fleet by default.** The Fleet list shows the working fleet: sold and retired bikes are kept, with all their records, but stay out of the list. A "Show" control switches between Current fleet, Sold and retired, and Everything; the header counts the working fleet and links to "N sold or retired". Choosing the Sold or Retired status in the filters finds them whatever "Show" says. The choice is remembered with the rest of the view.
- **Bike Details reordered:** the odometer sits where the location was (for owners and managers it is now part of the Details form, with the same lower-reading confirmation), and the location is the last field. Staff and mechanics keep their separate odometer box, since they can't edit the details.
- **"Group by location" and the location filter** are only offered to shops with more than one location.
- **A make and model already in the list can't be added again** for overlapping years (checked when adding a make or model). Found because three overlapping "Honda Test" entries were added during testing; that check previously existed only for a model's own year bands.
- **A note on bikes with sale details but a status other than Sold.** Saving sale details never changes the status (by design), so a bike could look sold on paper while still Active. The purchase and sale section now says so.
- Tests: 92 platform unit, 84 database, 50 Playwright.

**Closed (11 Nov 2026): how the shared catalog and shops' own vehicles fit together.** Decided and built as described above: the catalog link is optional, and approval happens only when a model is listed on Moto Mangos. The notes below are the question as it was first put.
- Today every model must link to a catalog entry, and the catalog only describes motorbikes (engine size and a bike type are required). A shop can add its own entry and use it at once, but each one lands in the platform admin's review list.
- The owner wants shops to add any vehicle (cars, boats, ATVs) with no approval, while Moto Mangos stays tidy: one Honda PCX, not three spellings.
- Recommended: a model's catalog link becomes optional. A shop's own make and model are stored on its model and need no approval. Moto Mangos lists only models linked to an approved catalog entry, so linking (or asking for a new entry) happens when a shop chooses to list a model there, not when it adds a bike. The catalog is pre-loaded with the popular bikes and year ranges so most shops just pick. This changes the spec rule "a model can't be saved without a catalog entry" and needs the owner's OK before any migration.

## Platform Phase 1a: fleet core (branch `platform/phase-1a-fleet-core`, 11 Nov 2026)

Mapping first: `docs/platform/MAPPING.md` (legacy marketplace tables → tenants, locations, models, units, unit blocks; column by column), approved by the owner on 10 Nov 2026 with the decisions in its §8.

**Built**
- **`platform` schema** (owner decision). Platform tables left `public`; `tenants` and `memberships` moved with their functions. Signed-out visitors have no access to the schema. The app's database client (`@mango/db/platform-server`) points at `platform` only and reads the shared catalog with `.schema("public")`. Nothing is granted by default; every function revokes public execute and checks its caller.
- **Migrations** `20261110000100`–`500` and `20261111000100` (all `_platform_`): schema move and set-form RLS helpers (`my_tenant_ids`, `my_role`), `platform_admins`; `audit_events` with a row trigger and a helper; `locations`, `location_hours`, `location_closures`, `create_tenant()`; the catalog link; `models`, `units`, `unit_financials`, `unit_blocks`, `import_fleet()`.
- **Locations.** Time zone, address, map pin, contacts, hours, closures and (empty until 3M) market sit on the location. `tenants.timezone` is gone. A tenant can only be created together with its default location (`create_tenant`, checked when the transaction ends); the default can't be deleted or unset. Only an owner changes a time zone, with a confirm.
- **Catalog.** `public.bike_catalog` stays the one catalog. Added: `vehicle_type` (new `public.vehicle_types`: motorbike, car with a spec schema), `specs`, `requested_by_tenant_id`. A shop can request an entry and use its own pending request; a platform admin approves at `/admin/catalog`. **Platform admin is defined in one place: `platform.platform_admins`.**
- **Models and units.** Several models per catalog entry, each with its own name. Units: plate (free-form, unique per shop, any letter case) or a "plate pending" flag, frame and engine numbers, colour, odometer in km, status, borrowed window, QR token.
- **`unit_blocks`**: one table (allocation, downtime, hold, transfer), one exclusion constraint on `[start, end)`. Phase 1a writes downtime only.
- **Money.** `bigint` minor units with a currency that must equal the tenant's (composite foreign key). `unit_financials` is owner and manager only. The currency locks once a deposit or a financial row exists (trigger; the settings form shows it locked).
- **Tenant keys.** Every child carries `tenant_id` and references its parent by `(tenant_id, id)`.
- **Audit.** Every insert, update and delete on tenants, memberships, locations, hours, closures, models, units, financials and blocks writes `audit_events` (actor, only the changed columns). Imports and catalog requests are logged too. Owners and managers read it; nobody signed in can write it.
- **Role limits** (owner, 10 Nov 2026): owners and managers edit everything. Staff and mechanics add or end downtime, update the odometer (never down: that needs a manager) and switch a unit between active and maintenance. Drivers read only. The database enforces all of it (`units_guard`, policies); the screens only hide what a role can't do.
- **Screens** (375 px and 1280 px, EN and TH): Fleet list with search, model, bike (details, odometer and status, downtime, purchase and sale, mark as sold, QR sticker), add model, add bike, CSV import with a problems table, QR sticker sheet (prints without the app shell), catalog request, locations (details, hours, closures), `/admin/catalog`. Shop settings: distance unit (km or miles) added, time zone moved out, currency shown locked. Maintenance tab: real search by plate or frame number, plus the bikes in maintenance. Fleet is in the sidebar; on a phone it is reached from Maintenance or "You and this device".
- **CSV import.** Hand-written reader (`lib/csv.ts`: quotes, line breaks in quotes, BOM, comma, semicolon or tab). `lib/fleet-import.ts` checks the whole file and reports every problem by line and column; `import_fleet()` saves it in one transaction. One row per bike; a new model is created from its catalog code.
- **QR stickers.** `qrcode` package (owner OK). A sticker is a link to `/q/<token>`; the token says nothing about the bike. A member of the bike's shop lands on the bike; anyone else gets "not found".
- **Distances** are stored in km and shown in the shop's unit (`lib/distance.ts`; a reading typed in miles comes back as the same miles).
- **Forms keep what was typed** when the server answers with an error (they are submitted by script, with the plain form action as the no-JavaScript fallback).
- **Demo seed**: BSR's address, contacts, hours and a yearly Songkran closure; a platform admin (`admin@mangoworks.demo.test`); 20 demo bikes in 11 models read from `apps/platform/scripts/demo/bsr-fleet.csv` through the real reader and checks. Plates and frame numbers are fake (`DEMO-…`); one bike has no plate. Safe to run again.

**Tests** (all passing locally, 11 Nov 2026)
- Unit: 76 in the platform (CSV, import checks, money, distance, times across daylight-saving changes, form rules), 144 marketplace, 86 core.
- Database: 74 (`npm run test:db -w @mango/platform`). The isolation test now needs a fixture row per tenant in every tenant table (it fails if one is missing, or if a new table has no payload), and tries cross-tenant read, insert, update, delete and "move my row into your shop" as every role and as an outsider, then compares every row of both tenants before and after. Parent keys are tested with the service role. Every function gets a cross-tenant call. No policy may be `using (true)`.
- Playwright: 42 (21 at 375 px, 21 at 1280 px), passing locally, in CI and against the PR #8 deploy preview on staging.
- The hardened test found one real gap while it was being written: `platform_rls_report` and `platform_open_policies` were callable by any signed-in user. Fixed before the migrations were pushed anywhere.
- **No platform table is readable without RLS** (owner's question, 11 Nov 2026). Checked in the database on local and staging: all 11 tables in the schema have RLS on with at least one policy, signed-out visitors have no access to the schema, and a new table gets no automatic grants (the schema's default privileges name the service role only). The check found leftover grants on `tenants` and `memberships` from their Phase 0 creation in `public` (signed-out `select`; `truncate`, `references`, `trigger`). They couldn't be used, and migration `20261111000100` removes them. Two tests now hold this on every run (`platform_exposure_report`, `platform_schema_access`), including for tables without a `tenant_id` and with no views allowed until one has its own test.

**Server response time per page** (median of 5, signed in as the BSR owner, 20 bikes; `TIMINGS=1 npx playwright test timings --project=desktop`)

| Page | Local production build | Deploy preview (US East → Singapore) |
| --- | --- | --- |
| Dashboard | 53 ms | 1.2 s |
| Maintenance | 51 ms | 1.4 s |
| Maintenance search | 56 ms | 1.5 s |
| Fleet | 60 ms | 1.3 s |
| Model | 57 ms | 1.5 s |
| Bike | 65 ms | 1.6 s |
| Add bike | 48 ms | 1.2 s |
| Import CSV | 42 ms | 1.3 s |
| QR stickers (all 20) | 65 ms | 1.7 s |
| Locations | 44 ms | 1.5 s |
| Location | 61 ms | 1.7 s |
| Shop settings | 46 ms | 1.0 s |
| Team | 39 ms | 0.9 s |

**Acceptance checks not truly tested**
- **Scanning a printed sticker with a phone camera.** Tested: the code's link opens the bike for its shop and "not found" for anyone else. Not tested: that a real camera reads the printed code at sticker size. Needs a phone and a printout.
- **Printing.** The sheet hides the app shell with print styles; no test prints a page or checks label alignment.
- **Legacy mapping.** MAPPING.md is a design. No legacy row has been moved; the mapping is exercised for the first time at 3M.
- **"Selling a unit with future bookings is refused"** is tested with a future block (allocation and downtime kinds), as the spec says for this phase. Real bookings arrive in Phase 3.
- **Two people blocking the same bike at once**: tested with four parallel requests on a local database (one wins). Not tested under load or against the hosted database.
- **Time-zone change warning**: the confirm dialog is not driven by a test (no test changes BSR's zone, because other tests read it). The owner-only rule itself is tested in the database.
- **Thai text**: key-for-key parity with English is tested; the wording has not been read by a Thai speaker.

**Staging (11 Nov 2026)**
- All six Phase 1a migrations are on `mango-works-staging` (`supabase db push --db-url`, dry run first; live untouched), `platform` is in its Exposed schemas (owner), and the demo seed has run there (11 catalog entries added, 20 demo bikes).
- **Live needs `platform` added to API › Exposed schemas when this merges.**
- Preview pages take 0.9-1.7 s on the server against 40-65 ms locally: the functions run in US East and each query crosses to Singapore. Pages make 3-6 queries (membership, fleet, catalog, locations, blocks, money), mostly in parallel. The move to Singapore functions is already planned before Phase 4.
- Because `tenants` moved schema on staging, the Phase 0 build on the platform site's production URL stops working against staging until this branch is merged.

**Deferred / known issues**
- Model photo upload (the column exists; upload comes with the online booking page, with its own storage policy and cross-tenant test).
- Booking-mode counts are checked when a model is saved, not when a bike later leaves the fleet; Phase 2's availability function takes the smaller number.
- Odometer history is one current value; the readings log is Phase 1b.
- The audit log has no viewer yet (before Gate A).
- A shop slug of `q`, `admin`, `login`, `auth` or `offline` would collide with a route; sign-up (Phase 11) must reserve them.
- `apps/platform/CLAUDE.md` still says "allocations/downtime"; the spec's handoff section is the source for that file and wasn't edited.
- Running the seed prints a harmless Node warning about module type.

## Platform Phase 0: foundations (merged in PR #7, 10 Nov 2026)

**Built**
- Migrations (`20261109000100`–`300`, all `_platform_`): `tenants` (name, slug, country, currency, timezone, locale; no defaults, time zone checked by a trigger), `memberships` (owner, manager, staff, mechanic, driver; one user can be in several tenants), RLS helpers in a `platform_private` schema the API doesn't expose, `tenant_members()` for the team list, `set_member_role()` / `remove_member()` (owners change anyone; managers only staff, mechanics and drivers; a tenant always keeps an owner), and `platform_rls_report()` (service role only) listing every table with a `tenant_id`.
- `apps/platform` (Next.js 16, same versions as the marketplace, plus `@sentry/nextjs`): sign-in by email + password, email link, Google and LINE (buttons from `NEXT_PUBLIC_AUTH_PROVIDERS`); shop picker for people in several shops; `/[tenant]/…` shell with a sidebar on wide screens and a tab bar on phones; the 4 staff tabs (Dashboard, Orders, New order, Maintenance) laid out with "Arrives in Phase N" placeholders; Team and Shop settings for owners and managers; "You and this device" page with language (EN/TH), appearance (match device/light/dark) and tab bar position (top/bottom), each a per-device cookie; installable PWA (manifest, icons, service worker with an offline page); Sentry, off when the DSN is blank.
- Roles: owners, managers and staff see all 4 tabs; mechanics Dashboard + Maintenance and open on Maintenance; drivers Dashboard + Orders. Team and Shop settings: owners and managers.
- Demo seed: `npm run seed -w @mango/platform` (local) and `npm run seed:staging` — BSR Bike Shop (TH/THB/Asia/Bangkok) with a user per role, Saigon Scooters (VN/VND/Asia/Ho_Chi_Minh), and `both@demo.test` in both. Password = `DEMO_PASSWORD` in `apps/platform/.env.local` (the repo is public, so never committed).
- Tests: 35 unit; 26 DB tests (`npm run test:db -w @mango/platform`), incl. the acceptance check that no member of one tenant, in any role, can read any row of the other, for every table the RLS report lists (new tables are covered automatically); 18 Playwright tests at 375 px and 1280 px.
- CI: platform added to the matrix; new job starts a local Supabase in CI and runs the RLS tests, the seed and Playwright.
- Netlify: `apps/platform/netlify.toml` + ignore script. Marketplace ignore script no longer rebuilds for `supabase/`-only commits.

**Staging and preview (10 Nov 2026)**
- `mango-works-staging` has all 30 migrations (pushed with `supabase db push --db-url`, never `--linked`) and the demo seed (`npm run seed:staging`).
- Netlify site `mango-works-platform` (package dir `apps/platform`, every context on staging). It didn't auto-detect Next.js, so `apps/platform/netlify.toml` names `@netlify/plugin-nextjs`. The Netlify Drawer is off for deploy previews (it covered the phone tab bar).
- Functions run in US East (the plan can't change the region), so each page waits on round trips to Singapore. Playwright against a preview (`PLAYWRIGHT_BASE_URL`) gets 15 s waits, 60 s per test and 2 workers; local and CI keep the defaults. All 18 pass against the PR #7 preview.

**Dashboard, look and speed (10 Nov 2026, change requests #43-44)**
- Dashboard: four tabs (Today, Tomorrow, Upcoming = the 7 days after tomorrow, Late) with a count each; Late is highlighted when it has items. `lib/dashboard.ts` puts each item in exactly one tab. No items yet: each phase feeds its own in. The open tab is kept in `?view=`.
- Decided (owner, 10 Nov 2026): a pickup, delivery or collection whose date has passed and isn't done shows under Late, in its own "Missed" section. The spec's Late sentence says so.
- Look: page `#f4f4f5`, panels white, orange `#c2410c`. Contrast (WCAG 2): white on orange 5.18:1; orange on white 5.18:1, on the grey page 4.71:1; grey text 7.03:1 or better. Dark mode keeps the same orange for fills (white on it 5.18:1) and uses a lighter orange `#fb923c` for text and focus rings, because `#c2410c` on dark grey is only 3.55:1. Ratios are recorded in `app/globals.css`.
- Speed: every route has a `loading.tsx` skeleton; nav links prefetch (Next.js default in production builds). `getUser` checks the access token locally (`getClaims`) instead of calling Supabase Auth, which removes one round trip per page.
- Preview timings, median of 5, signed in as the BSR owner, 1280 px, measured from Thailand against US East functions:
  - Tap to first response: 1.5-2.7 s before, 60-75 ms after (the skeleton).
  - Tap to page content: 1.5-2.7 s before, about 1.4 s after.
  - Full page load: 1.5-2.3 s before, 1.1-1.7 s after.
- Known: because pages now stream behind their loading state, a role opening an admin page it can't see (Team, Shop settings) gets the not-found page with HTTP status 200, not 404. No data is sent. A shop you're not in is still a real 404: the shop picker sits in the `(start)` route group so no loading state wraps the shop layout's membership check.
- Remaining per-page round trips: one memberships query (plus the Team list on Team). The rest of the wait is US East to Singapore.
- Tests: 46 unit, 26 DB, 22 Playwright (11 at 375 px, 11 at 1280 px), all passing locally, in CI and against the PR #7 preview.

**Decided (9 Nov 2026, owner)**
- Sentry added; DSN from env, no-op when unset.
- Staff language and tab bar position are per-device cookies; no `/th` URL prefix.
- Every platform Netlify context points at staging until Gate A.
- Branded sign-in emails deferred (Supabase default emails until then).
- The marketplace `profiles` trigger stays: every auth user, staff included, gets a marketplace profile.
- Desktop works fully for every staff-app screen: same pages, sidebar instead of the tab bar; forms are native inputs and selects, so mouse and keyboard work everywhere.

**Deferred / known issues**
- Inviting team members is Phase 11 (spec). Until then members are added by the seed script or by Mango Works with the service role. Owners and managers can change roles and remove members.
- Tenant columns for later phases (plan, VAT, Stripe, LINE channel, booking rules, marketplace switches) are added by those phases.
- Google and LINE sign-in need the OAuth apps registered under Mango Works and enabled in staging (steps in the PR). Not tested end to end yet; email sign-in is.
- Sentry source-map upload isn't set up (needs `withSentryConfig` and an auth token), so browser stack traces are minified.
- "Pull down to refresh" on the Dashboard is a Refresh button (installed apps have no browser pull-to-refresh). A gesture can come with Phase 3's data.
- The UI and manifest say "Mango Works" until the product name is chosen.
- 2FA, session list and audit log viewer: Phase 11.

## Step 2: marketplace/booking-fees, done (merged in PR #6, 9 Nov 2026)

- From `booking-flow` (commit `ec7de98`) only: `lib/fees.ts`, `lib/fee-lifecycle.ts`, `lib/flags.ts`, `lib/fees.test.ts`, `lib/fee-lifecycle.test.ts` (23 tests). The WIP `marketplace_bookings` migration and everything else stayed behind. `booking-flow` is kept on GitHub for now.
- `fees.ts` takes the market's fee settings: `bookingFee(rental, market)` and `priceBreakdown(…, market)` with `MarketFeeSettings = { currency, feeMinimum, feeRoundingUnit? }`. Amounts are integer minor units of `currency` (THB satang, JPY yen); the exponent comes from `Intl`. No ฿50 or THB in the code. The caller (checkout, not built) supplies the settings: THB, ฿50 minimum, rounding 1 for Bangkok until markets arrive at the adapter switch. Because the adapter still returns whole baht, checkout must convert to satang before calling.
- `fee-lifecycle.ts` takes the shop's IANA time zone on every function. `lib/zoned-time.ts` (`addCalendarDays`) does the DST-aware calendar arithmetic with `Intl` only, no new dependency.
- Tests: 8 fee, 20 lifecycle (the original 23, reworked, plus DST cases), 6 zoned-time.

### Decided (9 Nov 2026, owner)

- **Fee rounding:** the booking fee rounds to whole currency units, halves up, whatever the minor units of the rental. The rounding unit is a per-market setting (`feeRoundingUnit`, in whole units, default 1; e.g. 10 → nearest ฿10).
- **Fee deadlines:** "charged 3 days before pickup" and "unpaid 2 days before pickup → cancelled" are calendar days at the pickup's clock time in the shop's time zone, not 72/48 hours. Across a DST change the gap is 71 or 73 hours. A clock time skipped by a spring-forward change moves forward by the gap; a repeated one takes the earlier instant. `docs/marketplace/SPEC.md` (Failed card charge) updated from "48 hours" to match.
- `BOOKING_ENABLED` is off unless set to exactly `"true"`, and nothing imports `flags.ts` yet, so the site is unchanged whatever the value. Added to `.env.example`. `PLATFORM_EVENTS_SECRET` from `booking-flow`'s `.env.example` was not brought over (nothing uses it).
- The `marketplace` branch (fully merged into `main`) was deleted locally and on GitHub: git can't hold both `marketplace` and `marketplace/…` branches.
- Nothing moved to `packages/core`: the fee and its states are marketplace-owned (`docs/INTEGRATION.md`), not shared rules.

## Step R: done (merged in PR #5)

- `apps/marketplace`: the Bike-Booking app, moved with `git mv` so history is kept.
- `packages/core` (`@mango/core`): rental-days, pricing, availability, closures, money, time, with their tests. Logic unchanged.
- `packages/db` (`@mango/db`): Supabase client factories and `database.types.ts`; `npm run db:types` writes there.
- `packages/config` (`@mango/config`): tsconfig base, ESLint presets with the monorepo boundaries, Prettier base.
- Root npm workspaces with one lockfile; CI (`.github/workflows/ci.yml`); `apps/marketplace/netlify.toml` with an ignore command.
- Docs: `docs/platform/SPEC.md`, `docs/marketplace/*`, the merged `docs/INTEGRATION.md`, and CLAUDE.md files at the root, in the marketplace and in the platform.

## Phase 1b: fleet care (to build)

- Plan: `docs/phase-1b-plan.md` (draft 1, 19 Nov 2026).
- Vehicle notes field (fitted accessories), see SPEC Vehicle record: column exists, screen only. Still to do: the staff app's bike card and the Fleet search.

## Next

1. Owner: try the Phase 1a click-through on the deploy preview (phone and desktop), review PR #8, then follow `docs/RUNBOOK-GO-LIVE-PLATFORM.md` after it merges (it covers exposing `platform` on live, in the right order).
2. Owner: register Google and LINE sign-in for staging (not tested end to end yet).
3. Owner: archive `mango-works-platform` (the old repo) if not done yet.
4. Then Phase 2 (pricing + availability), 3 (orders + calendar), 3M (marketplace switch), 1b (fleet care).

## Open

- Platform product name.
- Shared time-zone helper: `lib/zoned-time.ts` is generic (any IANA zone, DST-aware). It may belong in `@mango/core/time` when platform Phase 2 gives that module a time-zone argument; not moved without the owner's say.

## Hard-coded Thailand assumptions (inventory, not fixed)

Step R moved this code unchanged. Each item has a target:
- **P2:** platform Phase 2 (pricing + availability engine). `@mango/core` takes a currency and a time zone.
- **AS:** the marketplace adapter switch after platform Phase 3. Markets arrive, and money moves to minor units.

Marketplace paths are relative to `apps/marketplace/`. Line numbers are as of the Step R branch.

### packages/core

| File:line | What | Target |
| --- | --- | --- |
| `packages/core/src/time.ts` | **Done in Phase 2, stage 3.** The rules are generic in `zoned.ts` (a time-zone argument, no fixed offset, daylight saving handled). `time.ts` keeps the marketplace's names (`toBangkok`, `bangkokDateTime`, `addDays`, `formatBangkok` and the rest) as thin wrappers that pass `Asia/Bangkok`; the fixed UTC+7 arithmetic is gone. The wrappers go when the marketplace gets markets | 3M |
| `packages/core/src/availability.ts:57` | Repair back-on dates compared as Bangkok calendar days. Stays with the pool rule, which is retired at 3M (phase-2-plan §2.6) | 3M |
| `packages/core/src/availability.ts:75` | "Bangkok midnight = 17:00 UTC the day before" boundary. The same | 3M |
| `packages/core/src/money.ts` | **Done in Phase 2, stage 3.** The rules are generic in `currency.ts` (`toMinorUnits`, `fromMinorUnits`, `formatWholeAmount`, by the currency's ISO 4217 exponent and the viewer's locale). `money.ts` keeps `bahtToSatang`, `satangToBaht`, `formatBaht` and `assertWholeBaht` as thin wrappers that pass THB, until the marketplace's money moves to minor units | 3M |
| `packages/core/src/currency.ts` (`currencyExponent`), `apps/platform/lib/money.ts` (`minorExponent`) | **Not Thailand, but the same kind of assumption: the number of decimal places is read from `Intl`, which does not always agree with ISO 4217.** For IDR, HUF, COP, PKR, LAK and MMK, `Intl` (CLDR) answers 0 decimal places, where ISO 4217 and the payment providers use 2 (checked on Node 24: all six answer 0; THB 2, JPY 0, VND 0, KWD 3 are right). A shop in one of those currencies would have its amounts stored and sent 100 times too small or too large at the payment boundary. Nothing takes payments yet. **To fix before a shop in any of those six currencies takes payments:** a table of ISO 4217 exponents in `currency.ts`, used by both functions, with `Intl` kept for display only | Before payments (Phase 7) |
| `packages/core/src/pricing.ts` | Day tables require whole baht (`assertWholeBaht`) and a ฿10 step. Since stage D1 the arithmetic is the currency-neutral one in `price-list.ts`; only the marketplace's wrapper keeps baht, until 3M | 3M |
| `packages/core/src/pricing.ts:61,79` | Autofill rounds to the nearest ฿10, a THB-sized step | P2 |

### apps/marketplace

| File:line | What | Target |
| --- | --- | --- |
| `lib/data/types.ts:233-234` | `NewBooking.payment.currency: "THB"` literal type | AS |
| `lib/fees.test.ts`, `lib/fee-lifecycle.test.ts` | Test fixtures use THB / ฿50 and `Asia/Bangkok`; the code takes currency, minimum and time zone as arguments | none |
| `lib/data/types.ts:235` | `referralCode` passes through; there are no per-market referral rules in code yet (the referral program isn't built) | AS |
| `i18n/request.ts:14` | next-intl `timeZone: "Asia/Bangkok"` | AS |
| `app/(customer)/[locale]/layout.tsx:39` | `timeZone="Asia/Bangkok"` on the customer intl provider | AS |
| `app/admin/layout.tsx:16` | `timeZone="Asia/Bangkok"` on the admin intl provider | AS |
| `app/vendor/layout.tsx:42` | `timeZone="Asia/Bangkok"` (hidden vendor area) | AS |
| `lib/search-params.ts:33,72-77` | Search dates read as Bangkok wall-clock time (`bangkokDateTime`) | AS |
| `app/vendor/actions/fleet.ts:54,316`, `app/vendor/fleet/page.tsx:20` | "Today" is the Bangkok date (hidden vendor area) | AS |
| `app/admin/page.tsx:77`, `app/admin/shops/page.tsx:43`, `app/admin/shops/[id]/page.tsx:85-86` | `formatBangkok` for admin timestamps | AS |
| `components/customer/cards.tsx:88,154,173,178` | `formatBaht` on search cards | AS |
| `components/customer/inclusions.tsx:65` | `formatBaht` for the deposit | AS |
| `app/(customer)/[locale]/bikes/[slug]/[shop]/page.tsx:168,171,217,222,259` | `formatBaht` on the listing page | AS |
| `app/admin/shops/[id]/page.tsx:243,281,289,308,310`, `app/vendor/extras/page.tsx:62-68`, `app/vendor/fleet/[id]/model-form.tsx:114`, `components/vendor/price-editor.tsx:128,173-174` | `formatBaht` in admin and the hidden vendor area | AS |
| `components/vendor/price-editor.tsx:48,138`, `lib/validation/vendor.ts:368` | Price input strips `฿` only | AS |
| `lib/google-maps.ts:44` | `BANGKOK` default map centre (used by `components/customer/map-view.tsx:56`, `components/vendor/map-picker.tsx:95`) | AS |
| `lib/validation/vendor.ts:106-114` | Shop coordinates limited to lat 5–21, lng 97–106 ("Thailand and its neighbours") | AS |
| `app/admin/actions.ts:312-314` | Station coordinates limited to "roughly Thailand" | AS |
| `app/admin/stations/station-form.tsx:44` | Stations have a Thai name only as the second language (`name_th`) | AS |
| `lib/inclusions.ts:59-64` | Riding-area options `bangkok` / `province` / `thailand` / `cross_border` (DB enum `usage_area`) | AS |
| `app/layout.tsx:21-22` | Root metadata "Motorbike Rental Bangkok" | AS |
| `messages/en.json:3,5,542,628,629,649,732` (and the same keys in the 9 other locale files) | "Bangkok" in titles and SEO text | AS |
| `messages/en.json:308,720` (and the other locale files) | "Bangkok only" riding-area label | AS |
| `messages/en.json:280,421,504-507,606` (and the other locale files) | `(฿)` in form labels | AS |
| `e2e/customer.spec.ts:24,40,53-59` | Expected prices in `฿` | AS |
| `e2e/areas.spec.ts:6`, `e2e/languages.spec.ts:70` | Expect the "Motorbike rental in Bangkok" heading | AS |
| `components/customer/shop-info.tsx:6`, `app/vendor/settings/forms.tsx:159` | Weeks start on Monday, "as calendars in Thailand show it" | AS |
| `netlify/functions/supabase-keep-alive.mts:21` | Comment only (07:00 Bangkok); the schedule is UTC | none |

Phone numbers are already international (`lib/validation/profile.ts:3` and `lib/validation/vendor.ts:85` normalise to `+<country><number>`; tests cover a UK number), so there's nothing to change there.

Outside the two folders inventoried: `supabase/migrations` hard-codes `Asia/Bangkok` in `20261105000100_fleet_modes.sql` (3) and `20261107000200_search.sql` (11), and defaults `currency` to `THB` in `20261104000900_country_currency.sql`. New migrations change these. Applied migrations are never edited.
