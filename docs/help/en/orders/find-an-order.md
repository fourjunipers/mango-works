---
title: Find an order
summary: Search the order list by number, name, phone or plate, narrow it with the quick filters and More filters, and read each row.
roles: [owner, manager, staff]
keywords: [orders, order list, find order, search, filter, out now, overdue, unpaid, at risk, order number, phone, plate, ออเดอร์, รายการออเดอร์, ค้นหาออเดอร์, ตัวกรอง, ค้างชำระ, เกินกำหนด, เบอร์โทร, ทะเบียนรถ]
screens: [/[tenant]/orders]
updated: 2026-12-25
---

# Find an order

The **Orders** tab lists every order of the shop, newest first, 25 to a page. Search it or filter it to find one order, or to see a group such as everything out now. Press a row to open the order.

Who can do this: owners, managers and staff. Drivers have the **Orders** tab but see **"The order list is for owners, managers and staff: it shows customers and money."** Mechanics don't have the tab.

## Search

Type in **Find an order** (hint: "Order number, name, phone or plate") and press the search button (**Find an order**). The search keeps your filters. It matches:

- **An order number**: type 12 or #12. With the #, only order 12 is found.
- **The order's code**. The customer of a booking from the booking page has it, and the order page shows it for those orders only. The search finds every order by its code.
- **A customer's name**, any part of it, in any case.
- **A phone number**: only when you type digits, spaces, +, - or brackets, at least 3 digits. Spaces and dashes don't matter, and a leading 0 matches the number saved without it.
- **A plate or gear label**, any part of it, on a vehicle or gear named on the order.

The line above the list says how many orders were found.

## Quick filters

Under the search box, pick one: **All**, **Today**, **Upcoming**, **Out now**, **Overdue** or **Unpaid**. Each also sets its own order:

- **All**: every order, latest made first.
- **Today**: orders with a rental on the go any time today (shop time), not canceled or archived. Earliest pickup first.
- **Upcoming**: orders that are **Held**, **Requested** or **Reserved** with a rental that hasn't ended. Earliest pickup first.
- **Out now**: orders that are **Picked up** or **Mixed**. Earliest return first.
- **Overdue**: orders with a vehicle still out past its return time. Earliest return first.
- **Unpaid**: orders that are **Unpaid** or **Part paid**.

## More filters

Open **More filters** (it says "More filters (2 on)" when two are in use). Within a group, ticking several shows orders that match any of them. Different groups all have to match.

- **Status**: **Held**, **Draft**, **Requested**, **Reserved**, **Picked up**, **Mixed**, **Returned**, **Archived**, **Canceled**.
- **Payment**: **Nothing charged**, **Unpaid**, **Part paid**, **Paid**, **Credit**.
- **Booked from**: **Counter**, **Phone** or **Booking page** for orders made that way. Leave the other choices unticked.
- **Needs attention**: **At risk** (a pickup that may not get its vehicle), **Short** (waiting for a vehicle) and **Overdue** (a vehicle still out past its return time). Each one ticked must be true.
- **Place**: only when the shop has more than one place; orders with a rental at that place. **Any place** by default.
- **Rentals from** and **Rentals to**: orders with a rental on any of those days, both days included, in the shop's time zone. Dates the wrong way round are swapped.
- **Sort by**: **Default**, **Date made**, **Order number**, **Pickup** or **Return**.
- **Order**: **Earliest first** or **Latest first**.

Press **Apply filters**. **Clear filters** (shown while any of these is on) removes them and the sorting, and keeps your search and quick filter. A choice here replaces what the quick filter chose for the same thing: a **Status** replaces its statuses, the dates replace its dates.

## Reading a row

- **Order**: the number, and its status. A status of **Mixed** means its rentals are in different stages.
- **Customer**: the name, or **No customer**. Under it is how it was booked (**Counter**, **Phone** or **Booking page**) and the flags **Overdue**, **At risk** and **Short**.
- **Pickup → return**: the first pickup and the last return, in shop time. The year shows only when it isn't this year.
- **Vehicles**: the plates, then the products.
- **Total**: the amount and the payment: **Nothing charged**, **Paid**, **Credit**, or for what is owed **"{status}: {amount} due"**, for example Unpaid with the amount due.

The column headings show on a wide screen only.

## Steps

1. Open the **Orders** tab.
2. Type a search, or pick a quick filter, or open **More filters** and press **Apply filters**.
3. Use **Previous** and **Next** below the list (**"Page {page} of {pages}"**) when there is more than one page.
4. Press a row to open the order, or **New order** at the top to start one: see [Create an order](create-an-order.md).

The dashboard's **See all bookings at risk in Orders** link opens this list with **At risk** ticked: see [Read the Today board](../dashboard/today-board.md).

## Common problems

- **"No orders match. Try fewer filters, or search by order number, name, phone or plate."** Remove a filter or search again.
- **"That search or filter could not be read. Clear the filters and try again."** The address was changed by hand. Open the **Orders** tab again.
- **"The order list is for owners, managers and staff: it shows customers and money."** Ask an owner or manager.
- **I searched a phone number and found nothing.** Type at least 3 digits and only digits, spaces, +, - and brackets. Anything else is searched as a name or plate.
