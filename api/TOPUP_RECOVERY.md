# Immediate top-up retry

## Fix4 combined-release gate

Before the larger migration, the combined Fix4 candidate must include
`services/topup-recovery`, the recovery change in `http/routes/topups`, the
late-payment branch in `services/chip-topup-settlement`, the watched-attempt
selection in `services/chip-topup-reconciliation`, and the review endpoint in
`http/routes/admin-loyalty`. Include the customer wording update in the mobile
release. Do not rebuild only the older Fix4 candidate and replace these modules.

Windows deployment evidence in this chat: production image
`c2coffee-topup-recovery:20261201` passed local/public database health and
reconciliation sweeps with zero failures. Eight mocked container tests and the
isolated MySQL 8.0.46 fixture rehearsal passed, including simultaneous retries,
concurrent late callbacks, original refunds without replacement-token debits,
and missed-callback reconciliation. Live customer-device retry remains unverified.
Rerun recovery tests against the final combined image before migration/release.

## Behavior and operations

`POST /v1/topups/:topupRef/prepare-new-payment` first retrieves CHIP state and
attempts cancellation. If a fresh provider response still reports created,
sent, viewed or pending_execute, it records a `chip_topup_recovery` event and
atomically detaches the local attempt and releases wallet capacity. The original
provider purchase ID is retained. A paid callback winning the transaction race
prevents detachment. Unavailable or unknown provider states remain blocked.

The existing app then clears its pending reference and lets the customer choose
a method and create a fresh top-up. No schema migration is required.

Reconciliation polls watched original purchases even beyond the normal 30-day
window. A late paid original enters `refund_needs_review`; it does not credit
tokens or rewards. Duplicate late-paid events do not repeat notifications or
credits. A replacement top-up uses the existing normal idempotent settlement.

Operations can retrieve tenant-scoped cases from
`GET /v1/admin/loyalty/topup-payment-reviews`. Refunds must be issued and verified
in CHIP; this change does not issue automatic refunds. The existing refund
reconciliation handles a confirmed full refund without debiting tokens that
were never credited. This endpoint is an API queue, not a new Admin Web screen.

Verification: API build and 225 tests pass, including seven recovery tests using
mocked database connections and mocked provider responses. Real MySQL lock
contention, live CHIP requests and device interaction were not exercised.
Before production rollout, rehearse retry plus late-paid/refunded callbacks
against an isolated database and verify operations can retrieve the review
queue. Publish the mobile copy change with the next app build. Existing app
versions can use the API fix, but retain the earlier cancellation wording.
