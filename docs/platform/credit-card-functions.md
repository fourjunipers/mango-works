# Migration 20270101003740: the functions it makes again

Each starts from its newest body. The md5 is of the body (`pg_proc.prosrc`); the migration's guard compares the first one. Owner, settings and rights are unchanged.

| Function | Newest body before | md5 before | md5 after | Lines + / - | What changed |
| --- | --- | --- | --- | --- | --- |
| `platform_private.ledger_request` | 20261130000100 | `ddd41dd561f08830b0419f8d6b5b04dc` | `a6abbb4490a37f0bcf5dbb987805788a` | 1 / 1 | One more way in the list |
| `platform_private.record_refund` | 20270101003300 | `2b0facff90574325b2f25347e0e2fe80` | `af7c99710b7daeee84ee7fadde85d5ff` | 8 / 1 | A refund by `terminal` names one payment (else `invalid_request`), taken by `terminal` (else `invalid_payment`) |
| `platform_private.record_deposit` | 20270101003300 | `87f115e9dba380ae59f9f4e0d244e3f3` | `19aa5a9f9d3d05f0d8121a45a9b650d4` | 2 / 0 | `terminal` is refused (`invalid_request`) |
| `platform.sales_summary` | 20270101003000 | `4d7649258e97f4f041cbd4e73edd571c` | `f9113970878a390e6fce1f6e005c4d08` | 2 / 1 | One more way to filter by |
| `platform.sales_rows` | 20270101003030 | `d788e05f8a686e097b1fe9b28ba793d6` | `b0793780f760ea9696a578a9a8eff89c` | 2 / 1 | One more way to filter by |

Beside them, on `platform.payments`: `payments_method_check` takes `terminal`; the new `payments_terminal_check` refuses it on every deposit row. Unchanged and read only: `ledger_staff_request()` (staff still can't record `card` or `promptpay`), `cash_moves()` (counts `cash` alone), `sales_moves()`.
