---
title: Record road tax, insurance or an inspection
summary: Add a renewal record to a vehicle so its road tax, insurance or inspection expiry shows and reminders work.
roles: [owner, manager, staff, mechanic]
keywords: [road tax, insurance, compulsory insurance, voluntary insurance, inspection, renewal, expiry, policy number, receipt, tax disc, ภาษีรถ, ภาษีและประกัน, พ.ร.บ., ประกันภาคบังคับ, ประกันภาคสมัครใจ, ตรวจสภาพรถ, ต่อภาษี]
screens: [/[tenant]/fleet/units/[id], /[tenant]/dashboard]
updated: 2026-12-25
---

# Record road tax, insurance or an inspection

Each vehicle's page has a **Tax and insurance** section. It always shows **Road tax expires** and **Insurance expires** ("No record" until you add one), and also **Voluntary insurance expires** and **Inspection expires** once the vehicle has a record of that kind. "The dates come from the latest record of each kind." So a renewal is recorded as a new record, and the old ones stay in the history.

Who can do this: owners, managers, staff and mechanics. Drivers see the dates but can't add records. Only owners and managers can delete a record.

## Steps

1. Open the vehicle's page and scroll to **Tax and insurance**.
2. Under **Add or renew**, choose the **Kind**: **Road tax**, **Insurance (compulsory)**, **Insurance (voluntary)** or **Inspection**.
3. Fill in **Provider**, **Policy or receipt number** and **Start date** if you have them.
4. Fill in the **Expiry date** (required).
5. Press **Add record**.

A sold or retired vehicle has no **Add or renew** form.

The system also notes who recorded it.

Each kind now shows its expiry date. When the expiry is within your reminder days, or past, it also says "Expires in N days", "Expires today" or "Expired N days ago". Tap the record count ("1 record", or for example "All 3 records") to see the history, latest expiry first. Each record there shows its provider and its number.

When a vehicle's tax or insurance has expired, or expires during the rental, the **Pick up** dialog says so under **Before handing over**. It is a warning: you can still hand over the vehicle.

The dashboard reminds you before each expiry: see [Set tax and insurance reminders](../shop-settings/tax-and-insurance-reminders.md).

## Correct a record or add a new period?

- A new period (you renewed): use **Add or renew**. The old record stays in the history.
- A mistake in a record already saved: use **Correct**. It changes that record.

## Correct a mistake

Owners, managers, staff and mechanics can correct a record, also on a sold or retired vehicle.

1. Open the vehicle's page, go to **Tax and insurance** and open the history ("1 record", or for example "All 3 records").
2. On the record, press **Correct**.
3. Under **Correct this record**, change the **Kind**, **Provider**, **Policy or receipt number**, **Start date** or **Expiry date**.
4. Press **Save correction**.

## Delete a record

Owners and managers: open the history, press **Delete** on the record and confirm "Delete this record?". The expiry then comes from the latest record left.

## Common problems

- The browser won't send the form without an **Expiry date**. If a date still gets through empty or wrong, the screen shows **"Enter a real date."** Check the start and expiry dates.
- **"The end must be after the start."** The expiry date is before the start date.
- **"This record couldn’t be saved. Check its type and its dates."** Choose the kind again and check both dates, then try again. Nothing was saved.
- **"This record is no longer here. Nothing was saved. Reload the page."** When correcting: someone deleted the record.
- **"This record can't be saved like this. Check its kind and dates."** When correcting.
- **"Someone else was saving at the same moment. Nothing was saved. Try again."** When correcting.
- **"No answer came back, so it may have been saved. Check before you send it again. What you typed is still here."** When correcting.
- **"This unit is no longer here. Reload the page."** The vehicle was deleted meanwhile.
- **"Couldn't save. Please try again."** Reload the page and try again.
