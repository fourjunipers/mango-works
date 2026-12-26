/**
 * "A test that lists every function taking advisory or row locks and fails
 * on one not in a reviewed list" (docs/phase-3-plan.md §4.4). Added in
 * stage 8 (migration 20261205000100), with every function that took locks
 * before it listed as found, each pointing at where its lock order is
 * written down.
 *
 * A function takes locks here when its body (comments out) asks for one
 * itself: an advisory lock (pg_advisory_*, pg_try_advisory_*), the lock
 * helpers (lock_product_stock, lock_products_stock, lock_units,
 * lock_order_stock), or a row-locking clause (`for update`, `for no key
 * update`, `for share`, `for key share`, `skip locked`, `nowait`). Not the
 * locks an UPDATE, a DELETE or a foreign key takes by itself.
 *
 * A new function that takes locks fails this test until its lock order has
 * been reviewed against root CLAUDE.md › Lock order and §4.3's table, and a
 * line is added here; a listed function that no longer takes locks (or is
 * gone) fails it too, so the list stays true.
 */
import { describe, expect, it } from "vitest";
import { sql } from "./helpers";

const ROOT = "Lock order in root CLAUDE.md and plan §4.3";

/** Reviewed lock takers: where each one's lock order is written down. */
const REVIEWED: Record<string, string> = {
  // ---- The lock helpers themselves (class 1, class 2, plan §4.2).
  "platform_private.lock_product_stock":
    "Class 1, one product-and-location key (root CLAUDE.md, lock order 1).",
  "platform_private.lock_products_stock":
    "Class 1, keys sorted (root CLAUDE.md, lock order 1).",
  "platform_private.lock_units":
    "Class 2, keys sorted by hashtext (root CLAUDE.md, lock order 2).",
  "platform_private.lock_order_stock":
    "Class 1 from an order's live reservations, read again (stage 4, 20261201000100).",

  // ---- The booking core and the order functions (Phase 3 stages 2b to 6).
  "platform_private.reserve_core": `${ROOT}: create_order and the order functions' core.`,
  "platform_private.confirm_hold": `${ROOT}: the confirm_hold core.`,
  "platform_private.cancel_reservation": `${ROOT}: the cancel core.`,
  "platform_private.assign_units": `${ROOT}: the assign_units core.`,
  "platform_private.settle_order_hold": `${ROOT}: a run-out hold, under the order's row its caller holds.`,
  "platform_private.void_order_charges": `${ROOT}: the whole-order void, under the order's row.`,
  "platform_private.keep_written_off_credit": `${ROOT}: ledger rows under the order's row.`,
  "platform_private.restore_money": `${ROOT}: a restore's ledger rows, then the warning's row, under the order's row restore_order() holds (20270101004040).`,
  "platform.save_order": `${ROOT}: the order edits (stage 5).`,
  "platform.change_rental_dates": `${ROOT}: the order edits (stage 5).`,
  "platform.change_line_price": `${ROOT}: as save_order(), the pencil on a saved line (20270101004020); no unit, product, coupon or customer row.`,
  "platform.cancel_rental": `${ROOT}: the order edits (stage 5).`,
  "platform.unreserve_order": `${ROOT}: the order edits (stage 5).`,
  "platform.restore_order": `${ROOT}: the order edits (stage 5).`,
  "platform.swap_order_coupon": `${ROOT}: both coupon rows in id order (stage 5).`,
  "platform.pick_up": `${ROOT}: the six status functions (stage 4); the row of a unit that gets a reading for no key update nowait, every other for key share, one pass in id order (check-out PR 1).`,
  "platform.revert_pickup": `${ROOT}: the six status functions (stage 4); the units' locks after the product locks, for the block an early pickup opened (20270101004030).`,
  "platform.return_rental": `${ROOT}: the six status functions (stage 4); the row of the unit that gets a reading for no key update nowait, every other for key share, one pass in id order (check-out PR 1).`,
  "platform.revert_return": `${ROOT}: the six status functions (stage 4).`,
  "platform.unarchive_order": `${ROOT}: the six status functions (stage 4).`,
  "platform_private.archive_core": `${ROOT}: the six status functions (stage 4); the 7-day job calls it under the order's row with no live reservation (stage 8).`,
  "platform.extend_rental": `${ROOT}: rental changes (stage 6).`,
  "platform.swap_rental_unit": `${ROOT}: rental changes (stage 6); the row of a bike that gets a reading for no key update nowait (check-out PR 3).`,
  "platform.return_early": `${ROOT}: rental changes (stage 6); the row of the unit that gets a reading for no key update nowait (check-out PR 3).`,
  "platform.correct_check":
    "Check-out PR 3 (20270101002600): the record's unit lock, the order's row, then the unit's row for no key update nowait; no product-and-location lock, for it moves no block and no money. Root CLAUDE.md, the hand-overs.",
  "platform_private.edit_return": `${ROOT}: the order's row only (stage 6); the core of edit_return_time() and change_late_charge() (CR3b).`,

  // ---- The shop's own booking page (20270101003900).
  "platform_private.booking_page_order":
    "The shop's page lock (`1a04`, before class 1: only this function takes it, first, so nothing that holds another lock waits for it), then class 1 with keys sorted, then the new customer's insert and create_order(), which takes its own locks in its own order (its stock locks are in hand already). With payment (20270101003970) it then sets the hold's end on the order it just inserted and on its held reservation. Root CLAUDE.md, the booking page.",
  "platform_private.forget_booking_page_requests":
    "Rows of booking_page_requests a day old, `for update skip locked`: it never waits. Last of all in a booking.",

  // ---- The models' photos (20270101003920).
  "platform.save_product_photo":
    "The vehicle product's row `for key share`, then its one photo's row: the order a product's delete takes them in. No advisory lock. Root CLAUDE.md, the photo of a model.",

  // ---- Extra charges typed by staff (20270101002950).
  "platform_private.add_staff_charge_core":
    "The core of add_staff_charge() and add_unit_charge(), which take no lock themselves: the order's row `for no key update` first, with nothing in hand (by the bike, the order of the hand-over it was sent with is read with no lock, since a reservation never changes its order, and whether it is still the bike's hand-over is asked under that row), then the bike's row `for key share` (class 3.2), then the charge, its line and its row (3.9). No advisory lock: no block moves.",
  // ---- Signed agreements (20270101003720).
  "platform_private.sign_agreement_core":
    "The order's row `for no key update` first, with nothing in hand (class 3.1), then its customer's row `for key share` (3.6), read again; then the agreement's insert, after all of today's classes, whose keys take the shop's, the order's, the version's and the user's rows for key share. No advisory lock. platform.sign_agreement() takes none itself and answers try_again (root CLAUDE.md, Signed agreements).",
  // ---- The agreement by link (20270101004050): the link's row straight after its order's.
  "platform.make_agreement_link":
    "The order's row `for no key update` first, with nothing in hand; then that order's open link, by the update that replaces it; then the new link's insert and its history line. No advisory lock.",
  "platform.withdraw_agreement_link":
    "The order's row `for no key update` first, with nothing in hand; then the one link's row the same way, read again; then its update. No advisory lock.",
  "platform.withdraw_agreement":
    "The order's row `for no key update` first, with nothing in hand; then the row of the link it was signed with, by its update; then the agreement's own row, by its update. No advisory lock.",

  "platform.void_staff_charge":
    "The order's row `for no key update` only, with nothing in hand; then the charge and its staff_charges row (3.9).",

  // ---- The deposit's pencil (the deposit rule, 20270101003740).
  "platform.set_order_deposit":
    "The order's row `for no key update` first, with nothing in hand; then the order's own update and its rentals (3.7). No advisory lock: no block and no money moves.",

  // ---- The payment link (20270101004080).
  "platform.make_payment_link":
    "The order's row `for no key update` first, with nothing in hand; then the link's rows (the old one's update, the new one's insert). No advisory lock and no page's row. payment-link-races.test.ts.",
  "platform.withdraw_payment_link":
    "The order's row `for no key update` first, with nothing in hand; then the one link's update. payment-link-races.test.ts.",

  // ---- The ledger: the order's row only (stage 3).
  "platform_private.record_payment":
    "The payments ledger takes one lock, the order's row (root CLAUDE.md).",
  "platform_private.record_refund":
    "The payments ledger takes one lock, the order's row (root CLAUDE.md).",
  "platform.refund_order":
    "A refund in one step (20270101003750): the order's row `for no key update`, first and once, with nothing in hand; then record_refund(), store_charges() and apply_order_credit(), which ask for the row it holds. No advisory lock and no other row (root CLAUDE.md, the payments ledger).",
  "platform_private.record_deposit":
    "The payments ledger takes one lock, the order's row (root CLAUDE.md).",
  "platform_private.record_chargeback":
    "The payments ledger takes one lock, the order's row (root CLAUDE.md).",
  "platform.take_order_money":
    "The rental and its deposit in one call (20270101003690): the order's row `for no key update`, first, with nothing in hand and outside the block that undoes a refused call; then record_payment() and record_deposit(), which ask for the row it holds. No advisory lock and no other row (root CLAUDE.md, the payments ledger).",
  "platform.undo_payment":
    "A payment or deposit typed wrong, taken back (20270101004090): the order's row `for no key update`, first, with nothing in hand; then the row of the order's place `for no key update`, the cash close's own turnstile, so that an undo and a close of one place take turns. Nothing that holds a place's row waits for an order's. No advisory lock.",
  "platform_private.record_reversal":
    "The payments ledger takes one lock, the order's row (root CLAUDE.md).",
  "platform_private.write_off_credit":
    "The payments ledger takes one lock, the order's row (root CLAUDE.md).",
  "platform_private.apply_order_credit":
    "Takes the order's row its caller already holds (root CLAUDE.md, ⚑ 4).",

  // ---- Units, products, the sweep (Phase 2, Phase 3 stage 1).
  "platform.move_unit": `${ROOT}: one unit per transaction, the marker (stage 1).`,
  "platform_private.write_odometer":
    "The unit's row for no key update: waiting when the transaction holds no unit lock (record_odometer), nowait when it does (move_unit, and pick_up, return_rental, return_early, swap_rental_unit and correct_check, which hold the row already). Root CLAUDE.md, the odometer.",
  // ---- Fleet care 4 (20270101001200): rows only, no advisory lock.
  "platform.set_last_done":
    "The entry's one history job's row for no key update, then its writes; a first entry is an insert (its key takes the vehicle's row for key share), which waits at the unique index and is tried once more. Holds nothing else. Root CLAUDE.md, the care writers.",
  "platform.save_service_task":
    "The shop's task rows for no key update, all of them, in id order, then its writes. Root CLAUDE.md, the care writers.",
  "platform.save_service_schedule":
    "The product's or the vehicle's row for key share, then that target's schedule rows for no key update in task-id order. Root CLAUDE.md, the care writers.",
  // ---- Fleet care 5a (20270101002100): the renewals.
  "platform.update_renewal":
    "With a cost to save, the shop's row for key share, first, as a delete of the shop takes it before its renewals'. Then the renewal's row (its UPDATE), the trigger's outbox rows, the cost row. Root CLAUDE.md, the renewals.",
  "platform_private.unit_renewals_cancel_messages":
    "After a renewal is changed or deleted, its row held by the statement: that renewal's queued outbox rows for update, in id order. The sender takes outbox rows only, skip locked, and holds nothing else. Root CLAUDE.md, the renewals.",
  "platform_private.queue_renewal_notifications":
    "The renewals it has a message for, for share, each after its shop's row for key share, all skip locked (never waits), then outbox rows in key order. Root CLAUDE.md, the renewals.",
  // ---- Fleet care 5b PR 1 (20270101002500): the job functions.
  "platform.open_job":
    "The vehicle's lock through lock_units(), then only its own inserts: the hold's block, the job, its tasks, its cost. No unit row and no block row. Root CLAUDE.md, the job functions.",
  "platform.log_job":
    "The vehicle's lock, then its row for no key update nowait (a reading is written), then its own inserts; write_odometer() last, the row already held. Root CLAUDE.md, the job functions.",
  "platform.close_job":
    "The vehicle's lock, its row for no key update nowait, the job's block for update nowait, the job's row for no key update; then the block, dropped tasks, the job, its tasks in task-id order, its cost, write_odometer(). Root CLAUDE.md, the job functions.",
  "platform.void_job":
    "The vehicle's lock, the job's blocks for update nowait in id order, the job's row for no key update. Root CLAUDE.md, the job functions.",
  // ---- Fleet care 5b PR 2 (20270101002550).
  "platform.save_job":
    "The vehicle's lock through lock_units(), the job's block for update nowait (only when the call names the hold), the job's row for no key update; then the block, dropped tasks, the job, its tasks in task-id order, its cost. No unit row. Root CLAUDE.md, the job functions.",
  "platform_private.units_guard": `${ROOT}: a sold, retired or lost unit's lock (stage 1).`,
  "platform_private.unit_blocks_guard": `${ROOT}: the block's unit lock inside the statement, only after the unit is found in the block's own shop; a unit that is not there is refused with no lock (security fixes 1).`,
  "platform_private.units_busy_on_delete":
    "A unit's lock without waiting, or unit_busy (root CLAUDE.md).",
  "platform_private.units_counts_after_update":
    "Every affected product row once, in id order (root CLAUDE.md, stage 1).",
  "platform_private.units_counts_after_delete":
    "Every affected product row once, in id order (root CLAUDE.md, stage 1).",
  "platform_private.units_product_not_retired":
    "The new product's row `for share`, in the unit's own shop only (Phase 2; stage 1 §4.1; security fixes 1).",
  "platform_private.clamp_product_counts":
    "A product's row and its listing, as the counts triggers take them (Phase 2).",
  "platform_private.stock_movements_guard":
    "The product-and-location lock inside the insert, only after the caller is checked and the product and the place are found in the movement's own shop (plan §3.4; 20270101001650).",
  "platform.report_gear_problem":
    "Product-and-location lock, then lock_units() over all its units (root CLAUDE.md).",
  "platform.resolve_unit_problem":
    "A gear problem's units, as report_gear_problem takes them (Phase 2).",
  "platform.update_unit_problem":
    "A gear problem's units, as report_gear_problem takes them (Phase 2).",
  "platform.set_stock_quantity":
    "Product-and-location lock, then lock_units() over all its units (root CLAUDE.md).",
  "platform.create_general_product":
    "Its product's stock lock while its first stock is written (Phase 2).",
  "platform.move_product":
    "Product rows for its move, in id order (Phase 2 products rework).",
  "platform.reset_product_order":
    "Product rows for the order of the list (Phase 2).",
  "platform_private.release_expired_holds":
    "The hold sweep: expired holds' products, sorted; no timeout (root CLAUDE.md).",
  "platform_private.expire_holds":
    "The hold sweep's rows: reservations, blocks, redemptions (root CLAUDE.md).",
  "platform.review_catalog_request":
    "Products in id order, then the catalog entry (root CLAUDE.md).",
  "platform.submit_product_to_catalog":
    "The product's row, then its catalog request (Phase 2).",

  // ---- Listings, coupons, settings, pricing (Phase 2).
  "platform.save_listing":
    "The product's row, then its listing (root CLAUDE.md).",
  "platform.disconnect_listing":
    "The product's row, then its listing (Phase 2).",
  "platform.change_listing_entry":
    "The product's row, then its listing (Phase 2).",
  "platform_private.listing_clear":
    "A listing's row under its product's (Phase 2).",
  "platform_private.product_listings_guard":
    "The listing's product row (Phase 2).",
  "platform.save_coupon": "The coupon's row, then its links (root CLAUDE.md).",
  "platform.save_product_extras":
    "The vehicle's row, the extras' rows, the list (root CLAUDE.md).",
  "platform.save_booking_rules":
    "The shop's row, its places', its vehicles' (root CLAUDE.md).",
  "platform.save_customer":
    "Its one customer row `for no key update` (root CLAUDE.md, lock order 3.6).",
  // ---- Customers (customer profiles, 20270101001600)
  "platform.set_customer_flag":
    "Its one customer row `for no key update`, as save_customer() takes it, and nothing else (root CLAUDE.md, lock order 3.6).",
  // ---- Customer merge (20270101002700)
  "platform.merge_customers":
    "No advisory lock. The shop's row and the rows of the users it writes `for key share`, the merged customer's orders `for no key update`, the coupons of their live uses `for no key update` (never `for update`), all their uses `for update nowait`, both customers (the kept one `for no key update`, the merged one `for update`), then the merged customer's files `for no key update nowait` in id order (file storage part 4, 20270101003620: a busy one answers try_again; nothing that holds a file's row waits for a customer's row but the insert of a send's start, which holds the customer's key-share lock first), then their messages; each class in id order; read again under them (root CLAUDE.md, the Customer merge line).",
  // ---- The email faults (20270101003200)
  "platform.start_outbox_send":
    "Never waits. On a first try to another customer than the message names, that customer's row `for key share skip locked` (as the message's own key takes it next), then the one outbox row `for update skip locked`; read again under them. Busy: left for the next run. Customers before outbox rows, as merge_customers() (root CLAUDE.md, the outbox's sender).",
  // ---- Customer delete (20270101002900)
  "platform.anonymise_customer":
    "No advisory lock. The shop's row, then the caller's user row, both `for key share`, then the ONE customer row `for update`, then that customer's files `for no key update nowait` in id order (file storage part 4, 20270101003620: a busy one answers try_again); then its writes: that row once, each file once with its log line, the history rows of the customer and of those merged into them, and their signed agreements, each once (20270101003720). No order, coupon, use or message (root CLAUDE.md, the Customer delete line).",
  // ---- File storage part 4 (20270101003620): the fourth guard
  "platform_private.files_customer_guard":
    "The file's customer `for key share`, then read in a new statement, before a new file's row or a file given to another customer. A send's start (start_upload()) holds that lock already when its insert gets here; the merge holds both customers when it moves a file. A finish, a delete by hand and the sweep change neither the record nor its kind, so they stop before the lock: nothing that holds only a file's row asks for a customer's.",
  "platform_private.orders_customer_guard":
    "The order's customer `for key share`, as the order's own foreign key takes it next, in every order function that writes the customer or holds or books the order (root CLAUDE.md, the Customer merge line).",
  "platform_private.rentals_customer_guard":
    "The order's customer `for key share`, before a new rental (root CLAUDE.md, the Customer merge line).",
  "platform_private.coupon_redemptions_customer_guard":
    "The use's customer `for key share`, as the use's own foreign key takes it next (root CLAUDE.md, the Customer merge line).",
  // ---- end of Customers
  // ---- Papers 1.2 (20270101003220)
  "platform_private.papers_make":
    "Called with the order's row held (the trigger at the end of a payment's transaction, or make_missing_paper()). The shop's row and the payments' rows `for key share` (what the papers' keys take anyway), and before them, for a deposit's slip only, the customer's row `for key share`, so that a slip and a delete of the customer take turns; then EVERY counter row it needs, through papers_take_numbers(), in the order of the kinds' letters and then the year, each once; a counter's row is the last lock of all (root CLAUDE.md, lock order 3.11). It has no lock timeout of its own: 2 seconds in the trigger, 6 in make_missing_paper().",
  "platform.make_missing_paper":
    "The order's row `for no key update`, first, then as papers_make() (root CLAUDE.md, lock order 3.11).",
  // ---- Papers 1.3 (20270101003650)
  "platform.save_order_buyer":
    "The order's row `for no key update`, first; then its customer's `for key share` (read again: a delete may have been waited for); then the order's one order_buyers row (root CLAUDE.md, the Papers line).",
  "platform.reissue_document":
    "The order's row `for no key update`, first; its customer's `for key share` (with a typed reason also the old paper's customer's: both in one statement, in id order, as merge_customers() takes them); the shop's and the payments' `for key share`; the papers' rows `for no key update` in id order; then every counter through papers_take_numbers(); then the new papers (root CLAUDE.md, lock order 3.11).",
  "platform_private.customers_erase_papers":
    "The trigger of the customer's delete, which holds the customer's row `for update`: the buyers' rows in order-id order, then the papers' rows in id order. Never an order's row, and nothing that holds a buyer's or a paper's row waits for a customer's (root CLAUDE.md, the Papers line).",
  "platform_private.customers_erase_messages":
    "The trigger of the customer's delete, which holds the customer's row `for update`: then outbox rows alone, in id order. The sender takes customers before outbox rows and never waits for either (root CLAUDE.md, the booking mails).",
  "platform.send_booking_canceled":
    "The shop's lock for presses (`1a05`), first, with nothing in hand; the order's row `for no key update`; then the insert of one outbox row (3.9).",
  // ---- The order's mails (20270101004070).
  "platform_private.one_press_at_a_time":
    "The shop's lock for presses of Send (`1a05`, before class 1): only send_order_mail() and send_booking_canceled() call it, first, so nothing that holds another lock waits for it. Root CLAUDE.md, the order's mails.",
  "platform.send_order_mail":
    "The shop's lock for presses (`1a05`), first, with nothing in hand; the order's row `for no key update`; everything is read under it; then the insert of one outbox row (3.9), whose key takes the customer's row `for key share` (root CLAUDE.md, the order's mails).",
  "platform.save_document_settings":
    "The shop's one document_settings row `for update`, and nothing else; it reads tax profiles, the shop and the counters with no lock.",
  "platform.save_location_hours":
    "The place's row while its hours are rewritten (Phase 2).",
  "platform.void_cash_expense":
    "Cash close 1 (20270101001500): ONE waitable lock, the expense's location row `for no key update`, with nothing else in hand, then the expense's own row. Root CLAUDE.md, the cash close.",
  "platform.void_cash_collection":
    "Cash collected (20270101001900): ONE waitable lock, the collection's location row `for no key update`, with nothing else in hand, then the collection's own row. Root CLAUDE.md, the cash close.",
  "platform.close_cash":
    "Cash close 2 (20270101001700): ONE waitable row lock, the location's row `for no key update`, first and with nothing in hand; then the insert of the close and its items. Root CLAUDE.md, the cash close.",
  "platform.reopen_cash_close":
    "Cash close 2 (20270101001700): ONE waitable row lock, the close's location row `for no key update`, with nothing in hand, then the close's own row and its items. Root CLAUDE.md, the cash close.",
  "platform.save_price_rule": "Its price list's rows (Phase 2 pricing).",
  "platform.save_price_template": "Its price list's rows (Phase 2 pricing).",
  "platform.delete_price_template": "Its price list's rows (Phase 2 pricing).",
  "platform.save_pricing_settings": "The shop's pricing row (Phase 2 pricing).",
  "platform.save_product_pricing":
    "The product's pricing rows (Phase 2 pricing).",
  "platform.save_tax_profile": "The tax profile's row (Phase 2 pricing).",

  // ---- Members (Phase 0).
  "platform.remove_member":
    "The shop's owner rows, so the last owner stays (Phase 0).",
  "platform.set_member_role":
    "The shop's owner rows, so the last owner stays (Phase 0).",
  "platform_private.memberships_keep_an_owner":
    "The shop's owner rows, so the last owner stays (Phase 0).",

  // ---- Team invites 1. Root CLAUDE.md, team invitations.
  "platform.create_team_invitation":
    "The shop's row, then the invitation it replaces, both `for no key update`; the clock and the count come after them. No advisory lock.",
  "platform.withdraw_team_invitation":
    "The shop's row, then the invitation's, both `for no key update`.",
  "platform.accept_team_invitation":
    "The shop's row, then the invitation's, both `for no key update`; then the membership's insert (the user's row, the profile's, `for key share`).",
  "platform_private.clear_team_invitation_notes":
    "Invitation rows alone, `for no key update skip locked`: it waits for nothing.",
  "platform_private.clear_old_tries":
    "Tries (20270101003670): up to 20 old rows of platform_private.tries `for update skip locked`, waiting for none, and last in its transaction: whoever holds one never waits for a key afterwards. Before it, take_try() took the row of the address's key and then of the email's, by its inserts; nothing else reads or writes that table, and its callers hold no other lock.",

  // ---- Stage 8 (20261205000100), reviewed with this stage.
  "platform_private.queue_due_messages":
    "Stage 8: one lock of its own, the job lock (class 1a10) asked for without waiting; then outbox inserts only. No product, unit or order lock.",
  "platform_private.close_expired_holds_on_orders":
    "Stage 8: per order, the order's row `for no key update skip locked` first and nothing before it; then settle_order_hold() on an order with no held reservation (rentals, redemptions, charges, ledger rows). No advisory lock.",
  "platform_private.archive_settled_orders":
    "Stage 8: per order, the order's row `for no key update skip locked` first, then archive_core() only when no reservation is live under that row, so archive_core()'s class 1 is empty and no advisory lock follows the row (plan §14, the review of PR 94).",
  "platform.save_order_settings":
    "Stage 8: the shop's row, then its pricing_settings row; no booking takes either.",
  "platform.claim_outbox_messages":
    "Stage 8: outbox rows only, `for update skip locked`, in id order.",

  // ---- Neon PR 2b (20261217000100), reviewed with that PR.
  "platform_private.handle_auth_user_deleted":
    "Neon PR 2b, the delete feeder (root CLAUDE.md, lock order: the `platform.users` line): the user's row (`for no key update` on the wipe path), then the profile's row `for update`, then the user's memberships, platform_admins and shop_members rows, then their Moto Mangos bookings. No advisory lock, no unit, product, listing, coupon or order row.",
  "platform_private.refuse_disabled_user":
    "Neon PR 2b's follow-up (20261218000100), the guard (root CLAUDE.md, lock order: the `platform.users` line): before an insert into shop_members, bookings, memberships or reviews (a review's user is its booking's customer, read with no lock; it must be the caller, unless the caller is the server, checked before any lock: 20270101001650), the user's row `for key share`, then the profile's row `for key share` (the delete feeder's order), then a read of disabled_at; before a profile update, no lock. No advisory lock, no unit, product, listing, coupon or order row.",

  // ---- Neon step 4.2 (20261221000100), reviewed with that PR.
  "platform_private.link_user":
    "Neon step 4.2, the link (root CLAUDE.md, lock order: the `platform.users` line): the user's row (inserted, or `for no key update`), then the profile's row (the upsert). No advisory lock, no unit, product, listing, coupon or order row, nothing of Better Auth's.",
  "platform_private.disable_user":
    "Neon step 4.2, the disable (root CLAUDE.md, lock order: the `platform.users` line; 20270101003670): the user's row `for no key update`, then the profile's row `for update` (its role is set under it), then the user's own Better Auth sessions (better_auth.session, which nothing else in the database locks), platform_admins and shop_members rows, and last the memberships, each in a block of its own: its row `for update nowait` and, by the last-owner rule, the shop's row, also without waiting. No advisory lock, no unit, product, listing, coupon or order row.",
  "platform_private.enable_user":
    "Rights and sign-in (20270101003670), the way back: the shops' rows of the person's unsettled invitations `for no key update` in id order, those invitations `for no key update` in id order (the team functions' order), then the user's row and the profile's `for no key update` (link_user()'s). disable_user() holds the user's row and asks for a shop's without waiting, so the two only take turns. No advisory lock, no unit, product, listing, coupon or order row.",
  "platform_private.wipe_user":
    "Neon step 4.2, the wipe (root CLAUDE.md, lock order: the `platform.users` line; the delete feeder's wipe path): the user's row `for no key update`, then the profile's row `for update`, then memberships, platform_admins and shop_members rows, then their finished Moto Mangos bookings, then the user's own Better Auth rows (verification, then user, whose delete takes its account and session rows by cascade). No advisory lock, no unit, product, listing, coupon or order row.",

  // ---- Neon step 4.3 (20261222000100), reviewed with that PR.
  "platform_private.link_session":
    "Neon step 4.3, the link at session insert (root CLAUDE.md, lock order: the `platform.users` line): a before-insert trigger on better_auth.session, in the insert's own transaction. Reads the Better Auth user with no lock, then link_user (the user's row `for no key update`, then the profile's), then the Better Auth user's row `for key share` (what the insert's foreign key takes next anyway): the platform.users row first, as disable_user and wipe_user take it. No advisory lock, no unit, product, listing, coupon or order row.",

  // ---- Neon step 4.4 (20261223000100), reviewed with that PR.
  "platform_private.sync_admin_role":
    "Neon step 4.4, Moto Mangos' admin role at sign-in (the session-create after-hook, after the session's commit): reads our users row, Better Auth's user and shop_members with no lock; takes one row, the profile's, `for no key update`, and updates it only when the role changes (refuse_disabled_user() runs on that update and takes no lock). One row only, so no order to keep with link_user, disable_user or wipe_user, which take the users row and then this profile's. No advisory lock, no unit, product, listing, coupon or order row, nothing of Better Auth's (better-auth-role-sync.test.ts checks the rows it leaves free).",

  // ---- File storage, part 1 (20270101003600). Building plan, revision 2,
  // section 9: the shop's storage connection comes just before the files;
  // no call to Google while a lock is held.
  "platform.save_drive_connection":
    "The one-time state's row (its delete), then the shop's connection row for update, then it looks for files with no lock: an upload's start holds that row for share, so no upload slips into an account that is being replaced. No advisory lock and no other row. Root CLAUDE.md, files.",
  "platform.disconnect_drive":
    "The shop's connection row for update, then the audit. Nothing else: it leaves the one-time states alone, which save_drive_connection() takes before the connection's row. Root CLAUDE.md, files.",

  // ---- File storage, part 2 (20270101003610). Building plan, revision 2,
  // section 9: record (light), connection (share), file's row. No advisory
  // lock, no order, unit or product row; no call to Google under a lock.
  "platform.start_upload":
    "The customer's row for key share (class 3.6, as an order's key takes it), then the shop's connection row for share, then the file's row for no key update (found, or inserted). It holds nothing a customer merge or delete waits for but the key-share on the customer, which their stronger lock makes wait or waits for, in one direction only: it takes no order, coupon, use or user row afterwards. No advisory lock.",
  "platform.delete_file":
    "The file's row for no key update, then its update and the log line. Nothing else.",
  "platform.say_file_gone":
    "The file's row for no key update, then its update. Nothing else.",

  // ---- Payment books (20270101003760).
  "platform_private.level_payment":
    "The order's row for no key update, then the page's row for no key update; under them the ledger's cores, which take the order's row again, and the red lines. A held online order is confirmed before either, through confirm_hold(), which takes its stock and unit locks, ends holding the order's row, and is reviewed above. payment-books-races.test.ts.",

  // ---- The card hold (20270101003960). No provider is asked under a lock.
  "platform.ask_hold_step":
    "The order's row for no key update, then the page's row for no key update, as level_payment() takes them; then the order's credit (apply_order_credit(), under that row) and the insert of the one step. No advisory lock. settle_hold_step() updates the step's row last, inside level_payment(), under both rows. hold_step() and hold_step_done() take the one step's row by their update, with nothing else in hand. card-hold-races.test.ts.",
};

