---
title: Set up how orders run (Settings › Orders)
summary: Choose the time step for pickup and return times, overdue alerts, when settled orders are archived, how a swap is charged, and what staff may do on an order.
roles: [owner, manager]
keywords: [order settings, settings orders, time step, overdue alert, overdue reminder, end of rental email, archive after days, swap options, leftover, staff permissions, staff can refund, staff can change price, ตั้งค่าออเดอร์, ช่วงเวลา, แจ้งเตือนเกินกำหนด, เก็บเข้าคลัง, เปลี่ยนรถ, สิทธิ์ของพนักงาน]
screens: [/[tenant]/settings/orders]
updated: 2026-12-26
---

# Set up how orders run (Settings › Orders)

**Orders** under **Shop settings** holds how orders run in your shop: the time steps staff pick from, overdue alerts, archiving, how a swap is charged, and what staff may do beyond everyday orders. It has two parts, each with its own save button: the order settings and the **Staff permissions**.

Who can do this: owners and managers. Anyone else is shown "Page not found".

## The order settings

**Times**

- **Time step for pickup and return times**: every date-and-time picker lists times this far apart: New order, the order page and the price checks. Choose **Every minute**, **Every 5 minutes**, **Every 10 minutes**, **Every 15 minutes**, **Every 30 minutes** or **Every hour**. It applies to every new choice. Times already saved are kept as they are.

The page also has a required box, **Wait before a Moto Mangos no-show (minutes)** (0 to 1,440). It only matters for bookings that come from Moto Mangos, so leave it as it is.

The grace time for late returns is not here: it is on the **Charge rules** card of Pricing and tax (see [Set the charge rules](../pricing-settings/charge-rules.md)).

**Overdue alerts and emails**

A vehicle not back on time is on the Dashboard at once. Alerts then repeat on the days you choose, counted from the end of the grace time.

- **Alert the shop after (days)**: days overdue, separated by commas, for example `1, 3, 15, 30` (the starting value). Up to 10 days, each 1 to 365. Blank: no repeat alerts.
- **Remind staff to email the customer after (days)**: optional, typed the same way. Blank: no reminders to email.
- **Remind staff to send an email when a rental ends and the vehicle is not back**: for one day after the booked end.

These two send nothing by themselves. An email to a customer goes only when someone presses **Send**, on the order or on the Dashboard under **Late**.

Emails are not sent yet: until they are switched on in a later update, alerts show on the Dashboard only.

**Archiving**

- **Archive settled orders after (days)**: days after the last return, 1 to 365 (7 to start with). Finished orders then leave the everyday lists on their own once everything is back and settled. An order with money owed or paid too much is never archived on its own.

**Swapping a vehicle mid-rental**

These are the choices staff get when they swap a vehicle that is out (see [Swap a vehicle](../orders/swap-a-vehicle.md)).

- **How the new vehicle may be charged**: tick the ways staff may use: **Remainder of the period**, **Prorated difference**, **No extra charge**, **Manual amount**. Keep at least one. Staff are offered **Manual amount** only when they may **Change a price** (see below).
- **Picked first**: which of them is chosen when the dialog opens. It must be one of those ticked.
- **Keep the order's discount on the new vehicle**: when off, the new vehicle is charged at its own price.
- **If the new vehicle costs less, the difference may be**: tick **Keep it as credit on the order**, **Refund it to the customer** or **No charge: the shop keeps it**. Keep at least one. It is also used when a vehicle comes back early ([Return a rental early](../orders/return-early.md)). A refund needs the staff permission below.
- **Picked first for the difference**: the one chosen first. It must be one of those ticked.

Press **Save order settings**. Everything is saved, or nothing is.

The first time a shop saves order settings, the page says **"Saving here for the first time fixes the shop's currency as {currency}. It can't be changed after that."** and asks you to confirm.

## Staff permissions

What staff may do beyond everyday orders. Owners and managers can always do all of these. Each change is recorded. Tick what staff may do:

- **Change a price**: lets staff lower a line's price on New order (see [Create an order](../orders/create-an-order.md)) and choose **Manual amount** on a swap. A reason is kept on the order. (On by default.)
- **Waive a late-return charge**: with a reason. See [Change a late charge](../orders/change-a-late-charge.md). (On by default.)
- **Edit a recorded return time**: also needed to record a return at a time before now, with a reason. See [Edit a return time](../orders/edit-return-time.md). (On by default.)
- **Undo the last step of an order**: back from picked up to reserved, or from returned to picked up. (Off by default.)
- **Refund money**: off, after an early return or a cheaper swap by staff, what is paid too much waits for a manager to refund it. See [Refund what was paid too much, or keep it](../orders/refund-or-write-off-credit.md). (Off by default.)
- **Keep the money**: keep what a customer paid too much, without paying it back. (Off by default.)

Press **Save staff permissions**.

## Common problems

- **"Choose one of the listed steps."** Pick a time step from the list.
- **"Enter up to 10 whole days from 1 to 365, separated by commas, or leave it blank."** Under either list of days.
- **"Enter whole days from 1 to 365."** Under **Archive settled orders after (days)**.
- **"Enter whole minutes from 0 to 1,440."** Under **Wait before a Moto Mangos no-show (minutes)**: type a whole number in that range.
- **"Keep at least one way to charge a swap."**
- **"The choice picked first must be one of those ticked."** Under **Picked first** or **Picked first for the difference**.
- **"Keep at least one choice for the difference."**
- **"Only an owner or a manager can change the order settings."**
- **"Someone else is saving at the same moment. Nothing was saved: try again."**
- **"Could not save. Nothing was changed: try again."**
