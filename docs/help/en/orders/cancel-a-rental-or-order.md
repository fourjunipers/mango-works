---
title: Remove a line or cancel an order
summary: Take one bike or helmet off an order, or cancel the whole order, before anything is picked up, and choose what happens to money already paid.
roles: [owner, manager, staff]
keywords: [remove a bike, remove a line, remove a helmet, take off the order, delete a line, X, cancel rental, cancel order, cancel booking, no-show, customer cancelled, shop cancelled, keep the money, refund, deposit, ลบรถ, ลบรายการ, ลบหมวกกันน็อก, ยกเลิกการเช่า, ยกเลิกออเดอร์, ยกเลิกการจอง, ลูกค้าไม่มา, ลูกค้าขอยกเลิก, เก็บเงินไว้, คืนเงิน]
screens: [/[tenant]/orders/[id]]
updated: 2026-12-26
---

# Remove a line or cancel an order

- **The X at the end of a line** takes that bike, or that helmet or other extra, off the order. The rest of the order stays. It is on a line that is **Held**, **Draft** or **Reserved**.
- **Cancel order** (under **More actions**) cancels every rental on the order and releases its vehicles. It is offered on an order that is not returned, cancelled or archived, and is grey with **A vehicle is out: return it first** while any vehicle is out.

A booking a customer is still making on your shop's own booking page is **Held** until it is paid or confirmed. **Cancel order** is the only thing you can do with it. Once it is confirmed, you change it like any other order.

Who can do this: owners, managers and staff. No staff permission is needed.

## Steps

To take one line off:

1. Open the order and press the **X** at the end of the line.
2. If no money is on the order and nothing else changes, the line is gone at once, without a question, and the page says **"{name} removed."** The vehicle is free again. There is no undo: to have it back, add it again.
3. If money was paid or a deposit taken, or if the rest of the order would change (its price, coupon, tax or deposit), the window **Remove {name}** opens first. Read what it says about money and the deposit (below), then press **Remove**. Press **Back** to leave the line on the order.

To cancel the whole order:

1. Open **More actions** and press **Cancel order**. The window is **Cancel order #{number}?**
2. With no money on the order it asks nothing: press **Cancel order**. With money paid on it, choose what happens to that money (below). Press **Back** to leave without cancelling.
3. **Reason, if you want to give one** is never required: one line, for example "flight moved". Whoever can open the order can read it.

## What goes with a line

- A bike takes its helmets and other extras along.
- Helmets on one line go together: a line of two goes as two.
- A removed line is no longer on the order page. The History keeps it: **Removed from the order**.

## A line without an X

- **It is the only bike on the order.** Cancel the whole order instead.
- **It is out or returned.** The other lines of the order keep their X. A helmet that went out with a bike has none either.
- **The order came from the booking page and is still held.** Wait until it is reserved, or cancel the whole order.

## What happens to money

- With money paid, the **Cancel order** window says **"{amount} is paid on this order:"** and offers:
   - **Refund {amount}**: chosen first. The refund window opens next, where you say how it goes back.
   - **Keep the money**: **"The shop keeps {amount} and owes the customer nothing. Sales don't change."**
   - **Decide later**: **"It stays on the order as “Paid too much”."** The cancelled order then shows **Paid too much** with **Refund** and **Keep the money** beside it. See [Refund what was paid too much, or keep it](refund-or-write-off-credit.md).
- You see only what you may do: staff need the shop's permission for **Refund money** and for **Keep the money**. Without either, the window says **"Ask a manager to refund it."**
- When one line is removed, money already paid for it stays on the order: **"{amount} will then be paid too much. Refund it from Payments."**
- When the whole order is cancelled, its charges are cancelled with it. The app adds no cancellation fee.
- When one line is removed, the rest of the order keeps its booked prices; only its coupon or discount is worked out again, on those prices. A charge that was paid stays, and the difference is stored beside it: that much is then paid too much.
- When one line is removed and more deposit was taken than is asked afterwards, the window says **"{amount} of the deposit goes back to the customer. Give it back under Security deposit."** The app gives nothing back by itself.
- When one line is removed while a deposit is held on a card and another line still asks for one, the window says **"The card hold stays open. {amount} is still asked."**
- An extra charge typed by staff for a bike that is removed (its pickup was undone after "Damage", for example) stays on the order: **"An extra charge of {amount} for it stays."** **"You can remove it under Charges."** It then stands at the end of **Lines**. See [Add an extra charge](add-an-extra-charge.md).
- If a deposit was held on a card and none is asked any more, the window says **"The hold on the card is still open after this. It has to be released."** A deposit taken as money is not part of the paid amount and is not given back by the cancel. The **Cancel order** window says **"The deposit of {amount} is still with the shop."** Leave **Give the deposit back next** ticked and its window opens after the cancel. Until it is given back, the cancelled order says so at the top. See [Take, give back or keep a security deposit](security-deposit.md).

## After the cancel

A cancelled order shows a line under its header with when and by whom, and the reason if one was given; the History shows it too. **Restore** (a booking from your booking page) or **Restore as draft** (any other) brings it back: see [Back to draft, undo, restore and archive](undo-archive-and-restore.md). The reason is gone then.

## Common problems

- **"We couldn't tell whether it was saved: no answer came back. Look at the lines of the order."** The connection dropped. If the line is still there, press its X again: a line that was already removed simply goes.
- **"This line can't be removed: it is out or returned, or the order is closed."** (for a whole order: **"This rental can't be canceled: it is out or returned, or the order is closed."**) Only what is not picked up can be removed or cancelled. A vehicle that is out is returned first: see [Return a rental](return-a-rental.md).
- **"Undo the pickup first, then cancel."** Items for sale on this order were handed over already. Pick up what is still waiting, then use **Undo the last step**: the items go back in stock and the order can be cancelled.
- **"It's the last rental on the order: cancel the order instead."**
- **"The hold ran out, so nothing was removed. The order is a draft now: remove it again if you still want to."** Press the X once more.
- **"The order's status changed (its hold may have run out), so nothing was removed. Check the order, then remove it again."**
- **"The order isn't booked (its hold may have run out), so this wasn't done."**
- **"The customer hasn't finished this online booking yet. Until it is confirmed you can only cancel it. Nothing was changed."** Wait until it is confirmed, or cancel the order.
- **"Someone else was changing this order. Nothing was saved: try again."**
- **"Your role or the shop's staff permissions don't allow this."** Ask an owner or manager.
