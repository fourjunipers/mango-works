---
title: Limit how many times one customer can use a coupon
summary: Set "Uses per customer" so each customer can use a coupon only so many times.
roles: [owner, manager]
keywords: [uses per customer, coupon limit, once per customer, one use each, coupon used up, จำนวนครั้งต่อลูกค้า, คูปองใช้ได้ครั้งเดียว, จำกัดการใช้คูปอง]
screens: [/[tenant]/settings/coupons/new, /[tenant]/settings/coupons/[id], /[tenant]/new-order]
updated: 2026-12-05
---

# Limit how many times one customer can use a coupon

**Uses per customer** says how many bookings one customer can use a coupon on, such as 1 for a welcome code. It is counted from the customer's own bookings at your shop. A cancelled booking gives its use back. Leave it empty for no limit.

A booking with no customer can't use a coupon that has this limit, because there is nobody to count. Add the customer to the order first.

**Total uses** is a different limit: how many bookings can use the coupon, in all.

Who can do this: owners and managers.

## Steps

1. Open **Shop settings** and choose **Coupons**.
2. Open the coupon, or press **New coupon**.
3. Under **Limits**, type the **Uses per customer**: a whole number from 1. Leave it empty for no limit.
4. Save the coupon.

The coupon's History says who changed the limit, such as **"{who} set the uses per customer of {code} to {uses}"**.

## Common problems

- **"Enter a whole number from 1, or leave it empty for no limit."** Check **Uses per customer**.
- **"Not applied: this customer has used this coupon as many times as it allows."** Shown on New order and in the price check. The customer has used up their uses. A cancelled booking gives its use back.
- **"A customer is needed for this."** Shown when the order has no customer. Add the customer, then use the coupon.

See also [Create a coupon](create-a-coupon.md) and [Why a coupon wasn't applied](coupon-not-applied.md).
