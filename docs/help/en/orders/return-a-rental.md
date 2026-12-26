---
title: Return a rental
summary: Record that the customer has brought a vehicle back, with the late charge worked out or waived when it is late.
roles: [owner, manager, staff]
keywords: [return, return vehicle, vehicle back, check in, late return, late charge, waive late charge, back-dated return, คืนรถ, รับรถคืน, ค่าปรับคืนช้า, ค่าคืนรถช้า, ยกเว้นค่าปรับ]
screens: [/[tenant]/orders/[id]]
updated: 2026-12-26
---

# Return a rental

**Return** records that the customer has brought the vehicle back. The rental changes from **Out** to **Returned**, and the order shows **Returned** once every rental on it is back. If the vehicle came back late, the dialog works out the late charge from the shop's [charge rules](../pricing-settings/charge-rules.md) and adds it to the order.

To credit the unused days of a rental that ends early, use **Return early** instead (see [Return a vehicle early](return-early.md)).

Return doesn't touch the security deposit: give it back or keep it afterwards (see [Take, give back or keep a security deposit](security-deposit.md)).

Who can do this: owners, managers and staff. Choosing a return time other than now needs the staff permission **Edit a recorded return time** (see below). Mechanics and drivers can't open orders.

## Steps

1. Open the order and press **Return** at the top, or in the rental's row. With several vehicles the top button names the first one that is out.
2. The dialog shows **Returned now ({time}).** Where you may edit return times (owners, managers, and staff when **Edit a recorded return time** is on), it shows a **Returned at** date and time to change instead. A time picked more than two minutes before now needs a reason: type it in **Why it is dated before now**.
3. Under **Check-in**, type the **Odometer** and set the **Fuel**. If you can't read the odometer, tick **No reading** and type why. Fuel can be left. The dialog compares them with the check-out: **Out**, **In** and **Driven**, and how much fuel is missing. The dialog charges nothing for either: to charge the customer, [add an extra charge](add-an-extra-charge.md).
4. The box under it says **On time** or **Late**. A late return shows the **Late charge**, and when the shop charges late hours by the hour, how many hours and at what rate. A return inside the grace time says **"Within the grace time: no late charge."**
5. If it is late, you can change or waive the charge:
   - **Waive the late charge**, then type **Why it is waived**. It is recorded as waived with that reason. Staff need **Waive a late-return charge** or **Change a price** on.
   - **Change the late charge**, then type the **New late charge** and **Why it is changed**. Only owners, managers and staff with **Change a price** on see it. Where the shop adds tax on top, the amount is typed before VAT. 0 is a waiver and needs a reason. You can only lower the charge.
6. Press **Return**.

If the reading is lower than the vehicle's current one, the dialog asks **"Are you sure? {typed} is lower than the current reading ({current})."** Check the number, tick **Yes, this reading is right** and press **Return** again: the return time and the late charge stay as shown.

The order page then shows the reading, the fuel and the distance driven in the rental's **Check-out / Check-in** box. Without both readings, or when the vehicle came back with a lower one, it says **Can't be worked out**.

### Correct a reading

Owners and managers can put right what was typed at a pickup, a return or a swap, while the order is not archived or canceled:

1. In the **Check-out / Check-in** box, press **Correct reading** under the record.
2. Change the **Odometer**, the **Fuel** or the reason. If you typed a reading too high, the dialog asks whether the lower one is right.
3. Press **Save the correction**.

Ticking **No reading** takes the wrong number off the order, but the vehicle's odometer stays as it is. The dialog says so: to put the odometer right, type the right reading instead.

The box then says **Corrected by** and the name. The old reading stays in the vehicle's odometer log, and the price doesn't change.

The late charge becomes a **Late return** charge on the order. Take it with **Take payment** (see [Take a payment on an order](take-a-payment.md)). To change it later, see [Change a late charge](change-a-late-charge.md); to correct the time, see [Edit a recorded return time](edit-return-time.md).

The dialog says **"Late, but nothing more to pay: the time is already paid for."** when a few late hours are already covered by a day paid for: nothing is charged and there is nothing to waive.

If the price shown is more than 30 minutes old when you press **Return**, it is refused and **Price again** appears. Press it, check the new figures and press **Return** again.

## Common problems

A refusal shows inside the dialog. If you closed the dialog while it was working, it shows at the top of the order page instead, and stays there until you send the same return again or load the page again.

- **"Nothing was saved: an odometer reading needs a look. Open the dialog again and check it."** You closed the dialog before the answer came. Press **Return** again and check the reading.
- **"A return dated before now needs the permission to edit return times. Return it now, or ask a manager."**
- **"Say why the return is dated before now."**
- **"That time is in the future."** and **"That time is before the pickup."**
- **"A pickup or return time isn't on the shop's time step. Pick it again from the list."**
- **"This rental isn't out."** It was returned already, or never picked up.
- **"A late charge of 0 takes the charge away: type a reason."**
- **"A price can only be lowered here: type no more than the line comes to now."**
- **"The return is late by now, so there may be a late charge. Press Price again, then confirm."** The dialog was open for more than 10 minutes and the return became late meanwhile. Press **Price again** and check the late charge.
- **"This vehicle was on order {number} by then. Type the time it really came back."** The next customer had the vehicle at the time you chose. Choose an earlier one.
- **"This price was worked out more than 30 minutes ago, so it may be out of date. Nothing was saved: press Price again to work it out for now, then confirm."**
- **"The price changed after it was shown: a price, season, coupon or setting changed meanwhile. Nothing was saved: check the new price and confirm again."** Check the new figures and press **Return** again.
- **"The shop's charge settings changed while this was being priced. Nothing was saved: try again to price it by the new settings."**
- **"Someone else was changing this order. Nothing was saved: try again."** What you typed is still there.
- **"The shop's distance unit changed from {from} to {to}. Type the odometer again in {to}."** Someone changed the shop's unit while the dialog was open.
- **"The last readings could not be loaded."** Press **Load again**.
- **"Your role or the shop's staff permissions don't allow this."**

To undo a return that has no money paid on its late charge, use **Undo the last step** under **More actions**; the dialog says **"A return with money paid on its charge can't be undone."** Staff need **Undo the last step of an order** on.
