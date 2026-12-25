---
title: Extend a rental
summary: Keep a vehicle that is out for longer, and see what the added time costs before you confirm.
roles: [owner, manager, staff]
keywords: [extend rental, extend, longer rental, keep the bike longer, add days, extra days, extension, new return time, ต่อเวลาเช่า, ขยายเวลาเช่า, เช่าต่อ, เช่าเพิ่มวัน, เวลาคืนใหม่]
screens: [/[tenant]/orders/[id]]
updated: 2026-12-25
---

# Extend a rental

When a customer who has the vehicle wants to keep it longer, **Extend rental** moves the return to a later time and charges for the added time. It is for a rental that is **Out**. For a rental that hasn't been picked up yet, see [Change the dates of a rental](change-rental-dates.md). To bring a vehicle back sooner, see [Return a vehicle early](return-early.md).

Who can do this: owners, managers and staff.

## Steps

1. Open the order and find the rental that is out.
2. Press **Extend rental** on its line. It is offered while the rental is **Out**, also when it is **Overdue**.
3. Under **New return**, pick the **Date** and the **Time**. The dialog starts one day after the current return. Times follow the shop's time step (see [Order settings](../shop-settings/order-settings.md)).
4. Read the price. **Extension** is what the added time costs. When the added time reaches into more than one month of a long rental, each month is listed with its dates. The price is worked out from the shop's prices and the order's own charge rules (the line under **Totals**). If staff had changed the price of this rental, the added time gets the same percentage off, or the same percentage on top when the price was above the list.
   The app may say "Next pickup of this bike: Tuesday 09:00.": the vehicle goes out again soon after the new return. It is only for you to know: you can go on.
5. Press **Extend**. Press **Back** to leave without changing anything.

## What happens next

- The order gets an **Extension** charge, due when the added time starts. It shows under **Charges**, and the order's History shows **Rental extended**. To be paid, see [Take a payment on an order](take-a-payment.md).
- The deposit is not asked for again.
- The return time on the order is the new one.

## Common problems

- **"The new return must be after the current one."** Pick a later time. The **Extend** button stays grey until you do.
- **"This vehicle is booked from {from} to {to} (order #{number})."** Another booking holds the vehicle after the current return. Pick an earlier new return, or deal with that booking first.
- **"This rental can't be extended."** It is not out any more, or it was changed meanwhile. Reload the order.
- **"The price changed after it was shown: a price, season, coupon or setting changed meanwhile. Nothing was saved: check the new price and confirm again."** The dialog shows the new price. Check it, then press **Extend** again.
- **"The order changed since you opened it. Reload and try again."**
- **"Someone else was changing this order. Nothing was saved: try again."**
- **"Your role or the shop's staff permissions don't allow this."** Ask an owner or manager.

There is no **Extend rental** button on a rental that is **Reserved** (use **Change dates**) or **Returned**.
