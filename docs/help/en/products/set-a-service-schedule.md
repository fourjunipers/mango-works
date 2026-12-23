---
title: Set a product's service schedule
summary: Choose how often each service task is due on every vehicle of a product, and learn when a count starts again.
roles: [owner, manager]
keywords: [service schedule, service interval, oil change every, maintenance plan, every km, every months, warning, รอบเช็กระยะ, ตั้งรอบ, เปลี่ยนน้ำมันเครื่อง, ระยะทาง, นับใหม่]
screens: [/[tenant]/products/[id]]
updated: 2026-12-23
---

# Set a product's service schedule

A vehicle product's **Service schedule** tab says how often each task is due on every vehicle of that product. **Nothing is due until a schedule is saved.**

## Who can do this

Owners and managers.

## Steps

1. Open **Products**, open the vehicle product and choose **Service schedule**.
2. Tick each task you want.
3. Type **Every (km)** (or **(mi)**), or **Every** with **days** or **months**, or both. With both, the task is due at whichever comes first. A sentence below the boxes says what you set, for example "Every 3,000 km or 3 months, whichever comes first."
4. If this task needs an earlier or later warning than the shop's, open **Its own warning** and type **Warn before (km)** and **Warn before (days)**. Blank uses the shop's. 0 means no warning.
5. Press **Save schedule**. Only the tasks you changed are saved.

The list of tasks comes from [Fleet care](../shop-settings/set-up-fleet-care.md). If every task is archived, you see **"Every service task is archived. Bring one back on Settings, Fleet care."**

## When the counting starts

Counting starts when you switch a task on and save. So nothing is overdue on the first day. A vehicle added later counts from the day it was added.

If you know when a task was last done, enter it on the vehicle's page: see [See what service a vehicle needs](../fleet/see-what-service-is-due.md).

## What starts a count again

- Switching a task off and then on again.
- Adding a distance limit, or a time limit, to a task that didn't have one.

Changing the number of a limit the task already has, for example 3,000 km to 4,000 km, does **not** start the count again.

A task with a **Last done** entry or a finished job is still counted from that.

## Common problems

- **"Enter a distance, or a number of days or months."** A ticked task needs at least one of them.
- **"Enter a distance, such as 3000."** The distance must be above 0.
- **"Enter whole days, from 1 to 3660."** or **"Enter whole months, from 1 to 120."**
- **"Enter whole days, from 0 to 3660."** In **Warn before (days)**.
- **"Nothing was saved. Check the fields marked in red."**
- **"This has changed since you opened the page: {tasks}. Not saved. Reload the page to see it."** Someone saved one of these tasks after you opened the page. Reload and make your change again.
- The task's name, then "was archived" (or "were archived") **"by someone else. Not saved."** The task leaves the list. **"Your other changes are still here. Save again to keep them."**
- **"Change at most 50 tasks at a time. Nothing was saved."**
- **"This product is no longer here. Nothing was saved."**
- **"Your role can't do this. Nothing was saved."**
- **"Someone else was saving at the same moment. Nothing was saved. Try again."**
- **"The system couldn't save this. What you typed is still here. Try again."**
- **"No answer came back, so it may have been saved. Check before you send it again. What you typed is still here."**
