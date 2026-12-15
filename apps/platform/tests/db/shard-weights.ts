// Seconds each database test file takes in CI, for the shard split
// (shard-sequencer.ts). A file not listed here counts as DEFAULT_WEIGHT, and
// is still run: a wrong or missing number only makes the shards uneven.
//
// To refresh, when one shard runs well over the others: download the
// new-stack reports of a few recent green runs and run
// .github/scripts/shard-weights.mjs (its header has the commands).

export const DEFAULT_WEIGHT = 30;

// --- table: written by .github/scripts/shard-weights.mjs ---
// Slowest time per file in CI runs 49285808847, 49288305399, 49306396842, taken 2026-12-14.
export const SHARD_WEIGHTS: Readonly<Record<string, number>> = {
  "tests/db/availability.test.ts": 97,
  "tests/db/better-auth-role-sync.test.ts": 13,
  "tests/db/better-auth.test.ts": 14,
  "tests/db/board-wording.test.ts": 1,
  "tests/db/booking-rules.test.ts": 41,
  "tests/db/caller-functions.test.ts": 6,
  "tests/db/charge-rules-callers.test.ts": 433,
  "tests/db/charge-rules-prorated-season.test.ts": 130,
  "tests/db/charge-rules.test.ts": 31,
  "tests/db/charge-writers.test.ts": 10,
  "tests/db/clock-change-days.test.ts": 6,
  // By hand (issue 234): new, so in no CI report yet; about 60 s expected
  // (about 30 rentals made, each booked and picked up).
  "tests/db/clock-confirm.test.ts": 60,
  "tests/db/coupon-screens.test.ts": 1,
  "tests/db/coupons.test.ts": 67,
  "tests/db/currency-keys.test.ts": 2,
  "tests/db/customer-completed-rentals.test.ts": 1,
  "tests/db/default-grants.test.ts": 5,
  "tests/db/deposit-follow-ups.test.ts": 3,
  "tests/db/disabled-user-guard.test.ts": 8,
  // By hand (issue 234): new, so in no CI report yet; 57 s locally, a quarter in CI
  // (order-edits-shown-total: 124 s locally, 30 s in CI).
  "tests/db/extend-add-shown-total.test.ts": 14,
  "tests/db/extras-screens.test.ts": 15,
  "tests/db/fleet-rework.test.ts": 2,
  "tests/db/fleet.test.ts": 8,
  "tests/db/gear-stock-rework.test.ts": 9,
  // By hand (issue 221): new, so in no CI report yet; 13-15 s locally.
  "tests/db/large-fleet.test.ts": 15,
  "tests/db/large-location.test.ts": 2,
  "tests/db/late-charge-change.test.ts": 123,
  "tests/db/lock-strength.test.ts": 1,
  "tests/db/lock-takers.test.ts": 1,
  // By hand (issue 234): new, so in no CI report yet; 36 s locally, a quarter in CI
  // (order-edits-shown-total: 124 s locally, 30 s in CI).
  "tests/db/new-order-shown-total.test.ts": 9,
  "tests/db/order-changes.test.ts": 115,
  "tests/db/order-core.test.ts": 51,
  "tests/db/order-edits-races.test.ts": 82,
  // Issue 230: an estimate (104 to 140 s locally, 30 tests; order-edits-status took 38 s in CI
  // for 185 s locally), until the next refresh.
  // By hand (issue 234): eight cases added (the carried notes); 30 + 6.
  "tests/db/order-edits-shown-total.test.ts": 36,
  "tests/db/order-edits-status.test.ts": 38,
  "tests/db/order-edits.test.ts": 19,
  "tests/db/order-follow-ups.test.ts": 11,
  "tests/db/order-jobs-archive.test.ts": 13,
  "tests/db/order-jobs-holds.test.ts": 12,
  "tests/db/order-jobs-place.test.ts": 2,
  "tests/db/order-jobs-races.test.ts": 9,
  "tests/db/order-jobs-recheck.test.ts": 15,
  "tests/db/order-jobs-sender.test.ts": 12,
  "tests/db/order-jobs.test.ts": 17,
  "tests/db/order-reads-access.test.ts": 6,
  "tests/db/order-reads-review.test.ts": 5,
  "tests/db/order-reads-speed.test.ts": 3,
  "tests/db/order-reads.test.ts": 17,
  "tests/db/order-status-races.test.ts": 67,
  "tests/db/order-status.test.ts": 28,
  "tests/db/orders.test.ts": 30,
  "tests/db/payments-parity.test.ts": 1,
  "tests/db/payments-races.test.ts": 41,
  "tests/db/payments.test.ts": 24,
  "tests/db/phase-2-accept.test.ts": 2,
  "tests/db/phase-3-accept.test.ts": 1,
  "tests/db/platform-admin-gate.test.ts": 1,
  "tests/db/price-writer-factory.test.ts": 14,
  "tests/db/price-writers.test.ts": 6,
  "tests/db/product-extras.test.ts": 53,
  "tests/db/product-listings.test.ts": 11,
  "tests/db/product-pricing.test.ts": 15,
  "tests/db/products-stage-b.test.ts": 8,
  "tests/db/products.test.ts": 5,
  "tests/db/recheck-followups.test.ts": 5,
  "tests/db/rental-changes-money.test.ts": 6,
  "tests/db/rental-changes-races.test.ts": 118,
  "tests/db/rental-changes-review.test.ts": 13,
  "tests/db/rental-changes.test.ts": 13,
  "tests/db/request-settings.test.ts": 1,
  "tests/db/reservations.test.ts": 68,
  "tests/db/retired-service.test.ts": 1,
  // By hand (issue 234): new, so in no CI report yet; 72 s locally, a quarter in CI
  // (order-edits-shown-total: 124 s locally, 30 s in CI).
  "tests/db/return-edits-shown-total.test.ts": 18,
  "tests/db/return-time-rule.test.ts": 4,
  "tests/db/review-fixes.test.ts": 6,
  "tests/db/review-followups.test.ts": 6,
  "tests/db/scheduled-jobs-held.test.ts": 1,
  "tests/db/scripts-dry-run.test.ts": 2,
  "tests/db/security-audit.test.ts": 8,
  "tests/db/smoke-cancel-rental.test.ts": 1,
  "tests/db/sql-helpers.test.ts": 1,
  // By hand (issue 126): new, so in no CI report yet; about 20 s locally.
  "tests/db/swap-buffer.test.ts": 20,
  // By hand (issue 143): new, so in no CI report yet; about 90 s locally
  // with the old-function cases.
  "tests/db/swap-later-months.test.ts": 90,
  "tests/db/swap-manual-price.test.ts": 3,
  "tests/db/tax-profile-in-use.test.ts": 3,
  "tests/db/team.test.ts": 2,
  "tests/db/tenant-isolation.test.ts": 27,
  "tests/db/test-users.test.ts": 2,
  "tests/db/unit-lock-rules.test.ts": 278,
  "tests/db/unused-day-prices.test.ts": 26,
  "tests/db/users-table.test.ts": 15,
};
