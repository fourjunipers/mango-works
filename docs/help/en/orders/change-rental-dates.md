---
title: Change the dates of a rental
summary: Move the pickup and return of a rental that is not picked up yet, and see the new price before you save.
roles: [owner, manager, staff]
keywords: [change dates, change rental dates, move booking, reschedule, change pickup, change return, later date, earlier date, new total, เปลี่ยนวันที่, เลื่อนการจอง, เลื่อนวันรับรถ, เลื่อนวันคืนรถ, ยอดรวมใหม่]
screens: [/[tenant]/orders/[id]]
updated: 2026-12-25
---

# Change the dates of a rental

**Change dates** moves both the pickup and the return of a rental that nothing has left on yet, and prices the order again for the new dates. It is offered on a rental that is **Held**, **Draft** or **Reserved**.

It is not the same as the other date changes:

- **Extend rental** gives more time to a rental that is **Out**: see [Extend a rental](extend-a-rental.md).
- **Return early** brings an **Out** rental back sooner: see [Return a vehicle early](return-early.md).
- **Edit return time** corrects the time a vehicle was recorded as returned: see [Edit a recorded return time](edit-return-time.md).

For a rental that is out, **Change dates** is not offered.

Who can do this: owners, managers and staff. The choice **Set a new price** (below) needs the staff permission **Change a price**; owners and managers always have it.

## Steps

1. Open the order and find the rental.
2. Press **Change dates** on its line.
3. Set **Pickup** and **Return**: each has a **Date** and a **Time**. Times follow the shop's time step ([Order settings](../shop-settings/order-settings.md)).
4. Read the price. **Before** is what the rental came to, **New total** is what it comes to on the new dates. A rental that only gets longer keeps its booked price, and the added time costs today's price. Dates that move or get shorter are priced at today's prices. The other rentals on the order keep their booked price, and a draft always uses today's prices; a staff price change on the rental carries on with the same percentage off.
   The app may say "Next pickup of this bike: Tuesday 09:00.": the vehicle goes out again soon after the new return. It is only for you to know: you can go on.
5. Press **Save dates**. Press **Back** to leave without changing anything. The History shows **Dates changed**.

## If the rental has a special price and gets shorter

When the rental had its price changed by staff and the new dates are fewer days, the dialog says **"This rental has a special price ({amount} for {days} days, {percent} off)."** and asks what to do for the days used:

- **Recalculate at the standard price for the days used** (starts selected).
- **Keep the special price (the same % off) for the days used.**
- **Set a new price**: type **New price for the days used** and, if you like, **Why (optional)**. Only with the permission to change prices.

If the price is above the list, the dialog says **"This rental has a price above the list ({amount} for {days} days, {percent} over)."**, and **Keep this price (the same % over) for the days used** stands first and starts selected.

With the same number of days or more, the price carries on without asking.

## What it does to money

Charges with nothing paid on them are cancelled and issued again at the new price. A charge with money on it stays, and the difference is stored beside it: more to pay if the new total is higher, credit if it is lower. See [Take a payment on an order](take-a-payment.md) and [Refund what was paid too much, or keep it](refund-or-write-off-credit.md).

## Common problems

- **"The return must be after the pickup."** Fix the dates. **Save dates** stays grey until you do.
- **"This vehicle is booked from {from} to {to} (order #{number})."** Another booking is in the way on the new dates. Pick other dates.
- **"Nothing of this product is free for these dates."** No vehicle of this model is free then. Pick other dates.
- **"This can only be changed before pickup. For a rental that is out, extend it."** The rental has been picked up.
- **"A product on this order has no price yet. Set its price first."** Ask an owner or manager to set the price on the product.
- **"The hold ran out, so this wasn't done. The order is a draft now: hold or reserve it again."**
- **"This order was reserved, held or put back to a draft since it was priced, so its price is worked out differently now. Nothing was saved: check the new price and confirm again."**
- **"The price changed after it was shown: a price, season, coupon or setting changed meanwhile. Nothing was saved: check the new price and confirm again."**
- **"A pickup or return time isn't on the shop's time step. Pick it again from the list."**
- **"The order changed since you opened it. Reload and try again."**
- **"Someone else was changing this order. Nothing was saved: try again."**
- **"Your role or the shop's staff permissions don't allow this."** Ask an owner or manager.
