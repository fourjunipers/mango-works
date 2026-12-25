---
title: Refund what was paid too much, or keep it
summary: Pay back what a customer paid too much, or keep it.
roles: [owner, manager, staff]
keywords: [paid too much, keep the money, refund, refund credit, credit, money back, write off credit, early return refund, overpaid, คืนเงิน, คืนเงินเครดิต, เครดิต, ตัดเครดิตทิ้ง, ตัดจำหน่ายเครดิต]
screens: [/[tenant]/orders/[id], /[tenant]/settings/orders]
updated: 2026-12-25
---

# Refund what was paid too much, or keep it

An order says **Paid too much** when the customer has paid more than it now comes to: after an early return, a swap to a cheaper vehicle, a shorter rental, or a cancelled order that had payments. The amount and the two buttons stand in the **Payments** box; on a cancelled order they stand at the top of the page.

An early return or a cheaper swap leaves money only when the difference is kept as credit: the choice made in its dialog, from those the shop allows in **Shop settings** › **Orders** (**If the new vehicle costs less, the difference may be**). With **No charge: the shop keeps it** nothing is paid too much.

**Refund** pays the money back. **Keep the money** is for when the shop keeps it by its rules, a customer who didn't come for example: the shop then owes the customer nothing. Your sales don't change: the money counted on the day it was paid. An order can't be archived until one of the two is done.

Who can do this: owners and managers always. Staff only when the shop allows it in **Shop settings** › **Orders** › **Staff permissions**: **Refund money** and **Keep the money**. Both start off. Someone who may do neither sees **Ask a manager to refund it.** With **Refund money** off, an early return or a cheaper swap by staff leaves the money for a manager to refund (unless the difference was set to **No charge: the shop keeps it**).

## Refund

1. Open the order.
2. Beside **Paid too much**, press **Refund**. (Or **Refund** under **More actions**.)
3. The dialog shows **"Paid too much: {amount}."** The **Amount** starts at all of it. Lower it to refund part. A larger amount is taken off what the customer has paid, and the part above **Paid too much** shows as owed again under **Due now**: the dialog warns, for example **"This makes {amount} owed again."**
4. Choose **Paid by**: how you are paying the money back (**Cash**, **Transfer** or **Other**). **Credit card** is there when the order has a payment taken by credit card, and it is already chosen when the latest payment that still has all of it was one. The dialog then says **"First on the terminal. This only notes it."**: give the money back on the bank's terminal first.
5. Optional: under **Refund of**, choose the payment the money goes back from. Each line says what is left of it and how it was paid. Leave **Any payment with money paid too much** to let the system choose: when the money is spread over several payments, it is refunded from each of them, and each shows as a refund of its own in the payments list. A refund by **Credit card** always needs its card payment chosen here (**Choose the card payment**). When what was paid too much belongs to a payment made another way, for example in cash, the dialog says that **Credit card** can't be noted for it: give it back in cash or by transfer, and choose that way yourself.
6. Optional: type a **Note (optional)**.
7. Press **Record refund**. If the dialog warned that money becomes owed again, the first press only asks again: check the amount, then press **Refund and make {amount} owed again** to record it, or change the amount.

The refund appears in the payments list. When nothing is left, **Paid too much** is gone.

## Keep the money

1. Open the order.
2. Beside **Paid too much**, press **Keep the money**.
3. The dialog says **"The shop keeps {amount} and owes the customer nothing. Sales don't change."**
4. Optional: type **Why (optional)**.
5. Press **Keep {amount}**.

The payments list and the History show **Money kept**.

## Common problems

- **"That is more than is left of the payment."** Refund less, or choose another payment under **Refund of**.
- **"Refund what was paid too much first."** The chosen payment has nothing paid too much on it while another does. Choose **Any payment with money paid too much**.
- **"What is paid too much changed after the refund window was opened: this refund would now make {owed} owed again. Nothing was refunded: open Refund again and check the amount."** Someone took a payment, added a charge or refunded meanwhile. Open **Refund** again: it shows what is paid too much now.
- **"Nothing is paid too much on this order."**
- **"What was paid too much was refunded already."**
- **"That money can't be kept now."** Reload the order and try again.
- **"{amount} is paid too much now, not what the screen said. Nothing was kept: look at the order, then choose again."** Someone took a payment or refunded meanwhile.
- **"That payment isn't one of this order's."** Reload the order.
- **"Money was paid too much on this order: refund it or keep the money first."** Shown when you archive such an order.
- **"Your role or the shop's staff permissions don't allow this."** Ask an owner or manager, or ask them to switch on the staff permission.
- **"Someone else was changing this order. Nothing was saved: try again."**

See also [Take a payment on an order](take-a-payment.md).
