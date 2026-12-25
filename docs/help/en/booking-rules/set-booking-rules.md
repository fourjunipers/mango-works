---
title: Set your booking rules
summary: Choose how far ahead online bookings must be made, the shortest rental, the time between online bookings, how long a booking is held while someone pays, and whether staff can overbook.
roles: [owner, manager]
keywords: [booking rules, minimum notice, notice, lead time, cut-off, minimum days, minimum rental, shortest rental, time between online bookings, time between rentals, buffer, hold, overbooking, overbook, shortage, กฎการจอง, แจ้งล่วงหน้า, จำนวนวันขั้นต่ำ, เวลาว่าง, จองเกิน]
screens: [/[tenant]/settings/booking-rules]
updated: 2026-12-25
---

# Set your booking rules

**Booking rules** decide what can be booked: how far ahead, how short, the time between online bookings, how long a booking is held while the customer pays, and whether staff can take a booking when every vehicle is gone. The rules are checked on every booking, and the [Price check](../price-check/price-check.md) shows them at work.

Who can do this: owners and managers. Everyone else is answered "Page not found".

## Steps

1. Open **Shop settings** and choose the **Booking rules** section.
2. Under **The whole shop** (these apply at every location):
   - **Allow overbooking**: on, staff can still save a booking when every vehicle is taken. It is saved as a shortage, waiting for a vehicle, and you must find one before pickup. Bookings made online are never overbooked.
   - **Hold length (minutes)**: how long a booking keeps its vehicle while the customer pays, 5 to 60 minutes.
   - **Time between online bookings (hours)**: a customer can book a vehicle online only this long after its return, and must bring it back this long before its next pickup. 0 is none; up to 168 hours. It counts for vehicles that have no time of their own (on the product's **Details** tab). Your team is not bound by it.
3. For each location (one location: **Your location**; several: **Location: name**). Blank is no rule, except for the notice:
   - **Minimum notice (hours)**: how long before pickup an online booking must be made, 0 to 720. 0 is none. Bookings staff make in the app need no notice.
   - **Cut-off before closing (minutes)**: for "Ride today" on Moto Mangos, no new same-day booking this long before you close, 0 to 1,440.
   - **Minimum days, booked ahead**: the shortest rental for a booking made before the day, 1 to 365.
   - **Minimum days, walk-in**: the shortest rental for a customer at the counter, or "Ride today", 1 to 365.
4. Under **Vehicles**, give a vehicle its own **Booked ahead (days)** and **Walk-in (days)** if it needs them. They are used in place of its location's. Blank uses the location's rule.
5. Press **Save**. **Saved** appears. Everything on the page is saved together, or nothing is.

If your shop never set the time between or the notice, the box shows 24 with "Filled in for you. It counts once you press Save." Until you save, there is none.

Numbers are whole, except the time between, which takes a dot for decimals (0.5 is half an hour).

For example, with **Minimum notice (hours)** 24, a customer on your booking page at 15:00 on Monday can choose a pickup from 15:00 on Tuesday. With **Minimum days, booked ahead** 3 and **Minimum days, walk-in** 1, a customer booking online for next week must rent at least 3 days, and a customer at the counter can rent for 1 day.

## The time between, for customers and for your team

With **Time between online bookings (hours)** 24, a scooter comes back on Monday at 10:00:

- A customer on your booking page or Moto Mangos can have it from Tuesday 10:00.
- Your team can give it to a walk-in on Monday at 10:30, and can extend a rental into the time between. The app then says, for example, "Next pickup of this bike: Tuesday 09:00." It asks nothing.
- Two rentals of one vehicle never overlap, for your team too.

A booking made before this rule came (December 2026) keeps the free time that was stored with it until it ends, for your team as well.

On Moto Mangos, a vehicle's lead time and your minimum notice both count: the longer one applies. The vehicle's Moto Mangos tab says "Bookings need N hours: your shop's minimum notice." when yours is the longer.

## Common problems

- **"Enter a hold length from 5 to 60 minutes."** The hold can't be blank.
- **"Enter whole hours from 0 to 720. 0 is no notice."** Minimum notice.
- **"Enter the hours, or 0 for no time between."** The time between can't be blank.
- **"Enter whole minutes from 0 to 1,440, or leave it blank."** Cut-off.
- **"Enter whole days from 1 to 365, or leave it blank."** Minimum days, for a location or a vehicle.
- **"Enter the hours as a number, like 2 or 0.5 (168 at most). Use a dot for decimals; a comma only separates thousands, so 0,5 is not read as a half."** The time between.
- **"Someone is saving a booking right now, so nothing was saved. Please save again."** Press **Save** again.
- **"One of these vehicles no longer exists. Reload the page."** / **"This location is no longer here. Reload the page."** Reload and save again.
- **"These rules couldn't be saved as they were sent. Reload the page and try again."**
- **"Only an owner or a manager can change the booking rules."**
- **"Couldn't save. Please try again."**
