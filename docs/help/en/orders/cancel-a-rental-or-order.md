---
title: Cancel a rental or an order
summary: Cancel one rental or the whole order before anything is picked up, say who cancelled and why when it is the whole order, and see what happens to money already paid.
roles: [owner, manager, staff]
keywords: [cancel rental, cancel order, cancel booking, no-show, customer cancelled, shop cancelled, cancelled by, reason, credit stays, ยกเลิกการเช่า, ยกเลิกออเดอร์, ยกเลิกการจอง, ลูกค้าไม่มา, ลูกค้าขอยกเลิก, ผู้ยกเลิก]
screens: [/[tenant]/orders/[id]]
updated: 2026-12-25
---

# Cancel a rental or an order

- **Cancel rental** cancels one rental on the order. The rest of the order stays. It is offered on a rental that is **Held**, **Draft** or **Reserved**.
- **Cancel order** (under **More actions**) cancels every rental on the order and releases its vehicles. It is offered on an order that is not returned, cancelled or archived, and is grey with **A vehicle is out: return it first** while any vehicle is out.

A booking a customer is still making on your shop's own booking page is **Held** until it is paid or confirmed. **Cancel order** is the only thing you can do with it. Once it is confirmed, you change it like any other order.

Who can do this: owners, managers and staff. No staff permission is needed.

## Steps

1. Open the order. For one rental, press **Cancel rental** on its line. For the whole order, open **More actions** and press **Cancel order**.
2. The dialog is **Cancel {name}** or **Cancel order #{number}**.
3. **Cancel rental** asks nothing: read what the dialog says about money and the deposit (below), then press **Cancel rental**. Press **Back** to leave without cancelling.
4. **Cancel order** asks two things. Under **Reason** pick one:
   - **Customer request**
   - **Shop request**
   - **No-show**: the customer isn't coming or didn't come. It can be picked at any time, also before the pickup time.
   - **Other**

   Then, under **Cancelled by**, pick **Customer** or **Shop**. Read what the dialog says about money and the deposit (below), then press **Cancel order**. Press **Back** to leave without cancelling.

On **Cancel order** both answers (**Reason** and **Cancelled by**) are needed before the button works, and they are recorded on the order. Cancelling one rental records no reason and no one who cancelled: the order's History only shows **Rental canceled**. Neither dialog has a place to write a note.

## What happens to money

- Money already paid stays on the order as credit: **"{amount} already paid stays on the order as credit. Refund it from Payments."** The cancelled order shows it under **Payments**. To pay it back, see [Refund or write off an order's credit](refund-or-write-off-credit.md).
- When the whole order is cancelled, its charges are cancelled with it. The app adds no cancellation fee.
- When one rental is cancelled, the rest of the order keeps its booked prices; only its coupon or discount is worked out again, on those prices. A charge that was paid stays, and the difference is stored beside it, as credit.
- If a deposit was held on a card, the dialog says **"The card hold is released."** A deposit taken as money is not given back by the cancel: the **Security deposit** box shows how much is **{amount} to hand back**. See [Take, give back or keep a security deposit](security-deposit.md).

## After the cancel

A cancelled order shows a line under its header with when, by whom and why. **Restore as draft** brings it back: see [Back to draft, undo, restore and archive](undo-archive-and-restore.md).

## Common problems

- **"This rental can't be canceled: it is out or returned, or the order is closed."** Only rentals that are not picked up can be cancelled. A vehicle that is out is returned first: see [Return a rental](return-a-rental.md).
- **"It's the last rental on the order: cancel the order instead."**
- **"The hold ran out, so nothing was canceled. The order is a draft now: cancel again if you still want to."** Press cancel once more.
- **"The order's status changed (its hold may have run out), so nothing was canceled. Check the order, then cancel again."**
- **"The order isn't booked (its hold may have run out), so this wasn't done."**
- **"The customer hasn't finished this online booking yet. Until it is confirmed you can only cancel it. Nothing was changed."** Wait until it is confirmed, or cancel the order.
- **"Someone else was changing this order. Nothing was saved: try again."**
- **"Your role or the shop's staff permissions don't allow this."** Ask an owner or manager.
