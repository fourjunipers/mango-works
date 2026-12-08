---
title: Set the charge rules (how days are counted and late returns are charged)
summary: Choose how the shop counts rental days, how much grace a late return gets, and whether the last part of a late day is charged by the hour.
roles: [owner, manager]
keywords: [charge rules, day counting, 24-hour periods, calendar days, grace time, grace period, late return, late charge, hourly late charge, overdue, กฎการคิดค่าเช่า, นับวัน, วันตามปฏิทิน, ระยะผ่อนผัน, คืนช้า, ค่าปรับคืนช้า, ค่าคืนรถช้า, เวลาผ่อนผัน]
screens: [/[tenant]/settings/pricing]
updated: 2026-12-08
---

# Set the charge rules (how days are counted and late returns are charged)

The **Charge rules** card on **Pricing and tax** decides how the time a vehicle is out turns into days to pay for. It has three settings: how days are counted, a grace time on returns, and whether late hours are charged by the hour.

Who can do this: owners and managers. Anyone else who can open the page sees the card but can't change it.

## What each setting does

**Count days by**

- **24-hour periods** (the default): every started 24 hours from pickup is a day. Mon 10:00 to Tue 10:00 is 1 day; to Tue 10:30 is 2 days.
- **Calendar days**: the pickup day and the return day each count, whatever the time. Mon 18:00 to Tue 09:00 is 2 days. A return at exactly midnight ends the day before.

A rental shorter than a day that has an hourly price is still priced by the hour, never more than the day count would cost. Check a price on calendar days: "7 days" ends at midnight after the 7th date (see [Check a price](../products/check-a-price.md)).

**Grace time on returns (minutes)**

A vehicle back within this time after its booked return time pays nothing more. The grace applies only to a return that is recorded, never to the price of a booking or a quote. Once a rental is charged by the day, the same grace applies each time a new day would start: that time on later days, or midnight if you count calendar days. Past the grace, the late time counts from when that day started. 0 means no grace time (the default). The overdue alert waits for the grace too. It can be 0 to 1,440.

**Charge late returns by the hour**

Off by default. When it is on, the last part of a late day is charged at the product's hourly price, never more than the price of that full day. A product with no hourly price is charged the full day. With it off, every started late day is charged in full.

A late charge also carries the booking's discount, the same way extending a rental does.

## An example

The card shows one in your own currency. With ฿300 a day and ฿50 an hour, a rental picked up Mon 10:00 and due back Wed 10:00 (2 days, ฿600 on 24-hour periods):

| Returned | Hourly late charging off | Hourly late charging on |
| --- | --- | --- |
| Wed 13:00 (3 hours late) | +฿300 = ฿900 | +฿150 = ฿750 |
| Wed 10:30 with a 60-minute grace | +฿0 = ฿600 | +฿0 = ฿600 |

## Steps

1. Open **Shop settings** and choose **Pricing and tax**.
2. In the **Charge rules** card, under **Count days by**, choose **24-hour periods** or **Calendar days**.
3. Type the **Grace time on returns (minutes)**.
4. Tick or untick **Charge late returns by the hour**. When it is ticked, the card tells you how many products have no hourly price, and that an hourly price also prices bookings shorter than a day by the hour.
5. Press **Save charge rules**.

Under the card, **Recent changes** lists the last changes to these settings and who made them.

## A change applies to new orders only

Each order keeps the rules it was made with. Its later charges, extensions and late returns are priced by them. Changing the settings never re-prices an order that already exists. The order page shows the rules it uses on a line such as "Charged by 24-hour periods, 60 min grace time, late hours by the hour". To use new rules for a booking, make a new order.

The first time a shop saves any pricing setting, its currency becomes fixed and can't be changed after that. Saving this card for the first time does the same: the page shows "Saving here for the first time fixes the shop's currency as {currency}. It can't be changed after that." above the card, and the card asks "Saving fixes the shop's currency as {currency}, and it can't be changed after that. Save?" before it saves. Choose Cancel and nothing is saved; what you typed stays. Once the currency is fixed, the card asks nothing.

## Common problems

- **"Enter whole minutes from 0 to 1,440."** Check **Grace time on returns (minutes)**.
- **"Choose how days are counted."** Pick **24-hour periods** or **Calendar days**.
- **"Only an owner or a manager can change the charge rules."** Ask one of them.
- **"Someone else is saving at the same moment. Nothing was saved: try again."** Press **Save charge rules** again.
- **"Could not save. Nothing was changed: try again."** Reload the page and try again.
- **"The shop's charge settings changed while this was being priced. Nothing was saved: try again to price it by the new settings."** Shown on an order or booking that was being priced while the settings were saved. Try it again.

To change one late charge by hand, see [Change a late charge](../orders/change-a-late-charge.md).
