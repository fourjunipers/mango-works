# Vehicle Rental SaaS — Spec & Build Plan

Nov 16, 2026 · @Mark

## Verdict

Yes, Claude Code can build this. It can match Booqable's core features and quality for vehicle rentals, and beat it in the areas that matter to a bike or car shop. It won't match all of Booqable on day one. Booqable has been refined across thousands of shops and has a long tail of features. The plan copies the \~80% that rental shops use, skips the generic-equipment extras, and adds vehicle features Booqable doesn't have.

**Where we can beat Booqable for vehicles**

- Every vehicle is a unique unit with a plate, VIN, tax and insurance log, odometer, service schedule, purchase/sale price ~~and lifetime profit~~ (24 Dec 2026: no profit per vehicle). Booqable treats vehicles as generic stock items.
- A guided check-out/check-in on a phone: photos, fuel, odometer, a tap-to-mark damage diagram and a signed contract.
- Customer KYC: passport, driving licence and IDP capture with expiry checks, plus deposit tracking.
- Long-term rentals as a first-class flow: monthly rates, extensions, recurring payments and renewal reminders.
- Thailand-ready: THB, Thai VAT, PromptPay, and LINE notifications next to email (24 Dec 2026: no LINE messages to customers).

**What's hard (and how we handle it)**

| Risk | Why it's hard | Approach |
| --- | --- | --- |
| Double bookings | Buffers, downtime, partial pickups and two staff booking at once | Postgres exclusion constraint on unit time ranges, so the database rejects any overlap |
| Tenant data leaks | One database serves many shops | Row-level security on every table, plus automated tests that try cross-tenant reads |
| Payments breadth | Booqable supports 7 processors | Stripe only (cards + PromptPay), each shop connects its own account; Omise later if asked |
| Deposit holds | Card holds expire (typically 7 days) | Hold for short rentals; for long rentals, take the deposit and refund it |
| Native mobile app | Separate iOS/Android codebases | Installable PWA first; native wrapper later |
| Website builder | Booqable ships 80+ templates | 5 good templates, not 80+, built after the BSR pilot; booking page ~~+ widget~~ first (24 Dec 2026: a button, no widget) |
| Product quality | Edge cases only show up in real use | ~~BSR runs on it in parallel with Booqable before any other shop signs up~~ (24 Dec 2026: BSR needs card payments and online booking first, then changes over in one go) |

**Rough effort:** one build phase is about one to two weeks of steady Claude Code sessions. That puts BSR running on it in about 3–5 months (Phases 0–10), and a version you can sell to other shops 1–2 months after that. The ongoing costs are support, uptime and payments compliance, not the code.

## Booqable features mapped to our plan

This inventory comes from Booqable's [pricing and feature comparison](https://www.booqable.com/pricing), its [order workflow docs](https://help.booqable.com/en/articles/3845244-the-booqable-order-workflow) and its [July 2026 Bo AI release](https://booqable.com/whats-new/july_30_2026/). Booqable's plans are Start $29, Grow $69, Scale $149 and Custom from $349 per month (yearly billing), with paid add-ons for website builder, mobile POS, barcodes, deliveries and extra locations. Phase numbers refer to the build plan below.

| Booqable feature | Our plan | Phase |
| --- | --- | --- |
| Products, variations, services, sales items | Match. Vehicle models + units; extras (helmets, phone holders, insurance) as add-on products | 1 |
| Real-time stock, unique item tracking | Improve. Every vehicle is a unit with plate, VIN, docs and odometer | 1 |
| Buffer time | Match. Per model, before and after | 2 |
| Downtime scheduling | Improve. Linked to maintenance jobs and service-due alerts | 1 |
| Sub-rentals / temporary stock | Dropped (11 Nov 2026): borrowed units (sub-rentals) are not needed | 1 |
| Overbooking / shortage flags | Match, as a shop setting (off by default). Shortage warning on the order and dashboard | 3 |
| Multi-location | Match. Locations per tenant; transfers between shops | 11 |
| Barcode scanning | Improve. QR sticker per vehicle, scanned with the phone camera | 5 |
| Flexible pricing, seasonal/weekend rules | Improve. Day/week/month tiers + date-range rules + long-term rates | 2 |
| Taxes, coupons, recurring-customer discounts | Match. Thai VAT 7% default, inclusive or exclusive | 2 |
| Per-order and per-product deposits, waivers | Match. Per model, with waiver per customer | 2 |
| Order workflow: new, draft, reserved, picked up, returned, archived, canceled; partial (mixed) status; revert | Match | 3 |
| Availability calendar, planner, internal notes | Match. Timeline per unit (Gantt) + day list | 3 |
| Customer database, custom fields, tags | Improve. Adds passport, licence, IDP, nationality, hotel/condo address | 4 |
| Quotes, contracts, invoices, packing slips | Match, minus quotes and packing slips. Thai tax invoice format; rental agreement in EN/TH | 6 |
| E-signatures | Match. Signed on the phone at check-out, with audit trail | 5 |
| Automated + custom emails | Improve. Email ~~plus LINE messages~~ to customers; no LINE messages to them (24 Dec 2026) | 6 |
| Online payments, payment requests, pre-auth, down payments, refunds, offline payments | Match. Stripe Connect (cards, PromptPay) + cash/transfer recording | 7 |
| Tap to Pay / mobile POS | Match. Stripe Tap to Pay in the staff app (Phase 12) | 12 |
| Booking page, website integration, custom domain, checkout customization, minimum notice, away mode, QR confirmation emails, cross-sell | Match, except product collections and cross-sell (not needed). Adds pay-later with an automatic charge before pickup (later, 24 Dec 2026) | 8 |
| Website builder (80+ templates) | Simplified. 5 good templates instead of 80+, ~~plus the embed widget~~ (24 Dec 2026) | 11 |
| Reports: availability, fulfilment, product performance, ROI, customers, coupons | Improve. Sales history with period compare, filters and daily cash close; ~~profit per vehicle~~ (24 Dec 2026: none; sales history is simple lists and search) | 10 |
| User seats, permissions, enforced 2FA | Match. Roles: owner, manager, staff, mechanic | 0 / 11 |
| CSV/Excel import and export | Match. Includes a Booqable importer | 10 / 12 |
| API, Zapier, GA4, Google Ads, Meta Pixel, Xero, Mailchimp | Partly. API + webhooks, GA4, Google Ads conversions; others later | Later |
| Deliveries add-on with routing | Simplified. Delivery/collection address, fee, driver assignment | 8 |
| 10+ backend languages | English + Thai, built ready for more | 0 |
| Bo AI assistant (briefings, Q&A, account review) | Later. Claude-powered daily briefing + ask-your-data | Later |

## Product scope

This is a multi-tenant SaaS: each rental shop signs up, gets its own workspace, and runs its whole operation from it. BSR Bike Shop is tenant #1 and the pilot. Mango Works Co., Ltd. is the parent company. The platform's product name is still to be chosen ("the platform" until then). The marketplace is Moto Mangos, marketed separately as the platform's official marketplace partner.

**Who uses it**

- **Shop owner/manager:** fleet, pricing, reports, settings, team.
- **Front-desk staff:** bookings, check-out/check-in, payments, customer documents, on desktop or phone.
- **Mechanic:** maintenance jobs, downtime, odometer and service logs.
- **Driver:** today's deliveries and collections.
- **Renter (public):** browses, books and pays on the shop's booking page; signs the contract; gets email~~/LINE~~ updates (24 Dec 2026).
- **Platform admin (you):** tenants, subscriptions, feature flags, support access.

**Vehicle types:** motorbikes/scooters first, then cars. Per-model specs come from a vehicle-type template (bike: cc, ABS, keyless; car: seats, transmission, fuel type), so new types need no new code.

**Out of scope for v1:** native iOS/Android apps, processors other than Stripe, accounting sync, an AI assistant that acts on bookings (the read-only support assistant is in scope, see Support assistant and support chat). All are listed under Later in the build plan.

**How it connects to the Bike-Booking marketplace: one platform, two front doors.** Rather than syncing two separate systems, the marketplace becomes a customer-facing site that runs on this platform's data.

1. **One source of truth.** Every shop's fleet, prices, availability and bookings live here. A marketplace booking is just an order with channel = marketplace, so it lands on the shop's calendar and staff app like any other booking, with no double-booking.
2. **Shops opt in.** A setting per shop: "List my bikes on the marketplace". Only opted-in shops and models appear there.
3. **Shops without a subscription can still list.** They get a free "Marketplace" plan: fleet, calendar, bookings and the staff app, without sales history, maintenance or the other paid modules. This replaces the separate vendor backend in Bike-Booking, and it doubles as a way to sign up new paying shops.
4. **Marketplace rules stay marketplace-only.** The booking fee, request-to-book, referrals and the shop ranking run in the marketplace front end. The booking fee is 10% of everything booked through Moto Mangos (the rental after discounts or coupons, paid extras and delivery; never the deposit), for the whole booked length, with a minimum per currency (฿50 for THB) and never more than its base, rounded to the nearest whole unit (half up) and fixed at booking. The base is what the renter sees: with VAT for a shop whose prices include it, before VAT for a shop that adds it on top; extensions arranged with the shop afterwards carry no fee. It is charged on Moto Mangos' own Stripe account (not as a Connect platform fee; see Review decisions › Payments), on marketplace orders only; direct bookings stay commission-free. Decided 19 Nov 2026 (docs/phase-3-plan.md §7.3).
5. **Order of work.** Decided: one system in one monorepo on one database (see Repository and database). The Bike-Booking vendor backend stays paused; its customer site reads shop data through its adapter. After Phase 3 the adapter switches from its temporary tables to this platform's marketplace\_api functions, so Phase 8 needs no separate marketplace API. The contract is docs/INTEGRATION.md (its rules section is binding here). The marketplace can launch with BSR at Phase 8; the legacy Bike-Booking shop tables are dropped after the switch. Other shops join after Phase 11, when sign-up and the free Marketplace plan exist.

## Tech stack and architecture

The stack keeps your existing tools (GitHub, Netlify, Tailwind, Resend, GA) and adds a real database, auth and payments. Your Decap CMS stack is built for static sites and can't run a SaaS.

| Layer | Choice | Why |
| --- | --- | --- |
| App framework | Next.js (App Router) + TypeScript, in a monorepo: platform app (admin, staff app, booking pages, API) and marketplace app, sharing packages | One repo, shared rules; server actions; works on Netlify or Vercel |
| Database | Supabase Postgres until the Neon move (after Phase 3); then Neon Postgres, Singapore, always on | Range types + exclusion constraints for availability; row-level security for tenants |
| Auth | Supabase Auth until the Neon move; then Better Auth run in the apps: email, Google, LINE; 2FA for staff | LINE login matters for Thai staff |
| File storage | Private files (receipts, renewal documents, passports and licences, inspection and damage photos, signed agreements, tax-invoice PDFs) (24 Dec 2026: no photos of the shop's own expenses; customers' proof of payment is included): only in the shop's connected Google Drive; the platform keeps a link (file id) per file (decision 49, 19 Nov 2026; design: docs/platform/file-storage-design.md, decided 20 and 21 Nov 2026). Public listing images (Moto Mangos shop and bike photos): Supabase Storage until the Neon move, then Cloudflare R2. Both behind one storage module | Passports, licences, damage photos, signed PDFs, receipts; shop and bike photos for Moto Mangos listings. No private files are stored on the platform |
| UI | Tailwind CSS + shadcn/ui, light/dark | Fast to build, consistent, accessible |
| Payments | Stripe Connect (Standard accounts) for shop payments (BSR: directly on its own Stripe account, 24 Dec 2026); Mango Works' own invoices for SaaS subscriptions, with Stripe only to collect (card, PromptPay QR) and bank transfer marked paid by hand | Money goes straight to each shop; you never hold their revenue |
| Email | Resend + React Email templates | Already in your stack |
| Messaging | LINE Messaging API (per-tenant channel) | Thai ~~customers and~~ staff (24 Dec 2026: no messages to customers; sign-in with LINE stays) |
| PDFs | Server-side render (react-pdf) | Contracts, invoices, quotes |
| Background jobs | pg\_cron jobs that only queue; the app sends (scheduled functions). No Edge Functions | Reminders, expiry alerts, recurring charges |
| Hosting | Netlify (one site per app) + one shared database in Singapore (Supabase today, Neon after the move) | Low latency for Thailand |
| Monitoring | Sentry + Supabase logs; uptime check | Catch errors before shops do |
| Testing | Vitest (unit), Playwright (end-to-end), pgTAP or SQL tests for RLS | Availability and tenant isolation must be tested |
| i18n | next-intl; English + Thai | Admin and booking pages |

**Non-negotiable rules**

1. Every table has a `tenant_id`. RLS restricts every row to members of that tenant. No query runs with the service key from the browser.
2. Availability is enforced in the database, not only in app code (see Data model).
3. Money is stored as integer minor units (satang) with a currency code per tenant. No floats.
4. All times are stored in UTC and shown in the tenant's time zone (Asia/Bangkok for BSR).
5. Every state change on an order writes an audit event: who, when, from, to.

## Repository and database

Decided 8 Nov 2026: one monorepo with two apps, shared packages and one Supabase database. Step R does the restructure before Phase 0 and changes no behaviour.

**Why.** The platform and marketplace share pricing, availability and booking rules, so they live in one place and a contract change lands in one PR. With one database a marketplace booking is a plain order insert under the same overlap lock: no API or sync to build. Bike-Booking has no shops or bookings yet, so this is the cheapest moment.

**Layout**

```text
mango-works/              Bike-Booking repo, restructured in place, renamed after
├─ apps/
│  ├─ marketplace/        Moto Mangos (today's Bike-Booking site), moved as-is
│  └─ platform/           rental management platform, name TBD (README now, scaffolded in Phase 0)
├─ packages/
│  ├─ core/               pure rules: rental days, day-table pricing, availability maths, closures, money, time
│  ├─ db/                 Supabase client factories + generated database types
│  └─ config/             shared tsconfig, ESLint, Prettier
├─ supabase/              one migrations folder for the one database
├─ docs/
│  ├─ platform/SPEC.md    this doc
│  ├─ marketplace/        SPEC.md, BUILD_PLAN.md, decisions.md, BSR_SEED.md
│  ├─ INTEGRATION.md      the single platform ↔ marketplace contract
│  └─ PROGRESS.md
├─ .github/workflows/ci.yml
├─ CLAUDE.md              root rules (each app also has its own CLAUDE.md)
└─ package.json           npm workspaces
```

**Boundaries** (enforced by ESLint)

- An app never imports from the other app. Shared code goes in packages/.
- packages/core is pure TypeScript: no React, Next.js or Supabase.
- The marketplace reads shop data only through its lib/data adapter. After Phase 3 the adapter reads platform tables through SQL functions in a `marketplace_api` schema that return only shops with marketplace\_listed and marketplace\_approved. createBooking becomes one database function that inserts the order under the overlap lock.
- Table ownership follows docs/INTEGRATION.md §1. Migration names carry the owner: `…_platform_tenants.sql`, `…_marketplace_referrals.sql`.
- Branches carry the app: `platform/phase-N-name`, `marketplace/phase-N-name`.

**Database, auth and hosting**

| Environment | Supabase project | Gets migrations |
| --- | --- | --- |
| Local | Supabase CLI (Docker) | Every branch |
| Staging | mango-works-staging (Singapore, free; created 9 Nov 2026) | Branches under test, pushed by hand |
| Live | Today's Bike-Booking project | Only from main |

