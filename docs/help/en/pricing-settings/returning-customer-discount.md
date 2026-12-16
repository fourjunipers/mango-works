---
title: Set up the returning-customer discount
summary: Give customers who have rented before an automatic percentage off their rentals.
roles: [owner, manager]
keywords: [returning customer, repeat customer, loyalty discount, regular customer, automatic discount, ส่วนลดลูกค้าเก่า, ลูกค้าประจำ, ส่วนลดอัตโนมัติ]
screens: [/[tenant]/settings/pricing, /[tenant]/products/[id], /[tenant]/new-order, /[tenant]/orders/[id]]
updated: 2026-12-16
---

# Set up the returning-customer discount

The returning-customer discount is taken off rentals automatically for a customer who has rented here before. It is taken off vehicles and rental gear priced by rental length or by a flat fee per period. It isn't taken off items for sale, services, or anything with a fixed price, and it isn't stopped by the **Accept coupons** switch.

For example, at 10% off, a scooter rental of 900 baht for 3 days comes to 810 baht. A rain poncho you sell as an item for sale keeps its full price.

Who can do this: owners and managers.

## Steps

1. Open **Shop settings** and choose **Pricing and tax**.
2. Under **Returning-customer discount**, tick **Give returning customers a discount**.
3. Type the **Percentage off**, such as 10 or 12.5.
4. Type the **Completed rentals needed**: how many rentals at this shop make a customer "returning". Usually 1.
5. Press **Save pricing settings**. **Saved** appears.

Untick the box to switch it off. The percentage is kept for next time.

## Who counts as returning

A customer counts as returning once they have the **Completed rentals needed** at your shop. Each of their orders counts once when at least one vehicle on it has been returned; an order with two vehicles counts as one. Cancelled orders don't count, and neither does rental gear on its own. Customers are matched by the customer on the order, so add the customer when you make the order.

## On an order

- On **New order**, when the customer is returning, the totals say **"Includes the returning-customer discount"**. It is already in the total, not taken off again.
- Online bookings get it the same way, from the customer's own past rentals.
- **The discount is decided when the order is booked, and stays as it was.** If the order's dates change or a rental is cancelled later, the order keeps the discount it was booked with. A customer who becomes returning after booking doesn't get it added to that order, only to their next one.
- While an order is still a draft, it is decided again each time the draft's price is worked out. A coupon already on the draft that can't be combined with this discount comes off when you change the dates or cancel a rental only if the discount now takes more off; if the two take the same, the coupon stays.
- Products added to a booked order later are charged without it.

## With seasons and coupons

The discount is taken after seasonal prices. Each coupon then decides whether it can be combined with this discount ("Can be combined with the returning-customer discount"). If not, the customer gets whichever of the two takes more off. See [Create a coupon](../coupons/create-a-coupon.md).

## Try it

Tick **Returning customer** in **Check a price** on any product's Pricing tab, or on the **Price check** tab. See [Check a price](../products/check-a-price.md). While the discount is off, the tick says "The shop’s returning-customer discount is off (Settings › Pricing and tax)."

## Common problems

- **"This order already has the returning-customer discount, and this coupon can't be combined with it. The order keeps the returning-customer discount."** Shown when you put such a coupon on a booked order. See the coupon's **Can be combined with the returning-customer discount**.

- **"Enter the percentage to switch the discount on."**
- **"Enter a percentage such as 10 or 12.5. Use a dot for decimals, not a comma."**
- **"Enter a percentage above 0."**
- **"At most 100%."**
- **"Enter a whole number from 1 to 1,000."** Check **Completed rentals needed**.
- **"Couldn't save. Please try again."** Reload the page and try again.

For how to type numbers, see [Typing amounts, percentages and other numbers](../general/typing-numbers.md).