/**
 * File storage's server-only functions stand in schema public (the building
 * plan, revision 2, section 3: anon gets no right on platform), so they are
 * read by a list of their own, the same way. They are the functions of
 * public that check the files secret, and the payment books' that check the
 * payments secret; Moto Mangos' own functions there are
 * not this list's.
 */
const REVIEWED_PUBLIC: Record<string, string> = {
  "public.next_drive_check":
    "One connection's row, for no key update skip locked: it never waits, and holds nothing else. The building plan, section 9 (the sweep's rule, for connections).",
  "public.drive_checked":
    "The shop's connection row for update, then its update and the audit. Nothing else.",

  // ---- File storage, part 2 (20270101003610).
  "public.set_drive_id":
    "The file's row for no key update. Nothing else.",
  "public.finish_upload":
    "The finish takes only the file's row (for no key update). Nothing else.",
  "public.next_file_work":
    "The sweep: rows of files that never got an id, in id order, skip locked; then one file's row, for no key update skip locked. It never waits for a row, and reads the connection with no lock.",
  "public.finish_delete":
    "The file's row for no key update. Nothing else.",
  // File storage part 4 (20270101003620), the key change.
  "public.rekey_passport_numbers":
    "One customer's row at a time, `for no key update skip locked`, in id order, with nothing else in hand: a busy row is skipped and comes again. Then that row's one update. No advisory lock and no other row.",

  // ---- Payment books (20270101003760).
  "public.stop_booking_page_payment":
    "As an order function: the stock locks of the order's reservations, the unit locks, the order's row for no key update, the payment pages read under it, then cancel_reservation(). Never the page's lock `1a04`. booking-page-pay-races.test.ts.",
  "public.start_payment_page":
    "The order's row for no key update, then the insert of the page's row. No advisory lock and no other row.",

  // ---- The payment engine (20270101003950). No provider is asked under a lock.
  "public.open_payment_page":
    "The order's row for no key update, then the shop's account's row for share (whoever ends an account holds that row and waits for no other), then start_payment_page() (above), which takes the order's again and inserts the page's row, then that row's one update; for a payment link last the line that says which link it was opened from (20270101004080). No advisory lock and no other row. payment-engine-open.test.ts.",
  "public.payment_pages_to_look_at":
    "Page rows only, for no key update skip locked, with nothing else in hand: it never waits, and two timers never get the same page. payment-engine-timer.test.ts.",
  "public.payment_accounts_to_ask":
    "Account rows only, for no key update skip locked, with nothing else in hand: it never waits, and one timer of two gets an account. payment-engine-timer.test.ts.",
  "public.payment_not_understood":
    "The order's row for key share (what the red line's key takes anyway), then the one page's row for no key update, then the line: the order before the page, as level_payment() takes them. No advisory lock. payment-engine-timer.test.ts.",
  "public.payment_changes_heard":
    "One account's page rows for no key update, in id order, then the account's row by its update. level_payment() holds one page's row and takes no other page's and no account's after it, so the two only take turns. No order's row.",

  // ---- The agreement by link (20270101004050).
  "public.sign_agreement_link":
    "The order's row `for no key update` first, with nothing in hand; then the link's row the same way, read again; then what platform_private.sign_agreement_core() takes (the order's row again, its customer's `for key share`, the agreement's insert); last the link's update. An unknown link takes only the rows of take_try() and clear_old_tries().",
};

