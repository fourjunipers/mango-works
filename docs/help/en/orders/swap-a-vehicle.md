---
title: Swap a vehicle or change the bike
summary: Give a customer another vehicle while the rental is out (Swap vehicle), or choose which bike a booked rental gets before pickup (press its plate).
roles: [owner, manager, staff]
keywords: [swap vehicle, change bike, change vehicle, replace bike, breakdown, bike broke down, new vehicle, assign bike, change plate, price difference, typed price, special price, เปลี่ยนรถ, รถเสีย, เปลี่ยนคัน, เปลี่ยนทะเบียน, ส่วนต่างราคา]
screens: [/[tenant]/orders/[id]]
updated: 2026-12-25
---

# Swap a vehicle or change the bike

A rental line lets you change the vehicle in two ways, at different times:

- **Swap vehicle**: the rental is **Out** and the customer gets another vehicle from now on (a breakdown, or a different model). The rest of the rental is priced again, so there can be a difference to pay or to give back.
- **The plate** on the line, or **Assign a bike**: the rental is not picked up yet and you choose which bike it gets, among free bikes of the same model. No money moves.

Who can do this: owners, managers and staff. In **Swap vehicle**, the **Manual amount** choice needs the staff permission **Change a price**, and the choice **Refund it to the customer** needs **Refund money** (Shop settings › Orders, [Order settings](../shop-settings/order-settings.md)). Owners and managers always have both.

## Swap vehicle

1. Open the order and find the vehicle that is out.
2. Press **Swap vehicle**. It is offered on a vehicle rental that is **Out**. If the rental is **Overdue** the button is grey and says "Overdue: return it first".
3. Under **Swap to**, pick the new vehicle (name and plate). The list shows vehicles free at the same location until the return, of the same model or another.
4. Two sets of fields open, each with its vehicle's name and plate:
   - **Coming back**: the **Odometer** and **Fuel** of the vehicle the customer brings back.
   - **Going out**: the **Odometer** and **Fuel** of the new vehicle. Pick another vehicle and these start empty again.
   - If you can't read an odometer, tick **No reading** and type why. Fuel can be left. Nothing is charged for either.
5. If the shop allows more than one way, pick **How the new vehicle is charged**: **Remainder of the period**, **Prorated difference**, **No extra charge** or **Manual amount**. For **Manual amount**, type **Extra the customer pays** and **Why**; both are needed.
6. If the shop allows more than one, pick **If the new vehicle costs less**: **Keep it as credit on the order**, **Refund it to the customer** or **No charge: the shop keeps it**.
7. Tick **Put the old vehicle into repair (breakdown)** if it is broken.
8. Read the price: **New vehicle, rest of the period**, **Unused part of the old vehicle** and **Swap charge**. A long rental also shows the later months priced again, and a **Total**. Press **Swap**. The History shows **Vehicle swapped**.

If a reading is lower than that vehicle's current one, the dialog asks **"Are you sure? {typed} is lower than the current reading ({current})."** beside it. Check the number, tick **Yes, this reading is right** and press **Swap** again.

The swap is made at the moment the price was worked out, which is now. If you confirm more than 30 minutes later, the dialog asks you to press **Price again** first. The ways the shop offers, and the one picked first, are set in Shop settings › Orders under **Swapping a vehicle mid-rental**.

**A price you typed stays with its own vehicle.** If somebody typed a price for the old vehicle and the new one is another model, the new vehicle takes its list price, and the dialog says so: "The price typed for the Honda Click, ฿220 a day, is not carried. Honda CB500X: list price ฿1,100 a day." With **No extra charge** or **Manual amount** it says only that the typed price is not carried. A coupon or the returning-customer discount goes on as your shop has set it. Another vehicle of the same model keeps the typed price.

When the new vehicle costs the same, the dialog says **"Same price: only the vehicle changes. Nothing is charged or credited."** When nothing is left to charge on the rental, it says that the swap costs nothing now and that the option sets what later days cost.

### The deposit

A swap never moves deposit money. If the new vehicle's deposit is higher or lower, the dialog says so: **"The new vehicle's deposit is {amount} higher. Take the top-up from the deposit card; it is never charged here."** or **"The new vehicle's deposit is {amount} lower. Nothing is moved."** The **Security deposit** box doesn't show a top-up line or a **Take top-up** button today: note the amount and ask an owner or manager how the shop collects it. See [Take, give back or keep a security deposit](security-deposit.md).

## Change bike

1. Open the order and find the rental. It must be **Held** or **Reserved**, and a vehicle (a **Draft** holds no bike).
2. Press the plate on that line. A line without a bike says **Assign a bike** instead.
3. The window **Bike for {name}** lists every bike of this model at this place. The free ones come first. The others are grey and say why: which order has the bike and until when, that it is out and when it is due back (**late** in red if that time has passed), or that it is **in the workshop**. Press the order number to open that order.
4. Looking for one bike? Type part of its plate in **Search by plate**. Spaces and dashes don't matter.
5. Press the bike you want. It is on the order at once and the window closes. The History shows **Vehicle assigned**. The same model costs the same: nothing is charged or credited.

The bike that is on the order now has a tick. When the rental has no bike yet, **The best free one** stands on top and lets the system choose.

On **New order** you choose a plate from the same list, for the dates you typed.

## Common problems

- **"No other vehicle is free at this location until the return."** There is no vehicle to swap to.
- **"None is free for these dates."** Every bike of this model at this place is taken. The grey rows say by what.
- **"{plate} is no longer in the fleet. Choose another."** The order's bike was marked lost, sold or retired. Press a free one.
- **"Somebody was faster. Choose another bike."** A colleague took that bike a moment ago. The list is up to date again and shows which order has it.
- **"No answer came back. Press the bike again: that does no harm."** The connection dropped. Press the same bike again.
- **"This vehicle is booked from {from} to {to} (order #{number})."** Another booking holds it. Pick another one.
- **"That vehicle isn't active (in repair, or not in the fleet)."** and **"That vehicle was sold, retired or marked lost."** Pick another vehicle.
- **"That vehicle is being changed by someone else. Try again."**
- **"The rental is overdue: return it first."** Return the rental first: see [Return a rental](return-a-rental.md).
- **"This time is the start of a new rental period. Set the swap time at least one minute later."** The swap is made at the current time: try again a minute later.
- **"Changing the price needs the permission to change prices. Choose one of the shop's options, or ask a manager."**
- **"This price was worked out more than 30 minutes ago, so it may be out of date. Nothing was saved: press Price again to work it out for now, then confirm."**
- **"The price changed after it was shown: a price, season, coupon or setting changed meanwhile. Nothing was saved: check the new price and confirm again."**
- **"The charges changed since they were priced. Reload and try again."**
- **"A vehicle can't be assigned to this rental now."** The rental is not **Held** or **Reserved** any more. Reload the order.
- **"Someone else was changing this order. Nothing was saved: try again."**
- **"Your role or the shop's staff permissions don't allow this."** Ask an owner or manager.
