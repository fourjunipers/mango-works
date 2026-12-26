---
title: See all papers and send them to the bookkeeper
summary: The Papers page lists every tax invoice, receipt, credit note and deposit slip, missing ones first, with a CSV file.
roles: [owner, manager]
keywords: [papers, tax invoices, bookkeeper, accountant, csv, missing paper, list of invoices, เอกสาร, ใบกำกับภาษี, นักบัญชี, ดาวน์โหลด]
screens: [/[tenant]/papers]
updated: 2026-12-26
---

# See all papers and send them to the bookkeeper

## Who can do this

Owners and managers.

## Steps

1. Open **Papers** in the menu. On a phone it is on **You and this device**.
2. Papers that are missing stand first. Press **Make paper**. Under them are refunds somebody should look at: the VAT on the paper follows the invoice, not what was given back.
3. Choose **Kind**, **From** and **To**, then press **Show these**.
4. Press **Download CSV** for the bookkeeper's file.

## What is in the file

- One row for each paper of the days you chose, oldest first.
- **Sales** and **Deposits** have a column each. Money given back has a minus.
- A canceled paper keeps its number and has no amounts.
- An [invoice](make-an-invoice.md) has no amounts either: it asks for money and is no sale.
- The part of a deposit that you kept is a sale, and is taken off under **Deposits**.
- For the same days, **Sales** comes to the total of the Sales page, when no paper is missing. These have no paper, so only the Sales page counts them:
  - payments from before papers were switched on
  - Moto Mangos' orders
  - orders where the customer withholds tax.

## Common problems

- **"Papers are not switched on. Payments get no paper number yet."** The owner switches them on. See [Set up your shop's papers](../shop-settings/papers.md).
