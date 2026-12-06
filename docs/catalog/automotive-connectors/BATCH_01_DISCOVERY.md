# Automotive Connector Catalog — Batch 01 Discovery & Architecture Compatibility Ledger

> **Current QA run — 2026-11-30:** The source for this run is
> `Tanzim_Connectors_Batch_01_Source_Faithful_v4 (1).zip`, SHA-256
> `ad728eae471344a5a76806c0217c6d3f7e1788bcae7f958cdf4bfe13c95e46e1`.
> It contains 20 records and 50 manifest entries. The older archive details below are
> retained as historical evidence only and do not describe the current import.

## Current-run discovery addendum (2026-11-30)

- Target: local disposable PostgreSQL `tanzim_qa_taxonomy_v2` on loopback port `55432`;
  backend API `http://127.0.0.1:8021`; automotive industry ID `25`.
- Required source file `INPUT_VERIFICATION.json` was not present in the archive or beside
  it. This is recorded as `BLOCKED` and was not inferred.
- The v4 handoff uses `reference_id`, `name_fa_source_corrected`,
  `title_review_status`, and `public_reuse_rights`. The QA adapter now normalizes these
  explicit fields at the ZIP trust boundary and validates the inferred, deterministic
  `reference/<reference_id>_approved_photo_crop.png` path.
- All 20 image rights statuses are `NOT_VERIFIED`; no reference media was ingested and
  no public release or release pointer was created.
- Runtime-only QA flags: on-demand adoption, cursor browsing, and reference-media API are
  enabled. Offline-family publication remains disabled. Production defaults were not changed.
- Pre-write backup: `.qa-taxonomy-runtime/tanzim_batch01_pre_stage_20261130.dump`,
  SHA-256 `d84b9252a9e90887e7ba02625fefd901b71104749cf339aa85caa23a20e277d8`
  (gitignored local evidence).

**Date:** 2026-11-29  
**Base Commit:** `6fc61be3ce34e62ae32ac2ee8b5ed45468ec38a4` (branched to isolated `qa/automotive-connectors-batch-01`)  
**Alembic Head:** `20261128_0025` (linear chain)  
**Client IndexedDB Versions:** Operational `inventory-db` at Dexie `version(14)` (`src/shared/lib/infrastructure/storage/db.ts`); isolated offline catalog store `tanzim-catalog-offline-v1` + OPFS `catalog-reference` (`src/features/catalog-offline/`).

---

## 1. Source Archive Integrity Verification (T0)

- **Archive:** `Tanzim_Connectors_Catalog_REBUILD_Batch_01.zip`
- **Size:** `1,566,769` bytes
- **SHA-256:** `96c5a69359b9135f27f03661d79e5fe8fd0f2a1802345b5389cf19e3f61e79a3`
- **Zip Safety:** `testzip() == None`, 47 unique entries, 0 path traversals, 0 absolute paths, 0 symlinks.
- **Note on archive layout:** The uploaded ZIP directly contains `Tanzim_Connectors_Catalog_REBUILD_Batch_01/` (`manifest.json` schema `tanzim-catalog-bundle-manifest-v2`, `products.json` with top-level key `products` of length 20, `products.csv`, `products.xlsx`, 20 `images/*.webp`, 20 `source_crops_FOR_QA_ONLY/*.png`, `brand/tanzim_logo_ORIGINAL_48.png`, `PREVIEW.jpg`, `README_FA.md`).
- **Manifest Verification:** `46 / 46` declared file entries matched exact SHA-256 and byte sizes (`0` failures).
- **JSON ↔ CSV Consistency:** `20 / 20` IDs (`TZ-CAT-CON-0001`..`TZ-CAT-CON-0020`) and `name_fa` titles matched exactly.
- **Image Verification:** `20 / 20` WebP images decoded cleanly as `800×800`, matching `image_sha256` and `image_size_bytes`; all 20 originate from ~`127–147px` seller screenshot crops (`SOURCE_LOW_RESOLUTION`).
- **Logo Verification:** `brand/tanzim_logo_ORIGINAL_48.png` (`48×48`, 3,023 bytes) SHA-256 = `722809acacf594e7ce7a0a3ba1d8efc44aa354c1dd0c1ef0abd34d82ebd0f3f0` (matches `manifest.json` and all 20 records). Logo is already embedded in the WebP images and was NOT overlaid again.
- **Status Breakdown:**
  - Title review: `18` `TITLE_VERIFIED_FROM_SCREENSHOT`, `2` `TITLE_NEEDS_RECHECK` (`TZ-CAT-CON-0005`, `TZ-CAT-CON-0009`).
  - Media rights: `20 / 20` `SELLER_IMAGE_PUBLIC_REUSE_PERMISSION_NOT_ESTABLISHED` (`public_release_allowed: false`).
  - Technical verification: `20 / 20` `NOT_VERIFIED`.
  - Publication status: `20 / 20` `DRAFT_QA_ONLY`.

