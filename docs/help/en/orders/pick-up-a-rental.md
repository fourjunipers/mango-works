---
title: Pick up a rental
summary: Record that the customer has taken a booked vehicle, and take the security deposit at the same time if the shop asks for one.
roles: [owner, manager, staff]
keywords: [pick up, pickup, hand over, give the vehicle, start rental, deposit at pickup, vehicle out, รับรถ, ส่งมอบรถ, เริ่มเช่า, มัดจำตอนรับรถ]
screens: [/[tenant]/orders/[id]]
updated: 2026-12-25
---

# Pick up a rental

When the customer comes for the vehicle, **Pick up** records that they have it. The rental changes from **Reserved** to **Out**, and the order shows **Picked up** once every rental on it is out. The pickup time is recorded as now.

Pick up doesn't need the order to be paid: take money separately (see [Take a payment on an order](take-a-payment.md)).

Who can do this: owners, managers and staff. No staff permission is needed. Mechanics and drivers can't open orders.

## Steps

1. Open the order. It must be **Reserved**. A **Held** order needs **Confirm** first, and a **Draft** needs **Reserve**.
2. Press **Pick up** at the top of the page, or in the rental's own row. With several vehicles the top button names the first one waiting; the other vehicles have their own **Pick up**.
3. The **Pick up** dialog lists the rentals being picked up, each with its plate and when it is booked.
4. Under **Check-out**, each vehicle has its own fields:
   - **Odometer**, in the shop's distance unit. The vehicle's last reading is shown under the box.
   - If you can't read it, tick **No reading** and type why, for example that the odometer is broken.
   - **Fuel**: move the slider to the level. You can leave it: the order then says **Fuel not recorded**. **Clear** takes a level away again.
5. If the vehicle has a security deposit, **Take the deposit now ({amount})** is ticked. Check the **Amount**, choose **Paid by** (**Cash**, **Transfer** or **Other**). Untick it to hand over the vehicle without the deposit. With no deposit the dialog says **"No deposit is asked for."**
6. Press **Pick up** in the dialog. It waits until every vehicle has a reading, or a reason for having none.

If a reading is lower than the vehicle's current one, the dialog asks **"Are you sure? {typed} is lower than the current reading ({current})."** Check the number, then tick **Yes, this reading is right**. With several vehicles you may be asked about one after the other.

The pickup is recorded first, then the deposit. If the deposit is refused, the vehicle is still picked up: take the deposit afterwards with **Take deposit** in the **Security deposit** box (see [Take, give back or keep a security deposit](security-deposit.md)). Items for sale on the order leave stock at pickup.

If no answer comes back, the deposit is not recorded, whether or not the pickup was. If **Take the deposit now** was ticked, the dialog then says **"The deposit is NOT recorded. If you took it, record it on the order with Take deposit."** Nothing records it for you later. If the vehicle turns out not to be picked up, pressing **Pick up** again records both.

The order's History shows **Picked up**, and the rental on the order page gets a **Check-out / Check-in** box with the reading, the fuel, who handed the vehicle over and when. A rental picked up before these fields existed says **No reading**.

## Undo a pickup

**Undo the last step** under **More actions** puts the rental back to **Reserved**. Owners and managers can always; staff only when **Undo the last step of an order** is on in **Shop settings** › **Orders** › **Staff permissions**.

## Common problems

A refusal shows at the top of the order page. Questions about the readings, "try again" and a lost answer show inside the dialog, which stays open with everything you typed. If you closed the dialog while it was working, they show at the top of the page instead, and stay there until you send the same action again or load the page again.

- **"Nothing was saved: an odometer reading needs a look. Open the dialog again and check it."** You closed the dialog before the answer came. Press **Pick up** again and check the reading.
- **"It can't be picked up yet: a vehicle is missing, not ready, still out, or the order has no customer."** Give the rental a vehicle with **Assign a bike**, check the vehicle isn't in repair or still out on another rental, and add a customer to the order with **Add customer** on the customer card. With no customer, **Pick up** opens **Add customer** first.
- **"It's too early to pick this up. Change the dates first."** Use **Change dates** (see [Change a rental's dates](change-rental-dates.md)).
- **"Nothing on this order is waiting to be picked up."** It was picked up already, or a colleague cancelled the rental. The order page shows which.
- **"An item for sale has run out of stock."** Change the quantity of the item (see [Change the quantity of an item for sale and read its stock history](../products/item-for-sale-stock.md)).
- **"Say which location the items for sale leave from."** The order has items for sale and its vehicles are at more than one location, and this screen can't choose one. Tell a manager.
- **"The order isn't booked (its hold may have run out), so this wasn't done."** Reserve the order again.
- **"Someone else was changing this order. Nothing was saved: try again."** Press **Pick up** again: what you typed is still there.
- **"The shop's distance unit changed from {from} to {to}. Type the odometer again in {to}."** Someone changed the shop's unit while the dialog was open.
- **"The vehicles on this order changed. Check each one before you confirm."** Someone changed a vehicle while the dialog was open.
- **"The last readings could not be loaded."** Press **Load again**.
- **"Your role or the shop's staff permissions don't allow this."** Ask an owner or manager.
- **"No answer came back (the connection dropped). It may have been saved: check before sending it again. Your entries are kept."** The dialog stays open. Press **Pick up** again: a pickup is never recorded twice. If the answer is then **"Nothing on this order is waiting to be picked up."**, the first press was probably saved: check that the rental shows **Out** (a colleague may have cancelled it instead). With the deposit ticked, that answer shows in the dialog: close it, and record the deposit if you took one. Without it, the dialog closes and the answer shows at the top of the page.
