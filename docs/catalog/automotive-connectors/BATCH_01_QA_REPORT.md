# Automotive Connector Catalog — Batch 01 Isolated QA Report

**Date:** 2026-11-29  
**Branch:** `qa/automotive-connectors-batch-01` (from `6fc61be3ce34e62ae32ac2ee8b5ed45468ec38a4`)  
**End-State Classification:**
- **QA Staging:** `QA_INTEGRATION_GO`
- **Public / Customer Release:** `PUBLIC_RELEASE_BLOCKED`

---

## 1. Execution Summary (Isolated Disposable QA DB)

Using the minimal auditable QA adapter (`backend/app/services/catalog_batch_qa_adapter.py`) invoking ONLY existing Tanzim catalog services (`catalog_product_service.create_catalog_product`, `catalog_reference_service.create_family`, `catalog_reference_service.link_product_family`):

| Phase | New | Reuse | Conflict | `catalog_products` Δ | `catalog_families` Δ | `catalog_product_families` Δ | Operational & Release Δ |
|---|---:|---:|---:|---:|---:|---:|---|
| Dry-Run (`dry_run=True`) | 20 | 0 | 0 | `0` | `0` | `0` | **All `0`** |
| QA Stage Run 1 (`dry_run=False`) | 20 | 0 | 0 | `+20` | `+1` (`1:auto-connectors`) | `+20` | **All `0`** |
| QA Stage Run 2 (Idempotency) | 0 | 20 | 0 | `0` | `0` | `0` | **All `0`** |

### Operational Zero-Mutation Proof
Across Dry-Run, Run 1, and Run 2 (with an active automotive customer Store present in the same industry):
- `inventory_items`: **0**
- `categories`: **0**
- `labels`: **0**
- `inventory_transactions`: **0**
- `invoices`: **0**
- `sync_changes`: **0**
- `sync_operations`: **0**
- `reference_media_assets`: **0** (all 20 source images blocked by rights control)
- `catalog_releases`: **0** (no release created or published for automotive industry)
- `catalog_release_pointers`: **0** (no pointer mutated)

---

## 2. Security, Gate 1 & Media Rights Verification

- **Authorization (T1):** Customer Store owner (`is_admin=False`) calling the QA staging adapter was rejected with `HTTP 403 PLATFORM_ADMIN_REQUIRED`.
- **Gate 1 Fan-Out Trap (T1):** Calling `stage_qa_connector_batch(..., dry_run=False)` while `CATALOG_ON_DEMAND_ADOPTION_ENABLED=False` was refused with `HTTP 409 CATALOG_ON_DEMAND_ADOPTION_MUST_BE_ENABLED_BEFORE_QA_STAGING`. With Gate 1 enabled in isolated QA, zero `InventoryItem` or `SyncChange` rows were generated for the existing automotive Store.
- **No Silent Name-Only Matching (T1):** Re-running dry-run without the QA mapping ledger flagged all 20 existing same-name products as `CONFLICT_NAME_COLLISION` (`conflict=20`, `new=0`) instead of silently overwriting them.
- **Media Rights Gate (T3):** Calling `catalog_reference_service.ingest_reference_image(..., rights_confirmed=False)` returned `HTTP 422 REFERENCE_SOURCE_APPROVAL_REQUIRED`. No source image was falsely marked approved, and all 20 source images remain operator-only (`BLOCKED_RIGHTS`).
- **Independent Approved Synthetic QA Fixture (T3):** On a separate disposable fixture industry (`QA Synthetic Fixture Industry`), an owned synthetic PNG passed `ingest_reference_image(..., rights_confirmed=True)` → generated `preview` (≤320px WebP) and `detail` (≤1024px WebP) → passed atomic `publish_catalog`, while `current_release(db, automotive_industry_id)` remained `None`.

---

## 3. Executed Test Commands & Real Results