- One Supabase Auth user pool. Staff are users with a membership; customers are users with a marketplace profile; one person can be both.
- Two Netlify sites from one repo: the existing bike-booking-th site (apps/marketplace) and a platform site created in Phase 0. Each skips builds when nothing it depends on changed, so platform work doesn't spend marketplace deploy credits.
- Two brands on one database. Each app sends its own branded sign-in emails through Supabase's send-email hook and Resend. Google and LINE sign-in apps are registered under the parent company, Mango Works.

**Step R: restructure plan** (one Claude Code session, branch `restructure-monorepo`, one PR)

1. Move today's Bike-Booking code into apps/marketplace with git mv, so history is kept. Root package.json with npm workspaces and one lockfile.
2. Extract packages/core from the marketplace's lib/: rental-days, pricing, availability, closures, money, time, with their tests. Imports switch to `@mango/core`. No logic changes.
3. Create packages/db (Supabase clients, database.types.ts) and packages/config.
4. Move supabase/ to the root unchanged. No new migrations; the 27 applied ones keep their names and contents.
5. Add apps/platform with a README only.
6. Docs: this doc to docs/platform/SPEC.md; the two integration docs merged into docs/INTEGRATION.md (Bike-Booking's newer copy as the base); root, marketplace and platform CLAUDE.md files; PROGRESS.md started.
7. CI: GitHub Actions running typecheck, lint and unit tests per workspace on every PR.
8. Netlify: apps/marketplace netlify.toml with an ignore command, plus written steps for the site settings Mark changes.
9. Mark updates the Netlify settings, checks the deploy preview and merges. Then he renames the repo to mango-works, checks Netlify still points at it, and archives mango-works-platform.

**Accept (R):** typecheck, lint, unit tests and build pass in every workspace; `supabase db reset` applies all 27 migrations; Playwright customer and auth specs pass; the deploy preview matches bike-booking-th.netlify.app; nothing under supabase/migrations changed; `git log --follow` shows history for moved files.

**Booking-flow branch.** Not rebased. After R merges, a short follow-up branch copies fees.ts, fee-lifecycle.ts, flags.ts and their 23 tests into apps/marketplace/lib. The WIP marketplace\_bookings migration is dropped: with one database a marketplace booking is an order (channel = marketplace) plus a fee record, designed with Phase 3.

## Built for any country

The platform works for a shop in any country from day one; Moto Mangos goes live market by market. No code assumes Thailand, baht or Bangkok time.

**Platform: per-shop settings, never hard-coded**

| Setting | Where it lives | Rule |
| --- | --- | --- |
| Country, currency, time zone | tenants | Chosen at sign-up; every price, report and reminder uses them |
| Money | Integer minor units by ISO 4217 | THB ×100 (satang), JPY and VND ×1; shown with the browser's number formatting |
| Staff languages | next-intl message files | English and Thai first; a new language is a new file, not new code |
| Customer languages | Agreement and email templates per language | Each shop picks which it offers |
| Tax | tenants.vat\_rate, vat\_inclusive + a country tax profile | Thai tax invoice first; other countries added as profiles |
| Payments | Payment-provider interface (Phase 7) | Stripe first; a local provider where Stripe can't serve shops (it doesn't support businesses in Vietnam) |
| Privacy | Per-country consent text and retention | Thai PDPA first; each new country reviewed before launch |
| Phones, addresses, plates | International phone format; free-form address and plate | No Thai-only formats |

**Moto Mangos: markets you switch on**

A market is a place Moto Mangos operates: a city or region, or a whole country. Only live markets appear in search.

| Field | Example |
| --- | --- |
| Name, URL slug | Bangkok, bangkok |
| Parent | Thailand |
| Status | Hidden, coming soon, live |
| Currency, time zone, languages | THB, Asia/Bangkok, en + th |
| Booking fee | 10% of everything booked (rental after discounts, paid extras, delivery; never the deposit; with VAT when prices include it, before VAT when added on top), minimum ฿50 (each currency sets its own minimum), never more than its base |
| Referral program | On, 50% of the booking fee (Thailand); off until reviewed elsewhere |
| Area | Map boundary; a shop belongs to the market its address falls in |
| Stations | Bangkok's BTS/MRT list |

- Shops anywhere can join the platform at any time. Their bikes appear on Moto Mangos the day their market goes live.
- A coming-soon market gets a page that collects renter emails and shop sign-ups, so each launch starts with supply.
- Setting Thailand live switches on every Thai city at once.
- One domain with paths, not a site per country: /bangkok, /chiang-mai, /ja/bangkok. Language stays the URL prefix it is today; the market is the next part. Search ranking builds on one domain.
- Settings pass down: a city uses its country's setting unless it sets its own. Referrals are on or off per market from the start: off means no partner QR codes and no new earnings there, while earnings already made are still paid. A country's referrals go on only after a check of local rules on paying partners (tax withholding, payout method). Ranking and promotions use one global setup in v1, with per-market overrides later.
- Rollout order: Bangkok, Chiang Mai, all of Thailand, Vietnam, Japan. Each new country needs its currency, languages, a payment-provider check, a privacy review and a local landmark list.

**Moto Mangos search by transmission and engine size.** Renters filter by transmission (automatic, semi-automatic, manual) and engine size in cc bands (under 125, 125–160, 160–300, over 300), alongside vehicle type, price, area and dates. Both values come from the model's own cc and transmission fields, which every model has whether or not it links to a catalog entry. Only models linked to an approved catalog entry can be listed on Moto Mangos.

**When it's built.** Markets arrive with the marketplace adapter switch after Phase 3, as a marketplace-owned table; until then the site is Bangkok-only. Bike-Booking stores whole baht today and moves to minor units at the same switch. packages/core's Bangkok-only time helpers take a time-zone argument in Phase 2.

**Moto Mangos ranking and vendor billing (decided 15 Nov 2026; designed now, built once Bangkok has several competing shops).** Search results are ordered by a ranking score. The customer's booking fee stays the same at every shop, and a shop can never buy a higher rank by paying a bigger booking fee. Three layers:

| Layer | What it does | Who pays |
| --- | --- | --- |
| 1. Quality score | Orders every shop from measured quality | Free for all shops |
| 2. Featured placement | A limited number of slots per area, labelled "Featured" or "Sponsored"; also a badge and priority in the "ride today" results | The shop, billed separately from any booking |
| 3. Connected-shop bonus | Shops whose availability is live in the platform rank higher | Included in a higher platform plan |

**Quality score inputs.** Google rating and review count; share of requests accepted and reply speed; cancellations made by the shop; completed bookings; listing completeness (real photos, clear inclusions); a verified-business badge (instead of raw years in business, so a good new shop is not buried). The admin override already planned stays on top.

**Rules for paid placement.**

- Slots are limited per area and always labelled, so customers can tell paid from earned.
- A shop needs a minimum quality score to buy a slot, so money cannot put a poor shop at the top.
- A boost has a start and an end date and is paid for before it starts.
- Admins see why each shop ranks where it does (score inputs, admin adjustment, boost, with a reason log).

**Billing vendors (no card needed).** Moto Mangos takes only the customer's booking fee, so vendor charges are a separate invoice from Mango Works to the shop.

- **Pay by PromptPay QR or bank transfer, as well as card.** Each invoice shows a QR with the amount and an invoice reference. Preferred route: Stripe's PromptPay payment, which marks the invoice paid automatically (to confirm it is available on Mango Works' Stripe account; Omise is the fallback).
- **Manual route.** For a plain bank transfer, finance marks the invoice paid, with the slip image and the date attached. Every payment records its method, amount, date and who recorded it.
- **Prepaid credits for boosts.** A shop tops up a balance by QR and boosts draw it down, so there is no invoice to chase. Subscription plans are invoiced monthly; unpaid after a grace period pauses the paid features only, never bookings.
- **Withholding tax.** A shop that is a company may pay 3% less and send a withholding certificate. The payment record has a "paid net of withholding" option; confirmed by Korn, and only for vendors that are businesses.
- **Tax documents.** Every vendor payment gets its own tax invoice; a refund to a vendor gets a credit note.

## Data model

The core idea: renters book a **model** (e.g. Honda PCX 160). Staff assign a specific **unit** (plate 1กข-1234) before or at pickup. Each assigned unit holds a time block that the database won't let overlap.

