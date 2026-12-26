---
title: Pick up a rental
summary: Record that the customer has taken a booked vehicle, and see what is not paid yet.
roles: [owner, manager, staff]
keywords: [pick up, pickup, hand over, give the vehicle, start rental, deposit at pickup, vehicle out, early pickup, customer comes early, รับรถ, ส่งมอบรถ, เริ่มเช่า, มัดจำตอนรับรถ]
screens: [/[tenant]/orders/[id]]
updated: 2026-12-26
---

# Pick up a rental

When the customer comes for the vehicle, **Pick up** records that they have it. The rental changes from **Reserved** to **Out**, and the order shows **Picked up** once every rental on it is out. The pickup time is recorded as now.

Pick up doesn't need the order to be paid, and it takes no money itself. Money is taken with **Take payment** (see [Take a payment on an order](take-a-payment.md)).

Who can do this: owners, managers and staff. No staff permission is needed. Mechanics and drivers can't open orders.

## Steps

1. Open the order. It must be **Reserved**. A **Held** order needs **Confirm** first, and a **Draft** needs **Reserve**.
2. Press **Pick up** at the top of the page, or in the rental's own row. With several vehicles the top button names the first one waiting; the other vehicles have their own **Pick up**.
3. The **Pick up** dialog lists the rentals being picked up, each with its plate and when it is booked.
4. Under **Check-out**, each vehicle has its own fields:
   - **Odometer**, in the shop's distance unit. The vehicle's last reading is shown under the box.
   - If you can't read it, tick **No reading** and type why, for example that the odometer is broken.
   - **Fuel**: move the slider to the level. You can leave it: the order then says **Fuel not recorded**. **Clear** takes a level away again.
5. When something is to pay now, the rental or the deposit, one line says how much: **"To pay {amount}"**. Press **Take payment** on it to take the money first: the payment window opens over the dialog, and what you typed stays.
6. Press **Pick up** in the dialog. With money still open the button says so: **"Pick up, {amount} not paid"**. You can press it all the same. It waits until every vehicle has a reading, or a reason for having none.

If a reading is lower than the vehicle's current one, the dialog asks **"Are you sure? {typed} is lower than the current reading ({current})."** Check the number, then tick **Yes, this reading is right**. With several vehicles you may be asked about one after the other.

Items for sale on the order leave stock at pickup. What is not paid stays on the order: take it later with **Take payment**.

The order's History shows **Picked up**, and the rental on the order page gets a **Check-out / Check-in** box with the reading, the fuel, who handed the vehicle over and when. A rental picked up before these fields existed says **No reading**.

## The customer comes early

- **From 60 minutes before the start**: press **Pick up** as always.
- **Earlier than that**: it asks **"The rental starts at {time}. Pick up now?"** Press **Pick up** to hand over. To charge for the extra time, press **Change dates** instead (see [Change a rental's dates](change-rental-dates.md)).

The price and the booked dates stay as they are. The History shows the real time, and nobody else can book the vehicle from then on. To swap the vehicle before the booked start, undo the pickup, choose another one with **Assign a bike** and pick up again.

It is refused while the vehicle is still out with someone else, or when it is booked or in repair before this rental starts.

## The booked time is over

After the booked end, **Pick up** says **"This booking's time is over. Change the dates first, then hand the vehicle over."** Press **Change dates**, set the new time and pick up again.

If the customer has had the vehicle all along and nobody pressed **Pick up**: owners, managers, and staff with **Edit a recorded return time** on can tick **The customer already has the vehicle** beside each rental and press **Pick up**. The pickup is then recorded at the booked start, without a reading, and the History says **Picked up: the customer already had the vehicle (recorded later)**. When you return it, choose the time it really came back.

If the vehicle was with another customer during that time, it says **"The records show this vehicle on order {number} during this booking. Change the dates instead."**

## Undo a pickup

**Undo the last step** under **More actions** puts the rental back to **Reserved**. Owners and managers can always; staff only when **Undo the last step of an order** is on in **Shop settings** › **Orders** › **Staff permissions**.

## Common problems

A refusal shows at the top of the order page. Questions about the readings, "try again" and a lost answer show inside the dialog, which stays open with everything you typed. If you closed the dialog while it was working, they show at the top of the page instead, and stay there until you send the same action again or load the page again.

- **"Nothing was saved: an odometer reading needs a look. Open the dialog again and check it."** You closed the dialog before the answer came. Press **Pick up** again and check the reading.
- **"It can't be picked up yet: a vehicle is missing, not ready, still out, or the order has no customer."** Give the rental a vehicle with **Assign a bike**, check the vehicle isn't in repair or still out on another rental, and add a customer to the order with **Add customer** on the customer card. With no customer, **Pick up** opens **Add customer** first.
- **"The bike has another booking or a repair before this rental starts. Choose another bike first."** Choose another with **Assign a bike**.
- **"This rental hasn't started yet. Press Pick up again, or change the dates first."** You closed the dialog before it could ask. Press **Pick up** again.
- **"Nothing on this order is waiting to be picked up."** It was picked up already, or a colleague cancelled the rental. The order page shows which.
- **"An item for sale has run out of stock."** Change the quantity of the item (see [Change the quantity of an item for sale and read its stock history](../products/item-for-sale-stock.md)).
- **"Say which location the items for sale leave from."** The order has items for sale and its vehicles are at more than one location, and this screen can't choose one. Tell a manager.
- **"The order isn't booked (its hold may have run out), so this wasn't done."** Reserve the order again.
- **"Someone else was changing this order. Nothing was saved: try again."** Press **Pick up** again: what you typed is still there.
- **"The shop's distance unit changed from {from} to {to}. Type the odometer again in {to}."** Someone changed the shop's unit while the dialog was open.
- **"The vehicles on this order changed. Check each one before you confirm."** Someone changed a vehicle while the dialog was open.
- **"The last readings could not be loaded."** Press **Load again**.
- **"Your role or the shop's staff permissions don't allow this."** Ask an owner or manager.
- **"No answer came back (the connection dropped). It may have been saved: check before sending it again. Your entries are kept."** The dialog stays open. Press **Pick up** again: a pickup is never recorded twice. If the answer is then **"Nothing on this order is waiting to be picked up."**, the first press was probably saved: check that the rental shows **Out** (a colleague may have cancelled it instead). The dialog closes and that answer shows at the top of the page.
