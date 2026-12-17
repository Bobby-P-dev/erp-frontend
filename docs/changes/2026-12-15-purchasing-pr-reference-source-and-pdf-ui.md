# Purchasing — Fase 3 Sumber Referensi dan PDF Penawaran pada PR

## Ringkasan

| Atribut | Nilai |
| --- | --- |
| Tanggal | 2026-12-15 |
| Jenis | Fitur (Fase 3) |
| Status pekerjaan | Selesai lokal (perbaikan review & UAT terisolasi lulus; menunggu review ulang) |
| Sprint / issue / PR | — |
| Plan terkait | [purchasing-po-reference-lookup-phase-3-pr-reference-source-ui.md](../plans/purchasing-po-reference-lookup-phase-3-pr-reference-source-ui.md) dan [purchasing-po-reference-lookup-phase-3-review-fixes.md](../plans/purchasing-po-reference-lookup-phase-3-review-fixes.md) |
| Status rilis | Implemented & tested locally (API tersimulasi + UAT terisolasi Vue → Laravel → MySQL 8.0.46 + storage privat); belum deployed |

## Masalah dan dampak

Pada Fase 2, form PR repeat order (`direct_supplier`) masih menyalin nomor PO ke kolom teks bebas dan belum mendukung lampiran PDF penawaran supplier maupun tampilan sumber terstruktur pada review, detail PR, dan approval.

## Tujuan dan kriteria penerimaan

- [x] Bagian **Sumber referensi** pada Langkah 1 (`PO sebelumnya`, `Penawaran supplier`, `Belum ada referensi` / `Referensi lama` untuk PR historis) dengan pengikatan `po_id` terpisah dari catatan opsional.
- [x] Transport JSON (`POST`/`PUT`) saat tanpa file baru dan multipart (`POST` dengan `payload` JSON, `quotation_pdf`, `_method=PUT` pada edit, header `Content-Type` dilepas agar browser menyertakan boundary) saat ada file PDF baru.
- [x] Rehidrasi sumber dari API, retensi file PDF lokal lintas langkah, penghapusan PDF tersimpan (`remove_quotation_file: true` tanpa upload), penggantian PDF tanpa flag hapus, penghilangan key `reference_source` saat edit tidak berubah, dan `reference_source: null` saat dikosongkan.
- [x] Konfirmasi saat ganti sumber/supplier/jalur yang akan membuang isian sumber, pembatalan konfirmasi mempertahankan isian, serta guard permintaan ganda.
- [x] Validasi draft vs submit (`10 MiB` PDF, batas 255 Unicode code point selaras `Str::trim()`), pemetaan `413` dan `422` kembali ke Langkah 1 + fokus, serta penanganan error sumber saat ajukan dari daftar/detail (`Lengkapi di Form Edit`).
- [x] Tampilan konsisten di Review, Detail PR, dan Approval (`ReferenceSourceDisplay.vue`) dengan **Buka PO** berbasis `can_open && rfq.read`, **Buka PDF** via blob privat dengan object URL yang di-revoke otomatis, retensi nama PDF historis saat `download_path === null`, dan penanganan `403`/`404`/`500` (**Coba Lagi**).

## Cakupan dan rencana

- **Dalam cakupan:** Form PR biasa `direct_supplier` (buat, edit draft, perbaikan `revision_requested`), transport JSON/multipart & baca PDF privat, ringkasan review/detail/approval, penanganan error submit daftar/detail, tes unit, dan smoke Playwright desktop/mobile.
- **Di luar cakupan:** Perubahan backend/skema, aturan approval, jalur standar/PR konversi RFQ, Direct Purchase, portal supplier, OCR, penyalinan harga/item, dan deployment.
- **Kontrak backend (`var-www-erp-backend`):** Diverifikasi melalui `codebase-memory-mcp` pada `StorePurchaseRequisitionRequest::rules`, `UpdatePurchaseRequisitionRequest::rules`, `PurchaseRequisitionReferenceSourceService::formatResource`, `PurchaseRequisitionController::downloadReferenceQuotation`, dan `ApprovalRequestResource`.

