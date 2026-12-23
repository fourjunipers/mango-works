// Seconds each database test file takes in CI, for the shard split
// (shard-sequencer.ts). A file not listed here counts as DEFAULT_WEIGHT, and
// is still run: a wrong or missing number only makes the shards uneven.
//
// To refresh, when one shard runs well over the others: download the
// new-stack reports of a few recent green runs and run
// .github/scripts/shard-weights.mjs (its header has the commands).

export const DEFAULT_WEIGHT = 30;

// --- table: written by .github/scripts/shard-weights.mjs ---
// Slowest time per file in CI runs 50277168253, 50426897196, 50468901626, 50482562786, taken 2026-12-19.
export const SHARD_WEIGHTS: Readonly<Record<string, number>> = {
  "tests/db/availability.test.ts": 96,
  "tests/db/better-auth-role-sync.test.ts": 13,
  "tests/db/better-auth.test.ts": 13,
  "tests/db/board-wording.test.ts": 1,
  "tests/db/booking-rules.test.ts": 41,
  "tests/db/caller-functions.test.ts": 6,
  // Cash collected: whole file timed locally beside coupon-booked in one sitting (5.4 s : 106.7 s, 12 tests), scaled to its 96.
  "tests/db/cash-clock.test.ts": 5,
  // Cash collected: whole file timed locally beside coupon-booked in one sitting (75.3 s : 106.7 s, 48 tests), scaled to its 96.
  "tests/db/cash-close-money.test.ts": 68,
  // Cash collected: whole file timed locally beside coupon-booked in one sitting (41.2 s : 106.7 s, 33 tests), scaled to its 96.
  "tests/db/cash-close-races.test.ts": 37,
  // Cash collected: whole file timed locally beside cash-close-money in one sitting (34.6 s : 61.0 s, 5 tests), scaled to its 68.
  "tests/db/cash-close-speed.test.ts": 39,
  // Cash collected: whole file timed locally beside coupon-booked in one sitting (24.4 s : 106.7 s, 36 tests), scaled to its 96.
  "tests/db/cash-close.test.ts": 22,
  // Cash collected: whole file timed locally beside cash-close-money in one sitting (24.5 s : 61.0 s, 34 tests), scaled to its 68.
  "tests/db/cash-collected.test.ts": 27,
  // Run 50468901626: the 139 moved tests (318.7 s) plus the whole file's setup and hooks (87.2 s), the original's figure.
  "tests/db/charge-rules-callers-2.test.ts": 406,
  // Run 50468901626 (its slowest, 459.9 s): the 48 tests that stay (54.0 s) plus the whole file's setup and hooks (87.2 s).
  "tests/db/charge-rules-callers.test.ts": 141,
  "tests/db/charge-rules-guards.test.ts": 10,
  "tests/db/charge-rules-prorated-season.test.ts": 131,
  "tests/db/charge-rules-snapshots.test.ts": 56,
  "tests/db/charge-rules.test.ts": 30,
  "tests/db/charge-writers.test.ts": 10,
  "tests/db/clock-change-days.test.ts": 6,
  // Check-out PR 1: timed locally beside coupon-booked in one sitting (195 s : 106 s, 15 tests), scaled to its 96.
  "tests/db/checkout-races.test.ts": 177,
  // Check-out PR 1: timed locally beside coupon-booked in one sitting (30 s : 106 s, 36 tests), scaled to its 96.
  "tests/db/checkout-records.test.ts": 27,
  "tests/db/clock-confirm.test.ts": 32,
  "tests/db/coupon-278.test.ts": 24,
  "tests/db/coupon-added.test.ts": 134,
  "tests/db/coupon-booked.test.ts": 96,
  "tests/db/coupon-dates.test.ts": 179,
  "tests/db/coupon-screens.test.ts": 1,
  "tests/db/coupon-spent.test.ts": 83,
  // Issue 320: timed locally beside coupon-booked in one sitting (375.5 s : 366.7 s, 53 tests), scaled to its 96.
  "tests/db/coupon-swap.test.ts": 98,
  "tests/db/coupon-together.test.ts": 209,
  "tests/db/coupons.test.ts": 72,
  "tests/db/currency-keys.test.ts": 2,
  "tests/db/customer-completed-rentals.test.ts": 1,
  // Customer profiles (20270101001600): about twice the local times of 22 Dec 2026, until a CI run is read.
  "tests/db/customer-profiles-paging.test.ts": 15,
  "tests/db/customer-profiles-races.test.ts": 10,
  // 72 s locally with the 60 small shops of its second part.
  "tests/db/customer-profiles-speed.test.ts": 78,
  "tests/db/customer-profiles.test.ts": 30,
  "tests/db/default-grants.test.ts": 5,
  "tests/db/deposit-follow-ups.test.ts": 3,
  "tests/db/disabled-user-guard.test.ts": 8,
  "tests/db/extend-add-shown-total.test.ts": 19,
  "tests/db/extras-screens.test.ts": 15,
  // Issue 337: timed locally beside coupon-booked in one sitting (34 s : 86 s, 17 tests), scaled to its 96.
  "tests/db/fleet-care-races.test.ts": 38,
  // Issue 337: timed locally beside coupon-booked in one sitting (19 s : 86 s, 146 tests), scaled to its 96.
  "tests/db/fleet-care-saves.test.ts": 21,
  // Issue 337: timed locally beside coupon-booked in one sitting (20 s : 86 s, 69 tests), scaled to its 96.
  "tests/db/fleet-care-tables.test.ts": 22,
  "tests/db/fleet-rework.test.ts": 2,
  "tests/db/fleet.test.ts": 9,
  "tests/db/gear-stock-rework.test.ts": 8,
  // Guards (20270101001650): timed locally beside coupon-booked in one sitting (7.7 s : 89.1 s, 27 tests), scaled to its 96.
  "tests/db/guards-ids-shops-zones.test.ts": 8,
  // Issue 337: timed locally beside coupon-booked in one sitting (18.2 s : 97 s, 21 tests), scaled to its 96.
  "tests/db/job-costs.test.ts": 18,
  "tests/db/large-fleet.test.ts": 1,
  "tests/db/large-location.test.ts": 2,
  "tests/db/large-order-money.test.ts": 5,
  "tests/db/large-products.test.ts": 1,
  "tests/db/large-settings.test.ts": 4,
  "tests/db/late-charge-change.test.ts": 116,
  "tests/db/late-charge-history.test.ts": 1,
  "tests/db/lock-strength.test.ts": 1,
  "tests/db/lock-takers.test.ts": 1,
  // Fleet care 5b: whole file timed locally beside coupon-booked, the slower of the sittings (77.2 s : 96.7 s, 89 tests), scaled to its 96.
  "tests/db/maintenance-jobs.test.ts": 77,
  // Fleet care 5b: whole file timed locally beside coupon-booked, the slower of the sittings (106.4 s : 97.2 s, 31 tests), scaled to its 96.
  "tests/db/maintenance-jobs-races.test.ts": 105,
  // Fleet care 5b: whole file timed locally beside coupon-booked, the slower of the sittings (78.7 s : 96.7 s, 38 tests), scaled to its 96.
  "tests/db/maintenance-jobs-reading.test.ts": 78,
  "tests/db/new-order-place-shape.test.ts": 3,
  "tests/db/new-order-shown-total.test.ts": 6,
  // Issue 337: timed locally beside coupon-booked in one sitting (315.9 s : 371.6 s, 5 tests), scaled to its 96.
  "tests/db/odometer-races.test.ts": 82,
  // Issue 337: timed locally beside coupon-booked in one sitting (27.1 s : 371.6 s, 40 tests), scaled to its 96.
  "tests/db/odometer.test.ts": 7,
  // Fleet care 5b: whole file timed locally beside coupon-booked, the slower of the sittings (6.6 s : 96.7 s, 19 tests), scaled to its 96.
  "tests/db/open-jobs.test.ts": 7,
  // Fleet care 5b: whole file timed locally beside coupon-booked, the slower of the sittings (9.7 s : 96.7 s, 3 tests), scaled to its 96.
  "tests/db/open-jobs-speed.test.ts": 10,
  "tests/db/order-changes.test.ts": 111,
  "tests/db/order-core.test.ts": 48,
  // Issue 333: timed locally beside coupon-booked in one sitting (11.8 s : 233.4 s, 13 tests), scaled to its 96.
  "tests/db/order-display-333.test.ts": 5,
  "tests/db/order-edits-races.test.ts": 70,
  "tests/db/order-edits-shown-total.test.ts": 42,
  "tests/db/order-edits-status.test.ts": 55,
  "tests/db/order-edits.test.ts": 18,
  "tests/db/order-follow-ups.test.ts": 11,
  "tests/db/order-jobs-archive.test.ts": 11,
  "tests/db/order-jobs-holds.test.ts": 11,
  "tests/db/order-jobs-place.test.ts": 2,
  "tests/db/order-jobs-races.test.ts": 9,
  "tests/db/order-jobs-recheck.test.ts": 14,
  "tests/db/order-jobs-sender.test.ts": 11,
  "tests/db/order-jobs.test.ts": 17,
  "tests/db/order-reads-access.test.ts": 5,
  "tests/db/order-reads-review.test.ts": 5,
  "tests/db/order-reads-speed.test.ts": 3,
  "tests/db/order-reads.test.ts": 17,
  "tests/db/order-status-races.test.ts": 65,
  "tests/db/order-status.test.ts": 26,
  "tests/db/orders.test.ts": 30,
  "tests/db/payments-parity.test.ts": 1,
  "tests/db/payments-races.test.ts": 29,
  "tests/db/payments.test.ts": 22,
  "tests/db/phase-2-accept.test.ts": 3,
  "tests/db/phase-3-accept.test.ts": 1,
  "tests/db/platform-admin-gate.test.ts": 1,
  "tests/db/price-writer-factory.test.ts": 14,
  "tests/db/price-writers.test.ts": 6,
  "tests/db/product-extras.test.ts": 54,
  "tests/db/product-listings.test.ts": 11,
  "tests/db/product-pricing.test.ts": 14,
  "tests/db/products-stage-b.test.ts": 7,
  "tests/db/products.test.ts": 4,
  "tests/db/recheck-followups.test.ts": 4,
  "tests/db/rental-changes-money.test.ts": 6,
  "tests/db/rental-changes-races.test.ts": 115,
  "tests/db/rental-changes-review.test.ts": 12,
  "tests/db/rental-changes.test.ts": 14,
  "tests/db/request-settings.test.ts": 1,
  "tests/db/reservations.test.ts": 61,
  "tests/db/reserve-discounts.test.ts": 159,
  "tests/db/retired-service.test.ts": 1,
  "tests/db/return-early-refusal.test.ts": 5,
  "tests/db/return-edits-shown-total.test.ts": 18,
  "tests/db/return-time-rule.test.ts": 5,
  "tests/db/review-fixes.test.ts": 6,
  // Issue 337: timed locally beside coupon-booked in one sitting (21.3 s : 97 s, 23 tests), scaled to its 96.
  "tests/db/renewal-queue.test.ts": 21,
  "tests/db/review-followups.test.ts": 6,
  // Fleet care 5b PR 2: whole file timed locally beside coupon-booked, the slower of the runs (86.9 s : 92.8 s, 17 tests), scaled to its 96.
  "tests/db/save-job-races.test.ts": 90,
  // Fleet care 5b PR 2: whole file timed locally beside coupon-booked, the slower of the runs (79.4 s : 92.8 s, 55 tests), scaled to its 96.
  "tests/db/save-job.test.ts": 82,
  "tests/db/scheduled-jobs-held.test.ts": 1,
  "tests/db/scripts-dry-run.test.ts": 2,
  "tests/db/security-audit.test.ts": 8,
  // Security fixes 1: timed locally beside coupon-booked in one sitting (10.9 s : 97.8 s, 37 tests), scaled to its 96.
  "tests/db/security-fixes-1.test.ts": 11,
  // Issue 337: timed locally beside coupon-booked in one sitting (20.9 s : 100.6 s, 5 tests), scaled to its 96.
  "tests/db/service-basis-speed.test.ts": 20,
  // Issue 337: timed locally beside coupon-booked in one sitting (12 s : 86 s, 70 tests), scaled to its 96.
  "tests/db/service-basis.test.ts": 13,
  "tests/db/smoke-cancel-rental.test.ts": 1,
  "tests/db/sql-helpers.test.ts": 1,
  "tests/db/swap-buffer.test.ts": 4,
  "tests/db/swap-follow-ups.test.ts": 200,
  "tests/db/swap-later-months.test.ts": 36,
  "tests/db/swap-manual-price.test.ts": 3,
  "tests/db/tax-profile-in-use.test.ts": 3,
  "tests/db/team.test.ts": 2,
  "tests/db/tenant-isolation.test.ts": 26,
  "tests/db/test-users.test.ts": 2,
  "tests/db/unit-lock-rules.test.ts": 260,
  "tests/db/unused-day-prices.test.ts": 26,
  // Issue 337: timed locally beside coupon-booked in one sitting (19.8 s : 97 s, 14 tests), scaled to its 96.
  "tests/db/update-renewal.test.ts": 20,
  "tests/db/users-table.test.ts": 14,
};
