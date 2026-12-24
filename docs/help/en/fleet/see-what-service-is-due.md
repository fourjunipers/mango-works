---
title: See what service a vehicle needs
summary: Read a vehicle's Service section, enter when a task was last done, and give one vehicle its own schedule.
roles: [owner, manager, staff, mechanic]
keywords: [service due, overdue, due soon, last done, own schedule, odometer, maintenance, เช็กระยะ, ถึงกำหนด, เลยกำหนด, ใกล้ถึงกำหนด, ทำครั้งล่าสุด, รอบเฉพาะของรถ]
screens: [/[tenant]/fleet/units/[id]]
updated: 2026-12-24
---

# See what service a vehicle needs

Each vehicle's page has a **Service** section. It lists every task with a schedule for that vehicle, the most urgent first. It never blocks anything: **Service due** never stops a pickup.

## Who can do this

- See the section: owners, managers, staff and mechanics. Drivers don't see it.
- Enter **Last done**: owners, managers and mechanics.
- Give a vehicle its own schedule: owners and managers.

## Read the section

1. Open the vehicle's page and find **Service**.
2. Each task shows its state:
   - **Not due yet**
   - **Due soon**: inside the warning time.
   - **Service due**: the distance or date has been reached.
   - **Overdue**: past it.
3. Under it you see how often it is due, and what it is counted from: the last job, **Last done**, or the start of the schedule.

Jobs are recorded under **Maintenance** on the same page: see [Log or start a maintenance job](../maintenance/log-a-job.md). For every vehicle at once, see [See which vehicles are due for service](../maintenance/see-services-due.md).

## After a new odometer

When the odometer now shows less than the reading a task was counted from, such as after a new one was set to 0, the distance counts from the new reading. The line under the task then says **"Distance counts from {distance} since the odometer was changed."** The days still count from the last job or the start of the schedule. You don't have to enter **Last done** again.

While the vehicle is out you see **"Out on a rental. The odometer is from pickup, so the distances may be further along."**

A sold, retired or lost vehicle shows **"This vehicle is not in use, so no service is due."**

With no schedule, you see **"Nothing is due here until a service schedule is saved for {product}."** Owners and managers can press **Set the service schedule**: see [Set a product's service schedule](../products/set-a-service-schedule.md).

## Enter "Last done"

1. On the task, press **Last done**. Only tasks listed with a schedule have this button.
2. Type the **Date** and **Odometer then (km)** (or **(mi)**).
3. Press **Save**.

If the reading is above the vehicle's odometer now, you are asked first: check the number, then press **Save it anyway**. The vehicle's odometer stays as it is; if it is out of date, [update it](update-odometer.md). The date can't be in the future.

To delete the entry, open **Last done**, press **Remove this entry** and confirm. The task is then counted from the last job, or from the start of the schedule.

## Give one vehicle its own schedule

1. On the task, press **Use this vehicle's own schedule** (or **Change this vehicle's schedule**). For a task not listed above, open the line "tasks with no schedule here".
2. Tick or untick **This task is done on this vehicle**.
3. Set **Every** as for a product, and **Its own warning** if you want.
4. Press **Save**.

To drop it, press **Back to the product's schedule** and confirm. If the product has no schedule for the task, this vehicle then has none for it. Adding a limit or switching a task on starts its count again. A task with a **Last done** entry or a finished job is still counted from that.

## Common problems

- **"No service task is switched on for this vehicle."** The product has a schedule, but nothing is on for this vehicle.
- **"{typed} is more than the odometer shows now ({current}). Save it anyway?"** Press **Save it anyway** if the number is right. Nothing is saved until you do.
- **"That day has not come yet. Nothing was saved. Choose today or an earlier date."**
- **"Enter a real date, from the year 2000 on."**
- **"Enter a distance, such as 3000."**
- **"Enter a distance, or a number of days or months."** For a schedule with the task ticked.
- **"This has changed since you opened the page: {tasks}. Not saved. Reload the page to see it."**
- The task's name, then "was archived" **"by someone else. Not saved."**
- **"This task was archived by someone else. Nothing was saved. Reload the page."**
- **"This vehicle is no longer here. Nothing was saved."**
- **"Your role can't do this. Nothing was saved."**
- **"Someone else was saving at the same moment. Nothing was saved. Try again."**
- **"The system couldn't save this. What you typed is still here. Try again."**
- **"No answer came back, so it may have been saved. Check before you send it again. What you typed is still here."**
