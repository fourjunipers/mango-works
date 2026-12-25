---
title: Change the quantity of an item for sale and read its stock history
summary: Set how many of an item for sale you have at each location, and read the Stock history of every change.
roles: [owner, manager]
keywords: [item for sale, stock, quantity, change quantity, stock history, received, adjusted, sold, returned, stickers, shirts, สินค้าสำหรับขาย, สต็อก, ประวัติสต็อก, จำนวน]
screens: [/[tenant]/products/[id]]
updated: 2026-12-25
---

# Change the quantity of an item for sale and read its stock history

An item for sale (a sticker, shirt or hat) has a **Stock** tab. For each location it shows how many you have on hand, for example "12 on hand". Below that, **Stock history** lists every change to what is on hand, newest first, up to the latest 20.

Who can do this: owners and managers change the quantity. Everyone else in the team can read the **Stock** tab and the **Stock history**, without the name of who made each change.

## Steps: change the quantity

1. Open **Products**, open the item and choose the **Stock** tab.
2. Find the location. In **Quantity**, type what you have on hand now ("What you have on hand now. The change is kept in the stock history.").
3. Press **Change quantity**.

You type the new total, not the difference: the history works out the difference for you. For example, you had 12 rain ponchos and 30 more arrive: type 42, and the history shows "Adjusted +30". An item can be counted from 0 up to 100,000 per location.

## Read the stock history

Each line shows the kind of change and the amount, for example "Received +50":

- **Received**: the first quantity recorded for the item at that location.
- **Adjusted**: a later change, up or down, that you typed.
- **Sold**: it left with an order, counted when the order is picked up.
- **Returned**: it came back into stock because that pickup was undone.

Under each line are the location (only when the shop has more than one), who made the change (owners and managers only) and when. It says "No stock recorded yet." until the first quantity is saved.

Services have no stock: they have no **Stock** tab and are always available.

## Common problems

- **"Enter a whole number."** The box is empty, or has words, a decimal point or a minus sign. Type a whole number such as 42.
- **"Enter a quantity from 0 to 1,000 (up to 100,000 for an item for sale)."** The number is above 100,000, the most for an item for sale.
- **"You can't make that change."** or **"Only an owner or manager can change that."** Only an owner or manager can change a quantity.
- **"Couldn't save. Please try again."** Reload the page and try again.