## Solusi dan keputusan

- `src/utils/purchaseRequisitionReference.js` diperluas dengan validator PDF (`validateQuotationPdfFile`, batas `10.485.760` byte), guard path internal (`isSafeInternalReferenceQuotationPath`), penyusun payload (`resolveReferenceSourcePayload`), dan ekstraktor error submit referensi (`extractFirstReferenceSubmitError`).
- `src/services/api.js` melepas header default `Content-Type` secara aman saat request body adalah `FormData`, dan `src/services/purchaseRequisitionServices.js` mendukung multipart (`payload`, `quotation_pdf`, `_method=PUT`) serta `downloadPurchaseRequisitionReferenceQuotation()` (`responseType: 'blob'`, `skipGlobalLoader: true`, validasi path internal).
- `src/components/purchasing/ReferenceSourceDisplay.vue` menyatukan tampilan sumber referensi pada Review, Detail PR, Approval, dan mode baca-saja, termasuk penampil PDF privat inline berbasis Object URL yang langsung di-revoke saat ditutup, konteks berubah, atau unmount.

## Implementasi

| File | Perubahan |
| --- | --- |
| [`src/utils/purchaseRequisitionReference.js`](../../src/utils/purchaseRequisitionReference.js) | Konstanta `REFERENCE_SOURCE_TYPES` & `QUOTATION_PDF_MAX_BYTES`, `validateQuotationPdfFile()`, `formatFileSize()`, `isSafeInternalReferenceQuotationPath()`, `resolveReferenceSourcePayload()`, `isReferenceSourceErrorKey()`, `extractFirstReferenceSubmitError()`. |
| [`src/services/api.js`](../../src/services/api.js) | Melepas `Content-Type` default `application/json` pada interceptor saat `config.data instanceof FormData`. |
| [`src/services/purchaseRequisitionServices.js`](../../src/services/purchaseRequisitionServices.js) | Transport multipart opsional pada `createPurchaseRequisition()` dan `updatePurchaseRequisition()` (`_method=PUT`), serta `downloadPurchaseRequisitionReferenceQuotation()`. |
| [`src/composables/purchasing/usePurchaseRequisitionForm.js`](../../src/composables/purchasing/usePurchaseRequisitionForm.js) | State sumber referensi, `hydrateReferenceSourceFromPr()`, validasi draft vs submit, guard double-submit, payload JSON/multipart, serta pemetaan `413` dan `422`. |
| [`src/components/ui/BaseModal.vue`](../../src/components/ui/BaseModal.vue) | Penjagaan handler `Escape` (`hasTopmostOverlayAbove` + cek `defaultPrevented` & `data-base-modal-root="true"`) agar satu tekanan `Escape` hanya menutup dialog teratas (seperti pratinjau PDF di dalam `PurchaseRequisitionDetailModal`), mempertahankan modal induk, dan membiarkan `Escape` berikutnya menutup `BaseModal`. |
| [`src/components/purchasing/ReferenceSourceDisplay.vue`](../../src/components/purchasing/ReferenceSourceDisplay.vue) | Komponen reusable ringkasan sumber referensi, tautan **Buka PO** (`can_open && rfq.read`), penampil **Buka PDF** privat berbasis dialog modal (`@/components/ui/dialog`) dengan fokus awal pada tombol **Tutup**, perangkap fokus `Tab`/`Shift+Tab`, penutupan `Escape` langsung, pemulihan fokus ke tombol pemicu, dan pembersihan Object URL otomatis, serta area sentuh minimal `44px` (`min-h-11`) dan teks utama `16px` (`text-base`). |
| [`src/components/ui/AsyncSearchPicker.vue`](../../src/components/ui/AsyncSearchPicker.vue) | Prop opsional `triggerClass` (`triggerClass \|\| 'text-sm'`) agar pemilih **Supplier tujuan** dan **PO referensi** dapat menampilkan teks terpilih `16px` (`text-base`) tanpa mengganggu pemanggil lain. |
| [`src/components/purchasing/requisition/form/PRProcurementRouteSection.vue`](../../src/components/purchasing/requisition/form/PRProcurementRouteSection.vue) | UI **Sumber referensi** (`PO sebelumnya`, `Penawaran supplier`, `Belum ada referensi` / `Referensi lama`), input file tunggal `#pr-quotation-pdf-input` di luar `v-for` dengan helper `getActiveFileInput()`/`resetFileInputElement()` (agar klik & Enter pada **Pilih file PDF** / **Ganti PDF** selalu membuka `filechooser` dan mendukung pilih ulang), `trigger-class="text-base"` pada pemilih supplier/PO, catatan opsional, dan dialog konfirmasi perubahan konteks. |
| [`src/views/purchasing/PurchaseRequisitionCreateView.vue`](../../src/views/purchasing/PurchaseRequisitionCreateView.vue), [`PRReviewSection.vue`](../../src/components/purchasing/requisition/form/PRReviewSection.vue), [`PRDetailSummary.vue`](../../src/components/purchasing/detail/PRDetailSummary.vue), [`ApprovalReviewSummary.vue`](../../src/components/approval/ApprovalReviewSummary.vue) | Integrasi `ReferenceSourceDisplay` dan penerusan `prId` untuk review, detail PR, serta versi dokumen approval. |
| [`PurchaseRequisitionSubmitModal.vue`](../../src/components/purchasing/PurchaseRequisitionSubmitModal.vue), [`PurchaseRequisitionListView.vue`](../../src/views/purchasing/PurchaseRequisitionListView.vue) | Penanganan error `422` sumber referensi saat ajukan dari daftar/detail dengan pesan spesifik dan aksi **Lengkapi di Form Edit**. |
| [`tests/purchaseRequisitionReferenceSource.test.js`](../../tests/purchaseRequisitionReferenceSource.test.js), [`tests/browser/purchaseRequisitionReferenceSource.smoke.mjs`](../../tests/browser/purchaseRequisitionReferenceSource.smoke.mjs), [`purchaseOrderReferenceLookup.smoke.mjs`](../../tests/browser/purchaseOrderReferenceLookup.smoke.mjs), [`directRequisition.smoke.mjs`](../../tests/browser/directRequisition.smoke.mjs) | Tes unit transport/validasi/payload dan smoke Playwright Fase 3 (`1440×960` & `390×844`) serta penyesuaian regresi Fase 2. |

