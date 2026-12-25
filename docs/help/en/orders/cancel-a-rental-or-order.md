---
title: Cancel a rental or an order
summary: Cancel one rental or the whole order before anything is picked up, and choose what happens to money already paid.
roles: [owner, manager, staff]
keywords: [cancel rental, cancel order, cancel booking, no-show, customer cancelled, shop cancelled, keep the money, refund, deposit, ยกเลิกการเช่า, ยกเลิกออเดอร์, ยกเลิกการจอง, ลูกค้าไม่มา, ลูกค้าขอยกเลิก, เก็บเงินไว้, คืนเงิน]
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
2. The dialog is **Cancel {name}** or **Cancel order #{number}?**
3. **Cancel rental** asks nothing: read what the dialog says about money and the deposit (below), then press **Cancel rental**. Press **Back** to leave without cancelling.
4. **Cancel order** asks nothing either when no money is on the order: press **Cancel order**. With money paid on it, choose what happens to that money (below). Press **Back** to leave without cancelling.
5. **Reason, if you want to give one** is never required: one line, for example "flight moved". Whoever can open the order can read it.

## What happens to money

- With money paid, the **Cancel order** window says **"{amount} is paid on this order:"** and offers:
   - **Refund {amount}**: chosen first. The refund window opens next, where you say how it goes back.
   - **Keep the money**: **"The shop keeps {amount} and owes the customer nothing. Sales don't change."**
   - **Decide later**: **"It stays on the order as “Paid too much”."** The cancelled order then shows **Paid too much** with **Refund** and **Keep the money** beside it. See [Refund what was paid too much, or keep it](refund-or-write-off-credit.md).
- You see only what you may do: staff need the shop's permission for **Refund money** and for **Keep the money**. Without either, the window says **"Ask a manager to refund it."**
- When one rental is cancelled, money already paid for it stays on the order: **"{amount} will then be paid too much. Refund it from Payments."**
- When the whole order is cancelled, its charges are cancelled with it. The app adds no cancellation fee.
- When one rental is cancelled, the rest of the order keeps its booked prices; only its coupon or discount is worked out again, on those prices. A charge that was paid stays, and the difference is stored beside it: that much is then paid too much.
- If a deposit was held on a card, the dialog says **"The hold on the card is still open after this. It has to be released."** A deposit taken as money is not part of the paid amount and is not given back by the cancel. The **Cancel order** window says **"The deposit of {amount} is still with the shop."** Leave **Give the deposit back next** ticked and its window opens after the cancel. Until it is given back, the cancelled order says so at the top. See [Take, give back or keep a security deposit](security-deposit.md).

## After the cancel

A cancelled order shows a line under its header with when and by whom, and the reason if one was given; the History shows it too. **Restore as draft** brings it back: see [Back to draft, undo, restore and archive](undo-archive-and-restore.md). The reason is gone then.

## Common problems

- **"This rental can't be canceled: it is out or returned, or the order is closed."** Only rentals that are not picked up can be cancelled. A vehicle that is out is returned first: see [Return a rental](return-a-rental.md).
- **"It's the last rental on the order: cancel the order instead."**
- **"The hold ran out, so nothing was canceled. The order is a draft now: cancel again if you still want to."** Press cancel once more.
- **"The order's status changed (its hold may have run out), so nothing was canceled. Check the order, then cancel again."**
- **"The order isn't booked (its hold may have run out), so this wasn't done."**
- **"The customer hasn't finished this online booking yet. Until it is confirmed you can only cancel it. Nothing was changed."** Wait until it is confirmed, or cancel the order.
- **"Someone else was changing this order. Nothing was saved: try again."**
- **"Your role or the shop's staff permissions don't allow this."** Ask an owner or manager.
