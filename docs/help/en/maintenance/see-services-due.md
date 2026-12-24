---
title: See which vehicles are due for service
summary: The Services due list on the Maintenance tab, on the Dashboard and as markers on the Fleet list.
roles: [owner, manager, staff, mechanic]
keywords: [services due, due list, overdue, due soon, service reminders, maintenance, filters, service marker, รายการเช็กระยะ, ถึงกำหนด, เลยกำหนด, ใกล้ถึงกำหนด, ซ่อมบำรุง, ตัวกรอง]
screens: [/[tenant]/maintenance, /[tenant]/maintenance/due, /[tenant]/dashboard, /[tenant]/fleet]
updated: 2026-12-24
---

# See which vehicles are due for service

**Services due** lists every vehicle with a service that is overdue, due or due soon. It works from the service schedules: see [Set a product's service schedule](../products/set-a-service-schedule.md).

## Who can do this

Owners, managers, staff and mechanics. Drivers don't see any of it.

## Steps: the list on the Maintenance tab

1. Open the **Maintenance** tab. Under **Due and overdue across the fleet**, find **Services due**.
2. Each line is one vehicle, with its plate, product and, with more than one location, the location. Under it are the tasks that are overdue, due or due soon, for example "Oil change: overdue by 340 km".
3. The list is in order: **Overdue** first, then **Service due**, then **Due soon**.
4. **Out, odometer as of pickup** means the vehicle is out on a rental, so it may have gone further than the list shows.
5. A line that starts "Open job since" shows a job that is not finished yet.
6. Tap a line to open the vehicle. A mechanic gets the bike card (see [Use the bike card](use-the-bike-card.md)); everyone else gets the vehicle's page.

The Maintenance tab shows the first 50 vehicles. Press **Open the full list** to see them all. On a computer the full list is a table with **Vehicle**, **Product**, **Location** (with more than one), **Task**, **State**, **Counted from**, **Due at** and **Left**.

## Filter the list

1. Open **Filters** (the number in brackets shows how many are on).
2. Choose **State**, **Task** or, with more than one location, **Location**.
3. Press **Apply**. Press **Clear filters** to see everything again.

## On the Dashboard

- **Services due**, under **Today**, **Tomorrow** and **Upcoming**, has one item for each vehicle, on its most urgent day. A task due by date is listed on its date, up to the last day of **Upcoming**. A task due or due soon by distance is under **Today**.
- Overdue services are under **Late**, in **Overdue services and renewals**.
- Tap an item to open the vehicle.

## On the Fleet list

A vehicle with a service that is overdue, due or due soon has a small wrench marker with **Overdue**, **Service due** or **Due soon**.

## Common problems

- **"No service is overdue, due or due soon."** Nothing needs doing now.
- **"No vehicle matches these filters."** Press **Clear filters**.
- **"No vehicle in use has a service task switched on, so nothing can show as due."** Set a schedule first. Owners and managers can press **Open Products to set a service schedule**.
- A line under the list says how many vehicles have no service task switched on. They never show here: give their product a service schedule.
- **"The services due couldn't be read. That does not mean nothing is due. Reload the page."** Reload the page.
- **"The open jobs couldn't be read, so none are shown here."** The list is right; the open jobs are missing from it. Reload the page.