## Verifikasi dan hasil

| Perintah / skenario | Hasil |
| --- | --- |
| `npm test` | Lulus — `423/423` tes (`82` suite), `0` gagal. |
| `npm run build` | Lulus — `vite build` selesai dalam `2.45s`. |
| `PLAYWRIGHT_MODULE_PATH=... node tests/browser/purchaseRequisitionReferenceSource.smoke.mjs` | Lulus — `1440×960`, `390×844`, dan zoom `200%` (`720×480`), `0` `pageerror`, `0` overflow horizontal (API fixture tersimulasi: aktivasi **Pilih file PDF** & **Ganti PDF** lewat klik dan Enter menunggu `filechooser` pada kondisi kosong, lokal, tersimpan, pasca-tolak, dan pilih ulang pasca-hapus dengan `0` request simpan saat pilih/ganti dan `1` multipart saat simpan eksplisit; pengukuran teks **Supplier tujuan** `>= 16px` dan tombol **Buka PDF** Langkah 1 `>= 44px` di desktop/ponsel/reflow; dialog modal pratinjau PDF pada `PRDetailSummary` langsung dan di dalam `PurchaseRequisitionDetailModal` (`BaseModal`) asli dengan fokus awal terlihat pada tombol **Tutup**, perangkap `Tab`/`Shift+Tab`, `Escape` pertama menutup hanya dialog PDF + revoke Object URL + memulihkan fokus ke **Buka PDF** sembari mempertahankan Detail PR tetap terbuka, tombol **Tutup** bekerja, dan `Escape` kedua menutup Detail PR pada desktop & ponsel; susunan vertikal Langkah 1; persistensi hapus PDF tersimpan termasuk perpindahan jalur bolak-balik `direct_supplier → standard → direct_supplier` + buka ulang; pembungkusan nama PDF panjang 134 karakter tanpa spasi pada form & ringkasan; urutan Tab melewati input `sr-only` langsung ke `#pr-quotation-pdf-trigger`; pemulihan status `checked` kedua grup radio saat batal konfirmasi; fokus terlihat pasca `413`/`422`; multipart create/update `_method=PUT`; detail/approval/submit modal). |
| `PLAYWRIGHT_MODULE_PATH=... node tests/browser/purchaseOrderReferenceLookup.smoke.mjs` | Lulus — `1440×960` & `390×844` (API fixture tersimulasi). |
| `PLAYWRIGHT_MODULE_PATH=... node tests/browser/directRequisition.smoke.mjs` | Lulus — `1440px` & `390px` (API fixture tersimulasi). |
| `PLAYWRIGHT_MODULE_PATH=... CHROME_EXECUTABLE_PATH=/usr/bin/google-chrome node tests/browser/purchaseOrderRedesign.smoke.mjs` | Lulus — `1440px`, `1024px`, `390px` (API fixture tersimulasi). |
| UAT nyata terisolasi (`Vue → Laravel → MySQL 8.0.46 + storage privat`, DB `erp_uat_phase3_20261215`, storage `/tmp/erp_uat_phase3_storage`) | Lulus — 0 `pageerror`, dijalankan ulang dengan klik **Pilih file PDF**, klik **Ganti PDF**, dan **Enter** pada **Ganti PDF** via `filechooser`. PR #1 (PO `PO-UAT-P3-001`): `GET /api/v1/purchase-orders?page=1&reference_only=true&company_id=1&supplier_id=1&per_page=10` (`200`) → `POST /api/v1/purchase-requisitions` (`201`). PR #2 (PDF `penawaran-v1.pdf` draft lewat klik **Pilih file PDF** → edit multipart ganti `penawaran-v2.pdf` lewat klik **Ganti PDF** & ajukan): `POST` (`201`) → `GET /2` (`200`) → `POST /2` `_method=PUT` (`200`). Approver baca PO (`200`) & unduh PDF privat (`200`, byte cocok `UAT-V2`). Akun di luar perusahaan ditolak PDF (`403`) & lookup PO kosong (`0` hasil). Saat approver minta revisi dan pemohon ganti `penawaran-v3-draft.pdf` lewat **Enter** pada **Ganti PDF** lalu simpan draft revisi (`POST /2` `200`), tracker approval tetap membekukan versi diajukan (`penawaran-v2.pdf`, catatan `QUO-UAT-V2`, `download_path: null`). MySQL: `2` PR, item `qty=3` & `estimated_price=55000`, `payment_terms`/`delivery_address` cocok, `0` `stock_ledger_entries`, `0` `stock_balances`, `0` `stock_movements`, `1` berkas tersimpan. Pembersihan terverifikasi: storage privat dihapus (`true`) dan `information_schema.schemata` count `= 0`. |
| `git diff --check` (`erp-frontend` & `erp-backend`) | Lulus — tidak ada masalah whitespace/konflik. |

## Risiko dan tindak lanjut

- [ ] Jalankan review ulang Codex (`review`) terhadap perbaikan Fase 3 sebelum commit, push, atau deployment.
- [ ] Observasi pengguna pertama kali (non-teknis) pada form baru untuk skenario PDF dan tanpa referensi saat sesi UAT bisnis sebelum rilis.

## Deployment dan pemulihan

Belum dilakukan commit, push, maupun deployment ke staging/produksi. Perubahan masih berada pada working tree lokal.
