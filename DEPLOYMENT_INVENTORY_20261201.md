# Inventory follow-up — 1 December 2026

The user explicitly requested deployment of the remaining inventory work while
preserving top-up recovery, Special Hours, cancellation and existing logins.

## API deployed: operator-reported evidence

- Base: exact deployed Fix4 image `sha256:f57223d61736ae9f1ab6205b6824182cc234c3a88b39981b41a39e38d2252806`, preserved as `c2coffee-inventory-base:fix4-20261201`.
- Active inventory image: `sha256:9230fad07083dbc99302cd9f31e5ecef12f58d8869fd50a8b15b0f6cc76c1d35` (`c2coffee-inventory-fix4:review-v2-20261201`).
- Overlay replaces admin-orders.js, inventory.js and catalog.js only. The catalog starts from the deployed Fix4 overlay, removes ingredient-stock-driven availability and retains Special Hours. This corrects a production/source difference discovered by testing the actual candidate. Staff control availability; reservations and stock alerts still operate.
- Source API build and 226 tests passed. The exact runtime candidate passed 18 inventory/top-up tests with networking disabled. Source-reading tests were corrected to inspect compiled runtime files, revealing the catalog issue; assertions were retained.
- Operator hash comparison confirmed unchanged top-up route/recovery/settlement/reconciliation/Admin review modules, login/token code, custom MySQL TLS, checkout, scheduled pricing/Admin route, cancellation route and app registration.
- Migration 166 SHA-256: `f7d148ee32f654789c8247dc84c74023f0fb4a75944cc130c87731f97ec5b86d`. It succeeded after 165 on the isolated restored MySQL copy, then in production with the history row returned and zero audit rows. It does not backfill old refunds.
- Fresh pre-166 database dump: `/root/c2coffee-fix4-backup-VkrUESCC/c2coffee_app.sql.gz`, completed 15:10:31 UTC; SHA-256 `f1a923b85eacb3cf72df115948bb9884aa99e0f7307bc9a86a5fcea23ffba820`, 30 MB. Gzip integrity passed; this exact new snapshot was not separately restored. Earlier fresh snapshot import/migration rehearsal is recorded in the Fix4 release record.
- Windows deployment used the existing four Fix4 Compose files plus `D:\C2Coffee\inventory-fix4-overlay-v2-20261201\docker-compose.inventory.yml`. Its sibling rollback override selects the Fix4 base; retain the same earlier overrides when using it. Do not drop migration 166 or erase audit records as rollback.
- Running image ID matched, container healthy, local/public health reported service and database OK. User showed live Inventory, supply needs and supplier views loading. Full live partial-refund behavior remains unverified. Counter application changes require a separate signed release.

## Remaining Admin navigation package

The first production-aligned Admin release retained the consolidated Inventory
interface. It omitted the source's Stock Management dropdown and dedicated pages.
The user requested these remaining completed screens for team review in production.

Candidate: `release/admin-stock-management-20261201.zip`, SHA-256
`081b733183caaafe608df08d036fb83bf6737fd998351da974ec1899078e26d8`.
Entry-page SHA-256:
`ed5452a02df35d3824c59af07b27d5cb40f8ec1958bde0e2dc9b8f0560c95d32`.

The new Admin build differs from the prior production-aligned source only in
inventory navigation/routing/permissions, inventory components, stock alert header
and curated error messages. Payment/authentication/finance/order source modules
were unchanged. Build, lint and 36 Admin tests passed. Production API origin and
public push key matched the prior bundle, with no preview API ports present.

Anonymous probes of context, supply-needs, stock-value, stock-loss-report,
supplier-returns, wastage, audit-trail, alert-settings and alerts returned 401,
confirming protected routes are present but not proving authenticated response
shapes or write behavior. Check these pages signed in after publication; test writes
only against agreed real staff records. No synthetic purchase, refund, wastage or
stock adjustment has been authorized merely for UI verification.

Publication must back up the current Admin, upload new assets before atomically
switching index.html, preserve media/configuration/service worker/old assets and
leave the active API and all database records unchanged.

## Admin publication and live page checks — 2 December Malaysia

The operator created a fresh pre-publication Admin backup at 16:10:25 UTC on
1 December (00:10:25 Malaysia on 2 December):
`/root/c2coffee-fix4-admin-backup-BZsogqTi/admin-site.tar.gz`, SHA-256
`8f1805e6c77d8d78a18dd727c4482399e1888f3b266de5120844084ecfb0ad44`,
155 MB. The ZIP checksum matched on WHM, it was privately staged, and the operator
reported publication success. A subsequent independent public HTTPS fetch matched
the candidate index SHA-256 above; public API service/database health remained OK.

Native Chrome verification used the user's already-signed-in Admin tab. After
reload the Stock Management dropdown was visible and collapse/expand worked.
Supply Needs loaded stock rows; Stock Value loaded balances; Purchase Orders and
Suppliers loaded supplier data and an empty purchase-order list. Stock Take and
Stock Transfer loaded the shared stock-operation controls. Create transfer was
disabled in the current context; actual transfers were not exercised. Stock Return,
Stock Loss Report, Audit Trail and Wastage Record each loaded an explicit empty
record state without a visible request error. Stock Recipes loaded menu choices
and showed no linked recipe for the selected item. Special Hours still loaded.
Orders loaded with no rows matching the current filter; Finance loaded historical
funding totals and reconciliation data. Admin stayed signed in throughout reloads
and page navigation. The browser was left on Wastage Record.

These are read-only navigation/data-loading smoke checks, not proof of record
creation, refund settlement, import correctness, physical stock accounting or all
roles. No stock, wastage, payment or finance forms were submitted. Monitor real
team workflows and perform controlled write checks with agreed actual inputs.
