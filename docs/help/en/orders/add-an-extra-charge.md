---
title: Add an extra charge
summary: Charge a customer for damage, a lost item, fuel or cleaning on a vehicle that is out or came back, keep it from the deposit, or remove it.
roles: [owner, manager, staff, mechanic]
keywords: [extra charge, add a charge, damage, lost item, fuel, cleaning, other charge, remove charge, keep from deposit, bike card, ค่าใช้จ่ายเพิ่มเติม, เพิ่มค่าใช้จ่าย, ความเสียหาย, ของหาย, ค่าน้ำมัน, ค่าทำความสะอาด, นำค่าใช้จ่ายออก, หักจากเงินมัดจำ]
screens: [/[tenant]/orders/[id], /[tenant]/maintenance/units/[id]]
updated: 2026-12-25
---

# Add an extra charge

An extra charge adds money to what the customer owes, for a vehicle that is out or came back: **Damage**, **Lost item**, **Fuel**, **Cleaning** or **Other**. You always type the amount: there is no price list. A note is needed for **Other**. No VAT is added for now.

## Who can do this

- **On the order:** owners, managers and staff.
- **On the bike card in Maintenance:** owners, managers, staff and mechanics.
- **Removing a charge:** owners, managers and staff.

## Steps

### Add it on the order

1. Open the order. In the **Charges** box press **Add a charge**. The button is there while a vehicle of the order is out or has come back.
2. Under **Which vehicle** choose the vehicle. Each shows **Out now, since {from}**, or the dates it was out.
3. Under **What for** choose the reason.
4. Type the **Amount ({currency})**.
5. Type a **Note (optional)**. For **Other** it is **Note (needed for Other)**.
6. Press **Save charge**. Pressing Enter does not save.

The charge is listed under **Charges** with the plate, your note and who added it. Take the money with **Take payment** (see [Take a payment on an order](take-a-payment.md)).

### Add it from the bike card

1. Open the vehicle's card (see [Use the bike card](../maintenance/use-the-bike-card.md)) and press **Add a charge**, under the other buttons.
2. Check the line at the top: **Out now, since {time}** or **Came back {time}**. The charge goes to the rental that has the vehicle now. If nobody has it, it goes to the rental that had it last.
3. Choose **What for**, type the amount and the note, and press **Save charge**.
4. The sheet says **Saved**. It shows no order, customer or total.

If the vehicle changed hands after you opened the sheet, nothing is saved. It says **"This vehicle changed hands after you opened this. Nothing was saved. Look at the new time below: save again only if the charge is for that rental. If it was for the rental before, ask the staff."** What you typed stays. Check the new time before you press **Save charge** again.

A sold or retired vehicle has no **Add a charge** button on its card. Add the charge on the order.

### Keep it from the deposit

When a deposit is held and the charge is not paid, the charge has **Keep it from the deposit**.

1. Press it. The **Security deposit** dialog opens with **Keep it (in part or whole)** chosen. The **Amount** starts at what is still open on the charge, or at what is left of the deposit if that is less.
2. Press **Keep**.

Kept money pays the oldest open charge first. When an older charge is still open, the dialog says **"Kept money pays the oldest open charge first."**

If the deposit is bigger than what you will keep, give the rest back first: press **Keep it from the deposit**, choose **Give it back**, type the rest and press **Give back**. Then press **Keep it from the deposit** again and keep. After part of a deposit is kept, the box shows **Kept {date}** and has no **Give back or keep** button. See [Take, give back or keep a security deposit](security-deposit.md).

### Remove a charge

1. In the **Charges** box press **Remove this charge** on the charge.
2. Answer **Why is it removed?** and press **Remove charge**.

The customer no longer owes it. It stays on the order as **Removed**, with your name and the reason.

You can remove a charge only while no money is on it. Otherwise it says **"Money is on this charge. To remove it, an owner or a manager gives the money back first."** See [Refund what was paid too much, or keep it](refund-or-write-off-credit.md).

## Common problems

- **"No answer came back. The charge may have been saved: look at the order. Pressing again never adds it twice."** Look at **Charges** on the order first.
- **"No answer came back. The charge may have been saved. Press again to be sure: it is never added twice."** Seen on the bike card.
- **"Your first press was saved, with what was typed then: look at the order. For another charge, close this and start again."**
- **"Write in the note what the charge is for. Nothing was saved."**
- **"The amount must be above 0 and at most {max}. Nothing was saved."**
- **"This vehicle isn't out and hasn't come back from a rental, so there is nobody to charge. Nothing was saved."**
- **"This vehicle's last rental is closed. Ask an owner or a manager. Nothing was saved."** Seen on the bike card when that order is archived or canceled.
- **"This vehicle hasn't been picked up, so nothing can be charged for it. Nothing was saved."**
- **"The order is archived: unarchive it first."**
- **"Money is on this charge, so it wasn't removed. An owner or a manager must give the money back first."**
- **"We couldn't look up whether the vehicle is out. Nothing was sent."** Press **Try again**.
