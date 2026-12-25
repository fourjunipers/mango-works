/**
 * Words the help articles set in bold though no screen shows them: headings
 * inside a list, warnings, examples and column names of a file. By article
 * ("en/…" or "th/…"). help-check.test.ts reads it: anything else in bold has
 * to be a word of the app.
 */
export const NOT_ON_A_SCREEN: Record<string, readonly string[]> = {
  "en/account/switch-shop-and-device.md": ["ไทย"],
  "en/booking-rules/set-booking-rules.md": ["Location: name"],
  "en/cash/collect-cash.md": [
    'Money taken to pay for something is "Cash paid out" only',
  ],
  "en/cash/past-closes.md": ["You can't change a past close."],
  "en/cash/record-cash-paid-out.md": [
    'Cash taken to pay for something is "Cash paid out" only.',
  ],
  "en/cash/what-the-drawer-figure-means.md": [
    "฿2,600",
    "The figure is not what you count.",
  ],
  "en/coupons/coupon-not-applied.md": [
    "Not applied: the rental must be at least N days.",
  ],
  "en/customers/delete-a-customer.md": [
    "An open order.",
    "A deposit or a card hold that is still held.",
    "Look at the customer first.",
  ],
  "en/customers/do-not-rent.md": ["It is a warning only. It never blocks."],
  "en/customers/merge-two-customers.md": ["Look at the customer first."],
  "en/dashboard/dashboard-sections.md": [
    "A renewal I renewed is still showing.",
    "A renewal isn't showing.",
  ],
  "en/dashboard/moto-mangos-reviews.md": [
    "The box isn't there.",
    "Not added: see why\" won't go away.",
  ],
  "en/dashboard/read-the-dashboard.md": [
    "Today 2",
    'A renewal shows under Upcoming but its date is after the "Next 7 days" range.',
    'A section says "Coming in a later update".',
    "The day looks wrong.",
    "Something you just changed isn't showing.",
  ],
  "en/dashboard/today-board.md": [
    "A pickup or return isn't on the board.",
    "A row isn't a link (mechanics and drivers).",
    'Sections still say "Coming in a later update".',
    "The shop has no location yet.",
  ],
  "en/fleet/add-a-vehicle.md": ["Odometer (mi)"],
  "en/fleet/bookings-on-a-vehicle.md": [
    "Held until …, while the customer pays",
  ],
  "en/fleet/edit-a-vehicle.md": ["Odometer (mi)"],
  "en/fleet/import-vehicles-csv.md": [
    "frame_number",
    "engine_number",
    "purchase_date",
    "purchase_price",
    "purchased_from",
  ],
  "en/fleet/mark-as-sold.md": ["Sale price (THB)"],
  "en/fleet/print-qr-stickers.md": ["Select all N listed"],
  "en/fleet/see-what-service-is-due.md": ["Odometer then (km)"],
  "en/fleet/update-odometer.md": ["Odometer (mi)"],
  "en/general/typing-numbers.md": [
    "A dot is the decimal point.",
    "A comma is allowed only between thousands",
    "Nothing else mixed in",
    "Percentages and tax rates",
    "Whole numbers",
    "Years",
  ],
  "en/maintenance/change-close-or-void-a-job.md": ["Odometer that day (km)"],
  "en/maintenance/log-a-job.md": ["Odometer that day (km)"],
  "en/maintenance/repair-a-vehicle.md": [
    "Open the vehicle.",
    "Take it off the road.",
    "Note the odometer",
    "Put it back on the road.",
    "The vehicle is still listed on the Maintenance tab.",
  ],
  "en/maintenance/use-the-maintenance-tab.md": [
    "The list is empty.",
    "I can't see the Maintenance tab.",
  ],
  "en/orders/add-an-extra-charge.md": [
    "On the order:",
    "On the bike card in Maintenance:",
    "Removing a charge:",
  ],
  "en/orders/change-a-late-charge.md": [
    "0 is a waiver.",
    "Not paid yet:",
    "Already paid:",
  ],
  "en/orders/change-rental-dates.md": [
    "Keep the special price (the same % off) for the days used.",
  ],
  "en/orders/create-an-order.md": [
    "When too few are free",
    "Security deposit, not in the total or what is due",
    "3 days × 250",
  ],
  "en/orders/find-an-order.md": [
    "An order number",
    "The order's code",
    "A customer's name",
    "A phone number",
    "A plate or gear label",
    "I searched a phone number and found nothing.",
  ],
  "en/orders/papers.md": [
    "No number under an old payment.",
    "No numbers at all.",
  ],
  "en/orders/security-deposit.md": ["At pickup:", "Not taken at pickup:"],
  "en/platform-admin/review-catalog-requests.md": ["Merge is greyed out."],
  "en/price-check/price-check.md": [
    "Too short: at least N days on this channel.",
  ],
  "en/pricing-settings/returning-customer-discount.md": [
    "The discount is decided when the order is booked, and stays as it was.",
  ],
  "en/pricing-settings/tax-profiles.md": [
    "Still named by N products: …. Move them to another tax choice on their Pricing tab first.",
  ],
  "en/products/create-gear-or-service.md": ["Cover for damage to the vehicle?"],
  "en/products/gear-out-of-service.md": ["Back in use: Helmet 3"],
  "en/products/gear-stock-and-quantity.md": [
    "N units are in repair or booked, so the quantity can't go below N.",
  ],
  "en/products/product-history.md": ["Details:", "Prices:", "Stock:"],
  "en/products/report-a-gear-problem.md": [
    "Only N in use and free. The rest are booked or already out of service.",
  ],
  "en/products/set-a-service-schedule.md": [
    "Nothing is due until a schedule is saved.",
    "Every (km)",
    "Warn before (km)",
  ],
  "en/products/vehicle-deposit.md": ["No Deposit card?"],
  "en/shop-settings/order-settings.md": [
    "Every 5 minutes",
    "Every 10 minutes",
    "Every 15 minutes",
    "Every 30 minutes",
  ],
  "en/shop-settings/set-up-fleet-care.md": ["Distance before it is due (km)"],
  "en/team/invite-someone.md": ["The link is shown only this once."],
  "en/team/what-each-role-can-do.md": [
    "Settings › Booking rules",
    "Settings › Orders",
    "Settings › Agreement",
    "Settings › File storage",
    "Settings › Fleet care",
    "A tab or page is missing.",
  ],
  "th/cash/collect-cash.md": [
    'เงินที่นำไปจ่ายค่าของหรือบริการ ให้บันทึกที่ "จ่ายเงินสดออก" เท่านั้น',
  ],
  "th/cash/past-closes.md": ["แก้การปิดยอดเก่าไม่ได้"],
  "th/cash/what-the-drawer-figure-means.md": [
    "฿2,600",
    "ยอดไม่ตรงกับเงินที่นับ",
  ],
  "th/customers/delete-a-customer.md": [
    "ออเดอร์ที่ยังไม่เสร็จ",
    "เงินมัดจำหรือวงเงินในบัตรที่ยังถืออยู่",
    "ให้ดูหน้าลูกค้าก่อน",
  ],
  "th/customers/do-not-rent.md": ["เป็นคำเตือนเท่านั้น ไม่บล็อกอะไร"],
  "th/customers/merge-two-customers.md": ["ให้ดูหน้าลูกค้าก่อน"],
  "th/dashboard/today-board.md": [
    "การรับหรือคืนรถไม่อยู่บนกระดาน",
    "แถวกดไม่ได้ (ช่างและคนขับ)",
    'บางส่วนยังขึ้นว่า "จะมาในการอัปเดตครั้งต่อไป',
    "ร้านยังไม่มีสาขา",
  ],
  "th/fleet/see-what-service-is-due.md": ["เลขไมล์ตอนนั้น (km)"],
  "th/fleet/update-odometer.md": ["เลขไมล์ (mi)"],
  "th/maintenance/change-close-or-void-a-job.md": ["เลขไมล์วันนั้น (km)"],
  "th/maintenance/log-a-job.md": ["เลขไมล์วันนั้น (km)"],
  "th/orders/add-an-extra-charge.md": [
    "ในออเดอร์:",
    "ที่การ์ดรถใน ซ่อมบำรุง:",
    "นำค่าใช้จ่ายออก:",
  ],
  "th/orders/create-an-order.md": [
    "เมื่อมีว่างไม่พอ",
    "เงินมัดจำ ไม่รวมในยอดรวมหรือยอดที่ต้องชำระ",
    "3 วัน × 250",
  ],
  "th/orders/find-an-order.md": [
    "รหัสออเดอร์",
    "ทะเบียนรถหรือป้ายกำกับอุปกรณ์",
    "ค้นหาเบอร์โทรแล้วไม่พบ",
  ],
  "th/orders/papers.md": ["ไม่มีเลขที่ใต้รายการชำระเงินเก่า", "ไม่มีเลขที่เลย"],
  "th/orders/security-deposit.md": ["ตอนรับรถ:", "ไม่ได้รับตอนรับรถ:"],
  "th/pricing-settings/returning-customer-discount.md": [
    "ส่วนลดถูกตัดสินตอนจอง และคงอยู่แบบนั้น",
  ],
  "th/products/set-a-service-schedule.md": ["ทุก (km)", "เตือนก่อน (km)"],
  "th/shop-settings/order-settings.md": [
    "ทุก 1 นาที",
    "ทุก 5 นาที",
    "ทุก 10 นาที",
    "ทุก 15 นาที",
    "ทุก 30 นาที",
  ],
  "th/shop-settings/set-up-fleet-care.md": ["ระยะทางก่อนถึงกำหนด (km)"],
  "th/team/invite-someone.md": ["ลิงก์จะแสดงเพียงครั้งเดียว"],
  "th/team/what-each-role-can-do.md": [
    "ตั้งค่า › กฎการจอง",
    "ตั้งค่า › ออเดอร์",
    "ตั้งค่า › สัญญาเช่า",
    "ตั้งค่า › ที่เก็บไฟล์",
    "ตั้งค่า › เอกสาร",
    "ตั้งค่า › ดูแลรถ",
    "ไม่เห็นแท็บหรือหน้าที่ต้องการ",
  ],
};