| Table | Key fields | Notes |
| --- | --- | --- |
| tenants | name, slug, country, currency, timezone, vat\_rate, vat\_inclusive, locale, plan, stripe\_account\_id, line\_channel, charge\_before\_days, overdue\_alert\_days, document\_retention\_months, track\_maintenance\_costs, staff\_can\_see\_job\_costs (default false), allow\_overbooking, closures, min\_notice\_hours, booking\_cutoff\_minutes, min\_days\_advance, min\_days\_walkin, request\_reply\_hours, inclusions\_default, marketplace\_listed, marketplace\_approved, google\_place\_id, deposit\_methods, show\_powered\_by (default true; only the owner can turn it off, and only on a plan above the cheapest) | One per shop |
| memberships | tenant\_id, user\_id, role (owner, manager, staff, mechanic, driver) | Users can belong to several tenants |
| locations | name, address, geo, opening\_hours, is\_default | Multi-location later; one by default |
| vehicle\_types | name, spec\_schema (JSON schema). Platform-wide vehicle\_catalog table (no tenant\_id): make, model, year\_from, year\_to, cc, type, transmission, abs, underseat\_storage, usb\_charger, key\_type, stock photo, approved | Motorbike, car; drives spec fields |
| models | type\_id, catalog\_id (optional), instant\_units, request\_units, walkin\_only\_units, ready\_now, ready\_updated\_at, inclusions\_override, make, model, year, cc, specs (JSON), photos, description, buffer\_before, buffer\_after, deposit, min\_age, licence\_class, bookable\_online | What renters see |
| units | model\_id, location\_id, plate, frame\_number (VIN), engine\_number, colour, model\_year, keys (list: type, number, spares), current\_odometer, avg\_daily\_km, status (active, maintenance, retired, sold), road\_tax\_expires\_at, insurance\_expires\_at (the expiry of the latest renewal record of each kind), qr\_code, purchase\_date, purchase\_price, purchased\_from, sold\_at, sale\_price, sold\_to, notes (free text: fitted accessories and anything else about this vehicle) | Each real vehicle |
| unit\_renewals | unit\_id, kind (road\_tax, compulsory\_insurance, voluntary\_insurance, inspection), provider, reference\_no, cost, starts\_at, expires\_at, files (rows in files naming this renewal as owner kind and id; file storage stage), recorded\_by | Full renewal history; latest per kind = current; drives reminders |
| maintenance\_jobs | unit\_id, status (open, done, void), tasks (from schedule or custom), odometer, opened\_at, done\_on, closed\_at, done\_by (staff or garage), notes (~~the receipt is a row in files naming this job as owner kind and id~~ no receipt photo, 24 Dec 2026), block\_id | The maintenance log. A job can hold its vehicle with a downtime block, which ends when the job is closed and goes when it is voided. A job has at least a task or a note |
| maintenance\_job\_costs | job\_id, currency, parts\_cost, labour\_cost, first\_parts\_cost, first\_labour\_cost (as first sent; never change) | One row per job that has a cost, in its own table so that who may see it is its own rule: owner, manager, mechanic; staff with the shop's setting; drivers never |
| service\_schedules | model\_id or unit\_id, task, every\_km, every\_days, warn\_km, warn\_days, blocks\_when\_overdue | Unit row overrides the model template; next due computed from the last job with that task |
| odometer\_readings | unit\_id, km, source (first, check\_out, check\_in, manual, service), at, is\_correction, superseded\_by, job\_id, rental\_id, recorded\_by, note | Append-only. The one source of current\_odometer: a reading dated before the latest is logged and does not move it; a lower one is confirmed and saved as a correction. Every vehicle starts with a `first` reading. Average km per day is not kept (Mark, 20 Dec 2026) |
| gps\_trackers | unit\_id, brand\_model, device\_id (IMEI), sim\_number, install\_location, installed\_at, removed\_at, notes | Battery changes run through service\_schedules |
| extras | name, price\_rule, per (rental, day), stock\_tracked, quantity | Helmets, phone holder, insurance cover |
| price\_structures | model\_id, day\_totals (1–30, from anchors 1/7/14/21/30), hourly\_rate (optional); beyond 30 days derived from the 30-day total | Example: 30 days ฿5,500 → 45 days ฿8,250, 60 days ฿11,000, 90 days ฿16,500 |
| price\_rules | scope (model or all), date range or weekdays, adjustment (% or fixed), priority | Seasonal, weekend, holiday |
| coupons | code, kind, value, limits, valid range |  |
| customers | name, email, phone, line\_id, nationality, language, dob, local\_address, tags, custom\_fields, deposit\_waived, blacklisted, notes, archived\_at | Phase 3 builds name, phone, email, LINE, nationality, language and notes. Customer profiles PR 1 (`20270101001600`) builds local\_address, tags (up to 20, each up to 40 characters), "Do not rent" (do\_not\_rent with do\_not\_rent\_reason, do\_not\_rent\_at and do\_not\_rent\_by; it is the spec's blacklisted, set by owners and managers through `set_customer_flag()`), and the columns a merge and a deletion fill: merged\_into\_id, merged\_at, merged\_by, anonymised\_at, anonymised\_by. Merging two customers is `merge_customers()` (`20270101002700`, owners and managers; no screen yet): every order, coupon use and message moves to the kept customer, no amount changes, and the merged one stays as an emptied, archived row that names it. Deleting a customer is `anonymise_customer()` (`20270101002900`, owners only; no screen yet): phone, email, LINE, local address, notes, tags, language, the Moto Mangos link and "Do not rent" with its reason, time and person are erased, in the row and in the change history (the flag itself, its time and its person stay in the history); the name and the nationality stay in both, so past orders still show them (Mark, 23 Dec 2026); every order and amount stays. It is refused while an order is open or a deposit or a card hold is held, and money owed or in credit needs the owner's tick. It can't be undone. A merged or anonymised customer is never changed again (`customers_guard`). dob, custom\_fields and deposit\_waived are not built |
| customer\_documents | customer\_id, kind (passport, licence, IDP, visa), number, country, expires\_at, images (rows in files naming this document as owner kind and id, slots front and back; each file's delete\_after is set by the shop's document\_retention\_months after the rental closes, held while a case is open), verified\_by, delete\_after | Files live in the shop's Drive; access logged |
| storage\_connections | scope (tenant or platform), tenant\_id, provider, account\_id, account\_email, root\_folder\_id, folder\_ids, state, granted\_scopes, grant\_expires\_at, connected\_by, connected\_at, last\_ok\_at, last\_error, encrypted refresh token | One active per shop, plus Mango Works' own; owner connects; token readable by no signed-in role (file-storage-design §2.5) |
| files | tenant\_id, connection\_id, owner\_kind, owner\_id, slot, client\_key, provider\_file\_id, preview\_file\_id, name, mime, size, sha256, state, source, created\_by, delete\_after, deleted\_at | A link to one file in the shop's Drive; names its owner, so no owning table carries a file column; no path or URL stored |
| file\_access\_log | tenant\_id, file\_id, kind, user\_id, action, purpose, at | Append-only; written in the same call that opens the file |
| orders | number (per shop, from order\_counters), code (6 characters), customer\_id, status (new, draft, requested, booked, archived, canceled: the intent; see Orders and calendar), hold\_expires\_at, channel (walk\_in, phone, booking\_page, marketplace, api), mode (staff, instant, request, now), request\_status (pending, accepted, declined, expired), cancelled\_by, cancel\_reason, no\_show, currency, coupon\_id, coupon\_amount, idempotency\_key, notes, created\_by, archived\_at, canceled\_at | One booking. Reserved, picked up, returned and mixed are derived from its reservations, never stored (Phase 3, docs/phase-3-plan.md §2.3) |
| rentals | order\_id, parent\_rental\_id (an extra with a vehicle), product\_id, location\_id (both "as booked"), quantity (gear only), starts\_at, ends\_at, status (draft, booked, canceled), picked\_up\_at, picked\_up\_by, returned\_at, returned\_by, late\_charged | Exactly one vehicle, or one gear line with a quantity. Its stage (held, reserved, out, returned) is its reservations'. After a swap its charges and lines keep the booked product's name, and the screen names the current model, the one its live (or last returned) reservation is on (issue 333) |
| reservations | rental\_id, product\_id, location\_id, starts\_at, ends\_at, block\_period (incl. buffers), quantity, shortage, state (held, reserved, out, returned, cancelled, expired), hold\_expires\_at, swapped\_at | The stock a rental takes; no money, no customer. Held, reserved and out are "live" |
| unit\_blocks | unit\_id, kind (allocation, hold, downtime, transfer), period (tstzrange), reservation\_id (allocation and hold), note | The availability lock: a unit's blocks never overlap (replaces allocations and downtime) |
| order\_charges | order\_id, kind (booking, period, extension, addition, swap, early\_return, late\_return, difference, cancellation\_fee, staff\_charge), currency, priced\_at, due\_at, total, tax\_total, deposit, rate\_groups, snapshot, status (open, void) | One price calculation; amounts never change after insert (a re-price adds a difference or voids) |
| order\_lines | order\_id, charge\_id, rental\_id, kind (period, extra, sale\_item, fee, credit, manual, marketplace\_fee), product\_id, period\_start, period\_end, quantity, list\_price, discount\_total, amount, tax\_rate\_bp, tax\_amount, deposit, currency, override\_reason, override\_by, price\_change\_num, price\_change\_den | Billed periods, extras, items for sale, fees |
| inspections | order\_id, rental\_id, reservation\_id, unit\_id, kind (out, in), via (pickup, return, return\_early, swap, correction), odometer\_km, odometer\_typed and odometer\_unit (km or mi: as staff typed it), fuel\_eighths (0 to 8), no\_reading\_reason, reading\_id (the odometer log), corrects\_id, at, recorded\_by, voided\_at, voided\_by. **Planned, not built:** photos (→ files; none when no Drive is connected), damage\_marks (JSON on diagram), notes, signed\_by\_customer | What a vehicle showed at a hand-over: one live row per reservation and kind. Append-only (voided once) |
| staff\_charges | charge\_id (its order\_charges row, kind staff\_charge, which holds the amount and the status), order\_id, rental\_id, unit\_id (the vehicle it is about), reason (damage, lost\_item, fuel, cleaning, other), note (needed for other), created\_by, created\_at, idempotency\_key, voided\_at, voided\_by, void\_reason | Extra charges staff type on a vehicle that is out or came back (Mark, 23 Dec 2026; replaces the planned damage\_charges). The amount is always typed; no VAT until the accountant has answered. Paid like any charge, or from the deposit. Owner, manager, staff and mechanic add one (the mechanic by the vehicle alone, for the hand-over the screen shows: out since when, or came back when); owner, manager and staff void one while no payment is on it. No edit of the order replaces it |
| documents | order\_id, kind (contract, ~~addendum,~~ (24 Dec 2026) invoice, receipt, credit\_note), number, content\_snapshot, signature\_strokes, hash, signed\_at, sent\_at (the PDF, when stored, is a row in files naming this document as owner kind and id) | Numbered per tenant per kind. The data is the record; the PDF is regenerated from it on request. Tax documents are kept 5 years. A signed agreement's text and signature strokes are kept for the shop's agreement\_retention\_months after the rental closes (held while a case is open), then erased, keeping the hash, signer, time and device (file-storage-design §7.1) |
| payments | order\_id, kind (payment, refund, withholding, reversal, chargeback, credit\_write\_off, credit\_applied, deposit\_in, deposit\_out, deposit\_hold, deposit\_release, deposit\_capture), method (cash, transfer, card, promptpay, deposit, other), amount, currency, refunds\_payment\_id, reverses\_payment\_id, provider, provider\_ref, recorded\_by, received\_at, idempotency\_key, note | Append-only ledger (Phase 3); Stripe arrives in Phase 7 |
| payment\_allocations | order\_id, payment\_id, charge\_id, amount, reason, rate\_groups | Append-only: how much of a payment went to which charge, with net and VAT per rate group |
| scheduled\_charges | order\_id, amount, due\_at, payment\_method\_id, status (scheduled, paid, failed, action\_needed), attempts, last\_error | Reserve now, charge N days before (later, 24 Dec 2026) |
| cash\_expenses | location\_id, business\_date (as recorded; a close dates an expense by its at), amount, currency, category (fuel, parts, supplies, repair, delivery, other), description, paid\_by, recorded\_by, at, idempotency\_key, voided\_at, voided\_by, void\_reason (~~the receipt is a row in files naming this expense as owner kind and id~~ no receipt photo, 24 Dec 2026) | Cash paid out; deducted in the daily close. Append-only: owner, manager and staff record one; only the owner or a manager voids one, once, with a reason, until a close has counted it |
| cash\_collections | location\_id, amount, currency, collected\_by (who took it, a member of the shop), recorded\_by, at, note, idempotency\_key, voided\_at, voided\_by, void\_reason | Cash collected: cash taken from the drawer between closes, counted by the next close; never cash paid out or spending. Append-only: owner, manager and staff record one; only the owner or a manager voids one, once, with a reason, until a close has counted it |
| agreement\_templates | name, language, body (with merge fields), initial\_clauses, version, active | Signed copies live in documents with signer, time, device and hash |
| ~~traffic\_fines~~ (not built: 24 Dec 2026, no fine system) | unit\_id, occurred\_at, place, offence, amount, reference, notice\_file, order\_id (matched), admin\_fee, status, notified\_at, paid\_at | Matched to the allocation covering occurred\_at |
| cash\_closes | location\_id, business\_date, timezone (the zone the date was worked out in), currency, opening\_float, float\_carried, cash\_in, cash\_refunds, cash\_paid\_out, cash\_collected, deposit\_cash\_in, deposit\_cash\_out, expected\_cash, counted\_cash, difference, cash\_removed, cash\_removed\_before, note, closed\_by, at, status (closed, reopened), reopened\_at, reopened\_by, reopen\_reason, idempotency\_key | Daily close of a location's cash drawer. One live close per location and day. Append-only: the owner or a manager reopens today's close once, with a reason; the row is kept |
| cash\_close\_items | close\_id, payment\_id, expense\_id or collection\_id (exactly one), business\_date, bucket (cash\_in, cash\_refunds, cash\_paid\_out, cash\_collected, deposit\_cash\_in, deposit\_cash\_out), amount (signed), late, live | The cash movements a close counted, one row each. A payment, an expense or a collection is in one live close at most; live goes false when its close is reopened |
| saved\_views | user\_id, page, name, filters (JSON), shared | ~~Saved sales-history filters~~ (24 Dec 2026: sales history is simple lists and search) |
| subscriptions\_lt | order\_id, interval, next\_charge\_at, auto\_charge, renewal\_reminder\_days | Long-term rentals |
| notifications | channel (email, line), template, to, status |  |
| audit\_events | entity, entity\_id, action, actor, before, after, at |  |

**The availability lock.** One unit can't be in two blocks that overlap (an allocation, a hold or downtime, all rows of `unit_blocks`). Postgres enforces this (as built: `unit_blocks_no_overlap`; the sketch below is the original idea):

```sql
create extension if not exists btree_gist;
alter table allocations add constraint no_unit_overlap
  exclude using gist (unit_id with =, period with &&)
  where (state <> 'returned');
```

Unassigned bookings (a model booked online, unit not chosen yet) are checked by a function: units of that model active in the window, minus overlapping blocks, minus other unassigned bookings. A booking that would push this below zero is rejected, unless the tenant allows overbooking. Then it is saved with a shortage flag.

## Module specs

Each module lists what it must do. Claude Code should treat each bullet as a requirement with a test.

### Staff app

A simple installable app for front-desk staff and mechanics, separate from the full admin. It's a PWA built from the same codebase: staff open a link once, tap "Add to home screen", and it works like an app on Android, iPhone or a tablet. It has four tabs. The tab bar can sit at the top or the bottom; Phase 0 builds both behind a setting so you can try each on real phones before choosing the default. Each role sees the tabs it needs, and a mechanic opens straight to Maintenance.

&#91;embedded content: staff app · 4 tabs, wireframe\]

1. **Dashboard: what's coming up.** Four tabs, each showing its items once: Today, Tomorrow, Upcoming (the next 7 days after tomorrow) and Late. Today, Tomorrow and Upcoming list pickups, returns, deliveries/collections, services due and tax/insurance renewals due. Late lists overdue bikes, missed pickups, deliveries and collections, overdue services and renewals, failed scheduled card charges and unpaid orders past their deadline. Each tab shows its item count, and Late is highlighted when it isn't empty. Each item opens the order or bike. A Refresh button reloads the list.
2. **Orders: find any order.** One search box for order number, customer name, phone, passport number or plate. Quick filters: today, upcoming, out now, overdue, unpaid. Opening an order shows its details and the actions for its status: check out, check in, extend, take payment, resend agreement, call or LINE the customer.
3. **New order: book and take payment.** Pick dates → see the bikes available → choose the customer (search, or add a new one and photograph passport and licence) → extras and delivery → price with any discount → sign the agreement on screen → take payment: PromptPay QR on screen, payment link by ~~LINE/~~email (24 Dec 2026), card saved for a later charge, or cash. Card tap-on-phone (Stripe Tap to Pay) is added in Phase 12, close to completion.
4. **Maintenance: bike lookup.** Search by plate or scan the bike's QR. The bike card shows key numbers, GPS tracker, tax and insurance status and the service tasks due. Actions: update odometer, log a service job, record a renewal, mark the bike in or out of maintenance. Below the search: a list of every task due or overdue across the fleet.

The full admin (settings, pricing, reports, fleet setup) stays in the desktop web app. Both use the same data, so anything done in one shows in the other at once.

**"Powered by" line.** The management app shows the platform's "Powered by <product name>" line, linked to our website, in its footer (the sidebar foot on narrow screens). Same rule as everywhere else: Team, settings and platform › "Powered by" line.

**Desktop works for everything.** Every staff-app task also works fully in the desktop web app: check-out and check-in, damage marking, photos (webcam or file upload), signatures by mouse or trackpad, odometer and maintenance. A phone is optional, never required.

**Look.** Light grey page background; white sidebar, cards and panels; orange for the accent (selected tab and nav item, focus rings, primary buttons, selected text, highlighted boxes). Dark mode keeps the same structure with dark greys and the same orange. Pages show an instant loading state on every tap, so a slow server never looks like a dead button.

### Fleet

- Models with photos, buffers, deposit, minimum age, licence class, online-bookable toggle. A model can optionally link to a platform-wide vehicle catalog entry (make, model, years, cc, type, transmission, ABS, under-seat storage, USB, key type, stock photo) that the platform admin approves. Presets are offered first and fill the specs; a shop can instead enter any make, model and vehicle type freely, with no approval, and still captures vehicle type, cc and transmission. Shops add their own photos either way. To list a model on Moto Mangos, the shop picks the matching catalog entry (close matches are suggested) or submits it to the platform admin, who approves it or merges it into an existing entry. Booking modes per model: its quantity is split into Instant units, Request units and walk-in-only units, plus a "ready for walk-ins" count staff update from the app.
- Units with plate, frame (chassis/VIN) number, engine number, colour, model year, odometer, location and status (active, maintenance, retired, sold). A QR sticker is generated per unit and printed from the unit page.
- Retired and sold units keep their full history.
- Fleet page (decided 11 Nov 2026): bikes are grouped by model by default, each group showing a count and a status breakdown and opening with a down arrow to list its individual bikes (plate, odometer, status, location). Expand all and collapse all buttons. Group by can be changed to make, location, status or none (flat list). Filters: make, model, cc range, transmission, status, location, year, plate search. Sort by make and model, cc, bike count, plate, odometer, purchase date or next service due. Each user's last view is remembered.
- Anywhere a model is chosen: two linked dropdowns, make first (Honda, Yamaha), then model (ADV160, Click, Scoopy), from the platform catalog presets, with "add my own" as the secondary path for a shop's own make or model (duplicates within a shop are blocked, ignoring case and spacing).
- Fleet buttons, one job each (12 Nov 2026). "+ Make & model" at the top of the Fleet page creates the kind of vehicle: make, model, category and rental settings. "+ Add to inventory" above the list only adds a vehicle's own details (plate, frame number, colour, year, location) to an existing make and model; it never creates a model, and if the model is missing it links to "+ Make & model" and returns. Each model row has a (+) left of the expand arrow that opens the inventory form with that model already chosen. "Bike" becomes "vehicle" everywhere in the platform; the Moto Mangos panel keeps saying motorbikes.
- Kind and category on the model (12 Nov 2026). The first choice on "+ Make & model" is the kind: Motorbike, Car, Off-road, Boat or jet ski (plus Other as a catch-all), and the form below changes to fit; the Fleet list can filter by the same kinds. Each kind has its own category list, required for motorbikes and cars: Motorbike (scooter, touring, adventure, sport, classic, off-road), Car (sedan, SUV, pickup, van, hatchback, convertible), Off-road (ATV, UTV), Boat or jet ski (jet ski, speedboat, pontoon). The category is asked once on the model, so it serves the shop's own booking page and Moto Mangos. Dirt bikes are motorbikes, category off-road. Car, off-road and boat lists are first guesses the owner can change.
- Moto Mangos card (12 Nov 2026). On a motorbike model's form a small Moto Mangos card shows the review status (on the list, waiting, not added with the reviewer's note, not sent). The "List on Moto Mangos" toggle stays on the model's page until Phase 3, because listing also needs photos, prices and the shop-level opt-in. The shop is told about a review result by a dashboard item and a marker on the model in the Fleet list; email and LINE come with Phases 3 and 6.
- Odometer lower than the current reading: no refusal for any role. A confirmation asks "Are you sure? {typed} is lower than the current reading ({current})", and the change is recorded in the audit log with who made it.
- Status and selling: one status control per bike (active, maintenance, retired, sold), with a short explanation of what each does to availability. Mark as sold is the only way to set sold: it asks for the date, price and buyer, and the purchase and sale details below are then read-only.
- Model year groups (decided 11 Nov 2026): inside a model, bikes are grouped into year bands, newest first, for example Honda PCX 2024-2026, then 2020-2023, then 2014-2019. Each bike has a model year, and each shop edits its own bands per model. Bikes with no model year sit in an "Unknown year" band. The first registration date is removed.
- Road tax and insurance: each bike shows its road tax expiry and insurance expiry, taken from the latest renewal record of each kind. Reminder timing is each shop's own setting: days before expiry (for example 30 and 15), and optionally a monthly digest on a chosen day.
- Sticker sheet: choose bikes to print from a list that can be filtered by make and model and sorted by most recently added.
- Purchase price, sale price and the other purchase and sale details appear only in one section at the bottom of the bike page, which is where they are viewed, edited and saved. Mark as sold only changes the status (with the check against future bookings).

**Distance unit.** Each shop picks km or miles in settings. Odometer readings, service intervals and km allowances are stored in km and shown in the shop's unit. Every maintenance job records both the date and the odometer reading.

**Vehicle record (one page per unit)**

