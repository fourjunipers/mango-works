---
title: See and change bookings on the vehicle timeline
summary: Read every vehicle's bookings for two weeks, and drag a booking to change its vehicle or when it ends.
roles: [owner, manager, staff, mechanic, driver]
keywords: [calendar, timeline, gantt, vehicles, drag booking, change bike, extend by drag, move booking, ปฏิทิน, ตารางรถ, รายคัน, ลากการจอง, เปลี่ยนรถ, ขยายเวลาเช่า]
screens: [/[tenant]/calendar]
updated: 2026-12-25
---

# See and change bookings on the vehicle timeline

The **Calendar**'s **Vehicles** view shows a row for each vehicle and two weeks of bookings across them. Each booking says its order number and where it stands (held, reserved, out, overdue, returned). A red line marks now; dashed grey is off the road. Bookings still waiting for a vehicle sit in the **No vehicle yet** lane at the top.

Who can do this: everyone in the shop can see the timeline. Owners, managers and staff can change bookings by dragging, on a computer. Mechanics and drivers see the bookings without the customer.

## Read the timeline

1. Open **Calendar** and choose **Vehicles**.
2. Choose a **Place**, or **All places**.
3. Use **Previous week**, **Next week** and **Today** to move through the dates.
4. Click a booking to open its order.

## Change a booking's vehicle

1. Drag the booking onto another vehicle's row.
2. The order page opens with the change filled in:
   - Before pickup, the list of bikes opens at the one you dropped it on. Press that bike: the booking moves to another vehicle of the same model at the same place, at the same price.
   - While the rental is out, **Swap vehicle**: at the same price only the vehicle changes; a vehicle with another price carries the same percentage off.
3. For a swap, check the dialog and confirm it. Press **Back**, or **Close** on the list of bikes, to leave the booking as it was.

## Change when a booking ends

1. Drag the booking's right edge to the new end.
2. The order page opens with the change filled in:
   - Before pickup, **Change dates**. The price is worked out again for the new length.
   - While the rental is out, a later end is **Extend rental**. To bring it back earlier, use **Return early** on the order page.
3. Check the new price and confirm it, or press **Back**.

The calendar never saves a change by itself: every change is made in the order's own window. If the price can change, the new price is shown first.

## On a phone

On a phone the calendar only shows bookings. Tap a booking to open its order, and change it there, or use a computer.

## Common problems

When a drag can't be done, the booking stays where it was and the calendar says why, starting with **"Not moved ({what}):"**.

- **"This vehicle is booked from {from} to {to} (order #{number})."** The slot is taken by that order. Pick another vehicle or other dates.
- **"This vehicle is off the road from {from} to {to}."** It has downtime then. See [Block a vehicle for dates (downtime)](../fleet/block-with-downtime.md).
- **"Before pickup a booking moves only to a vehicle of the same model. To change the model, change the order on its page."**
- **"That vehicle is at another place."**
- **"That vehicle is in repair."** or **"That vehicle is marked lost."** Choose another vehicle.
- **"This rental is overdue: return it first, then book again."**
- **"This vehicle is out. It comes back earlier only by being returned: use Return early on the order page."**
- **"The return must be after the pickup."**
- **"Only a held, reserved or out booking can be moved."**
- **"The order couldn't be opened. Nothing was changed: try again."** Check your connection and drag again.
- **"Your role can't see the calendar."** Ask an owner or manager.
