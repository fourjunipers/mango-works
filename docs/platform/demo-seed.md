# Demo data (the seed)

`apps/platform/scripts/seed.mts` fills a local or staging database with demo shops, users and data. It runs only against local Supabase or the staging project, never live.

```bash
npm run seed -w @mango/platform            # local Supabase
npm run seed:staging -w @mango/platform    # mango-works-staging
```

Every demo user's password is `DEMO_PASSWORD` from `apps/platform/.env.local` (never committed). The platform admin (`admin@mangoworks.demo.test`) has a password of its own, `DEMO_ADMIN_PASSWORD` in the same file: 16 characters or more, and not the shared one. Each run sets it on the account; without it the demo has no platform admin, and an account from before is one no longer. CI runs the seed before the browser tests.

## What it makes

- **Shops:** BSR Bike Shop (`/bsr`, THB, Bangkok), Saigon Scooters (`/saigon-scooters`, VND), Big Fleet Demo (`/big-fleet`, USD, New York).
- **Users:** one per role at BSR (`owner@`, `manager@`, `staff@`, `mechanic@`, `driver@bsr.demo.test`), Saigon's owner and staff, one user in both shops, Big Fleet's owner and a platform admin.
- **BSR's fleet:** 26 demo bikes from `scripts/demo/bsr-fleet.csv` (fake `DEMO-` plates), read through the import screen's own CSV reader; tax and insurance records in every state.
- **BSR's bookings (Phase 2 stage 11):** prices, a helmet and a delivery, extras, two coupons (`WELCOME10`, 10% at the counter and on the booking page; `MOTO200`, Moto Mangos only), overbooking with a 60-minute hold, three bookings (one short) and a hold, on the two models the seed picks (the most bikes and the fewest, ties by name).
- **BSR's orders in every status (Phase 3 stage 12):** on the six Honda Wave 125i (`DEMO-021` to `DEMO-026`), which nothing else books.
- **Big Fleet:** 150 bikes in 5 models (fake `BIG-` plates).

## Orders in every status

Made through the app's own booking code (`bookAsStaff()`, so each has its booking charge) and the order functions, as BSR's staff and owner. The Wave is priced at ฿200 a day; the returning-customer discount is switched on (10% after one completed rental).

| Customer | Stored status | Shown as | What |
| --- | --- | --- | --- |
| Anna Demo | booked | Reserved | Days 4 to 6, coupon WELCOME10 (฿400 less 10%: ฿360) |
| Ben Demo | draft | Draft | Days 14 to 16; holds no bike |
| Chai Demo | new | Held | Days 20 to 22, held for the shop's hold time (see below) |
| Dao Demo | booked | Picked up | From an hour before the seed ran, for two days |
| Eve Demo | booked | Picked up, overdue | Three days ago to yesterday, still out |
| Fern Demo | booked | Returned | Picked up and brought back early on the day the seed ran |
| Fern Demo | booked | Reserved | Days 24 to 26, 10% returning-customer discount (฿360) |
| Gus Demo | archived | Archived | Returned, paid in cash, archived |
| Hana Demo | canceled | Cancelled | Days 12 to 13, cancelled at the customer's request |
| Ivan Demo | booked | Mixed | One bike out now, one reserved for days 8 to 10 |
| Jon Demo | booked | Reserved | Two bikes for days 30 to 32; one cancelled, the booking re-priced |

Days count from the day the seed first ran, on the shop's clock, at 10:00. **Not seeded:** `requested` (a Moto Mangos request, Phase 3M) and an online hold cancelled as `expired` (online channels only).

`e2e/demo-seed.spec.ts` ("Stage 12 accept: demo seed in every status") checks the list after CI's seed run.

**Which database it writes to** is checked by `lib/seed-target.ts` before any client is made: without `--staging` only a local address is accepted; with it, only the staging project (`qafhmdxsodeqkeznafaq.supabase.co`, exact host). Live is refused. `load-bsr-pricing` uses the same check.

## Running it again

The seed is safe to run again. It updates the shops and users, imports only bikes not already there, and makes prices, extras and coupons only where missing. The Phase 2 bookings are made only when BSR has none. The orders in every status are made once, when no rental books the Wave yet.

A hold runs out within the hour. Each run makes the demo's holds live again: the Phase 2 hold when none is live, and Chai's order held again (`hold_order()`) when its hold has run out. So run the seed just before showing a hold.

Times that were "now" when the seed first ran stay where they were: Dao's rental falls overdue two days later, Ivan's out bike the next day. For a fresh set, reset the local database (`npx supabase db reset`) and seed again.

## Who may book the demo bikes

Browser tests share BSR's demo bikes. Which spec may book or read which bike is written in `apps/platform/e2e/fleet-claims.ts` and checked by `apps/platform/tests/fleet-claims.test.ts`. A test that books "from now" or drags on the timeline makes a vehicle of its own (`e2e/own-fleet.ts`). No test may book the Wave.
