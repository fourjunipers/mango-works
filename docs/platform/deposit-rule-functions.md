# Migration 20270101003745: the deposit rule, and the functions it makes again

Plan: `one-order-page.md` section 13. **To pay for the deposit = asked, less the larger of covered and in hand, never below 0.** What was taken or held once is never due again; the deposit of an added or a dearer bike is.

Each function starts from its newest body. The md5 is of the body (`pg_proc.prosrc`); the migration's guard compares the first one and stops if another body is there. Owner, settings and rights are unchanged (checked at the end of the file). `platform.order_view()` is not made again (guarded at `ac35a62ca7bd3ac4cef8d46a661701eb`): it passes `order_deposits()` and `order_money_core()` on whole, so the new keys reach the page through it.

| Function | Newest body before | md5 before | md5 after | Lines + / - | What changed |
| --- | --- | --- | --- | --- | --- |
| `platform_private.deposits_required` | 20261206000100 | `deacb793c3cdae0689d9d4a4a05aa096` | `9da49e661ab35d57f962b2de5694e211` | 27 / 13 | Answers `mode`. Asked is 0 under "No deposit"; else a rental's `deposit_asked` wins over its lines; a returned rental asks nothing |
| `platform_private.order_deposits` | 20261206000100 | `a2878ffe68973996d36a92b57336d9b7` | `40aa15de8bfc24066a35fea909d84b17` | 91 / 12 | Each entry's `covers`; `coverage`, the parts that cover: what is still in hand (any bike), a hold that ended (the bikes there before it ended), a kept part (the bikes there when its entry was written, after the money in hand for them); `covered`, their sum as far as those bikes ask; `due` |
| `platform_private.order_money_core` | 20261206000100 | `0ecbc2877ddbd4efe769620715fe7cde` | `8d4d853d5fe078283545f6cdaab02202` | 4 / 0 | Passes `deposit_due` on. No balance, open or credit figure changes |
| `platform_private.record_deposit` | 20270101003700 (Credit card) | `19aa5a9f9d3d05f0d8121a45a9b650d4` | `dea27a0c4d319114520bc48b4e8eaa1d` | 14 / 2 | A `deposit_in` or `deposit_hold` stores `deposit_covers`: the smaller of its amount and what was to pay just before it |
| `platform.swap_rental_unit` | 20270101003660 | `7e216e79b393627b7a6d82397b59d335` | `f99a93ec99c649ae6995b9b3f1a1abd9` | 60 / 2 | Takes `"deposit_more"` (a JSON whole number, plus or minus, or null) only when it is this change's own number, worked out again under the order's row ("Per vehicle": the new bike's deposit less the old one's, no more off than the rental asks; else 0). Another number: `total_changed`, nothing written. Writes `rentals.deposit_asked`. Absent: nothing changes |
| `platform.order_history` | 20270101002950 | `27ba7713253e39d44bd107703d481a97` | `7bfc723ec6177866448ed6ae547f994c` | 5 / 2 | The event `set_deposit`, with `deposit_mode` and `amount` |
| `platform.take_order_money` | 20270101003690 | `083abc98ff25ecb9925d34b47168a33c` | `6a2afdc329d9440f85bdc42a4c5d1ffe` | 46 / 2 | Takes `shown`: `rental_open` and `deposit_due` as the window showed them (staff always, both). Under the order's row, after the look for a request sent again: one that differs is `figures_changed` with both new numbers, nothing stored |
| `platform.set_order_deposit` | new | | `bc3e067bef58de6d14450d0186762210` | 163 | The pencil: who may (`staff_can_change_price`), `orders.deposit_mode`, each bike's `rentals.deposit_asked`, History, a key for a lost answer |

`platform.record_deposit` (the public wrapper, `8ce280830360295c712592717cca176b`) and `platform.order_deposits` (`fa7fe67ffd2375728d606d6ef6ec1aed`) are not touched.

After the migration on a fresh database: 523 functions in `platform`, `platform_private` and `public`; the md5 over their names, arguments and bodies in order is `506c9536ef563288c6363bb609fd2327`.

## New columns

| Column | What |
| --- | --- |
| `orders.deposit_mode` | `bikes` (default), `own`, `none`: the pencil's choice. Only `none` is read by the sum |
| `rentals.deposit_asked` | Empty: as the rental's lines say. Set by a bike change and by the pencil |
| `payments.deposit_covers` | On every deposit entry (the table refuses one without): how much of what was asked it covered when it was written. From 0 to its amount; never on another kind of row |

## Entries from before

The migration gives every earlier `deposit_in` and `deposit_hold` its number, per order in time order: each covers what was still open of what the order asked (by the rule of before: a returned bike still counted, a canceled one not). The ledger's append-only trigger is off for that one statement and on again before anything else runs. Example: ฿5,000 held, released, held again: 5,000 and 0. ฿2,000 then ฿3,000 on a ฿5,000 bike: 2,000 and 3,000. ฿3,000 taken for a ฿2,000 deposit: 2,000 (the other ฿1,000 is "in hand", and offered back as a word). No order in the tests owes a deposit after the migration that did not before; by the rule, one does where a deposit was kept and a bike was added later without one.

## Decisions written down

- **No reversal of a deposit taken exists** (`record_reversal()` takes a refund, a chargeback and a deposit given back). "Undone" in case 11 is the deposit given back whole: 2,000 · 0 · 0 · 2,000, as the table says.
- **Staff release no hold through the app** (`platform.record_deposit()` takes a release from the server only). "Staff let the hold go" is the provider's release, which the server reports.
- **A hold's end** is its last release's `payments.created_at`; a rental's start on the order is `rentals.created_at`. Each ended hold is measured by itself.
- **A kept deposit covers its own bike and no later one** (Mark, 25 Dec 2026). The ledger never says which bike a deposit was for: "its own" are the bikes there when the entry was written, and money still in hand that was taken for the same bikes covers them first.
- **The order's own deposit** (per order, a percentage) is no bike's: every part of `coverage` covers it, while any bike is out or reserved. Once none is, the order asks 0.
- **In the backfill** a hold that has ended covers no more than the bikes ask that were there before it ended and are still on the order.
- **The windows** (swap, Add, the pencil) run the same rule over `coverage` (`depositAfter()` in `lib/deposit-rule.ts`); `deposit-rule.test.ts` compares the two on every row.
- **`deposit_more` may be below 0** (a cheaper bike, case 3); the rental never asks less than 0.
- **The pencil's own amount** sets the order's other bikes to 0 only through the shares it is sent: it must name every bike on the order now, else `order_changed`. Under a fixed amount per order or a percentage it is refused (`not_per_vehicle`).
- **"As set for the bikes"** is sent with each bike's own deposit of today. Without amounts the database keeps what a bike change wrote, and drops only an own amount.
- **`set_order_deposit()` is called with the member's own token**, as the ledger is; it is not one of the price writers (it writes no charge).
