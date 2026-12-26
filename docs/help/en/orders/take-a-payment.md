---
title: Take a payment on an order
summary: Record money the customer paid, in cash, by transfer, by credit card on the bank's terminal or another way, against what the order owes.
roles: [owner, manager, staff]
keywords: [take payment, record payment, paid, cash, transfer, credit card, card terminal, due now, due later, balance, รับชำระเงิน, บันทึกการชำระ, เงินสด, โอนเงิน, บัตรเครดิต, เครื่องรูดบัตร, ยอดค้างชำระ]
screens: [/[tenant]/orders/[id]]
updated: 2026-12-26
---

# Take a payment on an order

The order page's **Payments** box shows what the order still owes: **Due now** and **Due later** (later months of a long rental, for example), what was **Paid**, and **Paid too much** when the customer paid more than the order costs. Below are the payments recorded so far, each with what it was, how it was paid, when and how much. Who recorded it is in the **History**.

Recording a payment writes down money you have received. It doesn't charge a card: for a credit card, take the payment on the bank's terminal first, then record it here. Online payments come in a later update.

The security deposit is not counted in these amounts. Take it with **Take deposit** in the **Security deposit** box.

Who can do this: owners, managers and staff.

## Steps

1. Open the order.
2. In **Payments**, press **Take payment**. (It is also under **More actions**.)
3. The dialog shows **"Due now {now} · due later {later}."** The **Amount** starts at what is due now, or what is due later when nothing is due now. Change it if the customer pays a different amount.
4. Choose **Paid by**: **Cash**, **Transfer**, **Credit card** or **Other**. **Credit card** is a payment taken on the bank's terminal on the counter.
5. Optional: type a **Note (optional)**, such as a transfer reference.
6. Press **Record**.

The payment appears in the list, and **Due now** goes down.

In the **Payments** box, **Take payment** is greyed out when nothing is owed. It isn't offered on a cancelled or an archived order.

## If the customer pays too much

You can't record more than the order owes. Give the change in cash and record what the order owes.

## Common problems

- **"That is more than is open on the order ({open}). Give change in cash."** Record no more than the amount shown.
- **"Type an amount above 0, with no more decimals than the currency has."**
- **"The order is archived: unarchive it first."** See [archive and unarchive](undo-archive-and-restore.md#archive-and-unarchive).
- **"The hold ran out, so this money was not recorded. Hold or reserve the order again, then record it."**
- **"The hold ran out, so this money was not recorded. This online order can't be held again: make a new order, then record the money there."**
- **"Someone else was changing this order. Nothing was saved: try again."**
- **"No answer came back. It may have been saved already. Pressing again never saves it twice."** Press **Send it again**. If you closed the window, the order page still shows the payment with **Open it again**. If you left or reloaded the page, look at the payments before you record it again. Press **Start a new one** only for other money.
- **"Your role or the shop's staff permissions don't allow this."** Ask an owner or manager.

See also [Refund what was paid too much, or keep it](refund-or-write-off-credit.md).