- **Ownership:** purchase date, price, seller ~~and receipt~~; sale date, price, buyer ~~and receipt~~ (24 Dec 2026: no photos of these receipts, they are the shop's own; the amounts stay). Marking a unit sold requires its future bookings to be moved first, then removes it from availability.
- **Profit per vehicle:** rental revenue + sale price − purchase price − maintenance − tax and insurance = lifetime profit. Also shows revenue per day owned, cost per km and days rented vs idle. **Changed 24 Dec 2026 (Mark):** there is no expense tracking per vehicle and no profit per vehicle, so the two sentences before this note are history. One general expense part comes later, beside the cash close (Sales history, reports and dashboard). What is built for job costs stays, with its switch. Maintenance cost tracking is a shop setting. Switched off, the parts and labour cost fields on service jobs are hidden and profit is calculated without maintenance; purchase price, sale price, tax and insurance costs and the maintenance log itself stay. ~~Optional middle ground: a standard cost per task (e.g. 120 THB per oil change) for consumables bought in bulk, so profit includes a fair estimate without tracking each litre.~~ (24 Dec 2026)
- **Keys:** key numbers for ignition, side case left, side case right, rear top box and lock key, each with the number of spares held. Key types are a list per vehicle type, so a car can have different ones.
- **GPS tracker:** brand/model, device ID (IMEI), SIM number, where it is installed on the bike, install date and notes. Battery changes run as a service task (below).
- **Odometer log:** a reading is entered at every check-out and every return. Staff can also type in a reading at any time; no photo needed. A reading lower than the last one needs a confirmation ("Are you sure? {typed} is lower than the current reading ({current})") and is recorded in the audit log with who made it; no role is refused. Each reading is checked against the service schedule, so staff are told on the spot if a service is due.
- **Maintenance log:** each job records date, odometer, tasks done (oil, tyres front/rear, brakes, belt, battery, GPS battery, smart-key battery, other), parts and labour cost, who did it (in-house mechanic or outside garage), ~~receipt photo~~ (24 Dec 2026: no photos of the shop's own expenses) and notes. An open job can block the unit from bookings.
- **Service schedule:** a template per model, overridable per unit. Each task has an interval in km and/or days, whichever comes first. Examples: oil every 3,000 km or 90 days; tyre check every 2,000 km or 60 days; brake check every 2,000 km or 60 days; GPS tracker battery every 12 months; smart-key battery every 12 months or 10,000 km. Intervals are set by the shop, not hard-coded.
- **Maintenance notifications:** due soon (e.g. 300 km or 7 days before), due, and overdue. Alerts go to the dashboard, the mechanic's to-do list and LINE. At check-out, staff see a warning such as "oil change due in 120 km". Overdue tasks can be set to block the unit.
- **Bikes out on long rentals:** km can't be read while the bike is away, so time-based tasks still run. When one comes due, staff get a follow-up task to contact the customer and arrange the service.
- **Tax and insurance log:** every renewal is a record: type (compulsory insurance (พ.ร.บ.), voluntary insurance, road tax, inspection), provider, policy or receipt number, cost, start date, expiry date and document photo. The full history is kept; the latest record of each type is the current one.
- **Renewal reminders:** to the owner/manager by LINE and on the dashboard at 45, 30, 14 and 7 days before expiry (editable), then daily once expired. Each shop sets its own schedule: any list of days before expiry, and optionally a monthly digest on a chosen day (for example the 1st) that lists everything expiring that month. Expired renewals never block a pickup (decided 19 Nov 2026): they are reminders only, shown on the Dashboard, the bike card and the vehicle page, and as a warning at check-out so staff know the insurance or tax is due. The renewal task shows the steps in order: inspection where required, then compulsory insurance, then road tax.
- **Unit timeline:** every order, odometer reading, service job, renewal and cost on one scrolling history.
- **Notes:** a free-text box on each vehicle for fitted accessories and anything else worth knowing, for example 'Fitted with 22 L Givi side cases and a 45 L Shad top box'. Shown on the vehicle page and the staff app's bike card, and searchable from the Fleet search. Not a checklist; nothing at check-out or check-in depends on it. Changes go to the audit log.

### Pricing

**As built (16 Nov 2026):** see [Products redesign and pricing](#m08qt0krryj.112583). The bullets below are the original spec, kept for history. Where they differ, the as-built rules win: the price-per-day mode is dropped, rentals over 30 days run month to month with a long-stay rate, VAT is worked out per invoice, and deposits follow the shop's deposit setting.

- Price structure per model: a total price for every length from 1 to 30 days. The shop enters anchors (1 and 30 days required; 7, 14 and 21 optional), the days between fill at equal steps rounded to ฿10, and any single day can be edited. Hourly rates are optional. Beyond 30 days there is no separate rate: every day costs the 30-day total ÷ 30, so total = round(30-day total × days ÷ 30) to the nearest baht. Example with ฿5,500 for 30 days: 45 days = ฿8,250, 2 months = ฿11,000, 3 months = ฿16,500. A rental day is every started 24 hours from pickup time. This platform owns all pricing and availability rules; the marketplace only shows what the API returns.
- **Two pricing modes; each model uses one (price\_structures.mode).** *Total-price table*: as above, anchors at 1, 7, 14, 21 and 30 days with the days between filled in and editable. *Price per day*: the shop enters three daily rates: 1–6 days, 7+ days and 28+ days. The whole rental is charged at the rate for its length (10 days = 10 × the 7+ rate; 40 days = 40 × the 28+ rate). Hourly rates, season and weekday rules, extras and coupons work the same in both modes.
- Rules by date range or weekday (high season, Songkran, weekends) with priority; non-billable days.
- Extras priced per rental, or by time with per-day, per-7-days and per-30-days rates.
- Coupons (fixed/percent, limits, date range); automatic discount for returning customers.
- VAT inclusive or exclusive per tenant; deposits per model with per-customer waiver.
- Pricing is one pure function with unit tests: `quote(order) → lines, discounts, tax, total, deposit`. Admin, booking page and API all call it.

### Orders and calendar

- Statuses (as built in Phase 3, docs/phase-3-plan.md §2.3). Stored on the order, its intent: `new` (being made, holds stock until its hold runs out), `draft` (saved, holds nothing), `requested` (a Moto Mangos request waiting for the shop, 3M), `booked` (stock taken), `archived` (closed), `canceled` (with who cancelled, the reason and no-show). Shown for a booked order, derived from its rentals and never stored: reserved (nothing out yet), picked up (everything out), returned (everything back), mixed (more than one of those). A rental's own stage is held, reserved, out or returned. A staff hold that runs out becomes a draft; an online one is cancelled as expired. Reverting is allowed and permission-controlled.
- Draft holds nothing; reserved takes stock (reservations and unit blocks). Pickup (as built, `platform.pick_up()`) requires a booked order with a customer, no shortage, a unit on every vehicle being handed over that is active and not out on another rental, and that the pickup time has come. A lower odometer reading than the vehicle's is confirmed first; items for sale need a place to leave from. Each vehicle gets an inspections record; its reading and fuel are kept when given and the database does not require them. **Planned, comes with the documents phase:** a signed rental agreement. **Planned:** pickup requires a completed check-out inspection.
- Rental length and charge are independent (manual price override with reason).
- The customer of an order is never changed: staff cancel it and make a new order. An order without a customer may get one (Mark, 24 Dec 2026).
- Views: today board (pickups, returns, overdue, deliveries), unit timeline (Gantt, drag to reassign or extend), month calendar, filterable order list (status, payment status, shortage, overdue).
- Extend, swap unit mid-rental (breakdown) and early return with automatic re-pricing and a credit or charge. **Changed 24 Dec 2026 (Mark):** for a longer rental only the added time costs today's price; the booked price stays for what is booked. A coupon can only be put on before pickup.
- **End of rental:** an automatic email ~~(and LINE, if linked)~~ (24 Dec 2026) to the customer when the rental period ends, with return instructions and an extend link.
- **Overdue alerts:** a bike not returned on time is flagged on the today board at once. Staff alerts then repeat on a schedule the shop sets, e.g. 1, 3, 15 and 30 days overdue. Each alert lists the customer's phone, LINE and the bike's GPS tracker ID, and creates a follow-up task. Customer overdue reminders are a separate, optional schedule.

### Check-out and check-in (phone-first)

1. Scan the unit's QR, or pick the unit.
2. Confirm customer documents are on file and valid (licence class matches the vehicle, licence and passport not expired).
3. Record odometer and fuel level (fuel gauge slider).
4. Take guided photos: front, back, left, right, dash; extra photos optional. Without a connected Google Drive the check-out completes without photos, and the screen warns clearly, before this step and again where the hand-over is confirmed, that no photos will be kept (decided 20 Nov 2026).
5. Tap to mark existing damage on a vehicle diagram (scratch, dent, crack, missing), with a photo per mark.
6. Hand over extras (helmets counted out).
7. Customer reviews and signs the contract on screen. The signed agreement is kept as data (its text, the signature strokes and a hash), and its PDF is always generated, whether or not a Drive is connected. Staff can send it to the customer with "Send agreement" on the order (email), only when they choose to, never automatically. The PDF is stored only when the shop's Drive is connected (decided 21 Nov 2026).
8. Take the deposit (hold or charge) and any balance due.

Check-in repeats steps 1, 3, 4, 5 and 6, then shows the out/in comparison side by side. New damage becomes a damage charge. km over any allowance and fuel difference are charged as configured. The deposit is released, partly captured, or refunded.

### Traffic fines

**Changed 24 Dec 2026 (Mark):** there is no fine system. Staff look up who had the vehicle and add an extra charge (`staff_charges`). The bullets below are the original spec, kept for history.

- Staff enter a fine: plate, date and time, place, offence, amount, fine reference and a photo of the notice.
- The system finds which order had that bike at that moment and shows the customer, their passport and licence numbers and the signed agreement.
- One tap emails (and LINEs) the customer the fine notice, adds the fine plus the shop's admin fee to the order, and takes it from the saved card or deposit if the agreement allows, or sends a payment link.
- Each fine is tracked: received, customer notified, paid by customer, paid to police, closed. Fines with no matching order (bike was in the shop) are flagged for staff.
- Fines appear on the bike's timeline and the customer's history.

### Customers and KYC

- Profile with nationality, phone, LINE, email, local address and tags; full order history and lifetime value.
- Documents: passport and driving licence (plus IDP or visa if needed), with number, expiry, front/back photos and who verified them. An expired document blocks pickup. Never hold the original passport.
- Online booking collects documents at checkout or by a pre-arrival link: a signed link for one document record, with size and count caps, an expiry and rate limits, writing into the shop's Drive; staff check every file it brings (file-storage-design §3.5; built in Phase 4).
- Blacklist with reason (within the shop only, never shared across shops).

**Is storing passport and licence copies legal?** Yes, under Thailand's PDPA, if it's handled properly. The PDPA treats these copies as personal data. A shop can keep them when it has a clear purpose: identifying the renter, the rental contract, traffic fines, theft and accidents. The platform builds in what the law expects:

1. A privacy notice shown and accepted at booking or check-out, saying what is collected, why, and for how long.
2. Only the data needed: document number, expiry and photos. No other ID cards.
3. Access limited by role and logged: who viewed which document and when.
4. Automatic deletion of images a set time after the rental closes (default 12 months), unless a damage ~~or fine~~ case is open (24 Dec 2026: no fine system).
5. Customers can ask for a copy of their data or its deletion; the shop handles this from the customer page.
6. Files kept in the shop's own Google Drive, private to that account, plus a breach checklist for the shop.

This is general information, not legal advice. Have a Thai lawyer review the privacy notice and retention period once before launch.

**Document storage: the shop's Google Drive (decided 19 Nov 2026).** No files are stored on the platform. This replaces the earlier choice between platform storage (the default) and Drive.

- **The shop's Google Drive:** the shop connects its own Google account. Passport, licence, contract PDF, inspection photos, ~~maintenance receipts~~ (24 Dec 2026), customers' proof of payment and renewal documents are uploaded to a folder in that Drive, and the platform keeps only a link (the file id) to each file. This keeps customer IDs out of the platform's database, and the shop owns its files if it leaves.
- **No connected Drive, no attachments:** a shop that has not connected a Drive can't attach files; the file fields are hidden or disabled with a note. Everything else works.
- **One module** serves every file, built as its own stage, "Shop file storage (Google Drive)", before Phase 4 (design: `docs/platform/file-storage-design.md`, decided 20 and 21 Nov 2026).
- **Trade-offs to know:** the shop is still responsible under the PDPA wherever the files sit; anyone with access to that Drive folder sees every passport; if the shop disconnects Drive, the files can't be opened from its records until it reconnects; and the automatic deletion has to reach into Drive to work. The connection uses the narrowest Google permission, so the platform can see only files it created.
- **Public images stay on the platform.** Shop, model and catalog photos and logos are shown on the public sites and stay on the platform's own store. Everything else is a private file in the shop's Drive.
- **Mango Works never opens a shop's files** (decided 20 Nov 2026). No screen, role or support tool reaches them; when support needs to see a file, it asks the shop for a screenshot.

### Documents and messages

- **Rental agreement:** the shop's own template, in English and Thai, with fields filled in automatically (customer, passport and licence numbers, bike, plate, frame number, dates, price, deposit, fuel and km at check-out, existing damage). Optional initials on key clauses. **Changed 24 Dec 2026 (Mark):** one text per shop and language, in one fixed order; cover is a yes-or-no question; the agreement is signed anew for each order; no lock on the shop's device; no note "changed since signed"; it can also be signed by link on the customer's phone; a copy goes to the shop's Google Drive.
- **Signing:** with a finger on a phone or tablet, a stylus, or a mouse/trackpad on a laptop, on the same signature pad. Staff countersign. The customer can also sign remotely through a pre-arrival link.
- **Signed record:** the signed agreement is kept as data (its text, the signature strokes, the time, signer name, device and a tamper-check fingerprint). Its PDF is always generated from that data and stored in the shop's Drive when one is connected; staff send it to the customer with "Send agreement" (email) only when they choose to, never automatically (decided 21 Nov 2026). ~~Extensions and unit swaps produce a signed addendum.~~ (24 Dec 2026: no addendum.)
- Invoice, tax invoice/receipt and credit note, numbered per tenant (e.g. INV-2026-00042). Templates per tenant: logo, colours, terms, custom fields. Each document's data is frozen at issue and kept 5 years on the platform; its PDF is regenerated identically on request, with a copy in the shop's Drive when one is connected (decided 20 Nov 2026).
- **"Powered by" line in emails.** Every email sent to a shop's customers ends with the "Powered by <product name>" line, linked to our website, under the shop's own footer (the line's rules: Team, settings and platform › "Powered by" line). It is never on a tax invoice, receipt, credit note or rental agreement: not in the document's data, not in its PDF, and not on the page those open in. Email attachments are those documents, so the line sits in the email's footer only.
- Automated messages by event: booking received, confirmed, payment taken or failed, pickup reminder (24h), rental period ended, overdue (shop's schedule), deposit released, renewal due. ~~Each event can go by email, LINE or both; templates are editable.~~ **Changed 24 Dec 2026 (Mark):** customers get email, never a LINE message (sign-in with LINE stays), and there is no editor for email templates.

### Payments

- Stripe Connect: each shop connects its own Stripe account; money settles to the shop. **24 Dec 2026 (Mark):** BSR's card payments go directly on BSR's own Stripe account; every later shop connects through Connect.
- Methods: card and PromptPay online; cash and bank transfer recorded by staff with a receipt photo (24 Dec 2026: photos of customers' proof of payment come with file storage).
- **Later (24 Dec 2026: at booking only the shop's four choices, see Online booking). Reserve now, charge later:** at booking, the customer's card is saved (verified with 3-D Secure). The platform charges it automatically a set time before the rental starts; the shop sets this time, e.g. 3 days. If the booking is made inside that window, it's charged straight away. If the charge fails or the bank asks for extra verification, the customer gets a payment link and staff get an alert; the shop decides whether an unpaid booking is released after X hours.
- Payment requests by link; down payment (% at booking, rest at pickup ~~or on schedule~~; 24 Dec 2026: a charge on a schedule is later); full refunds and partial refunds.
- Deposits: each shop picks which methods it accepts: card hold (short rentals only, as holds expire), card charge refunded at return, or cash. Captures are linked to damage charges. A deposit may be returned another way than it came. Holds on cards must exist (Mark, 24 Dec 2026).
- Long-term: saved card with auto-charge each period, or manual payment request; a failed charge alerts staff.
- Platform fee: none by default (flat SaaS subscription, like Booqable's no commission). A per-booking application fee is possible through Connect if you change the model later.

### Online booking

- Hosted booking page per tenant (`a subdomain of the platform` or a custom domain) and ~~an embeddable widget/script for the shop's site~~. **Changed 24 Dec 2026 (Mark):** on the shop's own page a booking is confirmed at once when the calendar has the vehicle free; the shop's site has a button that opens our page, with no window inside the site; what is paid when booking is the shop's setting (nothing, a percentage of the rental, the full rental, or the security deposit); delivery is an option with a price; damage cover is an extra.
- **Shop website templates:** 5 well-made templates (home, fleet, prices, FAQ, contact + booking), with the shop's logo, colours, photos and text. Section-level editing only, not a free-form page builder. Built only after BSR has left Booqable (24 Dec 2026).
- Browse by vehicle type; filter by cc, transmission and price; live availability; "from" prices.
- Shop booking rules: opening hours, closures (including ones that repeat yearly), minimum notice, booking cut-off before closing, minimum days (advance and walk-in), Request reply window (at most 4 hours, counted in opening hours), away mode. The time between two rentals (the buffers) and the 24 hours' notice bind online bookings only, never staff (Mark, 24 Dec 2026). "What's included" defaults per shop with per-model overrides (helmets, gloves, rain gear, km limit, riding area, passport policy, licence, minimum age, deposit methods).
- Checkout: extras, delivery address + fee, coupon, documents upload, terms, ~~pay now / pay later (charged before pickup) / pay at pickup~~ what the shop's setting asks (24 Dec 2026). Confirmation email with QR.
- **Delivery fee by distance (optional per shop, table delivery\_bands).** The shop sets distance bands, each an upper limit in km with a price, and switches each band on or off. Distance is straight-line (no paid map service) from the pickup location to the delivery address, rounded up to 0.1 km. The fee is the price of the first enabled band that covers the distance; the last band can be open-ended ("over 5 km"). Past the last enabled band, delivery isn't offered for that address. Examples: up to 1 km ฿100, up to 3 km ฿200, up to 5 km ฿300, over 5 km ฿400; or a single band, up to 2 km ฿200. Used by the booking page, Moto Mangos and New order in the staff app.
- ~~Instant confirmation or request-to-book per model.~~ On the shop's own page: confirmed at once when the vehicle is free (24 Dec 2026).
- **"Powered by" line.** The footer of the hosted booking page, ~~the embeddable widget's frame~~ (24 Dec 2026) and every shop website template shows "Powered by <product name>" linked to our website, unless the shop has turned it off (Team, settings and platform › "Powered by" line). The footer is part of each template and checkout page, not a section the shop can remove or edit.
- SEO basics, GA4 and Google Ads conversion events.

### Long-term rentals

- Monthly (and weekly) rate tiers; open-ended or fixed-term rentals.
- Recurring billing schedule with auto-charge or payment request; prorated first period.
- Extension in one tap; renewal reminders N days before the end of the period to both the customer and staff.
- Time-based service tasks create staff follow-ups to bring the bike in (see Fleet); service visits are logged against the order with the odometer reading taken then.

### Sales history, reports and dashboard

- **Dashboard:** today's pickups/returns, overdue, revenue today and this month, utilisation %, units in maintenance, services due, documents expiring.
- **What is built (change request 59).** Reports has three pages, for owners and managers only: **Sales**, **Money owed** and **Cash paid out**. Nobody else gets the pages, the CSV or the Dashboard's figures; the database refuses their reads too.
  - **Sales** is money received for rentals, less money given back, each on the day it moved, at the order's location. VAT is included, with "VAT in it" and "Before VAT" under it. A chargeback comes off on the day the bank takes it and goes back on the day the bank returns it.
  - **A deposit is not a sale** until the shop keeps some of it; what is kept is a sale on the day it is kept. Deposits stand beside sales, never in them. So do credit the shop kept (a write-off changes no sales) and tax withheld by a customer.
  - **Periods:** today, this week, this month, this year, or own dates (366 days at most), each compared with the one before it up to the same day. A period that isn't over says so; with locations in several time zones a day is over when it is over at all of them.
  - **Filters:** location, method, who recorded it. A filtered page says that it isn't the whole. Under a method, what has no method (deposits kept, the bank's rows, credit written off) is left out and named, never shown as 0.00.
  - **Compare with the cash close:** for one day at one location, every baht of difference between the page and the close is explained from the rows.
  - **Extra charges typed by staff** are sales like any other money for a rental, on the day the money moves (a kept deposit: the day it is kept), with no VAT. The list and the CSV name them, "Extra charge" with its reason, and how much when it is a part of the payment.
  - **CSV** of the list as filtered: whole, or no file.
  - **Dashboard:** sales today and this month, all locations, from the same read as the Sales page, and each leads to it.
  - **One rule, in one place:** the database's `sales_moves()` decides what each ledger row counts for. The app adds up nothing. A read that fails says so and never shows 0.00. A merged customer's sales stand under the customer who was kept; a deleted customer's stay, with the name.
- **Changed 24 Dec 2026 (Mark):** sales history is simple lists and search. The whole plan and the filters below are the original spec, kept for history.
- **Sales history page, the whole plan** (what is not named above comes later): one screen to look up sales for any period. All figures are by payment date.
  - Quick periods: today, yesterday, this week, last week, this month, last month, this year, last year, custom range.
  - Compare: previous period, or same period last year, shown as change % on every total.
  - Totals at the top: revenue, number of orders, rental days sold, average order value, average daily rate, deposits held, refunds, discounts given.
  - A chart of revenue over the period, by day, week or month.
  - Breakdowns: by vehicle type, model, unit, extra, channel, payment method, staff member, customer nationality, location.
  - Order list underneath; click any total or bar to see the orders behind it.
- **Filters:** vehicle type, model, unit, rental type (short or long term), channel (walk-in, booking page, phone, marketplace, API), payment method (card, PromptPay, cash, transfer), payment status (paid, part-paid, unpaid), order status, staff member, customer (new or returning, nationality), coupon used, location. Filters can be saved as named views (e.g. "Cash this week").
- **Cash paid out:** staff record cash spent from the till during the day (amount, category such as fuel, parts or supplies, description, ~~receipt photo~~ (24 Dec 2026: no photos of the shop's own expenses), who paid). One general expense part comes later, beside the cash close (24 Dec 2026).
- **Daily close:** at closing, staff count the cash in the location's drawer. The system shows expected cash (opening float + cash received − cash refunds − cash paid out − cash collected + cash deposits taken − cash deposits given back), the counted amount, the difference and who closed. Cash deposits are in the same drawer but on their own two lines, never in takings (cash received − cash refunds). Every cash movement from the location's first close on is counted in exactly one close: a day with no close, and cash recorded after a day's close, are counted by the next one. Staff close today only; a difference other than 0 needs a note. Cash taken out at closing (to the bank, to the owner) is entered in the same step as the count and saved with the close, and the next float starts from what was left; it can't be added to a close afterwards: to change it the same day, reopen the close and close again. Cash collected from the drawer at any other time is its own record, **Cash collected**, and is counted by the next close like every other cash movement; it is never cash paid out or spending. It names who took it (a member of the shop; anyone else goes in the note) and who recorded it. The owner or a manager can reopen today's close. When a close is reopened after cash was taken out, the next close shows that amount as already taken out and adds it to the count. A refund reversed and a withholding move no cash. The owner gets a LINE summary each evening: takings by method, cash paid out ~~with receipt photos~~ (24 Dec 2026), and any difference.
- **Other reports:** utilisation by model, ~~profit per vehicle~~ (24 Dec 2026), upcoming income from booked orders, outstanding balances, coupon use, customer repeat rate, cash paid out by category.
- **Export:** CSV/Excel of any filtered view, plus a monthly summary for bookkeeping.

### Team, settings and platform

- Roles with permissions (who can revert statuses, override prices, see document images, refund).
- **Invitation links (change request 57).** An owner or a manager brings someone into the team with a link made on the Team page; they open it, sign in and press Join.
  - **Who may invite whom:** an owner gives manager, staff, mechanic or driver; a manager gives staff, mechanic or driver. Never owner: a new owner joins as a manager and an owner promotes them. The database decides, not the screen.
  - **The link** works once, until the end of the third day after the day it was made, in the shop's time zone. A shop has at most 20 open links. A link stops working when its maker leaves the team or may no longer give its role.
  - **The token is a secret.** It stands only after the # of the address, never in a path, a query, a log or an error; the database keeps its hash. It is shown once, when the link is made, and sent with the device's own share list (LINE is chosen there) or copied.
  - **Open links** are listed with note, role and last day, and can be withdrawn or replaced; a used one shows who joined for 7 days. After a removal, or a change to a role that isn't clearly higher, the page reminds of the links still open.
  - Making and withdrawing a link need a fresh sign-in, as changing a member does.
- Enforced 2FA option; session list; audit log viewer.
- CSV import for models, units and customers. A Booqable importer migrates BSR's data.
- Platform admin: tenants, plans, usage, impersonate-with-consent for support, feature flags.
- **"Powered by" line (decided 30 Nov 2026).** A "Powered by <product name>" line with a link to our website, so other rental shops can find the platform.
  - **Where:** the footer of the shop's customer-facing pages (hosted booking page, ~~widget frame~~ (24 Dec 2026), website templates), the footer of emails sent to the shop's customers, and the footer of the management app. **Never** on tax invoices, receipts, credit notes or rental agreements.
  - **Tiers:** always shown on Free and Tier 1. On Tier 2 and Tier 3, Settings › Branding has a "Show Powered by" switch for the owner (default on). A shop that moves down to Free or Tier 1 has it switched back on. (Changed 1 Dec 2026 from "always on in the cheapest tier"; see change request 55.)
  - **One platform-level setting** holds the product name and the link (two values, edited by Mango Works staff in platform admin). Every footer reads them there, so the name can be settled and changed in one place; until the official name is chosen the working name stays a placeholder. No screen, template or email hard-codes either value.
  - Each shop's own switch is `tenants.show_powered_by`; the plan decides whether the switch can be off, never the page that draws the line.
- SaaS billing: plans and trials on Mango Works' own invoices and ledger, with Stripe only to collect (decided 19 Nov 2026; docs/platform/payments-design.md §7); limits per plan (vehicles, seats, locations).

## Review decisions (10 Nov 2026)

These came from an independent review of the plan after Phase 0. They are binding and override anything earlier in this spec that disagrees. Items marked for a later phase are settled when that phase is prepared.

**Build order.** 0 → 1a → 2 → 3 → Neon move → 3M → 1b → file storage → 4 onward → go-live preparation (the Neon move and the go-live preparation step were added on 19 Nov 2026; see Hosting and data below). Phase 1 is split in two:

- **1a Fleet core:** locations, optional catalog link, models, units, CSV import, QR stickers, unit blocks (downtime), the audit table, and the legacy-table mapping.
- **1b Fleet care:** maintenance log, service schedules, odometer alerts, tax and insurance renewals, keys, GPS, vehicle notes (fitted accessories; see Vehicle record), unit timeline, ~~profit per vehicle~~ (24 Dec 2026), "Remove for good" (a vehicle and all its records kept but hidden, the plate free again; moved here from Phase 3, docs/phase-1b-plan.md §2.6). It runs after Phase 3, because profit needs orders and payments (no profit per vehicle since 24 Dec 2026). Update 11 Nov 2026: the tax and insurance renewal records, expiry dates and reminder settings were built in Phase 1a with dashboard reminders and a queue for the messages. Nothing sends yet: email arrives with Phase 3 and LINE with Phase 6.
- **3M Marketplace switch:** a named phase for the adapter switch (marketplace\_api functions, createBooking, markets table, baht to minor units, dropping legacy tables). Accept: search results identical before and after on a seeded dataset; two parallel marketplace bookings for the last bike give one success.
- **3M pricing (Mark, 1 Dec 2026; change request 54).** 3M also builds channel pricing: `quote()` takes the channel as an input, and a shop can give a bike model its own Moto Mangos price table (default: the shop's own prices). Details and the open design questions are in docs/platform/3m-open-points.md point 10. **Open question for the 3M design review:** should ranking or a "best deal" sort favour shops whose Moto Mangos price is not above their store price?
- **Phase 3 also gets** the basic customer record, the payments ledger with cash and transfer recording, and the jobs + outbox + email plumbing. Phase 4 keeps KYC, Phase 6 templates and LINE, Phase 7 card payments.
- **Before Gate A** (pulled forward from Phase 11): team invites, enforced 2FA for owners, managers and anyone with document access, and a session list. **2FA is built after the Neon move, on Better Auth** (decided 19 Nov 2026), not on Supabase's MFA. Website templates and the public API move past Gate B (24 Dec 2026: website templates and the AI help assistant only after BSR has left Booqable).

**Data model and isolation (Phase 1a onward).**

- **One unit\_blocks table** (kind = allocation, downtime, hold, transfer) with one exclusion constraint on tstzrange \[start, end). No separate downtime table. Before Phase 2: every reserved booking gets a real unit block at once (auto-picked, swappable by staff); a bike still out past its end keeps blocking; a 10–15 minute hold while a renter pays; check + insert inside one function under a per-location-and-model advisory lock.
- **Locations.** Time zone, opening hours, closures, market, address and cash drawer belong to a location, not the tenant. Every tenant gets a default location at creation. Availability, ready-now counts and search filter by location from Phase 2.
- **Legacy mapping.** Phase 1a writes docs/platform/MAPPING.md, column by column, and gets owner approval before its migrations: marketplace shop → tenant + location (keep UUID and slug so links and reviews survive); shop\_members → memberships; bike\_models → models; bike\_catalog stays the one vehicle catalog (no second catalog; add a path for cars); bike\_model\_downtime → unit\_blocks; price\_days → price structures (Phase 2); bookings → orders (3M).
- **Names.** Platform tables must not collide with marketplace tables in the shared database; Phase 1a proposes a platform schema or a name prefix in its summary.
- **Tenant keys.** Every child table carries tenant\_id and references its parent by (tenant\_id, id), so a row can't point at another shop's parent. No policy grants the authenticated role 'using (true)': that role includes every Moto Mangos sign-up. Security-definer functions, views and storage policies each get their own cross-tenant test. RLS uses the set form tenant\_id = any((select my\_tenant\_ids())).
- **Isolation tests.** Every tenant-scoped table ships with a fixture row per tenant (the test fails if one is missing) and is tested for cross-tenant read, insert, update and delete, plus role limits (e.g. a mechanic can't read purchase prices).
- **Money.** Amounts are bigint in minor units. A tenant's currency is locked once any money row exists; changing time zone is owner-only, with a warning. Purchase and sale prices and costs live in unit\_financials, readable by owner and manager only.
- **Audit.** The audit table and helper are created in Phase 1a. Before Phase 4: passport numbers, addresses and phone numbers are never copied into audit snapshots (record 'changed' only), and audit rows get their own retention.

**Pricing (settle before Phase 2).** Never charge more for fewer days: in price-per-day mode each total is capped at the next tier's lowest total, and in table mode totals never fall as days rise. Days count in the shop's local wall-clock time. TypeScript quote() is the only pricer; the marketplace's SQL pricing copy is retired at 3M. Orders store a quote snapshot. Tax is stored per order line; rounding step is a setting with a default per currency. Worked examples for season rules, extensions, early returns and rentals past 30 days go in the spec before Phase 2 and become its tests.

**Pricing update (16 Nov 2026).** Settled and built in Stage D: the price-per-day mode is dropped (every list is totals for days 1–30), tax is worked out once per invoice and rate instead of per line, and orders will snapshot their prices and tax from Phase 2. Details in Products redesign and pricing.

**Payments.** Provider-neutral from the start of the schema (before Phase 3): payment\_accounts (tenant, provider, external id, capabilities) and payments.provider + provider\_ref, an append-only payments ledger, and a webhook\_events table unique on provider + event id. Features switch on capabilities (hold, save card, partial refund, platform fee). Goal: support the major payment providers in each country; Stripe and PromptPay first for Thailand. The Moto Mangos booking fee is charged fee-only on Moto Mangos' own account (as in INTEGRATION), not as a Connect platform fee. Stripe's written answers on Thai Connect limits come before Phase 2. Tap to Pay moves to Later (needs a native app; Stripe Terminal doesn't serve Thailand).

**Stripe in Thailand (Stripe's answers, 10 Nov 2026).** Shops get their own connected accounts through Stripe-hosted Connect Onboarding (Accounts v2 or controller properties; Stripe liable for negative balances; the shop pays processing and dispute fees). Payments are direct charges on the shop's account. BSR is the exception: its card payments go directly on its own Stripe account, not through Connect (24 Dec 2026). A Thai platform can't take an application fee from Thai shops, so Mango Works earns through its subscription (its own invoices, with Stripe only to collect), and the Moto Mangos booking fee is charged on Moto Mangos' own account. Stripe keeps its fee on refunds (cards 3.65% + ฿10 domestic, 4.75% + ฿10 foreign; PromptPay 1.65%).

**When the renter pays.** Moto Mangos bookings: free cancellation until 72 hours before pickup. At booking the card is saved with explicit consent (checkbox, terms stating timing and amount; recorded); it is charged off-session 72 hours before pickup (unscheduled), and monthly for long-term rentals (recurring). Bookings made within 72 hours are charged at booking. PromptPay can't be charged later, so PromptPay bookings pay in full at booking. **Deposit:** for a shop's own bookings (booking page, staff app), each shop picks a security deposit mode: (1) none; (2) a percentage of the order total, including or excluding the deposit amount; (3) per-model deposits set on each model; (4) a fixed amount per order. Every card payment, deposit or not, can be charged or authorized. An authorization carries an at-expiry action chosen by staff (shop default, per-order override): release, or capture shortly before the hold's capture\_before time (about 7 days). Staff can capture or release by hand at any time before then. A captured deposit that is later refunded loses Stripe's fee; the shop is told this in settings. If Stripe grants extended authorisation (requires removing Link as a payment method), holds can last up to about 30 days. Cash deposits stay outside revenue in the cash close.

**Hosting and data.**

- Functions stay on Netlify Personal (US East) while building; tests allow for the slower preview. **Go-live preparation (decided 19 Nov 2026): Netlify Pro is not taken during the build. As a final step of the build, just before go-live, upgrade to Netlify Pro and move both sites' functions to Singapore**, then measure again. This replaces the earlier "before Phase 4 or Gate A". Latency measured before then, the Neon spike's included, is from US East; absolute figures drop once functions are in Singapore.
- Before Gate A or the first real marketplace booking on the platform: the live database on a paid plan with backups and point-in-time recovery, and a restore drill. After the Neon move that is Neon Launch with a 7-day restore window.
- **The Neon move (decided 19 Nov 2026).** The database moves from Supabase to Neon after Phase 3, before 3M and before BSR goes live: Neon Postgres, the Neon Data API for the calls, Better Auth in the apps for sign-in, pg\_cron for the jobs. Never a part move that keeps Supabase Auth. **A spike comes first, with a go or no-go for Mark; the move goes ahead only if it shows no meaningful performance loss on live.** Live is Neon Launch, always on, in Singapore, with no scale-to-zero. Staging is a Neon Free project that may scale to zero, so the hold sweep is not scheduled there. Phase 3 adds the platform's own "who is calling" functions from its stage 1. The assessment, the stages and their rollbacks are in docs/platform/neon-move-plan.md; root CLAUDE.md has the standing rules and the "do not start using" list.
- The repo is private (10 Nov 2026).
- ~~The shop Google Drive document option is deferred until after Gate B. A 'download all my files' export covers data ownership instead.~~ **Reversed 19 Nov 2026:** files live only in the shop's connected Google Drive, built as its own stage before Phase 4 (Customers and KYC › Document storage).

**Kickoff prompt additions.** Each phase lists any acceptance check it could not truly test, ships a fixture row per tenant for every new table, and records server response time per page in PROGRESS.

## Support assistant and support chat

Every shop user gets a help button in the staff app and admin. It opens a search over our help articles, then an AI assistant that answers from them, and hands over to a person when it can't. It is in all tiers and ships before the first outside shop signs up ~~(Gate A)~~ (24 Dec 2026: Gate A is the day BSR changes over). Moto Mangos renters get the same engine later.

Built in two steps on the same search. Step 1: article search plus hand-over to a person, with no AI cost. Step 2: an AI answer written from the matching articles, added once step 1 works. Step 2 is built only after BSR has left Booqable (Mark, 24 Dec 2026). The articles carry most of the value, so they are written to be thorough enough that plain search alone answers most questions.

- **Knowledge base:** help articles are Markdown files in the repo (English and Thai), split into chunks and stored with embeddings in Supabase (pgvector). One article per task and per setting, in the wording shops use. Each phase ships its articles with its code, written against the real screens (Opus drafts; Fable checks the pricing, tax and payment articles); Mark approves. Every answer links the article it came from.
- **Answers only from the articles.** If nothing relevant is found, the assistant says so and offers a person. It never guesses about prices, tax, legal or payment questions.
- **Read-only in v1.** The assistant can't change bookings, see customer data or take actions. It knows only the shop's plan, language and the page the user is on. Input is treated as untrusted (prompt injection), and card numbers or passwords typed into the chat are masked before storing.
- **Cost control:** AI is used only for step 2's final answer, with a small, fast model and prompt caching. Search and hand-over cost nothing. A per-shop daily message limit and a monthly spend cap with an alert stop runaway use; at a cap the chat falls back to search only.
- **Hand-over:** a "Talk to a person" button shows from the first reply, and the assistant offers it itself after a thumbs-down, two unhelpful answers or low retrieval confidence.
- **Two request types:** Question, or Bug report. A bug report is pre-filled with the transcript, page, app version, shop, user, browser and the latest Sentry error id, plus an optional screenshot.
- **Human side:** requests land in a platform support table with status (new, open, waiting on shop, solved). Mark gets an email for each new one (LINE later). Replies appear in the same chat thread and are also emailed. Support hours and expected reply time are shown in the chat.
- **Learning loop:** unanswered questions and thumbs-downs are logged weekly so articles can be added or fixed.
- **Data:** support tables live in the `platform` schema with RLS. A shop sees only its own conversations, and only platform admins see all. Transcripts follow the retention rules in the privacy review.

This changes nothing in Phase 1a.

## Booqable reference (broad pass, 11 Nov 2026)

This is what a read-only walkthrough of BSR's own Booqable account showed, used as a reference for layout and flow only. Nothing was changed there, and customer details were not recorded. A closer pass is made before each phase.

| Area | How Booqable does it | Our plan |
| --- | --- | --- |
| Navigation | Left sidebar: New order, Dashboard, Calendar, Orders, Customers, Inventory, Coupons, Documents, Online store, Apps, Reports; Settings, Help and barcode scan at the bottom | Same idea; no Coupons |
| Dashboard | Two lists, "Going out" and "Coming back", each with a late link; notes panel on the right | Four tabs, each item shown once (see Staff app) |
| Calendar | Timeline with one row per product, orders as bars; day, week and month views; "Check availability" button; calendar subscribe | To check: availability checker and calendar feed |
| Orders list | Filters for status and payment status; tags; summary tiles (orders, items, revenue, due); "Late" and "With shortage" tabs; export | Shortage filter already in spec, now extended to bikes that become unavailable after booking; summary tiles not needed |
| Order page | Customer, custom fields, pickup and return period, product lines with availability, totals with VAT shown, security deposit line; side panel with email, documents, invoices, payments, tags, notes; one button to return | To compare when Phase 3 is prepared |
| Inventory | Products, Bundles, Collections and Downtime tabs; filters by type, tax profile, pricing template, price ruleset; each product has Inventory, Variations, Pricing, Settings, Online store, History, Downtime tabs; stock items are the real units | Per-unit tracking and downtime are in; bundles and collections are out |
| Pricing | Pricing structure templates (for example a daily or monthly rate), price rulesets for seasons, per-product deposit value | Covered by Phase 2 pricing rules |
| Security deposit | Account default: none, percentage of order total, per-product deposit (with a percentage), or fixed amount; can be overridden per customer or order; "authorize instead of charge" is offered only for manual payments | Same four modes. We also offer authorize for card payments inside the app. |
| Payments | Stripe connection with an option to extend authorization holds to 30 days (needs Interchange Plus pricing) | Same finding as our Stripe check |
| Rental period | Three modes (dates and times, fixed durations, fixed time slots), operating hours by weekday or weekend, time intervals, away mode, default order times | Fixed durations and time slots added (decided); away mode was already in the shop booking rules |
| Online booking | Booking page, website builder, website embed, cross-sell, checkout and SEO settings, pickup or delivery choice, delivery countries; delivery itself is an add-on app | Booking page in Phase 4; delivery bands already specced |
| Documents | Invoices (including pro forma), contracts, quotes; invoice list with paid and due tiles | Invoices and contracts yes; no quotes |
| Reports | Company performance, product performance, availability, product fulfilment, customer, activity log, background tasks | To check against our reports list; the activity log is our audit table |
| Settings | Company info, regional settings, custom labels, taxes, locations, emails, translations, security (2FA for all users, new-device email confirmation, IP limits, single sign-on) | To check: owner-enforced 2FA and new-device confirmation |

**Things worth adding to the spec (to decide):**

- Decided: two-factor sign-in is optional. Each user can turn it on, and an owner can choose to require it for the shop. Off by default.
- A "With shortage" view for orders that can't be fulfilled. Decided: the shortage flag already in the spec (overbooking, when a shop allows it) also covers a valid booking that later can't be fulfilled because its bike went into unplanned downtime or was lost, sold or written off. It shows on the order, in the order list filter and on the dashboard. The system still refuses to double-book by default.
- Not needed: no background-jobs page. The fleet CSV import and any export just show a result message when they finish.
- Decided: fixed rental durations and time slots as optional rental-period modes, set per shop.
- Away mode already exists in the shop booking rules; no change needed.
- Not needed: summary tiles above the order list.

Booqable's look, wording and artwork are not copied.

## Competitor reference: Byklo (11 Nov 2026)

Byklo (byklo.rent) is the closest competitor to Moto Mangos, for shops that already run their own software; it is not seen as a competitor to the management program. This is from its public pages only; the figures are Byklo's own claims and are unverified. No booking was started. A closer comparison is made when Moto Mangos is designed.

| Area | What Byklo does | Note for us |
| --- | --- | --- |
| Scale (claimed) | 3,000+ bikes, 200+ shops, 15+ cities, 4.8 rating from 30,000+ reviews | The supply we are competing with |
| Search | Location and date picker, then a list beside a map with price pins; quick Small, Medium and Big buttons; filter by price, engine size and cc, brand and transmission | Matches our planned search filters |
| Listing | Model, cc, transmission, "multiple bikes" note (same model, colour and year may vary), free cancellation, unlimited mileage, helmets, deposit, delivery, insurance level, shop rating; shop address hidden until the booking is paid | Hiding the address protects against renters going direct. Worth copying. |
| Price display | Day price with the standard price struck through; a monthly discount line in the total | Fits our pricing rules |
| Payment | Renter pays a small reservation fee online (about 10% of the undiscounted rental in the example seen); the rest and the deposit are paid in cash at the shop. The deposit seen was 8,000 baht in cash plus the passport. | Different from ours: we charge the renter's card 3 days before pickup |
| Shop side | Shops approve every booking by one tap in LINE or on the web; no bank account or company needed; shop sets its own price and deposit | Low barrier for small shops; no card handling for them |
| Money model (claimed) | 0% commission to shops; Byklo earns a reservation fee from the renter; ads paid by Byklo | We earn from the platform subscription instead |
| Free software | Calendar, price groups (one price for a group of bikes), staff accounts and LINE notifications, free | Free software caps what shops will pay for basic features; our value must come from depth: per-unit records, maintenance, finances, documents |
| Cancellation | Free up to 7 days before pickup (the FAQ says 1 to 7 days) | Ours: free until 72 hours before pickup |
| Reviews | Reviews are shown at shop level on every listing, including reviews of other models | We can do better with per-model reviews |

**Ideas to consider (not decided):**

- A "reserve with a small deposit, rest at the shop" option for shops that don't want card payments, alongside the full card flow.
- A shop-approval step before a booking is confirmed (optional per shop).
- LINE notifications for new bookings and staff alerts.
- Hide the shop's exact address until the booking is paid.

Byklo's look, wording and artwork are not copied.

**Byklo shop side** (BSR's own approved but not yet activated shop account, viewed read-only; nothing was changed):

| Screen | What it holds | Note for us |
| --- | --- | --- |
| Getting started | A short checklist: create price groups, add bikes, connect LINE, activate the shop | A good model for our own sign-up checklist |
| Bookings and Requests | A month calendar with the day's bookings, a manual "Add booking" button, and a separate list of new requests to accept or decline | Shows how little a shop must do: accept or decline |
| Messages | One inbox of renter conversations | Our support chat is separate; a renter-to-shop thread may be needed for Moto Mangos |
| Bikes | Cards with photo, model and price group; "Single bike" or "Multiple bikes" (identical bikes are only a count); an available switch per card | Weaker than our per-unit records (plates, odometer, maintenance) |
| Pricing | One price group per model family: a price per day, a price for 7+ days and one for 28+ days; delivery prices by distance (0-3, 4-9, 10-29 and 30+ km, each switchable); deposit type and amount; minimum rental days; included extras (helmets, full tank, unlimited mileage) | Close to our rate tiers and delivery bands, which we do per model and per period |
| Business profile | Name, address, phone, opening hours, team members, LINE and WhatsApp contacts, and a refund policy set as days before pickup for a full refund | Simple; our booking rules are richer |
| Reviews and history | Reviews of the shop and a list of past rentals | Starts empty for a new shop |

What this tells us: Byklo is built to be a lead source with a very light shop workflow, not a management system. Shops that want to run the whole business (fleet records, maintenance, payments, documents) still need software like ours.

## Products redesign and pricing (as built)

Stage D of the products redesign is merged as of 16 Nov 2026: one Products list, price lists, a Pricing tab on every product and pricing Settings. It is on staging (60 of 60 migrations); live is untouched at 53 of 53. The full design and decisions 1–29 are in `docs/products-redesign.md`; where it differs from this spec, it wins.

**What the redesign changed**

- One `products` table, renamed from `models`, with a type: vehicle, rental gear, item for sale, or service and extra. No preset products; names are free text.
- No make or model on platform screens: a product is known by its name. Make, model, engine size, transmission and year are asked only when a motorbike is sent to Moto Mangos.
- Gear counted by quantity is stored as nameless unit rows, so one availability lock covers vehicles and gear. A gear unit is In use, Damaged or Lost.
- Moto Mangos settings sit in their own table (`product_listings`): Instant, Request and Walk-in counts, and a lead time in hours.
- Prices sit in `product_pricing`, which mechanics and drivers can't read. Staff read prices but can't change them.

**Stage D build**

| Stage | What was built | PR |
| --- | --- | --- |
| D7 | BSR's four price lists (300–3000, 350–3500, 400–4000, 500–5400) and per-vehicle deposits loaded on staging, with test prices on 10 scooters; load script for go-live | 32 |
| D6 | Settings › Pricing and tax, Seasons, Price lists; deposit modes; per-currency rounding defaults; a tax profile in use can't be archived (migration) | 30, 31 |
| D5 | Pricing tab on every product, Check a price, Price lists screen, price on each Products row, History lines | 29 |
| D1–D4 | The pricer and rental-period maths in `@mango/core`, the pricing tables and save functions, deposit moved into pricing | 24–27 |

**Pricing rules in force**

- **Methods by type:** vehicles by rental length or flat fee; gear by rental length, flat fee or fixed; services and extras flat fee, fixed or free; items for sale fixed. No zero price; "Free" is for services and extras.
- **By rental length:** the product's own prices or a shared price list, as amounts or as a base price × multipliers. Quick entry of hourly, daily, weekly, 2-week, 3-week and monthly prices fills days 1–30 at the shop's rounding step; every day stays editable. A total that falls as days rise is refused; equal neighbours are fine. Changing the rounding step never changes stored prices.
- **Over 30 days:** a month runs date to date from the pickup date. Whole months cost the monthly price; leftover days cost the product's long-stay daily rate (default monthly ÷ 30) and never more than one more month. A rental never costs more than the list price for the same number of days.
- **Seasons:** a date range with a percentage increase or decrease, for all products or chosen ones, once or every year; each charged day belongs to the calendar day it starts on.
- **Deposits:** each shop chooses none, a percentage of the order, a fixed amount per order, or per vehicle (with an optional shop amount). Deposits are never taxed.
- **Tax:** shop tax profiles with a default (one tap adds VAT 7% in Thailand); prices include tax or have it added on top. VAT is worked out once per invoice and rate, not per line. Each payment gets its own tax invoice; a credit note only for a refund.
- **Charge rules** (Settings › Pricing and tax, `docs/platform/charge-rules-plan.md`): days are counted in **24-hour periods** (the default: every started 24 hours is a day) or in **calendar days** (the pickup date and the return date each count). A **grace time on returns** (minutes, 0 by default) forgives a vehicle back just after its booked return time, and again just after each later day boundary. **Late returns by the hour** is an option: the last part of a late day is charged at the product's hourly price, never more than that full day. Each order keeps the rules it was made with, and a settings change applies to new orders only. A late charge carries the booking's discount, as an extension does. A rental under 24 hours uses the hourly price, capped at what the day count would cost. Staff can change a late charge afterwards (**Change late charge**); a late charge of 0 is always recorded as a waiver with a reason.
- **Coupons:** an on/off switch now; coupon creation in Phase 2.
- **One pricer:** `quote()` in `@mango/core` prices every screen; Check a price and Save always agree.

**Still to come**

- **Phase 2:** booking-side pricing and customer coupons. Every order line snapshots the tax rate, profile name and id, whether prices included tax, the tax amount, list price, season adjustments, discounts, deposit and currency, and never re-reads a profile.
- **Phase 3:** billed periods per rental, Extend rental, Swap bike, early return.
- **Go-live:** BSR's real prices loaded on live with the D7 script, naming only active tax profiles.
- **Before self-serve sign-up:** revisit the rule that any pricing setting fixes a shop's currency.

## Build plan

There are 13 phases, each ending in something you can click through. Gate A (after Phase 10) is the day BSR changes over (24 Dec 2026): ~~BSR runs on it alongside Booqable.~~ (24 Dec 2026: no side-by-side run. BSR needs card payments and online booking before it leaves Booqable, and then changes over in one go.) Gate B (after Phase 12): ~~BSR leaves Booqable and~~ other shops can sign up. Each phase is a branch and a PR. A phase is done when its acceptance checks pass in CI and you have tried it on your phone.

&#91;embedded content: build roadmap · 13 phases, 2 gates\]

Read the phases left to right, band by band. Nothing reaches other shops until BSR has run on it for real.

**Step R (before Phase 0): monorepo restructure.** Moves Bike-Booking into apps/marketplace and extracts the shared packages, with no behaviour or database change. Plan and checks are in Repository and database.

0. **Foundations.** apps/platform scaffold (Next.js) on the shared Supabase project and its own Netlify site, auth (email, Google, LINE), tenants, memberships, roles, RLS on every table, app shell (sidebar, EN/TH switch, light/dark), installable staff app with its 4 tabs (each later phase fills in its tab), CI with tests, Sentry, seed script with a demo shop.
   - Accept: two demo tenants; a user of one cannot read or change any row of the other (automated test); deploy preview on every PR.
1. **Fleet.** Vehicle types, models, units, QR stickers, the vehicle record (ownership, ~~profit~~ (24 Dec 2026), odometer log, maintenance log, service schedules, tax and insurance log), due/expiry alerts on the dashboard (LINE alerts added in Phase 6), downtime, unit timeline.
   - Accept: create 20 BSR bikes from CSV; insurance expiring in 30 days shows on the dashboard; an odometer reading that crosses the oil interval raises a service-due alert; a maintenance job blocks the unit; selling a unit with future bookings is refused (tested here with a future block on the unit, and again with real bookings in Phase 3).
2. **Pricing + availability engine.** Price structures, rules, extras, coupons, VAT, deposits; `quote()` function; availability function; exclusion constraint.
   - Accept: 50+ unit tests on pricing (tiers, season, VAT inclusive/exclusive); a concurrency test where two parallel bookings for the last unit results in one success, through the staff path and the online model-level path; a booking that overlaps a downtime block is refused; the total never falls as days rise; the tests include one tenant in a daylight-saving time zone and one in a zero-decimal currency.
   - Coupons (built here as one coupon per order) move to Tier 2 and are rebuilt at the end of the build (change request 56; docs/platform/coupon-model-design.md). Single-use and multi-use coupons are talked through again when they are built (Mark, 24 Dec 2026).
3. **Orders + calendar.** Order editor, status workflow with revert, reservations and unit blocks, shortage flag, today board, unit timeline (drag to reassign/extend), order list with filters, end-of-rental email, overdue alert schedule, audit events.
   - Accept: full new → returned lifecycle in Playwright; drag-extend re-prices; an overlap is refused with a clear message.
   - Each clause is a test named after it, and docs/phase-3-plan.md §8 adds each stage's own (checked by apps/platform/tests/phase-3-accept-suites.test.ts).
4. **Customers + KYC.** Customer profiles, documents with expiry, blacklist, privacy notice, documents stored in the shop's connected Google Drive (the file storage stage, docs/platform/file-storage-design.md, comes first; a shop without a Drive records document numbers and expiry without images), access logging, retention purge job.
   - Accept: pickup blocked when licence expired; document image views appear in the audit log.
5. **Check-out / check-in.** The phone and desktop flow (phone optional): QR scan, odometer, fuel, guided photos, damage diagram, extras, rental agreement template + signature pad (finger, stylus, mouse/trackpad) with signed PDF record, comparison at return, damage charges.
   - Accept: whole check-out in under 3 minutes on a mid-range Android; works on poor signal (photos queue and upload); the same check-out and check-in complete in a desktop browser.
6. **Documents + messages.** PDF templates (contract, invoice, tax invoice/receipt, credit note), numbering, email (Resend) and LINE (24 Dec 2026: LINE not to customers), event-based automations, template editor (24 Dec 2026: no editor for email templates). The "Powered by" line in the footer of customer emails (never on the tax documents or the agreement).
   - Accept: signed contract PDF arrives by email ~~and LINE~~ ~~within 1 minute of signing~~ when staff choose to send it (24 Dec 2026).
7. **Payments.** BSR directly on its own Stripe account, every later shop through Stripe Connect onboarding (24 Dec 2026), card + PromptPay, saved cards charged automatically N days before pickup (later, 24 Dec 2026), payment links, down payments, deposits (hold or charge), refunds, offline payments, payment status on orders, webhooks.
   - Accept: Stripe test-mode suite covering pay, ~~scheduled charge (incl. 3-D Secure failure),~~ (later, 24 Dec 2026) hold, partial capture, refund; webhook replay is safe (idempotent).
8. **Online booking.** Hosted page, ~~embed widget~~ a button for the shop's site (24 Dec 2026), custom domain, checkout with extras, delivery, coupons and documents, ~~instant vs request booking~~ instant confirmation (24 Dec 2026), confirmation with QR, GA4 + Ads events. The "Powered by" line in the footer of the booking page ~~and widget~~ (shown unless the shop turned it off).
   - Accept: a renter books and pays on a phone in under 2 minutes; Lighthouse mobile score 90+.
9. **Long-term rentals.** Monthly tiers, recurring schedule, auto-charge, proration, one-tap extension, renewal reminders. ~~Traffic fine lookup and charging.~~ (24 Dec 2026: no fine system; staff add an extra charge.)
   - Accept: a 3-month rental auto-charges each month in test clock; a failed charge alerts staff.
10. **Sales history, reports + import.** Dashboard KPIs, sales history page (~~periods, compare, filters, saved views, drill-down~~ simple lists and search, 24 Dec 2026), ~~revenue basis switch~~ (struck: change requests 4 and 59), cash paid out + daily cash close + evening LINE summary, other reports, CSV/Excel export, Booqable importer (products, stock items, customers, future orders).
    - Accept: import of BSR's Booqable export reconciles counts exactly. ~~**Gate A:** BSR runs in parallel for 2 weeks.~~ (24 Dec 2026)
11. **SaaS layer.** Marketing site with pricing page; self-serve signup, payment and automatic shop setup (country sets currency, timezone, language and tax; no manual step by Mango Works) + onboarding wizard, 5 shop website templates (each with the "Powered by" footer; 24 Dec 2026: only after BSR has left Booqable), plans and trials (own invoices; Stripe only to collect), the four tiers and their limits, see Open decisions (change request 56), features gated by tier and never by device, the "Powered by" rule by tier (always on in Free and Tier 1; owner's switch in Tiers 2 and 3; the product name and link in one platform-level setting; also the footer of the management app), multi-location, platform admin, enforced 2FA (built after the Neon move, on Better Auth; decided 19 Nov 2026), public API + webhooks.
    - Accept: a new shop goes from signup to first online booking in under 30 minutes without help.
12. **BSR cutover + hardening.** Fix pilot issues, Stripe Tap to Pay in the staff app, backups and restore drill, load test, security review, terms/privacy pages, help docs.
    - Accept: restore from backup works; no open P1 bugs for 2 weeks. **Gate B:** ~~cancel Booqable,~~ (24 Dec 2026: BSR changes over at Gate A) open signups.

**Go-live preparation** (the last step of the build, just before go-live; decided 19 Nov 2026): upgrade Netlify to Pro and move both sites' functions to Singapore; measure the booking path again from Singapore.

**Later (not in v1):** native app wrapper, Claude-powered assistant (daily briefing, ask-your-data), Xero, Zapier, Meta Pixel, route planning for deliveries, more languages and currencies.

## Claude Code handoff

After step R the repo is the monorepo. Export this doc to Markdown as `docs/platform/SPEC.md` whenever it changes; the rules below are `apps/platform/CLAUDE.md`, under the root `CLAUDE.md`. Run one phase per session with the kickoff prompt.

**CLAUDE.md**

```markdown
# Rental management platform — project rules

Source of truth: docs/platform/SPEC.md. Read the relevant section before every task.
The root CLAUDE.md also applies. Work only in apps/platform, packages/ and supabase/; never import from apps/marketplace.

## Stack
Next.js (App Router) + TypeScript strict, Supabase (Postgres, Auth, Storage, RLS),
Tailwind + shadcn/ui, Stripe Connect, Resend, LINE Messaging API, next-intl (en, th).

## Rules
- Every table has tenant_id and an RLS policy. Add an RLS test for every new table.
- Availability is enforced by the DB exclusion constraint on allocations/downtime. Never bypass it.
- Money = integer minor units + currency. Times = UTC in DB, tenant timezone in UI.
- All pricing goes through packages/core (quote). All availability through packages/core and the DB lock.
- Every order status change writes audit_events.
- Migrations only via supabase/migrations; never edit an applied migration.
- No service-role key in client code.
- Mobile-first: every staff screen must work at 375px wide.
- Strings via next-intl; add en and th keys together.

## Workflow
- One phase = one branch (platform/phase-N-name) = one PR.
- Before coding: write a short plan in the PR description; list the acceptance checks from SPEC.md.
- Done = typecheck, lint, unit, RLS and Playwright tests green in CI.
- Output complete files, not diffs or partial snippets.
```

**Kickoff prompt (per phase)**

```text
Read CLAUDE.md, apps/platform/CLAUDE.md and docs/platform/SPEC.md. We are building Phase <N>: <name>.
1. Summarise the phase requirements and acceptance checks back to me in under 15 lines,
   and list any questions. Wait for my OK.
2. Create branch platform/phase-<N>-<slug>. Write migrations, then server logic with tests, then UI.
3. Run all tests. Fix until green.
4. Seed demo data that shows off this phase, and give me a click-through checklist
   I can try on my phone.
5. Open a PR with the plan, what changed, and anything deferred.
```

**Tips**

- Keep sessions to one phase. At the end, ask Claude Code to update `docs/PROGRESS.md` (what's done, decisions, known issues) so the next session starts clean.
- Use Stripe test mode and the staging Supabase project until Gate A. The live project also runs the marketplace, so migrations reach it only from main.
- Phase 2 (pricing + availability) is where bugs cost real money. Don't move on until its tests are thorough.

## Change requests

This log tracks your additions and removals. Each one is already worked into the sections listed.

| # | Request | Type | Where in the spec | Phase |
| --- | --- | --- | --- | --- |
| 60 | Mark's decisions of 24 Dec 2026: no expenses or profit per vehicle (one general expense part later, beside the cash close; job costs stay); no photos of the shop's own expenses (customers' proof of payment: yes); no fine system; no LINE messages to customers; no email template editor; website templates and the AI help assistant after BSR has left Booqable; sales history as simple lists and search; coupons talked through again when built; the rental agreement's rules; an order's customer never changes; a longer rental prices only the added time; deposits and card holds; online booking on the shop's own page; BSR changes over in one go, on Gate A; no photos of receipts for buying or selling a vehicle; LINE in Tier 1 is to staff; no addendum; the signed copy is sent when staff choose; reserve now, charge later comes later; BSR's card payments on its own Stripe account, later shops through Connect; buffers and notice bind online bookings only | Change | Where each section says 24 Dec 2026 | 5 onward |
| 59 | Sales reports, first version (Mark, 23 Dec 2026): Sales, Money owed and Cash paid out, for owners and managers only; what counts as a sale (kept deposits do, on the day they are kept; deposits, credit kept and tax withheld stand beside); the comparison with the cash close; the CSV; sales today and this month on the Dashboard. Quick periods for yesterday, last week, last month and last year come later, and so do rental days sold, average daily rate and discounts, which come from bills and not from payments. No revenue basis switch (change request 4) | Add | Sales history, reports and dashboard; Build plan (Phase 10) | 10, first part now |
| 58 | Words only (23 Dec 2026): the data model's inspections row and the pickup line say what is built (`platform.inspections`, `platform.pick_up()`) and mark what is planned and not built. Nothing planned is removed | Change | Data model (inspections); Orders and calendar | 3, 1b |
| 57 | Team invitations by link (Mark, 23 Dec 2026): how an owner or a manager brings people in. A link for one role, never owner; used once, until the end of the third day; the token only after the # of the address and shown once; open links listed, withdrawn and replaced on the Team page, with a reminder of them when someone is removed or may have a lower role | Add | Team, settings and platform; Review decisions › Before Gate A | Before Gate A |
| 56 | Tiers revised and build order (Mark, 20 Dec 2026): Free gains fleet care, customer profiles, basic check-out/check-in, deposits, cash close, dashboard and per-order history; Tier 1 gains LINE messages (to staff, 24 Dec 2026), document images, check-out photos and damage, 5 users; Tier 2 gains coupons (moved from Phase 2's pricing; rebuilt at the end of the build, docs/platform/coupon-model-design.md), long-term rental automation, traffic fines, 10 users; Tier 3 unlimited users. Free-tier features are finished first so BSR's staff can start testing, then each paid tier in order. Changes change request 55. | Decision | Open decisions; Build plan | 2, 11 |
| 55 | Subscription tiers, draft (Mark, 1 Dec 2026): four tiers (Free $0; Tier 1 $19 or $15 a month billed annually; Tier 2 $29 or $25; Tier 3 $54 or $49), fixed price per tier, staff app and help assistant in every tier, features gated by tier and never by device; replaces the draft in change request 39. "Powered by" is always on in Free and Tier 1 and the owner's switch in Tiers 2 and 3 (changes change request 53's tier rule). Exact limits to settle before Phase 11 | Decision | Open decisions; Team, settings and platform; Build plan (Phase 11) | 11 |
| 54 | Moto Mangos channel pricing: a shop listed on Moto Mangos can price bikes differently there. Default is the shop's own prices; per bike model it can switch to its own Moto Mangos price table (same structure; higher, equal or lower). Moto Mangos bookings (also via the shop's own Moto Mangos link) use the Moto Mangos price, walk-in and the shop's own booking page the store price; the renter pays the price shown, also at the counter, and the 10% fee base is the Moto Mangos price. `quote()` stays the only pricer, with the channel as an input (Mark, 1 Dec 2026) | Decision | docs/platform/3m-open-points.md point 10; Review decisions › Pricing; Build order (3M) | 3M |
| 53 | "Powered by <product name>" line linking to our website: in the footer of customer-facing pages, customer emails and the management app, never on tax documents or the agreement; always on the cheapest tier, owner's switch above it (default on); name and link in one platform-level setting (Mark, 30 Nov 2026). *The tier rule is changed by change request 55: always on in Free and Tier 1, owner's switch in Tiers 2 and 3; this text stays as history.* | Add | Staff app; Documents and messages; Online booking; Team, settings and platform; Data model (tenants.show\_powered\_by); Build plan | 6, 8, 11 |
| 52 | File storage design decided: private files in the shop's Drive through one module, each file naming its owner; owner connects (openid email and drive.file); uploads straight to Drive, checked by the server; viewing through the server with an access log and locked-down headers; one contact sheet per inspection; 10 MB cap; check-out without a Drive completes without photos, with a warning; the signed agreement PDF always generated, sent only when staff choose, stored only with a Drive; tax documents kept as data with the PDF regenerated; a customer upload link for documents before arrival; Mango Works never opens shop files | Decision | Tech stack; Data model; Check-out; Customers › Document storage; Documents; Build order | Before 4 |
| 51 | Move the database from Supabase to Neon after Phase 3 (before 3M and BSR's go-live), spike first, live always on; Better Auth for sign-in | Decision | Tech stack; Review decisions › Build order, Hosting and data; docs/platform/neon-move-plan.md | After 3 |
| 50 | Phase 1b decisions: expired renewals never block a pickup (reminders and a check-out warning only); a lower odometer reading is confirmed and audited; no registration renewal kind | Change | Fleet › Vehicle record; Data model (unit\_renewals) | 1b |
| 49 | No files stored on the platform: every file lives in the shop's connected Google Drive, with only a link kept; a separate stage before Phase 4. Reverses the deferral in request 45 and the "option" in request 10 | Decision | Tech stack; Customers › Document storage; Data model; Review decisions | Before 4 |
| 48 | Price-per-day mode (request 41) dropped; over 30 days runs month to month plus a long-stay daily rate (replaces request 26's ÷ 30 rule); VAT once per invoice and rate | Change | Pricing; Products redesign and pricing | 2 |
| 47 | Stage D pricing: price lists (amounts or multipliers), Pricing tab, Settings for rounding, tax profiles, seasons and deposit modes; coupon switch now, coupons in Phase 2 | Add | Products redesign and pricing | 2 (built) |
| 46 | Products redesign: one Products list for vehicles, gear, items for sale and services; no make or model on platform screens; Moto Mangos settings in their own table | Change | Products redesign and pricing; Data model | 1a (built) |
| 45 | Review decisions after Phase 0: split Phase 1 (1a/1b), new order 1a → 2 → 3 → 3M → 1b, unit\_blocks, locations, legacy mapping, tenant keys, bigint money, provider-neutral payments, private repo, Drive option deferred | Decision | Review decisions (10 Nov 2026) | 1a onward |
| 44 | Look: light grey background, white sidebar and cards, orange accent; instant loading state on every tap | Change | Staff app | 0 |
| 43 | Dashboard tabs: Today, Tomorrow, Upcoming, Late; each item shown once | Change | Staff app | 0, then each phase |
| 42 | Moto Mangos search by transmission and cc; both required on every model (from its catalog entry or entered by the shop) | Add | Built for any country › Moto Mangos; Fleet | 1, marketplace |
| 41 | Second pricing mode, price per day: 1–6 days, 7+ days, 28+ days | Add | Pricing | 2 |
| 40 | Delivery fee by distance bands the shop sets, each switched on or off | Add | Online booking | 8, marketplace |
| 39 | Subscription tiers (draft, replaced 1 Dec 2026 by the four-tier table in change request 55): Free, Tier 1, Tier 2 and Tier 3, fixed price per tier; the staff app and the help search and assistant in every tier | Decision | Open decisions; Build plan (Phase 11) | 11 |
| 38 | Shops find the product on our website, sign up, pay and start using it with no manual setup | Add | Build plan (Phase 11) | 11 |
| 37 | Maintenance records date and odometer; each shop chooses km or miles | Add | Fleet | 1 |
| 36 | Check-out and check-in fully usable on desktop; a phone is optional | Change | Staff app; Build plan (Phase 5) | 0, 5 |
| 35 | Built for worldwide use: platform usable in any country from day one; Moto Mangos launches market by market (Bangkok, Chiang Mai, Thailand, Vietnam, Japan) | Decision | Built for any country | R, 2, 3, 7 |
| 34 | Names: Mango Works is the parent company; the marketplace is Moto Mangos, marketed separately as the official partner; platform name TBD | Change | Product scope; Repository and database; CLAUDE.md; Open decisions | R |
| 33 | Combine the platform and Bike-Booking into one monorepo with one Supabase database | Decision | Repository and database; Product scope; Tech stack; Build plan; Claude Code handoff | R |
| 32 | Integrate the Bike-Booking marketplace | Decision | Product scope › One platform, two front doors | After 11 |
| 31 | Deposits: charge-and-refund and cash; each shop chooses what it accepts | Decision | Payments; Data model (tenants.deposit\_methods) | 7 |
| 30 | Working name "Mango Works" | Change | Product scope; CLAUDE.md | — |
| 28 | Quotes | Remove | Documents; Data model; Phase 6 | — |
| 27 | Overbooking stays, as an optional setting | Change | Booqable mapping; Data model (tenants.allow\_overbooking) | 2 / 3 |
| 26 | Pricing: hourly optional; rates from 1 day to 1 month; beyond 30 days every day costs the 30-day total ÷ 30 (2 months = 2 × monthly) | Change | Pricing; Data model (price\_structures) | 2 |
| 25 | Tap to Pay near completion | Change | Staff app; Phase 12 | 12 |
| 24 | Try the tab bar at top and bottom before choosing | Change | Staff app | 0 |
| 23 | Basic staff app with four tabs: Dashboard, Orders (with search), New order (book + take payment), Maintenance (lookup, odometer). Try tabs top and bottom before choosing; Tap to Pay near completion (Phase 12) | Add | Module specs › Staff app | 0, then each phase |
| 22 | Traffic fine lookup | Add | Module specs › Traffic fines; Data model (traffic\_fines) | 9 |
| 21 | Odometer entered manually, no photo needed | Change | Fleet; Data model (odometer\_readings) | 1 |
| 20 | Maintenance costs (parts, labour) can be switched on/off; purchase/sale price, renewals and the maintenance log always stay | Change | Fleet › Profit per vehicle; Data model (tenants.track\_maintenance\_costs) | 1 |
| 19 | Packing slips | Remove | Booqable mapping | — |
| 18 | Cross-sell | Remove | Online booking; Booqable mapping | — |
| 17 | Website builder: 5 good templates, not 80 | Change | Online booking; Phase 11 | 11 |
| 16 | Product collections | Remove | Online booking (vehicle-type browsing covers it) | — |
| 15 | Bundles | Remove | Pricing; Data model | — |
| 14 | Frame and engine number on each bike | Add | Fleet; Data model (units) | 1 |
| 13 | Key numbers (ignition, side cases L/R, top box, lock); GPS tracker details and battery reminders; smart-key battery reminder by time/km | Add | Fleet › Vehicle record; Data model (units.keys, gps\_trackers) | 1 |
| 12 | Overdue alerts to staff at shop-set intervals (e.g. 3, 15, 30 days) | Add | Orders and calendar | 3 |
| 11 | Reserve now, card charged automatically N days before (e.g. 3) | Add | Payments; Data model (scheduled\_charges) | 7 |
| 10 | Store large files in the shop's Google Drive | Add (option) | Customers › Document storage | 4 |
| 9 | Passport/licence storage, and is it legal | Add | Customers › PDPA notes | 4 |
| 8 | Rental agreement signed by finger, stylus or laptop pad | Add | Documents and messages | 5 |
| 7 | Automatic email when the rental period ends | Add | Orders; Documents and messages | 3 / 6 |
| 6 | Tyres and brakes checked on a time or km basis | Add | Fleet › Service schedule | 1 |
| 5 | Odometer at check-out and return triggers service alerts; time-based staff follow-up for long rentals (no LINE request to customers) | Change | Fleet; Long-term rentals | 1 / 9 |
| 4 | Sales figures by payment date only | Change | Sales history | 10 |
| 3 | Daily cash close, with cash paid out (receipts) deducted | Add | Sales history; Data model (cash\_closes, cash\_expenses) | 10 |
| 2 | Vehicle tracking: purchase/sale price, maintenance log, time/km service reminders, tax and insurance log with renewal reminders | Add | Fleet; Data model | 1 |
| 1 | Sales history: today, this week, this year, with filters | Add | Sales history; Data model | 10 |

## Open decisions

Phases 0–1 can start without these. Each one is needed by the phase noted.

- [ ] Neon move: the spike's go or no-go, and the migration tool after it (docs/platform/neon-move-plan.md, section 8). Settled 19 Nov 2026: the line for "no meaningful performance loss" is 10% or 20 ms on median and 95th percentile, whichever is larger; Netlify Pro waits for go-live preparation.
- [ ] Platform product name and domain, and the Moto Mangos domain (before Phase 8).
- [ ] SaaS pricing (draft, confirm before Phase 11). **Mark's draft of 1 Dec 2026**, which he may change before Phase 11. Prices are in USD; "annual" means per month, billed yearly. Prices are fixed per tier (Mark chose this for now; pricing by fleet size, once floated, is only a note).
  | Tier | Monthly | Annual | For | What it has |
  | --- | --- | --- | --- | --- |
  | Free | $0 | $0 | Very small shops | Orders; fleet, with fleet care (maintenance log, service, tax and insurance reminders); pricing, with monthly rates, Extend and Swap; customer profiles; basic check-out and check-in (odometer, fuel); payments by cash or transfer; deposits (cash, or charge and refund); daily cash close and the dashboard; per-order "who did what" history. Limits: 1 location, about 15 vehicles, 2 users. "Powered by" always on. Can list on Moto Mangos |
  | Tier 1 | $19 | $15 | Small shops | Free plus unlimited vehicles; documents and emails; LINE messages to staff (24 Dec 2026); card payments; customer document images and storage; check-out and check-in photos and damage records; sales history and reports; 5 users. "Powered by" always on |
  | Tier 2 | $29 | $25 | Growing shops | Tier 1 plus online booking pages and website templates; coupons; QR/barcode check-out, e-signatures, Tap to Pay; long-term rental automation (auto-charge each month, renewal reminders, recurring schedule); ~~traffic fine lookup~~ (24 Dec 2026); 10 users. "Powered by" switchable |
  | Tier 3 | $54 | $49 | Multi-store | Tier 2 plus several locations; the shop-wide activity log; enforced 2FA; API; unlimited users. "Powered by" switchable |

  - **Every tier, Free included:** the staff app on any screen (phone, tablet, desktop; features are gated by tier, never by the device), the help search and support assistant, and a link to Moto Mangos (free to join, open to every tier).
  - **Decided 20 Dec 2026 (Mark):** coupons move to Tier 2 and are rebuilt at the end of the build as a simpler model (docs/platform/coupon-model-design.md); monthly prices, Extend and Swap stay in Free, and Tier 2's "long-term rentals" means the automation; fleet care, customer profiles, basic check-out/check-in, cash close and the per-order history are Free; user limits 2 / 5 / 10 / unlimited. Still a draft: Mark may change it before Phase 11. Single-use and multi-use coupons are talked through again when they are built (24 Dec 2026).
  - **Build order (Mark, 20 Dec 2026):** BSR's staff start using and testing the platform as early as possible. The Free tier's features are finished first, then Tier 1's, then Tier 2's, then Tier 3's. Tier gating itself is built in Phase 11; until then BSR sees every built feature.
  - **Still to settle before Phase 11:** the exact Free vehicle cap.
  - **For context:** Booqable charges $29 to $149 a month (yearly) plus add-ons (mobile POS and barcodes $9 per user, website builder $19, extra locations $29). Our tiers include those features with no add-ons.
- [ ] Thai tax invoice format: confirm with Korn which fields the platform needs on invoices and receipts (before Phase 6).
- [ ] Damage diagram artwork: generic scooter, big bike and car outlines, or per model (before Phase 5).
- [ ] Thai lawyer review of the privacy notice and document retention period (before Phase 4 goes live).
- [x] Supabase region: confirmed. The live project is in Singapore (ap-southeast-1), checked 9 Nov 2026.
- [ ] Korn's Thai review of about 350 new product and pricing lines, including one term: "tax profile" as ประเภทภาษี or รายการภาษี.
- [ ] Before self-serve sign-up: should any pricing setting still fix a shop's currency, or only one that holds an amount?

## Sources

- [Booqable pricing and plan comparison](https://www.booqable.com/pricing)
- [Booqable order workflow (help center)](https://help.booqable.com/en/articles/3845244-the-booqable-order-workflow)
- [What's New: Bo AI Assistant, July 30, 2026](https://booqable.com/whats-new/july_30_2026/)
- [Booqable add-on and plan tracking, PricingSaaS](https://pricingsaas.com/companies/booqable)
