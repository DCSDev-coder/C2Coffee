# Reports update for the current Docker runtime

Prepared 4 December 2026 from the two files exported from `c2coffee-api`, currently using `c2coffee-inventory-cancellation:stock-alerts-review`.

Use this package instead of the earlier `reports-api-20261204/Deploy.ps1` source deployment package. That server has an image-only Compose configuration; the old command restarted the old image without building the update.

## Exact scope

The derived image replaces only:

- `/app/dist/http/routes/admin-orders.js`: only the `/v1/admin/finance/overview` handler changes.
- `/app/dist/http/routes/admin-menu.js`: only the `/v1/admin/reports/products` handler changes.

Everything outside those two handlers is byte-for-byte identical to the supplied runtime exports. Imports and exports are unchanged. In particular, the inventory partial-refund release calls and menu category reorder endpoint found in the local build are NOT introduced into this runtime package.

Finance changes: classify zero-token orders separately; include contributing refund records, original personal/subsidy funding, and actual whole-order subsidy-return ledger evidence; reconcile the monthly series with the selected month; total refunds in integer cents.

Product Report changes: validate custom dates and month selection; apply inclusive Malaysia calendar dates to product totals and customer/employee groups; return selected date-range metadata so the UI can reject an unsupported backend.

No schema migration, package installation, environment change, or database write is included. All other files come from the actual currently running image, pinned by ID to a unique local base tag during Build. The new image has a new unique tag.

## Windows steps — run one stage at a time

Extract the ZIP to a NEW folder:

`D:\C2Coffee\updates\reports-runtime-20261204`

The folder containing `Update-Runtime.ps1` must also contain `Dockerfile`, `manifest.json`, and `overlay`. Do not merge with the earlier source deployment folder.

### 1. Validate only

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File 'D:\C2Coffee\updates\reports-runtime-20261204\Update-Runtime.ps1' -ApiRoot 'D:\C2Coffee\api'
```

This checks package hashes, both files inside the running container, and the literal image reference in the active Compose files. It prints the active configuration filename. It makes no changes.

It also stops if Docker reports modified application files in the running container's writable layer, so uncommitted runtime fixes are not silently lost by deriving from the base image.

If a route hash differs, export that route again for review. If no unique image reference can be identified, the script stops; do not bypass this or replace the Compose configuration wholesale.

### 2. Build, without restarting

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File 'D:\C2Coffee\updates\reports-runtime-20261204\Update-Runtime.ps1' -ApiRoot 'D:\C2Coffee\api' -Mode Build
```

This pins the running image, backs up the image configuration file, and explicitly invokes `docker build` for the two-file overlay. It does not use `docker compose build`. Syntax checks run inside the new image without starting the API or any scheduled jobs. Docker build networking is disabled and the existing local base image is reused.

The script writes `prepared-image.json` into this package folder and its backup folder. Keep both. The original API continues running throughout this step. A failed build does not restart it.

Before marking Build complete, the script runs only a filesystem-hash command in a temporary container with networking disabled and its entry point replaced by Node. Both built route files must match the package hashes. This does not start the API, connect to the database, or run scheduled jobs.

### 3. Deploy the prepared image

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File 'D:\C2Coffee\updates\reports-runtime-20261204\Update-Runtime.ps1' -ApiRoot 'D:\C2Coffee\api' -Mode Deploy
```

This rechecks the running base, image hashes and Compose file. It changes only the literal image-reference line in the existing active Compose file, preserving the remaining settings. It verifies the effective `c2-api` image before recreating only that service. The new reference persists for later normal Compose restarts.

The script waits for Docker health and HTTP 200 from both `/health` and `/v1/health`, then verifies that the running image ID equals the prepared ID. A brief interruption occurs during recreation. If any check fails, keep the output and use the rollback stage below if deployment changed the API.

### 4. Check the reports

In the updated local Admin UI, refresh Finance and select November 2026:

- Recorded sales: RM 10,790.89.
- Zero-charge orders: RM 426.70.
- Refunded sales: RM 104.20, with 10 detail rows.
- Recorded personal refund tokens: 16. Restored subsidy for the four relevant whole orders: 42 tokens. The latter is separate and must not be added to the RM refund total.

Check that November matches 1–30 November in both reports. Verify a single day, empty date period, an outlet, Product Report table filters, sorting, totals across all pages, and exported totals. All-time numbers can increase as live orders arrive.

The Admin UI build itself is not included in this API overlay. The localhost UI already contains the report changes; public Admin Web requires its own frontend publication.

## Rollback

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File 'D:\C2Coffee\updates\reports-runtime-20261204\Update-Runtime.ps1' -ApiRoot 'D:\C2Coffee\api' -Mode Rollback
```

Rollback checks that the image configuration has not been changed since this deployment, restores the original configuration and original image reference, recreates only `c2-api`, and checks health. It does not modify database data. If somebody edited the Compose file after deployment, rollback stops for review rather than overwriting their changes.

Keep the unique `reports-runtime-backup-*` folder printed during Build. It contains the original Compose image configuration file and deployment metadata. Existing source files on the host are not used or replaced by this overlay; a future full source rebuild needs separate review against the running image.

## Verification limits

The payload was checked for unchanged non-report code and unchanged module dependencies, and syntax checked locally. Its report handlers were exercised locally using the configured database in a read-only transaction with 8 date/outlet scenarios, invalid-input checks, and summary/detail reconciliations. Local tests use the workspace dependency tree, not an export of all dependencies inside the running image.

Docker and PowerShell are unavailable on this Mac. The Windows script and derived-image build must therefore be validated on the Windows server, in the separate Validate and Build stages above. No live deployment has been performed by this preparation.
