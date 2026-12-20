---
title: Edit a recorded return time
summary: Correct the time a rental was recorded as returned, and see how the late charge changes.
roles: [owner, manager, staff]
keywords: [edit return time, change return time, wrong return time, correct return, fix return time, แก้เวลาคืนรถ, แก้ไขเวลาคืนรถ, เวลาคืนผิด]
screens: [/[tenant]/orders/[id], /[tenant]/settings/orders]
updated: 2026-12-20
---

# Edit a recorded return time

When a vehicle was recorded as returned at the wrong time, **Edit return time** puts the right time on the rental. The late charge is worked out again for the new time, and you see **Difference to what was charged** before you save. A reason is required, and the order's History shows **Return time edited**.

Who can do this: owners and managers always. Staff only when **Edit a recorded return time** is on in **Shop settings** › **Orders** › **Staff permissions** (it starts on). Without it the button isn't there.

To change only the late charge and keep the return time, use [Change a late charge](change-a-late-charge.md).

## Steps

1. Open the order. On the returned rental press **Edit return time**.
2. Set **Returned at** to the right time.
3. Type **Why it is changed**. It is needed.
4. Read the box. It says whether the new time is **On time** or **Late**, and shows the **Late charge** and the **Difference to what was charged**.
   - **Waive the late charge** and **Why it is waived**: a late return only, for staff with **Waive a late-return charge** or **Change a price** on.
   - **Change the late charge**, **New late charge** and **Why it is changed**: with **Change a price** on, as in [Return a rental](return-a-rental.md).
5. Press **Save the return time**.

If a late charge already had money paid on it, the charge stays and a difference is stored beside it, as in [Change a late charge](change-a-late-charge.md).

## Common problems

A refusal shows inside the dialog.

- **"The shop's staff permissions don't allow editing a return time."** Ask an owner or manager.
- **"This rental hasn't been returned."** Return it first.
- **"This was an early return: undo it and return it again to change the time."**
- **"That time is in the future."** and **"That time is before the pickup."**
- **"A pickup or return time isn't on the shop's time step. Pick it again from the list."**
- **"A late charge of 0 takes the charge away: type a reason."**
- **"A price can only be lowered here: type no more than the line comes to now."**
- **"Money was paid on the old charge: a difference is needed. Reload and try again."**
- **"The price changed after it was shown: a price, season, coupon or setting changed meanwhile. Nothing was saved: check the new price and confirm again."**
- **"Someone else was changing this order. Nothing was saved: try again."**
- **"Your role or the shop's staff permissions don't allow this."**
