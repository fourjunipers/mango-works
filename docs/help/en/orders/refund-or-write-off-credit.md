---
title: Refund or write off an order's credit
summary: Pay back credit left on an order, or close it without paying it back.
roles: [owner, manager, staff]
keywords: [refund, refund credit, credit, money back, write off credit, early return refund, overpaid, คืนเงิน, คืนเงินเครดิต, เครดิต, ตัดเครดิตทิ้ง, ตัดจำหน่ายเครดิต]
screens: [/[tenant]/orders/[id], /[tenant]/settings/orders]
updated: 2026-12-25
---

# Refund or write off an order's credit

An order has **Credit** when the customer has paid more than it now comes to: after an early return, a swap to a cheaper vehicle, a shorter rental, or a cancelled order that had payments. The **Payments** box shows the credit in green.

An early return or a cheaper swap leaves credit only when the difference is kept as credit: the choice made in its dialog, from those the shop allows in **Shop settings** › **Orders** (**If the new vehicle costs less, the difference may be**). With **No charge: the shop keeps it** there is no credit.

You can pay the credit back (a refund) or close it without paying it back (a write-off: the shop keeps it). An order with credit left can't be archived until one of the two is done.

Who can do this: owners and managers always. Staff only when the shop allows it in **Shop settings** › **Orders** › **Staff permissions**: **Refund money** for refunds, **Write off a credit** for write-offs. Both start off. With **Refund money** off, an early return or a cheaper swap by staff leaves a credit for a manager to refund (unless the difference was set to **No charge: the shop keeps it**, which leaves none).

## Refund the credit

1. Open the order.
2. In **Payments**, press **Refund**. (Or **Refund credit** under **More actions**.)
3. The dialog shows **"Credit on the order: {amount}."** The **Amount** starts at the whole credit. Lower it to refund part. A larger amount is taken off what the customer has paid, and the part above the credit shows as owed again under **Due now**: the dialog warns, for example **"This makes {amount} owed again."**
4. Choose **Paid by**: how you are paying the money back (**Cash**, **Transfer** or **Other**). **Credit card** is there when the order has a payment taken by credit card, and it is already chosen when the latest payment that still has the whole credit was one. The dialog then says **"First on the terminal. This only notes it."**: give the money back on the bank's terminal first.
5. Optional: under **Refund of**, choose the payment the money goes back from. Each line says what is left of it and how it was paid. Leave **Any payment with credit left** to let the system choose: when the credit is spread over several payments, it is refunded from each of them, and each shows as a refund of its own in the payments list. A refund by **Credit card** always needs its card payment chosen here (**Choose the card payment**). When the credit belongs to a payment made another way, for example in cash, the dialog says that **Credit card** can't be noted for it: give it back in cash or by transfer, and choose that way yourself.
6. Optional: type a **Note (optional)**.
7. Press **Record refund**. If the dialog warned that money becomes owed again, the first press only asks again: check the amount, then press **Refund and make {amount} owed again** to record it, or change the amount.

The refund appears in the payments list and the credit goes down.

## Write off the credit

1. Open the order.
2. Under **More actions**, choose **Write off credit**. It is greyed out when the order has no credit.
3. The dialog says how much is written off, such as **"{amount} of credit is written off: the shop keeps it and the balance becomes 0."**
4. Optional: type **Why (optional)**.
5. Press **Write off**.

## Common problems

- **"That is more than is left of the payment."** Refund less, or choose another payment under **Refund of**.
- **"Refund the order's credit first."** The chosen payment has no credit left on it while another does. Choose **Any payment with credit left**.
- **"The order's credit changed after the refund dialog was opened: this refund would now make {owed} owed again. Nothing was refunded: open Refund again and check the amount."** Someone took a payment, added a charge or refunded meanwhile. Open **Refund** again: it shows the credit as it is now.
- **"There is no credit on this order."**
- **"That credit was refunded already."**
- **"That credit can't be written off now."** Reload the order and try again.
- **"That payment isn't one of this order's."** Reload the order.
- **"The order has credit left: refund or write it off first."** Shown when you archive an order that still has credit.
- **"Your role or the shop's staff permissions don't allow this."** Ask an owner or manager, or ask them to switch on the staff permission.
- **"Someone else was changing this order. Nothing was saved: try again."**

See also [Take a payment on an order](take-a-payment.md).
