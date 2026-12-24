---
title: Read the Today board: pickups, returns and late vehicles
summary: See which pickups and returns are due today, tomorrow and in the next 7 days, which vehicles are late or not picked up, and which bookings are at risk.
roles: [owner, manager, staff, mechanic, driver]
keywords: [today board, board, pickups, returns, late return, overdue vehicle, missed pickup, bookings at risk, at risk, no vehicle yet, grace time, dashboard, วันนี้, กระดานวันนี้, รับรถ, คืนรถ, รถเกินกำหนดคืน, พลาดนัดรับรถ, การจองที่มีความเสี่ยง, มีความเสี่ยง, ยังไม่มีรถ]
screens: [/[tenant]/dashboard]
updated: 2026-12-24
---

# Read the Today board: pickups, returns and late vehicles

The **Dashboard** lists the orders' pickups and returns in its **Today**, **Tomorrow**, **Upcoming** and **Late** tabs. This is the Today board: the day's work for the counter, the drivers and the mechanics. For how the tabs work and what the renewals sections show, see [Read the dashboard](read-the-dashboard.md).

Who can do this: everyone in the shop. Owners, managers and staff see the customer's name and phone and tap an item to open its order. Mechanics and drivers see vehicles and times only, with no customer, and tapping an item opens the vehicle.

## What each tab holds

The board judges every item against the time now, in your default location's time zone.

- **Today**: pickups due today and returns due later today. A pickup whose time has passed today but hasn't happened yet stays here until the day is over. A vehicle whose return time has passed is under **Late**.
- **Tomorrow**: pickups and returns due tomorrow.
- **Upcoming**: pickups and returns in the 7 days after tomorrow. Each item shows its date on the right. Anything further out isn't on the board yet.
- **Late**: a vehicle still out after its return time, and a pickup whose day has passed.

Under each day the **Pickups** and **Returns** sections list the items, earliest first. An empty section says **"Nothing due."**

## What a row shows

- The first line is the vehicle with its plate, then the order number, for example "Honda Click 160 (ABC-123) · order #12". Each vehicle, and each extra such as a helmet, is its own row.
- The second line is the time (**Pickup** or **Back** and the time), the location when your shop has more than one, and for owners, managers and staff the customer's name and phone.
- An **At risk** chip is on a pickup that may not get its vehicle. Hold the pointer over it to see why.
- A **No vehicle yet** chip means the item is booked but is still waiting for a vehicle (a shortage).

## The Late tab

- **Overdue vehicles** lists rentals still out past their return time. A rental is listed at once, even while it is inside the grace time:
  - **"Due back {when}, within the grace time"**: it is late, but the order's grace time hasn't run out. See [Set the charge rules](../pricing-settings/charge-rules.md).
  - Due back {when} · late today, or 1 day late, or # days late: the grace time has run out, and the days are counted in whole days.
  - **"Due back {when} · late"**, with no day count, shows when the days late can't be worked out.
- **Missed pickups, deliveries and collections** lists a pickup that was due on an earlier day and hasn't happened: **"Pickup was due {when}"**.
- **Overdue services and renewals** lists overdue services (not for drivers) and tax and insurance renewals that have expired.

When **Late** has anything in it, its tab is highlighted.

## Bookings at risk

Above the tabs, a **Bookings at risk** box appears when a pickup on the board may not get its vehicle. It shows how many, and why, using these reasons:

- **"vehicle in repair"**
- **"vehicle marked lost"**
- **"vehicle sold or retired"**
- **"vehicle still out on an overdue rental"**
- **"short turnaround after a late return"**
- **"its vehicle is now at another place"**

Owners, managers and staff also get **See all bookings at risk in Orders**. It opens the order list with **At risk** switched on: see [Find an order](../orders/find-an-order.md). Mechanics and drivers see the box without the link.

## Steps

1. Open the **Dashboard** and choose a tab.
2. Read the **Bookings at risk** box first, if it is there.
3. Tap a row. Owners, managers and staff open the order; mechanics and drivers open the vehicle.
4. Press **Refresh** to load the latest. The board doesn't update by itself.
5. For a month view, press **Calendar**: see [See pickups and returns on the month calendar](../calendar/month-calendar.md).

## Common problems

- **A pickup or return isn't on the board.** Canceled and archived orders aren't listed, and nothing further out than 7 days after tomorrow is. A hold that has run out isn't listed.
- **A row isn't a link (mechanics and drivers).** The item has no vehicle yet, so there is nothing to open.
- **Sections still say "Coming in a later update".** **Deliveries and collections**, **Failed card charges** and **Unpaid past deadline** aren't built yet.
- **The shop has no location yet.** There is no board. The **Late** tab lists late rentals only, each opening the order list.
