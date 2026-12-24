---
title: Swap a vehicle or change the bike
summary: Give a customer another vehicle while the rental is out (Swap vehicle), or choose which bike a booked rental gets before pickup (Change bike).
roles: [owner, manager, staff]
keywords: [swap vehicle, change bike, change vehicle, replace bike, breakdown, bike broke down, new vehicle, assign bike, change plate, price difference, เปลี่ยนรถ, รถเสีย, เปลี่ยนคัน, เปลี่ยนทะเบียน, ส่วนต่างราคา]
screens: [/[tenant]/orders/[id]]
updated: 2026-12-23
---

# Swap a vehicle or change the bike

Two buttons on a rental line change the vehicle, at different times:

- **Swap vehicle**: the rental is **Out** and the customer gets another vehicle from now on (a breakdown, or a different model). The rest of the rental is priced again, so there can be a difference to pay or to give back.
- **Change bike**: the rental is not picked up yet and you choose which bike it gets, among free bikes of the same model. No money moves.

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

When the new vehicle costs the same, the dialog says **"Same price: only the vehicle changes. Nothing is charged or credited."** When nothing is left to charge on the rental, it says that the swap costs nothing now and that the option sets what later days cost.

### The deposit

A swap never moves deposit money. If the new vehicle's deposit is higher or lower, the dialog says so: **"The new vehicle's deposit is {amount} higher. Take the top-up from the deposit card; it is never charged here."** or **"The new vehicle's deposit is {amount} lower. Nothing is moved."** The **Security deposit** box doesn't show a top-up line or a **Take top-up** button today: note the amount and ask an owner or manager how the shop collects it. See [Take, give back or keep a security deposit](security-deposit.md).

## Change bike

1. Open the order and find the rental. It must be **Held** or **Reserved**, and a vehicle (a **Draft** holds no bike).
2. Press **Change bike**. The dialog **Bike for {name}** shows **Now: {plate}**, or **No bike yet: the rental is short of one.**
3. Under **Give it**, pick one of the free bikes by its plate. When the rental is short of a bike, **The best free one** is offered too.
4. Press **Set bike**. The dialog says **"The same model costs the same: nothing is charged or credited."** The History shows **Vehicle assigned**.

## Common problems

- **"No other vehicle is free at this location until the return."** There is no vehicle to swap to.
- **"No other bike of this model is free at this place for these dates."** **Change bike** has no free bike to offer.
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
