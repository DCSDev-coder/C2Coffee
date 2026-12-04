# Runtime payload verification

Inputs were the user's two Docker exports under `updates/reports-api-20261204`, not an assumed source checkout.

Verified locally:

- Both payload files parse with TypeScript's JavaScript parser and pass `node --check`.
- Prefix and suffix outside each selected GET handler match the exported runtime file exactly.
- All module imports match the exported runtime file exactly.
- Neither the local-only inventory partial-refund release calls nor the local-only category reorder route are included.
- The payload was staged into an isolated copy of the API's compiled dependency tree. Its actual registered report handlers were invoked against the database in a read-only transaction; no API server or scheduled jobs were started.

| Filter scenario | Finance sales RM | Zero-charge RM | Refunded sales RM | Refund rows | Product units |
| --- | ---: | ---: | ---: | ---: | ---: |
| All time, verification snapshot | 13,163.73 | 482.30 | 126.00 | 12 | 1,150 |
| November 2026 | 10,790.89 | 426.70 | 104.20 | 10 | 938 |
| 1–30 November | 10,790.89 | 426.70 | 104.20 | 10 | 938 |
| 30 November only | 854.00 | 10.90 | 0.00 | 0 | 80 |
| Empty historical dates | 0.00 | 0.00 | 0.00 | 0 | 0 |
| First outlet, November | 10,790.89 | 426.70 | 104.20 | 10 | 938 |
| First outlet, 1–30 November | 10,790.89 | 426.70 | 104.20 | 10 | 938 |
| Outlet with no records | 0.00 | 0.00 | 0.00 | 0 | 0 |

Checks included funding-category totals, customer subtotal, monthly totals, refund detail totals, product-group quantities and RM totals, equality of month/range results, and invalid-date/filter rejection. All passed; the database transaction was rolled back. Live all-time totals may increase after this snapshot.

Windows PowerShell and Docker were not available locally. Validate and Build on the Windows server are required before Deploy. The script explicitly builds from the running image ID, syntax-checks both payloads in the derived image, verifies built-image route hashes in a network-disabled temporary container, and leaves the running API untouched during Build.