---

## 2. Architecture Compatibility Ledger

| Capability | Actual Repository Path / Symbol | Status | Notes |
|---|---|---|---|
| Shared Catalog Product model | `backend/app/models.py` (`CatalogProduct`) | `FOUND` | Columns: `id, industry_id, name, description, brand, image_url, is_packaged, pack_size, is_shared, is_active, created_at`. No `category_id` or `external_reference_id` column. |
| Industry-scoped Family registry | `backend/app/models.py` (`CatalogFamily`, `CatalogProductFamily`) | `FOUND` | `CatalogFamily` is industry-scoped (`industry_id, slug, name, is_active, sort_order`). No FK to Store `Category` or `Label`. Composite PK `(catalog_product_id, catalog_family_id)` prevents duplicate links. |
| Gate 1 On-Demand Adoption Guard | `backend/app/services/catalog_product_service.py` (`_reconcile_catalog_assignments`) | `FOUND` | Default `CATALOG_ON_DEMAND_ADOPTION_ENABLED=False`. When `False`, creating a shared `CatalogProduct` auto-provisions `InventoryItem` + `SyncChange` to every Store in that industry. When `True`, returns early with ZERO fan-out. |
| Gate 2 Cursor Pagination & Search | `backend/app/routers/catalog_products.py` (`GET /api/catalog-products/page`) | `FOUND` | Gated by `CATALOG_CURSOR_READ_V2_ENABLED` (default `False`). Supports bounded cursor paging and Persian/Arabic normalization. |
| Gate 3 Reference Media & Publication | `backend/app/services/catalog_reference_service.py`, `backend/app/routers/catalog_reference.py` | `FOUND` | Gated by `CATALOG_REFERENCE_MEDIA_V1_ENABLED` (default `False`). `ingest_reference_image` strictly enforces `rights_confirmed=True` (HTTP 422 `REFERENCE_SOURCE_APPROVAL_REQUIRED` otherwise). Produces WebP `preview` (≤320px) + `detail` (≤1024px) at quality 88. `publish_catalog` builds immutable `CatalogRelease` and atomically switches `CatalogReleasePointer`. |
| Gate 4 Offline Family Cache | `src/features/catalog-offline/`, `tests/unit/catalog-offline.test.ts` | `FOUND` | Isolated `tanzim-catalog-offline-v1` IndexedDB + OPFS `catalog-reference`, separate from `inventory-db` and `inventory-images`. |
| Canonical Automotive Taxonomy | `backend/app/reference_data/tanzim_sector_categories_v1.json` | `FOUND` | Sector `01` (`قطعات، لوازم و تجهیزات خودرو`) has exactly 25 approved parent categories; code `11` is `برق و الکترونیک` (`category:01:11`, `approved`). |
| Category `11` ↔ `CatalogFamily` DB FK | N/A | `MISSING` (by design) | No Category–Family FK exists. `خودرو / برق و الکترونیک / سوکت‌ها و کانکتورها` is a logical presentation rule; no fake FK or parent category 26 was created. |
| Bulk Catalog Importer | Previously absent; added QA-scoped adapter `backend/app/services/catalog_batch_qa_adapter.py` + CLI `backend/scripts/qa_import_catalog_batch.py` | `DIFFERENT` (minimal QA adapter added) | Uses only existing authorized services (`create_catalog_product`, `create_family`, `link_product_family`) with strict QA/test-only guard, Gate 1 check, dry-run, and mapping ledger. |

---

## 3. Isolated QA Target & Before-Write Baseline

- **QA Target DB:** Disposable local SQLite DB (`scratch/qa_automotive_connectors_batch_01.db`), `ENVIRONMENT=test`, completely isolated from production (`103.75.199.135`) and any customer database.
- **Runtime Flags (Isolated QA Only):** `CATALOG_ON_DEMAND_ADOPTION_ENABLED=true`, `CATALOG_CURSOR_READ_V2_ENABLED=true`, `CATALOG_REFERENCE_MEDIA_V1_ENABLED=true`, `CATALOG_OFFLINE_FAMILIES_V1_ENABLED=true`. Production defaults remain untouched (`False`).
- **Before-Write Counts:** `catalog_products=0`, `catalog_families=0`, `catalog_product_families=0`, `reference_media_assets=0`, `catalog_releases=0`, `catalog_release_pointers=0`, `inventory_items=0`, `categories=0`, `labels=0`, `inventory_transactions=0`, `invoices=0`, `sync_changes=0`, `sync_operations=0` (with 1 automotive `Industry`, 1 platform-admin `User`, and 1 automotive customer `Store` present to prove zero fan-out).
