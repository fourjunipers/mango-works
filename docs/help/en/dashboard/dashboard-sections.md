---
title: What each dashboard section means
summary: The sections under Today, Tomorrow, Upcoming and Late on the dashboard, which ones list items today, and when a tax or insurance renewal shows up.
roles: [owner, manager, staff, mechanic, driver]
keywords: [dashboard, sections, pickups, returns, deliveries, services due, renewals due, overdue, missed, failed charges, unpaid, coming in a later update, nothing due, รับรถ, คืนรถ, ส่งรถ, ถึงกำหนดเซอร์วิส, ต่อภาษี, ประกัน, เกินกำหนด, ค้างชำระ]
screens: [/[tenant]/dashboard]
updated: 2026-11-30
---

# What each dashboard section means

Each dashboard tab is made of sections. A section that lists items today has a count beside its name. A section for something not built yet shows "Coming in a later update" and stays empty. For how the tabs work, see [Read the dashboard](read-the-dashboard.md).

## Who can do this

Everyone in the shop sees the same sections.

## Today, Tomorrow and Upcoming

| Section | What it shows today |
| --- | --- |
| **Pickups** | "Coming in a later update". |
| **Returns** | "Coming in a later update". |
| **Deliveries and collections** | "Coming in a later update". |
| **Services due** | "Coming in a later update". |
| **Tax and insurance renewals due** | Vehicles whose road tax, insurance (compulsory or voluntary) or inspection expires on that day (Today, Tomorrow) or later (Upcoming). With nothing due, it says "Nothing due." |

Each renewal is listed as the vehicle's plate and the kind, for example "ABC-123 · Road tax" ("No plate" when the vehicle has none). Tap it to open the vehicle's page and record the renewal: see [Record road tax, insurance or an inspection](../fleet/record-tax-and-insurance.md).

## Late

"Overdue or failed: needs action now."

| Section | What it shows today |
| --- | --- |
| **Overdue vehicles** | "Coming in a later update". |
| **Missed pickups, deliveries and collections** | "Coming in a later update". |
| **Overdue services and renewals** | Renewals whose expiry date has passed, with the date they expired. With none, it says "Coming in a later update": see "Common problems". |
| **Failed card charges** | "Coming in a later update". |
| **Unpaid past deadline** | "Coming in a later update". |

## When a renewal shows up and goes away

- A renewal shows from the largest of your reminder days before it expires (for example 45 days, if your reminders are 45, 30, 14, 7). Set the days in **Shop settings**: see [Set tax and insurance reminders](../shop-settings/tax-and-insurance-reminders.md). With no reminder days set, a renewal shows only once it has expired, under **Late**.
- Only the latest record of each kind counts. When you add the new record with a later expiry, the old one leaves the dashboard.
- Sold and retired vehicles are left out.
- On the day it expires it is under **Today**; the day after, it moves to **Late**.

## Common problems

- **"Overdue services and renewals" says "Coming in a later update", but renewals work.** With no expired renewals, this section shows "Coming in a later update" because overdue services aren't built yet. It means nothing is overdue.
- **A renewal I renewed is still showing.** Check the new record's **Expiry date** is later than the old one, then press **Refresh**.
- **A renewal isn't showing.** Check the vehicle has a record of that kind, that its expiry is within your largest reminder day, and that the vehicle isn't sold or retired.
