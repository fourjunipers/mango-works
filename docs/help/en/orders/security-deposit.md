---
title: Take, give back or keep a security deposit
summary: Read the Security deposit box on an order, take the deposit, and give it back or keep it when the vehicle is returned.
roles: [owner, manager, staff]
keywords: [security deposit, deposit, take deposit, give back deposit, keep deposit, hand back, hold, bond, deposit not taken, เงินมัดจำ, มัดจำ, รับเงินมัดจำ, คืนเงินมัดจำ, หักเงินมัดจำ, คืนหรือหักมัดจำ]
screens: [/[tenant]/orders/[id]]
updated: 2026-12-25
---

# Take, give back or keep a security deposit

The **Security deposit** box on the order page shows, for each rental, the deposit the order asks for and where it stands. The deposit is not counted in **Due now**. Under **Totals** it is one quiet line, **Security deposit**. How much a deposit is comes from [how the shop takes deposits](../pricing-settings/deposit.md) and from [the deposit set on each vehicle](../products/vehicle-deposit.md). Where no deposit is asked, the box says **"No deposit on this order."**

Who can do this: owners, managers and staff.

## What the box shows

Each rental has its amount and a status: **Not needed**, **Required at pickup, not yet taken**, **Not taken at pickup**, **Charged {date}**, **Refunded {date}**, **Kept {date}**, or for a card hold **Held on card {date}**, **Released {date}** or **Hold expired {date}**. Next to it it says **Taken as money** or **Card hold**, and the steps so far. A long rental's deposit is listed once: **"Taken once for this rental. Later months and extensions don't ask for it again."**

## Take the deposit

Staff take a deposit as money (**Cash**, **Transfer** or **Other**). A deposit is never taken or given back by **Credit card**. A card hold can't be made from the order page today.

1. **Together with the rental:** press **Take payment** in the **Payments** box, or on the line about money in the **Pick up** dialog. The window has the rental and the deposit, both filled in. See [Take a payment on an order](take-a-payment.md).
2. **The deposit alone:** press **Take deposit** in the **Security deposit** box. The same window opens. Empty **Rental**, choose how the deposit is paid, and press **"Take {amount} deposit"**.

Picking up a vehicle never takes the deposit and is never refused because it isn't paid: the button in the **Pick up** dialog then says what is not paid.

The deposit shows as **Charged**, **Taken as money**. The History shows **Deposit taken**. It is not a payment on the order. For the order's own payments, see [Take a payment on an order](take-a-payment.md).

## Give it back or keep it

When the deposit is **Charged**, the box has **Give back or keep**.

1. Press **Give back or keep**. The dialog **Security deposit** says how much is held and since when. It works on the oldest deposit taken as money that still has something left, which on an order with deposits for several vehicles may not be the one in the row you pressed it from.
2. Under **What happens to it** choose **Give it back** or **Keep it (in part or whole)**. The **Amount** starts at all that is left. When you open it with **Keep it from the deposit** on an [extra charge](add-an-extra-charge.md), it starts at what is open on that charge.
3. For **Give it back**, choose **Paid by** (**Cash**, **Transfer** or **Other**). For **Keep it**, the dialog says **"What is kept becomes a payment on the order's open charges."** Use it only for what the order still has open. Kept money pays the oldest open charge first.
4. Press **Give back** or **Keep**.

Once the deposit is given back or kept, the status changes to **Refunded {date}** or **Kept {date}** and the box doesn't offer **Give back or keep** again, so use the whole amount that is left. While something is left, an unpaid extra charge still has **Keep it from the deposit**, which opens the same dialog. The History shows **Deposit given back** or **Deposit kept**. An order can't be archived while a deposit is held.

## When the deposit is more than the order asks

If more is held than the order asks for now (a rental was cancelled after its deposit was taken), the box says **{amount} to hand back**. It is the customer's money; it is never shown as owed.

## When a swap changes the deposit

Swapping to a vehicle with a different deposit never moves deposit money (see [Swap a vehicle or change the bike](swap-a-vehicle.md)). When more is asked than was taken, the box has a button for the rest, for example **"Take {amount} more"**. It opens the payment window.

## Good to know

- **After an undo or a restore:** a card hold that was let go before it does not come back. If you still want a deposit, take it again yourself.
- **Several vehicles on one order:** a deposit that was kept, or a card hold that was let go, can count for another vehicle on the same order. The books don't say which vehicle a deposit was for, so look at the box before you hand over the next vehicle.

## Common problems

- **"Type an amount above 0, with no more decimals than the currency has."**
- **"That is more than is left of the deposit ({left})."** Type no more than what is held.
- **"That is more than is open on the order ({open}). Give change in cash."** When keeping a deposit, you can't keep more than the order has open.
- **"That deposit isn't one of this order's."** Reload the order.
- **"The order is archived: unarchive it first."**
- **"A deposit is still held: return or keep it first."** Seen when archiving: settle the deposit first.
- **"No answer came back (the connection dropped). It may have been saved: check before sending it again. Your entries are kept."** Reload and look at the box before pressing again.
- **"Someone else was changing this order. Nothing was saved: try again."**
- **"Your role or the shop's staff permissions don't allow this."** Ask an owner or manager.
