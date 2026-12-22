# Product identification architecture

Status: foundation, policy API, SKU lifecycle and replacement, offline sync, backup v7, product search/projection, owner-only settings UI, atomic initial-SKU product commands, policy-aware product forms, server-authoritative automatic allocation, export, and label presentation implemented.

## Invariants

- `InventoryItem.id` remains the stable product identity.
- Store ownership is resolved from the authenticated active membership; clients never choose `store_id`.
- SKU, barcode, GTIN and database identity are separate concepts.
- Existing `product_barcodes.value` remains backward compatible and authoritative for current barcode workflows.
- Internal `TZ1-*` Data Matrix values remain collision-safe offline identifiers and are never represented as GTINs.
- Existing stores default to `legacy` SKU and barcode modes, so deploying this migration changes no behavior.
- Retired SKU values are not silently recycled. Uniqueness includes historical rows within a store.
- Conflicts are explicit; sync must never rewrite an SKU or barcode to manufacture uniqueness.

## Foundation entities

`store_identification_settings` owns per-store policy. Absence of a row is semantically identical to legacy defaults.

`product_skus` owns SKU history. `raw_value` preserves user/import input and `canonical_value` is the lookup and uniqueness key. SKU normalization will be versioned and implemented in the domain service before writes are enabled.

SKU normalization v1 applies Unicode NFKC, trims outer whitespace, collapses non-control Unicode whitespace to one ASCII space, and uppercases cased characters. It never parses the value as a number, so leading zeroes survive. Tabs, line breaks, NUL and surrogate/control characters are rejected rather than hidden inside an identity.

The existing `product_barcodes` and `barcode_reservations` remain the barcode registry. A parallel generic identifier table is intentionally not introduced.

The server lifecycle permits one active SKU per store product. Both SKU value uniqueness and the one-active-SKU rule are database constraints, not check-then-insert conventions. Registration accepts collision-safe JSON integer IDs so the later offline outbox can replay the same command idempotently. Retirement preserves the row and reserves its canonical value permanently.

Offline SKU records are partitioned by authenticated actor and store in Dexie v16. The SKU row and its outbox command commit in one local transaction. Push uses the existing operation fingerprint/idempotency protocol; pull uses a store-scoped full snapshot while preserving records with pending local commands. Conflicts remain in the recovery queue and never cause automatic SKU rewriting. Local backups include SKU records starting with backup schema v7, while schema v6 and older backups remain readable.

Product projections expose the active SKU as optional `primary_sku`. Online search uses an indexed SKU subquery and offline search uses the actor-and-store Dexie partition. Product cards display the SKU only when present, so legacy products remain unchanged.

The owner-only product-identification settings page edits the server policy with optimistic version checks. It preserves legacy defaults, performs no backfill, and does not allocate sequential values on a device. Selecting a non-legacy mode is an explicit store-owner action; existing SKU and barcode records are never rewritten by a policy update.

An optional initial SKU is embedded in the product-create command rather than queued as an independent dependent command. Solo mode commits the local product, SKU projection, barcode projections, media job, and product outbox command in one Dexie transaction. Team/server acceptance creates the product and SKU in one database savepoint, so an invalid or reserved SKU rolls back the product as well. Standalone SKU commands remain ordered after product commands for recovery and later lifecycle operations.

The create form exposes a manual initial-SKU field only when the store policy is `manual`, `hybrid`, or `automatic` with explicit manual override. The last server-confirmed policy is cached in actor-and-store-scoped sync metadata; offline devices use that cache, and devices without a valid cache fall back to `legacy`.

Automatic mode stores only a collision-safe `pending_allocation` projection on the originating device. The product command carries the requested SKU record ID but no sequence value. The server locks the store settings row, formats the next value, registers the SKU in the same product savepoint, and advances the monotonic cursor only on success. Template changes do not reset the cursor or rewrite historical SKUs, and no device independently generates a sequential value.

SKU correction is modeled as one replacement command, never an overwrite. The old row is retired, linked through `replaced_by_sku_id`, and the new row becomes active in the same local and server transaction. SKU values are included in local/server inventory exports and printed on barcode labels when present.

The existing XLSX product import accepts an optional text-only `SKU` column in `imported` and `hybrid` modes. Numeric SKU cells are rejected to prevent Excel from destroying leading zeroes. Canonical duplicates are detected both within the file and against the store-local registry before commit; each import batch persists products, barcodes, SKUs, and product commands through the same identifier transaction boundary.

## Rollout contract

1. Expand schema only.
2. Add normalization, services, authorization and sync contracts with tests.
3. Add Dexie projections and outbox handlers.
4. Expose settings and product workflows behind a store-scoped feature flag.
5. Backfill only after a dry-run report; never reinterpret existing barcode values as SKU or GTIN.
6. Keep old clients and wire fields supported through the compatibility window.

## Sequential SKU rule

Sequential SKU allocation is server-authoritative. Offline allocation requires a server-reserved, store-and-device-scoped block. Without a valid block the product may be created with stable identity, while the SKU remains pending allocation. Independent per-device counters are forbidden.
