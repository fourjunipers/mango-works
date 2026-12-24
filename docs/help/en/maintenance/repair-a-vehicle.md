---
title: Take a vehicle in for repair and bring it back
summary: How mechanics and staff mark a vehicle as in maintenance, block it for garage dates, update its odometer and put it back on the road.
roles: [owner, manager, staff, mechanic]
keywords: [repair, service, maintenance job, log repair, workshop, garage, breakdown, back on the road, mileage, ซ่อม, เซอร์วิส, เข้าอู่, รถเสีย, ซ่อมเสร็จ, เลขไมล์]
screens: [/[tenant]/maintenance, /[tenant]/fleet/units/[id]]
updated: 2026-12-24
---

# Take a vehicle in for repair and bring it back

A repair is recorded as a job: see [Log or start a maintenance job](log-a-job.md), which can also block the vehicle while the work goes on. You can also use the vehicle's status, downtime and odometer. This article puts those steps in order. Each step has its own article with the details and messages.

## Who can do this

Owners, managers, staff and mechanics. Drivers can't change a vehicle's status, downtime or odometer.

## Steps

1. **Open the vehicle.** On the **Maintenance** tab, type its plate, frame or engine number, or press **Scan QR**: see [Find a vehicle from the Maintenance tab](find-a-vehicle-in-maintenance.md).
2. **Take it off the road.** Choose one:
   - Not sure how long it will take: under **Status**, choose **Maintenance** and press **Save**. It can't be rented until it is set back to **Active**, and it now shows in the list on the **Maintenance** tab. See [Take a vehicle off the road (maintenance or retire)](../fleet/change-status.md).
   - Planned dates, such as a booked garage slot: add **Downtime** with **From**, **Until** and a **Reason**. It can't be booked for those times, and stays **Active** outside them. See [Block a vehicle for dates (downtime)](../fleet/block-with-downtime.md).
3. **Note the odometer** when the work is done, under **Odometer**: see [Update a vehicle's odometer](../fleet/update-odometer.md).
4. **Put it back on the road.** If you set **Maintenance**, choose **Active** under **Status** and press **Save**. If you used downtime and the work finished early, press **End now** on the block.

## Common problems

- **The vehicle is still listed on the Maintenance tab.** Its status is still **Maintenance**: set it to **Active** and press **Save**.
- **"Only an owner or manager can change that."** Staff and mechanics can only switch between **Active** and **Maintenance**. A sold or retired vehicle needs an owner or manager.
- **"This vehicle is already blocked for part of that time. Pick other times, or end the other block first."** The downtime overlaps a booking or another block. Choose other times.
- **"Couldn't save. Please try again."** Reload the page and try again.
