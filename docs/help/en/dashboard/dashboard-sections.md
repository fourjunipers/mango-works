---
title: What each dashboard section means
summary: The sections under Today, Tomorrow, Upcoming and Late on the dashboard, which ones list items today (pickups, returns, late vehicles, missed pickups, renewals, services), and when a tax or insurance renewal shows up.
roles: [owner, manager, staff, mechanic, driver]
keywords: [dashboard, sections, pickups, returns, deliveries, services due, renewals due, overdue, missed, failed charges, unpaid, coming in a later update, nothing due, รับรถ, คืนรถ, ส่งรถ, ถึงกำหนดเซอร์วิส, ต่อภาษี, ประกัน, เกินกำหนด, ค้างชำระ]
screens: [/[tenant]/dashboard]
updated: 2026-12-24
---

# What each dashboard section means

Each dashboard tab is made of sections. A section that lists items today has a count beside its name. A section for something not built yet shows "Coming in a later update" and stays empty. For how the tabs work, see [Read the dashboard](read-the-dashboard.md).

## Who can do this

Everyone in the shop sees the same sections. Owners, managers and staff also see the customer on an order's pickup or return and open the order; mechanics and drivers see vehicles and times only and open the vehicle (see [Read the Today board](today-board.md)).

## Today, Tomorrow and Upcoming

| Section | What it shows today |
| --- | --- |
| **Pickups** | Pickups of held or reserved orders due on that day. A pickup that is due today and has not happened yet stays under Today until the day is over. With none, it says "Nothing due." |
| **Returns** | Vehicles that are out and due back on that day. With none, it says "Nothing due." |
| **Deliveries and collections** | "Coming in a later update". |
| **Services due** | Vehicles with a service due on that day, or due soon by date under Upcoming. Due by distance is under Today. One item per vehicle. Drivers don't see this card. See [See which vehicles are due for service](../maintenance/see-services-due.md). |
| **Tax and insurance renewals due** | Vehicles whose road tax, insurance (compulsory or voluntary) or inspection expires on that day (Today, Tomorrow) or later (Upcoming). Under Upcoming the card has its own line, "Renewals listed up to {date}, your first reminder day", because it reaches further than the 7 days of the tab. With nothing due, it says "Nothing due." |

Each renewal is listed as the vehicle's plate and the kind, for example "ABC-123 · Road tax" ("No plate" when the vehicle has none). Tap it to open the vehicle's page and record the renewal: see [Record road tax, insurance or an inspection](../fleet/record-tax-and-insurance.md).

Pickups and returns come from the orders: see [Read the Today board](today-board.md) for what each row shows, the **At risk** and **No vehicle yet** chips and the **Bookings at risk** box.

## Late

"Overdue or failed: needs action now."

| Section | What it shows today |
| --- | --- |
| **Overdue vehicles** | Rentals still out after their return time, from the moment the return time passes. Each says how late. With none, it says "Nothing due." |
| **Missed pickups, deliveries and collections** | Pickups whose day has passed without the pickup happening. With none, it says "Nothing due." |
| **Overdue services and renewals** | Overdue services (drivers don't see them) and renewals whose expiry date has passed. With none, it says "Nothing due." |
| **Failed card charges** | "Coming in a later update". |
| **Unpaid past deadline** | "Coming in a later update". |

## When a renewal shows up and goes away

- A renewal shows from the largest of your reminder days before it expires (for example 45 days, if your reminders are 45, 30, 14, 7). Set the days in **Shop settings**: see [Set tax and insurance reminders](../shop-settings/tax-and-insurance-reminders.md). With no reminder days set, a renewal shows only once it has expired, under **Late**.
- Only the latest record of each kind counts. When you add the new record with a later expiry, the old one leaves the dashboard.
- Sold, retired and lost vehicles are left out. Their renewals are still on the vehicle's own page.
- On the day it expires it is under **Today**; the day after, it moves to **Late**.

## Common problems

- **"The services due couldn't be read. That does not mean nothing is due. Reload the page."** The services are missing from the card: reload the page.
- **A renewal I renewed is still showing.** Check the new record's **Expiry date** is later than the old one, then press **Refresh**.
- **A renewal isn't showing.** Check the vehicle has a record of that kind, that its expiry is within your largest reminder day, and that the vehicle isn't sold, retired or lost.
