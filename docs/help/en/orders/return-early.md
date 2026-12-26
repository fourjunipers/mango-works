---
title: Return a vehicle early
summary: Record that the customer brought a vehicle back before the booked end, and credit, refund or keep the unused days.
roles: [owner, manager, staff]
keywords: [return early, early return, bring back early, unused days, credit unused days, refund unused days, คืนรถก่อนกำหนด, คืนก่อนกำหนด, คืนรถเร็ว, วันที่ไม่ได้ใช้]
screens: [/[tenant]/orders/[id], /[tenant]/settings/orders]
updated: 2026-12-26
---

# Return a vehicle early

**Return early** is for a vehicle that comes back before the booked return time. It records the return and works out **The unused part** of what the customer was charged. You choose what happens to that money. The rental changes from **Out** to **Returned**.

It is offered on a rental that is **Out**, next to **Return** and **Extend rental**. If the booked end has passed, use **Return** instead.

Who can do this: owners, managers and staff. Staff can choose **Refund it to the customer** only when **Refund money** is on in **Shop settings** › **Orders** › **Staff permissions** (it starts off). Staff need **Change a price** on to type **Set a new price** (below).

## Steps

1. Open the order and press **Return early** in the rental's row.
2. Check **Returned at**. It starts at now; pick another time if the vehicle came back earlier. Times are listed in the steps the shop sets in **Shop settings** › **Orders**.
3. Under **Check-in**, type the **Odometer** and set the **Fuel**. If you can't read the odometer, tick **No reading** and type why. Fuel can be left. The dialog compares them with the check-out. Nothing is charged for either.
4. The box shows **Unused part credited**: the share of the rental's price for the days not used, taken at each day's own price. It is worked out whether or not the order is paid.
5. Under **The unused part**, choose what happens to it. Only the choices the shop allows in **Shop settings** › **Orders** (**If the new vehicle costs less, the difference may be**) are listed, and the list is not shown if only one is allowed:
   - **Keep it as credit on the order**: **"It stays on the order as credit and pays what is due first."**
   - **Refund it to the customer**: **"It is refunded: record the refund in Payments."** Nothing is paid out by this step: record the refund afterwards (see [Refund what was paid too much, or keep it](refund-or-write-off-credit.md)).
   - **No charge: what is paid stays with the shop, months not begun are dropped**: nothing paid is given back. On a rental billed by the month, a month that hasn't begun and isn't paid is no longer owed: **"{amount} not yet paid is no longer owed. {paid} already paid stays with the shop."** The month the vehicle comes back in stays owed. A month that began within the late-return grace counts as not begun. If a price on the order was changed after a payment, its months are not dropped, and the dialog says **"{amount} stays owed: this order's price was changed after a payment."**
6. Press **Return early**.

If the reading is lower than the vehicle's current one, the dialog asks **"Are you sure? {typed} is lower than the current reading ({current})."** Check the number, tick **Yes, this reading is right** and press **Return early** again: the return time and the credit stay as shown.

If the rental has a special price (a discount for a long rental), the dialog first shows it: **Recalculate at the standard price for the days used**, **Keep the special price (the same % off) for the days used**, or, with **Change a price** on, **Set a new price** with its **New price for the days used** and an optional reason.

The order's History shows **Returned early**. An early return has no late charge.

## Common problems

A refusal shows inside the dialog.

- **"The booked end has passed: return it instead."** Use **Return**.
- **"This rental isn't out."**
- **"That time is in the future."** and **"That time is before the pickup."**
- **"A pickup or return time isn't on the shop's time step. Pick it again from the list."**
- **"This return can't be recalculated: the rental's days were billed at different VAT rates. Keep the special price, or ask for help."** Choose **Keep the special price (the same % off) for the days used**.
- **"The return is late by now, so there may be a late charge. Press Price again, then confirm."** The dialog was open for more than 10 minutes and the return became late meanwhile. Press **Price again** and check the late charge.
- **"This price was worked out more than 30 minutes ago, so it may be out of date. Nothing was saved: press Price again to work it out for now, then confirm."**
- **"The price changed after it was shown: a price, season, coupon or setting changed meanwhile. Nothing was saved: check the new price and confirm again."**
- **"Someone else was changing this order. Nothing was saved: try again."**
- **"Your role or the shop's staff permissions don't allow this."**

To change the time of an early return, undo it and return it again: **Edit return time** refuses it with **"This was an early return: undo it and return it again to change the time."** Undo it with **Undo the last step** under **More actions** (owners and managers; staff only when **Undo the last step of an order** is on).

See also [Return a rental](return-a-rental.md).
