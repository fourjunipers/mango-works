---
title: What the cash drawer figure means
summary: How "Should be in the drawer now" is worked out, with an example, and where to find the Cash drawer page.
roles: [owner, manager, staff]
keywords: [cash drawer, drawer, expected cash, float, should be in the drawer, ลิ้นชักเงินสด, เงินสดในลิ้นชัก, เงินทอนตั้งต้น, ยอดที่ควรมี]
screens: [/[tenant]/cash, /[tenant]/dashboard]
updated: 2026-12-25
---

# What the cash drawer figure means

**Cash drawer** shows the cash that should be in the drawer at one location, from what has been recorded. It is not a count. You count the cash when you close the day.

## Who can do this

Owners, managers and staff. Mechanics and drivers can't see the drawer.

## Open it

- On a computer, press **Cash** in the sidebar.
- On a phone, open the **Dashboard** and tap the **Cash drawer** card.

The card shows your shop's default location. If you have more than one, press the location's name at the top of the page. Each location has its own drawer. Press **Refresh** to load the latest.

## How the figure is worked out

**Should be in the drawer now** is:

- **Opening float** (the cash left at the last close)
- plus **Cash received**
- less **Cash refunds**, and less **Payment undone** when a payment typed wrong was undone
- less **Cash paid out**
- less **Cash collected**
- plus **Cash deposits taken**
- less **Cash deposits given back**

Deposits are not takings, so they are listed apart. After a close is reopened, cash already taken out at that close is also taken off (**Already taken out at closing**).

Only cash is in the drawer. Transfers, credit cards, online card payments, PromptPay and other payments are under **Not in the drawer: today's other takings**.

## Example

| | Amount |
| --- | --- |
| Opening float | ฿2,000 |
| plus Cash received | ฿5,400 |
| less Cash refunds | ฿300 |
| less Cash paid out (fuel) | ฿500 |
| less Cash collected (the owner took it) | ฿4,000 |
| **Should be in the drawer** | **฿2,600** |

No deposits were taken or given back in this example. 2,000 + 5,400 - 300 - 500 - 4,000 = 2,600.

## Reading the page

- **Since the last close** lists each line. Press a line with entries to see the time, what it was and who.
- After today's close the list is named **After today's close**. Those entries are **"Counted by the next close."**
- The top line says **"Not closed yet today"** or **"Closed {time} by {who}: {difference}"**.

## Common problems

- **"Not known before the first close: type the float when you close the day."** Close the day once. See [Close the day](close-the-day.md).
- **"Yesterday was not closed. The next close covers it."**
- **The figure is not what you count.** Look for a payment not recorded on its order, cash paid out not recorded, or cash taken and not recorded.
- **"The cash figures could not be read. Refresh the page to try again."**
- **"The cash figures can't be shown right now."** On the Dashboard card.
- **"The cash close is not available yet. It arrives with the next update of this shop's data."**
