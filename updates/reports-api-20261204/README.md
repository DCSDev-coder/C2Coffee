# Finance and Product Report API update

Prepared 4 December 2026. Not deployed.

## Contents and scope

- `api.patch`: changes only `src/http/routes/admin-orders.ts` and `src/http/routes/admin-menu.ts`.
- `source/`: matching updated source files.
- `manifest.json`: normalized SHA-256 hashes for the expected base and updated files, and the local base commit.
- `Deploy.ps1`: defaults to validating source compatibility only; `-Deploy` also backs up source and the running Docker image, builds, and restarts only `c2-api`.
- `check-reports-readonly.mjs`: checks actual report handlers against the configured database in a read-only transaction. Run from the API directory after building.

To rerun the optional database check, copy `check-reports-readonly.mjs` into the API's `scripts` folder, then run `node scripts/check-reports-readonly.mjs` from the API directory after `npm run build`. The script must live in that folder because it imports the sibling `dist` output. It requires the normal API environment and database credentials; none are included in this package.

No migration, database edit, environment change, dependency change, or payment-flow change is included. Do not run the generic migration command for this update.

Changes: zero-charge order classification in Finance; refund drill-down and original personal/subsidy funding; actual restored subsidy ledger evidence labelled as whole-order activity; month-filtered monthly Finance series; Product Report inclusive Malaysia date ranges with input validation and response echoes.

The Admin Web changes are a separate build. Deploy this API before publishing the updated Admin Web. Localhost currently calls the live API, so new capabilities remain unavailable until that API is updated.

## Validation performed

- API build and 229 existing tests passed.
- Read-only checks invoked the actual Finance, audit ledger, and Product Report handlers in a single database transaction for 8 filter scenarios. Totals and details reconcile; month and full-month date ranges match; invalid filters are rejected. The transaction was rolled back. This harness bypasses authentication only locally and does not start the API server or scheduled jobs.
- Admin lint, build budget, and 39 tests passed.
- November: RM 10,790.89 total recorded sales, RM 426.70 zero-charge value, RM 104.20 in 10 refund records.
- All-time at the verification snapshot: RM 13,083.33 recorded sales, RM 482.30 zero-charge value, RM 126.00 in 12 refund records. All-time totals can increase with live orders.
- Windows PowerShell execution, Docker image build, and live deployment have not been performed on this Mac. No Docker or PowerShell runtime is available locally. Browser click-through of the final layout has not been verified.

## Deployment on Windows

Extract this package into its own folder. Do not extract over the production API directory.

From PowerShell in this package folder, validate the target first:

```powershell
.\Deploy.ps1 -ApiRoot 'D:\C2Coffee\api'
```

The script verifies both current source files against the manifest. If either differs from both the expected base and updated hashes, it stops before writing anything. Do not bypass this: apply/review `api.patch` against that server revision so existing server fixes remain intact, then rebuild a package against that verified baseline. The base here is local Git HEAD, not a verified copy of the running Windows source.

After successful validation and an approved deployment window:

```powershell
.\Deploy.ps1 -ApiRoot 'D:\C2Coffee\api' -Deploy
```

The script uses the existing Docker Compose configuration and `c2-api` service, records a unique backup folder beside the API folder, and leaves `.env`, uploads, logs, Compose files, and database unchanged. It prints the rollback folder. It does not run payment reconciliation commands or migrations.

If the server is managed by compiled runtime overlays instead of rebuilding source, do not copy these files directly into a running container: prepare a matching overlay from the actual runtime revision first.

## After deployment

1. Confirm `/health` and `/v1/health` return successful JSON responses.
2. In Admin Finance, compare November and 1–30 November. Zero-charge value must be RM 426.70, refund total RM 104.20, refund breakdown 10 rows. Verify the 42 restored subsidy tokens are separate from the 16 recorded personal refund tokens.
3. Verify both month and custom-date filters with an outlet, an empty date period, and a single day. Current allowances and top-ups remain explicitly tenant-wide; active allowance balance remains a current snapshot.
4. In Product Report, compare November to 1–30 November, then test table search/category/status/sales filters, sorting, Reset, pagination, footer totals, and CSV totals.
5. Observe API logs for database errors and 5xx responses. Report totals include recorded zero-charge values; they are not bank deposits.

## Rollback

Use the backup folder printed by the deployment script. It contains original source and `rollback.compose.yml`, referencing a tagged copy of the previously running image.

From the API directory (substitute the actual printed backup path):

```powershell
docker compose -f docker-compose.yml -f 'D:\C2Coffee\reports-backup-TIMESTAMP\rollback.compose.yml' up -d --no-build --force-recreate --no-deps c2-api
```

Also restore the two files from that backup folder's `source` directory before any future rebuild. Check both health endpoints again. No database rollback is needed because this release makes no schema or data changes.
