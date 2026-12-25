---
title: Back to draft, undo, restore and archive
summary: Take an order back a step (Back to draft, Undo the last step, Restore as draft), close or reopen it (Archive, Unarchive), add products to it, and read its History.
roles: [owner, manager, staff]
keywords: [back to draft, unreserve, undo the last step, undo pickup, undo return, restore as draft, restore canceled order, archive, unarchive, add products, add to order, history, order history, ย้อนขั้นตอน, กลับเป็นฉบับร่าง, กู้คืนเป็นฉบับร่าง, เก็บเข้าคลัง, ยกเลิกการเก็บถาวร, เพิ่มสินค้า, ประวัติ]
screens: [/[tenant]/orders/[id]]
updated: 2026-12-25
---

# Back to draft, undo, restore and archive

These actions are in the order page's header: the main button, or **More actions** (the **…** button). Each opens a small dialog with a **Back** button to leave without changing anything.

Who can do this: owners, managers and staff, except **Archive** and **Unarchive** (owners and managers only) and **Undo the last step** (see below).

## Back to draft

**Back to draft** is under **More actions** while the order is **Reserved**. The dialog says **"The vehicles are released. Lines and prices stay, to reserve again later."** Press **Back to draft**. The order becomes a **Draft** and the History shows **Back to draft**. Press **Reserve** to book it again; the discounts are worked out again then. If the price, the deposit or the price of one bike changed since the draft was saved, it asks first and names what changed, for example **"The price is now {now} (was {was})"**, with the button **Reserve for {amount}**.

If something has been picked up, it is refused: **"Something on the order has been picked up already."** Use **Undo the last step** first.

## Undo the last step

Under **More actions**, only on an order with a rental that is out or returned. Owners and managers always; staff only when the shop allows **Undo the last step of an order** (Shop settings › Orders, [Order settings](../shop-settings/order-settings.md)).

1. Press **Undo the last step**. The dialog says **"Pick the step to undo. A return with money paid on its charge can't be undone."**
2. Choose **Undo the pickup of {name}** (a rental that is out goes back to reserved) or **Undo the return of {name}** (a returned rental goes back to out).
3. Press **Undo**. The History shows **Pickup undone** or **Return undone**.

## Restore as draft

A cancelled order has **Restore as draft** as its main button. The dialog says **"The canceled order comes back as a draft. Nothing is reserved until you reserve it."** Press **Restore**. The rentals and charges the cancel took come back, and the History shows **Restored as draft**. Press **Reserve** to book it again. See [Cancel a rental or an order](cancel-a-rental-or-order.md).

## Archive and unarchive

An order that is **Returned** and settled can be archived, so it leaves the everyday lists. **Archive** is the main button of a returned order. The dialog **Archive order** says **"The order is closed. It can be unarchived later."** Press **Archive**.

An order is refused if money is still owed, money was paid too much, a chargeback is open or a deposit is held: **"Something is still owed on this order."**, **"Money was paid too much on this order: refund it or keep the money first."**, **"The order has an open chargeback."**, **"A deposit is still held: return or keep it first."** Settle that first: [Take a payment](take-a-payment.md), [Refund what was paid too much, or keep it](refund-or-write-off-credit.md), [the deposit](security-deposit.md).

Settled orders also archive themselves after the number of days in **Archive settled orders after (days)** (Shop settings › Orders, **Archiving**). An archived order shows **Unarchive** under **More actions**. The dialog says **"The order opens again as booked."** Press **Unarchive**.

An archived order takes no payment, refund or deposit. Unarchive it first, then record the money. Once nothing is owed it is archived by itself again after the days your shop has set.

## Add products to an order

**Add products** (under **More actions**) adds vehicles, gear or services to an order that is not returned, cancelled or archived.

1. Press **Add products**. Set **Pickup** and **Return** for what you add: they start as the first rental's.
2. Under **Search to add products**, type a **Name**. Each product in the list shows how many are free (**{count} free**) or **Service**. Press a product to add it; press it again for one more.
3. Under **To add**, set the quantity (1 to 200) or press **Remove**.
4. The box shows **Added** (what it costs) and, for vehicles, **Security deposit, not in the total**. Press **Add to order**.

On a booked order the products are reserved at once, with their own charge named **Added**. A vehicle you add becomes a rental of its own. The History shows **Added to the order**.

## The History box

**History** (right column) lists what happened on the order, newest first: each step in words (for example **Reserved**, **Picked up**, **Returned**, **Payment**), the amount of a money entry, the reason if one was typed, the time and **by {name}** or **by the system**. A return or swap recorded at another minute than it was confirmed says so. When there is nothing yet: **Nothing yet.**

## Common problems

- **"This order can't be restored."** It can't come back as a draft.
- **"The order isn't canceled."** / **"The order isn't archived."** Reload the order.
- **"This rental hasn't been returned."** Only a returned order can be archived.
- **"Money has been paid on that charge, so this step can't be undone."** A return with money paid on its charge can't be undone.
- **"This rental isn't out."** Reload the order.
- **"Nothing of this product is free for these dates."** / **"Too many lines on one order (200 at most)."** For **Add to order**.
- **"A product on this order has no price yet. Set its price first."**
- **"The order isn't booked (its hold may have run out), so this wasn't done."**
- **"The order changed since you opened it. Reload and try again."**
- **"Someone else was changing this order. Nothing was saved: try again."**
- **"Your role or the shop's staff permissions don't allow this."** Ask an owner or manager.
