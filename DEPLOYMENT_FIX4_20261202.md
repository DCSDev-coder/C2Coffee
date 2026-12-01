# Fix4 release preparation — 2 December 2026

Deployment window: after 00:00 on 2 December 2026, Asia/Kuala_Lumpur.
The original window was moved forward on 1 December by the user's explicit instruction because the cafe was closed. The operator-reported cutover evidence is recorded below.

## Exact deployment inputs

- Tested combined API image: `sha256:f57223d61736ae9f1ab6205b6824182cc234c3a88b39981b41a39e38d2252806` (`c2coffee-fix4-combined:review-20261201`).
- Current production and rollback image, including top-up recovery: `sha256:efd95eca1890742d4fa64451cd1e230abf28dd7066348e95db8b6323749c2f40`.
- Production-aligned Admin ZIP: `special-hours-admin-production-aligned-review.zip`, SHA-256 `3325eaf965b94a532838458a83640d23de40b556149149eebf0e328a86599236`.
- Only selected migration: `api/src/db/migrations/165_scheduled_mobile_prices.sql`, SHA-256 `de611ceeaaee69d9859b5add3d8c4bf002a37ee6f30b9b49f8283260ad9c0e3d`.
- Migration 166 and partial-refund inventory changes are outside this release.

The API candidate was assembled from the deployed top-up recovery base and reviewed compiled overlays. The Admin was built separately from a production-aligned source snapshot. This source checkpoint is not a claim that rebuilding the whole repository reproduces those exact artifacts. Deploy only the verified inputs above; local release archives and image contents are not stored in Git.

## Evidence collected before cutover

The selected Git source snapshot was exported separately from unrelated working-tree edits: API TypeScript build and 223 API tests passed with dummy test configuration; 36 Admin tests and Admin lint passed. Fifteen focused mobile tests passed, including session restore, payment security, order status, voucher scope, item modifiers, outlet hours and Special Hours labels. These source checks do not regenerate or replace the immutable deployment artifacts above.

The operator verified the combined image ID, inherited top-up modules, and eight top-up recovery regression tests. Isolated MySQL rehearsals covered retry concurrency, replacement credit, late-original review, duplicate events and original refunds. Combined-image checkout rehearsals covered legacy checkout, special prices, stale prices, mixed-cart vouchers and modifiers. Manual Admin preview exercised creation, separate editing and disabling schedules; final test-fixture cleanup was not independently confirmed.

Production remained healthy on the top-up recovery image during preparation. Its database recorded migration 164 as latest, with no `mobile_price_schedules` table. Production uses the remote `c2coffee_app` database; local MySQL containers are test instances. All 151 production base tables were InnoDB and binary logging was off at inspection.

Both API signing secrets and database settings matched between the running container and resolved candidate Compose configuration, without displaying their values. The operator also verified identical `auth.js` and `auth/tokens.js` hashes between production and the exact candidate. Preserve session records and keys; do not reset sessions or restore an older database during deployment. An already-signed-in device must be checked after cutover and token renewal. The cause of the user's earlier unexpected sign-in prompt remains unconfirmed.

## Prepared locations

- Windows: `D:\C2Coffee\fix4-deployment-9237e88d` holds candidate and rollback overrides, copies of the existing Compose/TLS/top-up overrides, verified migration SQL and staged Admin ZIP/assets.
- WHM: `/root/c2coffee-fix4-admin-9237e88d.zip` and `/root/c2coffee-fix4-admin-stage-9237e88d`; transferred ZIP hash verified.
- WHM: `/root/c2coffee-fix4-165-9237e88d.sql`; transferred SQL hash verified.
- Backup scripts prepared but not executed: `/root/c2coffee-fix4-backup-20261201.sh` and `/root/c2coffee-fix4-admin-backup-20261201.sh`.
- Live Admin root: `/home/c2coffee/public_html/admin`. Publication dry run reported zero deletions. Preserve media, Apache configuration, service worker and older hashed assets; publish new assets before switching the entry page.

## Cutover requirements

At the window recheck health, exact images, effective configuration and schema. Coordinate writers and payment callbacks; create and verify fresh protected database and Admin backups and confirm restore access. Apply only migration 165 with explicit migration-history recording and inspection/recovery if DDL succeeds but recording fails. Do not use the generic migration runner. Keep the existing Compose and TLS overrides and select the immutable combined image in the final override.

Verify API/Admin health, existing phone session and renewal, scheduling, checkout and payment callbacks after cutover. Real device, provider and printer checks remain distinct from isolated results. Top-up late-original payments require manual CHIP refund review, not automatic refunds or extra wallet credit. Mobile source changes require a separate signed app release; API/Admin deployment does not update installed apps.

API rollback uses the preserved top-up recovery image with the original configuration. Do not automatically restore a database dump over newer orders. Older backups and earlier import rehearsals do not replace the fresh cutover recovery point.

## Operator-reported production cutover — 1 December 2026

- Fresh database dump completed at 14:41:40 UTC (22:41:40 Malaysia), `/root/c2coffee-fix4-backup-VCgxWozy/c2coffee_app.sql.gz`, SHA-256 `4b2f1a2c4323438dfe872343744825f7d79c5c9847bd0749a0beb594bed10007` (30 MB compressed).
- Fresh Admin archive completed at 14:42:28 UTC, `/root/c2coffee-fix4-admin-backup-6jfo8EqD/admin-site.tar.gz`, SHA-256 `dd61d0df8ed50a20e3b1476f52418252297d2e3a894d853666c3f3e0b48f1328` (154 MB compressed).
- The database backup restored into a separate MySQL instance with networking and event scheduling disabled: 151 base tables, followed by successful migration 165 and history recording on the restored copy. The temporary server stopped; private restored data remains at `/var/tmp/c2-fix4-restore-OadaohEL`. This verifies import and migration, not complete row-level integrity or recovery of post-backup writes. Writer/callback coordination and an off-host copy were not established in the reported cutover steps.
- Production migration 165 succeeded and its history row was returned; the new schedule table contained zero rows. No generic runner was used.
- The Windows API container was replaced using the four prepared Compose files. Inspection returned exactly `sha256:f57223d61736ae9f1ab6205b6824182cc234c3a88b39981b41a39e38d2252806`, container healthy, local and public `/v1/health` reporting service/database OK. Top-up recovery is included in this verified image.
- Admin publication reported success. Staged, live filesystem and public HTTPS entry-page hashes all matched `3b7b1f0ef3b3700323117cb5cab4882b77b4e7ace28457d9fcec24b91fc71ee6`. The user then showed the live signed-in Special Hours page with menu choices loaded.
- The user opened the previously signed-in mobile app and reported no login prompt and normal behavior. Session renewal after the current access token expires remains to verify; this does not establish every customer's session behavior or the cause of the earlier unexpected logout.

Remaining live checks: post-cutover reconciliation/error monitoring, session renewal, a controlled Special Hours schedule/checkout and voucher flow, actual top-up/provider recovery, and physical counter/printer behavior as applicable. No mobile-store publication is evidenced by this API/Admin deployment.
