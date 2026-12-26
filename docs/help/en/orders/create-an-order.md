---
title: Create an order
summary: Make an order at the counter or on the phone with New order: add the customer and the vehicles, check the price, then reserve it, hold it or save it as a draft.
roles: [owner, manager, staff]
keywords: [new order, create order, make a booking, walk-in, counter order, reserve, hold, save as draft, add customer, apply dates to all, price again, สร้างออเดอร์, ออเดอร์ใหม่, จอง, กันรถไว้, บันทึกเป็นแบบร่าง, เพิ่มลูกค้า, ลูกค้าหน้าร้าน]
screens: [/[tenant]/new-order]
updated: 2026-12-25
---

# Create an order

**New order** is one page for the whole order: the customer, every vehicle, piece of gear or service, the dates of each, and the price. Nothing is saved until you press **Reserve**, **Hold until {time}** or **Save as draft**. The page says **Not saved** at the top, and shows **Counter** as where the order came from.

Open it from the **New order** tab, or press **New order** at the top of the Orders list.

Who can do this: owners, managers and staff. Mechanics and drivers use the [price check](../price-check/price-check.md) instead.

## Steps

1. Under the title, choose the **Pickup and return place**. The vehicles you can name and the free counts follow the place you choose.
2. Find the customer: type at least 2 letters of a name, phone or email under **Find a customer** and press the person. For someone new, press **Add a new customer**, fill in **Name** (needed), **Phone** and **Email**, and press **Save customer**. If that phone or email is already saved, choose **Use {name}**, **Use {name} and add these details** or **Add as a new customer** (see [Add or edit a customer](../customers/add-or-edit-a-customer.md)). Archived customers are not in the search. A customer marked [Do not rent](../customers/do-not-rent.md) shows a warning with the reason: **"This is a warning. You can still make the order."** **Change** picks someone else. You can leave the customer out and add one later, but **"A customer is needed to reserve."**
3. Under **Lines**, type in **Search to add products** and press a product. Vehicles, gear and services are offered, each with **{count} free** for the dates of the first line, green when there are some and red at 0 (a service says **Service**). What is on this order already is taken off.
4. A new line starts with the first line's dates. If there is no line yet, pickup is the next time on the shop's time step after now, and return is the same time the next day. Change the **Pickup** and **Return** of any line. Times are listed on the shop's time step ([Set up how orders run](../shop-settings/order-settings.md)) by the place's clock. **Apply these dates to all** on the first line copies its dates to every line.
5. For a vehicle line, leave it on **Any free vehicle**, or press that and choose a plate from the list. A grey bike is not free for your dates, and says why. A vehicle line is one vehicle: add the product again for a second one. For gear, type a **Quantity**. Gear and services you add go **With** the last vehicle line; change it to another vehicle, or to **On its own**. A line may say "Next pickup of this bike: Tuesday 09:00.": it goes out again soon after this return. You can go on.
6. Each line says how many are free for its own dates, the order's other lines taken off (see **When too few are free** below).
7. To take a line off, press the X beside its price (**Remove {name}**).
8. Optional: type **Notes**, seen by staff only.
9. Check the price (see below), then press the button you need.

## The price

The price is worked out for you, and again each time something changes. Each line shows what it comes to. **Totals** shows **Total**, **Net**, the VAT, and the **Security deposit, not in the total or what is due**. For a returning customer it says **"Includes the returning-customer discount"**. When the order has more than one charge to pay, such as the later months of a long rental, **What is due when** lists **At booking** and each later month with its due date.

New order doesn't use the shop's booking rules (opening hours, notice or minimum days), so any dates can be booked.

Staff who may change a price (owners and managers always, staff when the shop allows it) can press the price under a line, for example **3 days × 250**, or the pencil beside it (**Change price**). Type the price for one day, or for one month on a monthly rental, and press Enter: the line's total is worked out from it. Esc leaves the price as it was. **List price {price}** stays beside it, and **Undo the change** takes the new price off. The price typed stays when you change the dates. The price may be lower or higher than the list price. Only a slip of the finger is stopped: **"That is more than eleven times the price. At most {price}."**

