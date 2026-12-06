# Unified Import + Mock OCR — Implementation Report

Date: 2026-11-30  
Branch: `feat/unified-import-category-redesign`  
Baseline: `draft@c80c025`  
Production state: **disabled / preview unavailable in production**

## Implemented

- Renamed the tool entry from «ورود از اکسل» to «ورودی» and added method selection at `/tools/import`.
- Preserved the existing Excel parser, preview, validation, commit path, permissions and sync scheduling; only an `embedded` presentation option was added.
- Added a replaceable, deterministic frontend Mock OCR provider with scenarios for valid input, missing fields, Persian/Arabic digits, ambiguity, duplicates, multiple rows, invalid prices and extraction failure.
- Connected the camera workflow to the existing DongiGPT server integration through authenticated `POST /api/imports/ocr`; the provider token remains server-only and `tools.import` is enforced from the active membership.
- Added local image selection/camera capture, size/type limit, preview/replacement and object-URL revocation. No image or extracted value is uploaded externally.
- Added editable review rows with `MATCHED`, `AMBIGUOUS`, `NEW`, `INVALID` and `EXCLUDED` states, explicit delta direction, opt-in price updates and a blocked-row summary.
- Exact product ID wins; otherwise only one exact normalized name is accepted. Ambiguous rows block commit and no catalog adoption is performed.
- All writes happen only after explicit confirmation through existing `inventoryService` create/update/adjust commands and existing sync scheduling. Double-click is guarded in memory.
- Redesigned Categories for responsive desktop/mobile layouts based on the supplied references: action row, search/filter/sort toolbar, two-column desktop cards and one-column mobile cards. Existing create/edit/delete/reactivate/refresh behavior remains.

## Safety and feature flags

| Control | Result |
|---|---|
| Production Mock OCR visibility | OFF (`import.meta.env.PROD`) |
| QA commit | Requires `VITE_RUNTIME_ENVIRONMENT=qa` and `VITE_MOCK_OCR_COMMIT_ENABLED=true` |
| Default example values | OFF |
| External OCR/AI/network upload | Not implemented |
| Prices | Preserved unless operator explicitly opts in |
| Stock | Delta only; direction is explicit |
| Writes before confirmation | None |

Rollback is limited to reverting the feature commit or leaving all three flags at their default false values. Existing Excel import remains independently usable.

## Verification evidence

- Baseline focused tests: `excel-import` + `inventory.service`: **PASS (28/28)**.
- Focused final tests: Mock OCR domain + Excel import + inventory service: **PASS (32/32)**.
- Production build (`tsc -b && vite build`): **PASS**.
- `git diff --check`: **PASS** (line-ending notice only).
- DongiGPT frontend adapter + Mock/domain + existing invoice OCR: **PASS (7/7)**.
- Backend OCR pytest: **BLOCKED** on this workstation because no Python interpreter/virtualenv is installed.
- Live DongiGPT call: **BLOCKED** because `DONGI_OCR_TOKEN` is not configured locally; no credential was invented or logged.

## Remaining risks / manual evidence

- Physical camera capture, narrow mobile viewport, keyboard navigation and real QA-store commit require manual browser/device validation.
- A live provider smoke test requires a valid server-side `DONGI_OCR_TOKEN`; the UI reports `OCR_PROVIDER_NOT_CONFIGURED` while it is absent.
- Multi-row local commit uses the established per-product commands; if a later row fails, completed rows remain completed and the UI reports the exact completed count. No false all-or-nothing claim is made.
- Mock OCR intentionally does not infer currency units or image contents.
- Commit hash is recorded in the task handoff after the scoped implementation commit is created.

## Decision

**QA_GO** for isolated development/QA verification with production flags OFF. Production enablement remains out of scope and prohibited.
