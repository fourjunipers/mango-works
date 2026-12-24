# Migration 20270101003300: the functions it makes again

Each starts from its newest body. The md5 is of the body (`pg_proc.prosrc`); the migration's guard compares the first one. Owner, settings and rights are unchanged.

| Function | Newest body before | md5 before | md5 after | Lines + / - | What changed |
| --- | --- | --- | --- | --- | --- |
| `platform_private.replace_charges` | 20270101002950 | `044004f9af5994414a76fe2b47bd38f5` | `4b6a14421b28e9636069ccace2feddd4` | 19 / 0 | A sixth parameter, `p_partial` (dropped and made again); a live difference not named is `charges_changed` |
| `platform.swap_rental_unit` | 20270101002600 | `85c8b88e9b7f33e15ea8a5c780be1f96` | `7e216e79b393627b7a6d82397b59d335` | 5 / 2 | Passes `p_partial => true` in its two calls |
| `platform_private.record_refund` | 20270101003210 | `dfaad2ef0812d06fe5e32b70bd6ef360` | `2b0facff90574325b2f25347e0e2fe80` | 12 / 1 | Archived order: refused to staff, unarchived for the server |
| `platform_private.record_deposit` | 20261130000100 | `4339c41333ff8bf8892b6782cc48f0d8` | `87f115e9dba380ae59f9f4e0d244e3f3` | 40 / 5 | The same, and a hold that has run out |
| `platform_private.record_payment` | 20261130000100 | `d389f061162bc59803ccc54fb224e138` | `c42b4a3faf2fb2ada3bbdf484743dc7b` | 29 / 2 | A hold that has run out |
| `platform_private.ledger_repeat` | 20261130000100 | `f8430fd07c949dcb5474c129df2402cc` | `151c91fa1d6cdbc40a726de8dc217e27` | 28 / 1 | Compares amount, method and deposit |
| `platform.order_view` | 20270101001000 | `10e2f113c8137c711e63408ee3510867` | `ac35a62ca7bd3ac4cef8d46a661701eb` | 1 / 0 | Gives `money_after_hold_at` |
| `platform.close_cash` | 20270101001900 | `6f9d273afd6bf9f379ad75544154d693` | `5ee7ce5c77114f7fc889e61b4db3cce0` | 22 / 0 | A lower opening float needs a note |
| `platform.canceled_orders_holding` | new | | `e52602bc798e1ce54e7a60731595072b` | 108 | The canceled orders that still hold money |