A price that doesn't divide evenly is shown rounded: 700 for 3 days shows 233.33 a day, and the line stays 700 until you type another price. Type 233 and the line is 699.

While a price is being worked out the figures are dimmed and the three buttons wait. If the price can't be worked out, **Price again** asks once more.

## When too few are free

The line turns red and says why: **"None free for these dates."** and which order has the vehicle until when, or that it is in repair. If you chose a plate that is taken, or that another line of this order has for the same time, the plate turns grey and says why: press it and choose another one. An order that is only held is named with the time its hold runs out. The line is counted again every 30 seconds, so **Reserve** comes back by itself when a vehicle is free.

- **Allow overbooking** off: **Reserve** and **Hold until {time}** are grey until you change the dates or the product. You can still save a draft.
- **Allow overbooking** on: the button reads **Reserve, {count} short**. After saving, the order says **"Still {count} short."** in red until it has its vehicle: set one with **Assign a bike**.

The count helps you choose. The vehicles are taken only when you press the button, so a colleague can still be first: then the page says which order was.

## What each button does

- **Reserve**: the order is booked and the vehicles are taken for those dates. It needs a customer. Pick up later from the order page.
- **Hold until {time}**: the vehicles are kept for the shop's hold length, and the order says **"Held until {time}. Then the bikes are free again and this becomes a draft."** Press **Confirm** on the order before then. If the time ran out, **Reserve** it again.
- **Save as draft**: the lines and prices are saved but nothing is kept for you, not even a plate you chose. The order page shows how many are free now for each line. **Reserve** it from the order page when you are ready.

After saving, the order page opens. See [Take a payment on an order](take-a-payment.md) next.

## Common problems

- **"A customer is needed for this."** Choose or add a customer to reserve.
- **"That vehicle is already booked for these dates."** Choose another vehicle or other dates.
- **"Nothing of this product is free for these dates."** Pick other dates. If the shop has **Allow overbooking** on (see [Set your booking rules](../booking-rules/set-booking-rules.md)), a line with no vehicle free is saved anyway, short of a vehicle: the order shows **Short**, and a vehicle must be assigned before pickup.
- **"This vehicle is booked from {from} to {to} (order #{number})."** The booking in the way: open it to see it.
- **"The same vehicle can't be on this order twice at the same time."**
- **"Each return must be after its pickup."**
- **"A pickup or return time isn't on the shop's time step. Pick it again from the list."**
- **"A product on this order has no price yet. Set its price first."** Ask an owner or manager.
- **"That is more than eleven times the price. Check the number."**
- **"This price was {was}; the rental is now {now}."** You typed a price per day and the new dates make it a monthly rental, or the other way round. The message names the line: press its price to type the new one, or press **Undo the change**.
- **"Changing the price needs the permission to change prices. Choose one of the shop's options, or ask a manager."**
- **"The price changed after it was shown: a price, season, coupon or setting changed meanwhile. Nothing was saved: check the new price and confirm again."** The price is worked out again: check it, then press the button again.
- **"The shop's charge settings changed while this was being priced. Nothing was saved: try again to price it by the new settings."**
- **"Too many lines on one order (200 at most)."**
- **"That customer no longer exists."**
- **"Check the phone and email."** or **"The customer couldn't be saved. Try again."** when adding a customer.
- **"Someone else was changing this order. Nothing was saved: try again."**
- **"No answer came back (the connection dropped). It may have been saved: check before sending it again. Your entries are kept."** Look in the Orders list before pressing the button again.
- **"The shop's system couldn't do this. Nothing was changed; your entries are kept. Try again, and tell a manager if it happens again."**
- **"Your role or the shop's staff permissions don't allow this."**
