# Product identification delivery report

Branch: `feat/product-identification-foundation`

Base: `draft`

## Delivery status

| Phase | Result | Evidence |
| --- | --- | --- |
| 0 - discovery and risk analysis | Complete | Architecture, invariants, compatibility and rollout contract are documented in `product-identification-architecture.md`. |
| 1 - additive data foundation | Complete | Store policy and immutable SKU-history tables were added by migration `0038`; legacy barcode tables and product IDs were preserved. |
| 2 - policy and server lifecycle | Complete | Store-scoped policy API, normalization, authorization, uniqueness, retirement and audit-safe replacement are implemented. |
| 3 - offline-first projection and sync | Complete | Dexie v16, backup v7, idempotent outbox commands, snapshot pull and explicit conflict recovery are implemented. |
| 4 - product workflows | Complete | Search/projection, owner settings, atomic initial SKU, policy-aware forms and server-authoritative automatic allocation are implemented. |
| 5 - correction and presentation | Complete | Replacement history, inventory export and label SKU presentation are implemented. |
| 6 - import | Complete | Optional text-only XLSX SKU import with policy, leading-zero and duplicate validation is implemented. |
| 7 - verification and rollout readiness | Complete with repository-baseline exceptions | Targeted identification tests, the complete frontend suite and production build pass. Known unrelated repository checks are listed below. |

## Safety properties

- `InventoryItem.id` is still the canonical product identity. SKU, barcode and GTIN are never used as database identity.
- Existing stores have no behavior change until an owner explicitly changes the identification policy; a missing settings row means `legacy`.
- Existing barcode values, reservations, scans and exports remain compatible. No barcode is reclassified as an SKU or GTIN.
- Product creation and its initial SKU use one local transaction and one server savepoint.
- A store SKU is normalized once, unique across active and historical records, and never silently recycled.
- Correction creates a replacement chain; it never edits identity history in place.
- Offline clients never allocate store-wide sequential SKU numbers. They retain a stable pending record until the server allocates under a row lock.
- Sync collisions stay explicit and recoverable; neither client nor server manufactures a new value to hide a conflict.
- Old backups remain readable; new backups include SKU projections in schema v7.

## Deployment sequence

1. Back up the production database and verify restore procedures.
2. Deploy the backend migration and server while all stores remain in implicit `legacy` mode.
3. Verify Alembic head `20261222_0039`, health checks, sync compatibility and old-client product creation.
4. Deploy the web client. Do not enable a non-legacy policy automatically.
5. Pilot one non-critical store, first with manual/imported mode and then automatic allocation if required.
6. Monitor SKU conflicts, rejected sync operations, pending allocations and sequence growth.
7. Expand store by store only after the pilot data and offline recovery paths are verified.

No production backfill is required for this release. Any future backfill must have a read-only dry run, collision report, explicit store approval and an independently reversible mapping artifact.

## Rollback

The preferred rollback is application-only: return clients and server to the previous release while leaving the additive tables and nullable wire fields in place. Existing behavior remains available because stores without an enabled policy use legacy semantics.

Do not downgrade or drop migrations after stores have created SKU history. If a rollout must be stopped, disable non-legacy policies, drain or inspect pending SKU commands, preserve `product_skus` and `store_identification_settings`, and redeploy the previous application. Destructive schema rollback is only safe before any production SKU data exists and only from a verified backup.

## Verification record

- Complete frontend test suite: 156 files and 692 tests passed.
- Production frontend build: passed.
- Identification backend target suite: passed (11 tests in the final allocator/lifecycle run).
- Import, export, label, form, local database and SKU lifecycle targets: passed (the final import group contained 45 tests).
- Alembic single head: `20261222_0039`.
- `git diff --check`: passed.

Repository-baseline exceptions observed during the final broad checks:

- `npm run test:typecheck` reports existing test-fixture typing failures in invoice E2E, add-product-menu, app-update, invoice-scan and OCR tests; none are files changed by this branch.
- The root lint command cannot traverse a protected generated `.qa-taxonomy-runtime` pytest cache. Every changed TypeScript file was linted in its implementation phase; the existing ref-related findings in the large inventory form remain outside this change.
- The broad backend run reached 194 passes and 3 skips, with 10 environment errors caused by an inaccessible host pytest temp directory. Eight unrelated tests failed in logging, media, diagnostics, signup/subscription, personnel and subscription-boundary behavior. Re-running the failures in isolation reproduced the unrelated baseline failures; the admin isolation case passed. The product-identification target suite remains green.

These exceptions must not be hidden in release approval. They should be triaged independently, and production promotion should continue to require the existing repository-wide release gates.

## Deliberately deferred capabilities

- Variants are not introduced because the current product domain has no stable variant aggregate. Adding them implicitly would risk existing inventory and sync identity.
- Offline sequence block reservation is not required for correctness; pending server allocation is the safe default. Reserved blocks may be added later with expiry, device ownership and reconciliation.
- GTIN ownership or standards-registry verification is not claimed. The current barcode registry remains intact.
- The stored custom-template field is not interpreted yet; automatic allocation currently uses validated prefix, separator, width, monotonic sequence and suffix fields.
- External-system metadata and connectors are not inferred by the XLSX importer; imported SKU provenance is recorded as `imported`.

## Release decision

The branch is functionally complete for the requested additive SKU foundation and is safe to move to review/staging. It should not be merged or promoted directly to production until the migration is exercised against a production-like database, old/new client compatibility is smoke-tested, and the repository-baseline gate failures above receive an explicit release-owner disposition.
