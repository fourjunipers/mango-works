---
title: Take a payment on an order
summary: Take the rental and the deposit in one go, or one of them, in cash, by transfer, by credit card on the bank's terminal or another way.
roles: [owner, manager, staff]
keywords: [undo payment, wrong amount, take payment, take deposit, split payment, record payment, paid, cash, transfer, credit card, card terminal, due now, due later, balance, รับชำระเงิน, บันทึกการชำระ, เงินสด, โอนเงิน, บัตรเครดิต, เครื่องรูดบัตร, ยอดค้างชำระ]
screens: [/[tenant]/orders/[id]]
updated: 2026-12-25
---

# Take a payment on an order

The order page's **Payments** box shows what the order still owes: **Due now** and **Due later** (before the pickup, or later months of a long rental, for example), what was **Paid**, and **Paid too much** when the customer paid more than the order costs. Below are the payments recorded so far, each with what it was, how it was paid, when and how much. Who recorded it is in the **History**.

Recording a payment writes down money you have received. It doesn't charge a card: for a credit card, take the payment on the bank's terminal first, then record it here. Online payments come in a later update.

**Take payment** takes the rental and the security deposit in one go, or one of the two. The deposit is not counted in the amounts above: it stands in the **Security deposit** box.

Who can do this: owners, managers and staff.

## Steps

1. Open the order.
2. In **Payments**, press **Take payment**. (It is also under **More actions**, and on the line about money in the **Pick up** dialog.) When you reserve an order whose pickup is now, the window opens by itself.
3. The window has two amounts, **Rental** and **Deposit**, filled in with what is to pay. Leave both, change one, or empty the one the customer doesn't pay now.
4. Choose how it is paid: **Cash**, **Transfer**, **Credit card** or **Other**. **Credit card** is a payment taken on the bank's terminal on the counter. It can't be chosen while the **Deposit** field holds an amount: **"The deposit can't go on the terminal. Empty it to pay the rental by card."**
5. Optional: press **Add a note** and type one, such as a transfer reference.
6. Press the button. It says what it takes, for example **"Take {amount}"**.

Rental and deposit are saved together or not at all. The payment appears in the list, and **Due now** goes down.

**Take payment** is greyed out when nothing is to pay. It isn't offered on a cancelled or an archived order.

## If the customer pays in two ways

Take one part first, for example the rental by **Credit card** with **Deposit** emptied. The window stays open with what is left to pay now. Choose the other way and press again. You can close the window at any time: what is left stays on the order.

Money that is due later is filled in when you open the window yourself. If you take only a part, the window stays open with the rest. A month paid in full closes it: the next month is not asked for, only mentioned if the deposit is still open: **"Rental {amount} due later"**.

## If the customer pays too much

You can't take more rental than the order owes: the window says **"At most {amount}"**. Give the change in cash and take what the order owes.

The deposit may be more than what is asked. The window says so in grey: **"{amount} more than asked."**

Money that was paid too much for the rental is not used for the deposit: **"{amount} paid too much is on this order. It does not pay the deposit."**

## If you typed it wrong

An owner or a manager can take it back on the same day, before the cash close.

1. In **Payments**, press **Undo** under the payment. For a deposit, press **Undo** in the **Security deposit** box.
2. The window asks, for example, **"Take back {amount}, {way}, {time}?"** Press **Undo**.
3. Record the right amount with **Take payment**.

The payment stays in the list, crossed out and marked **Undone**, and the **History** says who undid it and when. The order, the cash drawer and the sales of the day are as if it had never been typed. Its receipt or tax invoice is canceled: if you printed it, take it back from the customer.

Rental and deposit taken in one press are undone one by one. For a **Credit card** payment, cancel it on the bank's terminal as well.

There is no **Undo** on a payment of another day, after the cash close, after a refund, on money kept from a deposit, on an online payment, or on an archived order. Give the money back with a refund instead. A refund itself can't be undone. When a newer deposit is on the order, undo that one first.

## Common problems

- **"That is more than is open on the order ({open}). Give change in cash."** Record no more than the amount shown.
- **"Type an amount above 0, with no more decimals than the currency has."**
- **"The order is archived: unarchive it first."**
- **"Someone else was changing this order. Nothing was saved: try again."**
- **"Somebody else changed this order. Nothing was saved. Look at the new figures."** Someone else took money or changed the order while your window was open. The window shows the new amounts: check them, choose the way again and press.
- **"No answer came back. It may have been saved already. Pressing again never saves it twice."** Press **Send it again**. If you close the window and open it again, it reads the order and shows what is still to pay.
- **"Your role or the shop's staff permissions don't allow this."** Ask an owner or manager.

See also [Refund what was paid too much, or keep it](refund-or-write-off-credit.md).
