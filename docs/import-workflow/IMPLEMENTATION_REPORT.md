# Unified Import + OCR — Implementation Report

Date: 2026-11-30  
Branch: `feat/unified-import-category-redesign`  
Baseline: `draft@c80c025`  
Production state: **real OCR workflow enabled; mock/fake workflow removed**

## Implemented

- Renamed the tool entry from «ورود از اکسل» to «ورودی» and added method selection at `/tools/import`.
- Preserved the existing Excel parser, preview, validation, commit path, permissions and sync scheduling; only an `embedded` presentation option was added.
- The former frontend mock-scenario panel and its sample/failure data have been removed from the product UI and bundle.
- Connected the camera workflow to the existing DongiGPT server integration through authenticated `POST /api/imports/ocr`; the provider token remains server-only and `tools.import` is enforced from the active membership.
- Added local image selection/camera capture, size/type limit, preview/replacement and object-URL revocation. Images are sent only after the user requests OCR, through the authenticated backend endpoint; the browser never contacts the provider directly.
- Added editable review rows with `MATCHED`, `AMBIGUOUS`, `NEW`, `INVALID` and `EXCLUDED` states, explicit delta direction, opt-in price updates and a blocked-row summary.
- Exact product ID wins; otherwise only one exact normalized name is accepted. Ambiguous rows block commit and no catalog adoption is performed.
- All writes happen only after explicit confirmation through existing `inventoryService` create/update/adjust commands and existing sync scheduling. Double-click is guarded in memory.
- Redesigned Categories for responsive desktop/mobile layouts based on the supplied references: action row, search/filter/sort toolbar, two-column desktop cards and one-column mobile cards. Existing create/edit/delete/reactivate/refresh behavior remains.

## Safety

| Control | Result |
|---|---|
| Product mock/fake input | Removed |
| Default example values | Removed from the Excel template |
| OCR/AI upload | Authenticated backend endpoint only; provider credential remains server-side |
| Prices | Preserved unless operator explicitly opts in |
| Stock | Delta only; direction is explicit |
| Writes before confirmation | None |

Existing Excel import remains independently usable.

## Verification evidence

- Baseline focused tests: `excel-import` + `inventory.service`: **PASS (28/28)**.
- Focused final tests: OCR review domain + Excel import + inventory service: **PASS (32/32)**.
- Production build (`tsc -b && vite build`): **PASS**.
- `git diff --check`: **PASS** (line-ending notice only).
- DongiGPT frontend adapter + review domain + existing invoice OCR: **PASS (7/7)**.
- Backend OCR pytest: **BLOCKED** on this workstation because no Python interpreter/virtualenv is installed.
- Live DongiGPT call: **BLOCKED** because `DONGI_OCR_TOKEN` is not configured locally; no credential was invented or logged.

## Remaining risks / manual evidence

- Physical camera capture, narrow mobile viewport, keyboard navigation and real QA-store commit require manual browser/device validation.
- A live provider smoke test requires a valid server-side `DONGI_OCR_TOKEN`; the UI reports `OCR_PROVIDER_NOT_CONFIGURED` while it is absent.
- Multi-row local commit uses the established per-product commands; if a later row fails, completed rows remain completed and the UI reports the exact completed count. No false all-or-nothing claim is made.
- Commit hash is recorded in the task handoff after the scoped implementation commit is created.

## Decision

**QA_GO** for isolated development/QA verification with production flags OFF. Production enablement remains out of scope and prohibited.