const LOCKS =
  /pg_(try_)?advisory(_xact)?_lock|lock_products?_stock\(|lock_units\(|lock_order_stock\(|\bfor (no key update|update|key share|share)\b|skip locked|\bnowait\b/;

const code = (body: string) =>
  body
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\s+/g, " ")
    .toLowerCase();

function lockTakers(schemas = "'platform', 'platform_private'", only = ""): string[] {
  const { out, failed } = sql(`
    select json_agg(json_build_object('name', n.nspname || '.' || p.proname, 'body', p.prosrc))
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in (${schemas}) and p.prokind in ('f', 'p')
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
      ${only};`);
  expect(failed).toBe("");
  const all = JSON.parse(out) as { name: string; body: string }[];
  return [
    ...new Set(all.filter((f) => LOCKS.test(code(f.body))).map((f) => f.name)),
  ].sort();
}

describe("every function that takes locks is on the reviewed list (§4.4)", () => {
  it("the reader finds what it should", () => {
    expect(
      LOCKS.test(
        code("perform 1 from t where id = x for no key update skip locked;"),
      ),
    ).toBe(true);
    expect(LOCKS.test(code("perform pg_try_advisory_xact_lock(1, 2);"))).toBe(
      true,
    );
    expect(LOCKS.test(code("-- for update in a comment only\nselect 1;"))).toBe(
      false,
    );
    expect(
      LOCKS.test(code("update t set a = 1; insert into t values (1);")),
    ).toBe(false);
  });

  it("no unreviewed lock taker; no stale line", () => {
    const found = lockTakers();
    expect(
      found.filter((name) => !(name in REVIEWED)),
      "takes locks but is not on the reviewed list",
    ).toEqual([]);
    expect(
      Object.keys(REVIEWED).filter((name) => !found.includes(name)),
      "on the reviewed list but takes no lock (or is gone)",
    ).toEqual([]);
    for (const [name, reason] of Object.entries(REVIEWED))
      expect(reason.length, name).toBeGreaterThan(20);
  });

  // File storage: the functions in schema public (their own list, above).
  it("schema public: no unreviewed lock taker; no stale line", () => {
    const found = lockTakers("'public'", "and p.prosrc ~ 'require_(files|payments|booking|agreement)_secret'");
    expect(
      found.filter((name) => !(name in REVIEWED_PUBLIC)),
      "takes locks but is not on the reviewed list",
    ).toEqual([]);
    expect(
      Object.keys(REVIEWED_PUBLIC).filter((name) => !found.includes(name)),
      "on the reviewed list but takes no lock (or is gone)",
    ).toEqual([]);
  });
});