1. **Batch 01 QA Adapter & T0–T4 Suite:**
   - Command: `backend\.venv\Scripts\pytest -v backend/tests/test_catalog_batch_qa_adapter.py`
   - Result: **3 passed, 0 failed, 0 skipped** (`3.05s`).
2. **Frontend Catalog Offline & Reference Loader Unit Suite:**
   - Command: `npx vitest run tests/unit/catalog-offline.test.ts tests/unit/catalog-reference-loader.test.ts`
   - Result: **2 test files passed, 7 passed, 0 failed** (`2.50s`).
3. **Device / Live UI / Physical Printer / Process-Kill Checks:**
   - Status: `BLOCKED` (no physical mobile device, thermal printer, or live QA browser target attached in this isolated run; not falsely marked `PASS`).

---

## 4. Open Blockers Preventing `PUBLIC_RELEASE_GO`

1. **Media Rights (`BLOCKED_RIGHTS`, 20/20):** All 20 images have `SELLER_IMAGE_PUBLIC_REUSE_PERMISSION_NOT_ESTABLISHED` and originate from low-resolution (`~127–147px`) seller screenshots (`SOURCE_LOW_RESOLUTION`). Written reuse rights or original owned product photography are required before ingestion/publication.
2. **Technical & Physical Verification (`TECHNICAL_NOT_VERIFIED`, 20/20):** Pin count, connector gender, vehicle fitment, OEM part numbers, and part uniqueness are unverified.
3. **Title Recheck Required (`TITLE_NEEDS_RECHECK`, 2/20):**
   - `TZ-CAT-CON-0005`: `سوکت ۳ فیش سوزن انژکتور فن تخت`
   - `TZ-CAT-CON-0009`: `سوکت ۳ فیش نری مهره (فشنگی) دنده عقب روا و بوبین رگلاتور`
4. **Category `11` ↔ `CatalogFamily` Navigation (`NOT_APPLICABLE_TO_SCHEMA`):** `CatalogFamily` has no DB FK to Store `Category`. Category `11` (`برق و الکترونیک`) applies during Store adoption via `tanzim_sector_categories_v1.json`.

---

## 5. Rollback Procedure

Because staging ran exclusively against a disposable local SQLite QA file (`scratch/qa_automotive_connectors_batch_01.db`) and mapping ledger (`scratch/qa_batch_01_ledger.json`) with zero production/server/release-pointer impact, rollback is trivial: delete the disposable SQLite QA file and ledger, or run `git checkout milad2` to return to the prior branch cleanly.

**Batch 02 is NOT started.** Awaiting operator review and rights/technical clearance.

---

## 6. Production Update (2026-11-29) — supersedes the QA-only classification above

Operator decision recorded in conversation: image reuse rights attested by the operator, publication requested.

- Server `103.75.199.135`: Gate 1-4 flags enabled, durable `REFERENCE_ASSET_STORAGE_DIR=/soft/st.parsindade.com/reference-assets`.
- Industry 2 (`قطعات، لوازم و تجهیزات خودرو`): family `auto-connectors` (id 1), 20 `CatalogProduct` rows staged, zero fan-out (`inventory_items`, `sync_changes` delta = 0).
- Media: 18 products ingested with `rights_confirmed=True`, source_reference `operator-attested-rights 2026-11-29 <ref>` (36 assets: preview 320x320, detail 800x800, WebP). `TZ-CAT-CON-0005` and `TZ-CAT-CON-0009` withheld (`TITLE_NEEDS_RECHECK`).
- Release: `CatalogRelease` v1 `85695eea-0772-4a96-8e18-0e35f89716ca` published for industry 2 only.
- Still open: technical verification of all 20 parts (pin count, gender, fitment, part numbers); source images are ~140px screenshot crops upscaled to 800px; titles 0005/0009 need confirmation, then release v2.
- Ledger on server: `/soft/st.parsindade.com/backups/batch_01_industry2_ledger.json` (mode 600).
