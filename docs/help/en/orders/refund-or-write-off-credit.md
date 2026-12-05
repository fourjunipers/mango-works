---
title: Refund or write off an order's credit
summary: Pay back credit left on an order, or close it without paying it back.
roles: [owner, manager, staff]
keywords: [refund, refund credit, credit, money back, write off credit, early return refund, overpaid, คืนเงิน, คืนเงินเครดิต, เครดิต, ตัดเครดิตทิ้ง, ตัดจำหน่ายเครดิต]
screens: [/[tenant]/orders/[id], /[tenant]/settings/orders]
updated: 2026-12-05
---

# Refund or write off an order's credit

An order has **Credit** when the customer has paid more than it now comes to: after an early return, a swap to a cheaper vehicle, a shorter rental, or a cancelled order that had payments. The **Payments** box shows the credit in green.

An early return or a cheaper swap leaves credit only when the difference is kept as credit: the choice made in its dialog, from those the shop allows in **Shop settings** › **Orders** (**If the new vehicle costs less, the difference may be**). With **No charge: the shop keeps it** there is no credit.

You can pay the credit back (a refund) or close it without paying it back (a write-off: the shop keeps it). An order with credit left can't be archived until one of the two is done.

Who can do this: owners and managers always. Staff only when the shop allows it in **Shop settings** › **Orders** › **Staff permissions**: **Refund money** for refunds, **Write off a credit** for write-offs. Both start off. With **Refund money** off, an early return or a cheaper swap by staff leaves a credit for a manager to refund (unless the difference was set to **No charge: the shop keeps it**, which leaves none).

## Refund the credit

1. Open the order.
2. In **Payments**, press **Refund**. (Or **Refund credit** under **More actions**.)
3. The dialog shows **"Credit on the order: {amount}."** The **Amount** starts at the whole credit. Lower it to refund part. Don't type more than the credit: a larger refund is taken off what the customer has paid, and that amount shows as owed again under **Due now**.
4. Choose **Paid by**: how you are paying the money back (**Cash**, **Transfer** or **Other**).
5. Optional: under **Refund of**, choose the payment the money goes back from. Leave **Any payment with credit left** to let the system choose.
6. Optional: type a **Note (optional)**.
7. Press **Record refund**.

The refund appears in the payments list and the credit goes down.

## Write off the credit

1. Open the order.
2. Under **More actions**, choose **Write off credit**. It is greyed out when the order has no credit.
3. The dialog says how much is written off, such as **"{amount} of credit is written off: the shop keeps it and the balance becomes 0."**
4. Optional: type **Why (optional)**.
5. Press **Write off**.

## Common problems

- **"That is more than is left of the payment."** Refund less, or choose another payment under **Refund of**.
- **"Refund the order's credit first."** The chosen payment has no credit left on it while another does. Choose **Any payment with credit left**. If it shows again, the credit is spread over more than one payment: refund a smaller amount, once for each payment.
- **"There is no credit on this order."**
- **"That credit was refunded already."**
- **"That credit can't be written off now."** Reload the order and try again.
- **"That payment isn't one of this order's."** Reload the order.
- **"The order has credit left: refund or write it off first."** Shown when you archive an order that still has credit.
- **"Your role or the shop's staff permissions don't allow this."** Ask an owner or manager, or ask them to switch on the staff permission.
- **"Someone else was changing this order. Nothing was saved: try again."**

See also [Take a payment on an order](take-a-payment.md).
