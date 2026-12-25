---
title: Change a late charge
summary: Lower the late charge on a returned rental, or waive it, without changing the recorded return time.
roles: [owner, manager, staff]
keywords: [change late charge, lower late charge, waive late charge, late fee, discount late return, goodwill, late return, ลดค่าปรับ, ยกเว้นค่าปรับ, ค่าปรับคืนช้า, ค่าคืนรถช้า]
screens: [/[tenant]/orders/[id]]
updated: 2026-12-25
---

# Change a late charge

When a vehicle came back late, the order page works out a late charge from the shop's [charge rules](../pricing-settings/charge-rules.md). **Change late charge** lowers it, or takes it away, after the return was recorded. The recorded return time stays as it is.

Who can do this: owners and managers always. Staff only when the shop allows them to **Change a price** or to **Waive a late-return charge** (Settings › Orders, **Staff permissions**). Staff with only the waiving permission can take the late charge to 0 but can't type another amount: the dialog says "You can waive this late charge, but not change its amount." Mechanics and drivers can't.

## Steps

1. Open the order and find the rental that was returned late.
2. Press **Change late charge**. It is offered on a returned rental that was late by the order's grace time.
3. The dialog shows **Late charge now** and **The most it can be**. Type the **New late charge**. Where the shop adds tax on top, the amount is typed before VAT and the dialog says what it comes to with VAT.
4. Type why it is changed (optional). If the new amount is 0, a reason is needed: "A late charge of {zero} is recorded as waived. Give a reason: it is kept in the order’s history."
5. Press **Save the late charge**.

## What it can be

The most you can type is what the late time comes to with the booking's own discount, ignoring any earlier change to this late charge. So a late charge cut from ฿300 to ฿150 can later go back up to ฿300.

**0 is a waiver.** It is recorded as waived with its reason, and the order's History shows **Late charge changed**.

## An example

A bike at ฿300 a day came back one day late, so the late charge is ฿300. You agree with the customer to ฿150.

- **Not paid yet:** the ฿300 late charge is cancelled and a ฿150 one takes its place.
- **Already paid:** the ฿300 late charge stays and a difference of −฿150 is stored beside it, so the order says **Paid too much** ฿150. Then press **Refund** or **Keep the money** (see [Refund what was paid too much, or keep it](refund-or-write-off-credit.md)).

## Common problems

- **"The shop's staff permissions don't allow changing a late charge."** Ask an owner or manager, or have them allow staff to change prices or waive late charges.
- **"A late charge of 0 takes the charge away: type a reason."** Type why it is waived.
- **"A price can only be lowered here: type no more than the line comes to now."** Type no more than **The most it can be**.
- **"Nothing changed."** The amount is the one it already is.
- **"This return isn't late: there is no late charge to take or waive."** The return was on time, or inside the grace time.
- **"The late time on this return comes to 0: there is no late charge to change."** The late time is inside a day that is already paid, so there is nothing to change.
- **"This rental hasn't been returned."** Record the return first. If the return was undone, return it again.
- **"This was an early return: undo it and return it again to change the time."** An early return has no late charge.
- **"The order isn't booked (its hold may have run out), so this wasn't done."** The order was cancelled or archived.
- **"Someone else was changing this order. Nothing was saved: try again."** Reload and press **Change late charge** again.
- **"Money was paid on the old charge: a difference is needed. Reload and try again."** A payment landed while you were typing. Reload and try again.

To correct the return time itself, use **Edit return time**.
