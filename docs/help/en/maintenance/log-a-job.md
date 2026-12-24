---
title: Log or start a maintenance job
summary: Record a repair or service that is done, or start one and block the vehicle while the work goes on.
roles: [owner, manager, staff, mechanic]
keywords: [log a job, start a job, repair, service, maintenance log, block vehicle, costs, garage, odometer question, บันทึกงาน, เริ่มงาน, ซ่อม, เช็กระยะ, กันรถ, ค่าใช้จ่าย, อู่]
screens: [/[tenant]/fleet/units/[id], /[tenant]/maintenance/units/[id]]
updated: 2026-12-24
---

# Log or start a maintenance job

A job records a repair or a service on one vehicle. A finished job counts for the tasks ticked on it, so the next one is counted from it.

## Who can do this

Owners, managers, staff and mechanics. Drivers can't.

Costs: owners, managers and mechanics see and enter them, and staff only when the shop has switched that on. Nobody does when the shop doesn't track costs: see [Set the service tasks and when a warning starts](../shop-settings/set-up-fleet-care.md).

## Log a job that is done

1. Open the vehicle's page and find **Maintenance**. A mechanic can also press **Log a job** on the [bike card](use-the-bike-card.md).
2. Press **Log a job**.
3. Under **What was done**, tick the tasks. For work that is not a task, write a **Note**.
4. Set the **Day** and the **Odometer that day (km)** (or **(mi)**).
5. If you like, open **Who did it** (**Who did it, and costs**) and choose **Our team**, a person or **A garage**, and type **Parts** and **Labour**.
6. Press **Save job**.

## Start a job

1. On the vehicle's page, under **Maintenance**, press **Start a job**. A sold or retired vehicle has no **Start a job**.
2. Under **What needs doing**, tick the tasks, or write a **Note**.
3. To stop the vehicle being rented, tick **Block this vehicle, so it can't be rented**, then choose **Until I mark the job done** or **Until a day and time**.
4. Press **Start job**.

When the work is done, see [Change, finish or void a job](change-close-or-void-a-job.md).

## The question about the odometer

If the reading you type doesn't fit the readings already there, you are asked before anything is saved. The message says what doesn't fit, then **"Nothing is saved yet. Which is it?"** Press the button that is true:

- **It was done earlier today**: the odometer stays as it is.
- **Save it with** the number you typed: the odometer stays as it is.
- **The odometer was wrong**: the odometer is set to the number you typed.

Only the buttons that fit are shown. You can also correct the day or the distance and save again. For the other ways the odometer is updated, see [Update a vehicle's odometer](../fleet/update-odometer.md).

## Common problems

- **"Tick a task, or write a note."**
- **"Enter a real date, from the year 2000 on."**
- **"That day has not come yet. Nothing was saved. Choose today or an earlier date."**
- **"Enter a distance, such as 13000."**
- **"Enter an amount, such as 250."**
- **"Choose a day and a time."**
- **"Keep the note to 2,000 characters."**
- **"Keep the name to 200 characters."**
- **"{typed} is more than the odometer shows now, {current}."** or **"The odometer already shows {current}, more than {typed}."** or **"{typed} is less than {other}, the reading of {when}."** The question above: answer it.
- "This vehicle is out on order #{order}.", "Order #{order} has this vehicle", "Order #{order} is holding this vehicle", "Another maintenance job blocks this vehicle", "This vehicle has downtime" or "This vehicle is being moved to another place": the block can't be set. Do what the line under it says: choose an earlier end, save the job without blocking the vehicle, or end the other one first. **Open order #{order}** opens the order.
- **"The block has to end after {earliest}. Nothing was saved."**
- **"This vehicle is sold, retired or lost, so no job can start on it and nothing can block it. Nothing was saved. Work that is done can still be logged."**
- **"The person chosen is no longer in the team. Nothing was saved. Choose someone else."**
- **"This shop no longer tracks what jobs cost. Nothing was saved. Save again to save the job without costs."**
- **"You can no longer enter costs in this shop. Nothing was saved. Save again to save the job without costs."**
- **"This job was saved already. Anything you changed here since was not saved. Reload the page to see the job, then edit it."**
- **"Someone else was saving at the same moment. Nothing was saved. Try again."**
- **"No answer came back, so it may have been saved. Press the button again: it is never saved twice. What you typed is still here."**
- **"The jobs couldn't be read. That does not mean there are none. Reload the page."**
- **"Your role can't do this. Nothing was saved."**
- **"The system couldn't save this. What you typed is still here. Try again."**
