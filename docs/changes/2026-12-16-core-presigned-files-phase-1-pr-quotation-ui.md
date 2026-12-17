# Core Files — Fase 1 · Presigned URL untuk PDF Penawaran PR di Vue

## Ringkasan

| Atribut | Nilai |
| --- | --- |
| Tanggal | 2026-12-16 |
| Jenis | Fitur (Core Files — Fase 1) |
| Status pekerjaan | Selesai lokal pasca perbaikan audit (unit test, build, dan smoke Playwright multipart + presigned + regresi audit D1–D12 lulus; menunggu review ulang; bucket privat & preflight lokal lulus `200`/`403`/`204`, UAT end-to-end presigned nyata masih tertunda karena flag `false` & lifecycle staging belum tersedia) |
| Sprint / issue / PR | — |
| Plan terkait | [core-presigned-files-phase-1-pr-quotation-ui.md](../plans/core-presigned-files-phase-1-pr-quotation-ui.md) dan [core-presigned-files-review-fixes.md](../plans/core-presigned-files-review-fixes.md) |
| Status rilis | Implemented & tested locally (API tersimulasi untuk jalur multipart & presigned); UAT stack presigned nyata belum dijalankan; belum deployed |

## Masalah dan dampak

Pada baseline Purchasing Fase 3, form PR repeat order (`direct_supplier`) selalu mengirim PDF penawaran melalui request multipart ke Laravel yang menulis langsung ke disk lokal privat. Fase 1 Core Files mengintegrasikan presigned POST dan presigned GET agar PDF baru berpindah langsung antara browser dan MinIO/S3 privat sembari mempertahankan alur pemohon, fallback multipart/stream untuk backend lama atau flag nonaktif, serta kontrol akses dan pratinjau modal yang sudah teruji.

## Tujuan dan kriteria penerimaan

- [x] Akses endpoint `capabilities`, `initiate`, `complete`, dan `download-url` melalui client ERP terautentikasi, serta klien storage terpisah tanpa cookie/token ERP/XSRF/referrer dan validasi origin/skema berbasis lingkungan (`VITE_PRESIGNED_STORAGE_ORIGINS` / loopback dev / HTTPS produksi).
- [x] Pengaturan transport presigned pada `usePurchaseRequisitionForm::handleSubmit`: hitung SHA-256 sekali per file via Web Crypto (dengan pesan jelas bila bukan secure context), urutan field server lalu `file` terakhir, verifikasi `complete`, payload JSON tunggal (`reference_source.quotation_upload_id` tanpa `quotation_pdf`/`po_id`/`remove_quotation_file`), snapshot retry in-memory (**Coba simpan lagi**) yang mengirim payload persis saat save terputus jaringan, serta pembatalan & pengabaian hasil usang saat konteks berubah atau form ditutup.
- [x] Pengumuman status non-fokus (`Menyiapkan PDF`, `Mengunggah PDF`, `Memeriksa PDF`, `Menyimpan PR`) serta panel error/retry di dekat kontrol PDF (Langkah 1) dan saat berada di Langkah 2/3, plus penguncian tombol selama konfirmasi/submit/pemulihan simpan.
- [x] Integrasi `ReferenceSourceDisplay::openPdf` dengan resolver `download-url` (`transport: "presigned"` dengan refresh otomatis maksimal 1× saat storage `403`/`400`, `transport: "stream"` dengan validasi path internal + kecocokan ID PR, fallback legacy `404` hanya bila `capabilities` juga `404`, `404` terstruktur tetap sebagai berkas hilang, dan preview lokal tanpa request jaringan untuk file belum tersimpan).
- [ ] UAT nyata pada stack terisolasi (`Vue → Laravel → MySQL + MinIO privat`) dengan `file_upload_sessions` termigrasi, `PR_QUOTATION_PRESIGNED_ENABLED=true`, bucket `erp-pr-quotations-private`, lifecycle staging, dan CORS origin Vue.

## Cakupan dan rencana

- **Dalam cakupan:** PR biasa jalur `direct_supplier` opsi **Unggah penawaran PDF** (buat, edit/ganti, ajukan/ajukan ulang, hapus, pratinjau lokal & tersimpan, fallback multipart/stream), unit test kontrak presigned, dan perluasan smoke Playwright desktop/mobile.
- **Di luar cakupan:** Perubahan Laravel/skema, migrasi DB, pembuatan bucket MinIO atau konfigurasi CORS server, deployment, migrasi PDF lama, unggahan generik, RFQ/Direct Purchase/portal supplier, OCR, dan aturan approval/ledger.
- **Kontrak backend (`var-www-erp-backend`):** Diverifikasi via `codebase-memory-mcp` dan pembacaan sumber aktual pada `routes/api.php`, `PurchaseRequisitionQuotationUploadController`, `InitiatePurchaseRequisitionQuotationUploadRequest`, `PurchaseRequisitionPresignedQuotationService`, `PresignedUploadException`, dan `bootstrap/app.php`.

## Solusi dan keputusan

- Modul utilitas baru `src/utils/presignedQuotationUpload.js` memisahkan validasi origin/skema storage (`validatePresignedStorageUrl`), perhitungan SHA-256 Web Crypto & UUID v4 (`computeFileSha256`, `generateClientRequestId`), konstruksi `FormData` dengan `file` di urutan terakhir (`buildPresignedPostFormData`), klien storage tanpa kredensial ERP (`uploadFileToPresignedPost`, `downloadBlobFromPresignedUrl` memakai `credentials: 'omit'`, `referrerPolicy: 'no-referrer'`, `redirect: 'error'`), sanitasi pesan error agar signed URL tidak bocor (`sanitizeSensitiveErrorMessage`), parser `Retry-After`, serta kunci konteks (`buildPresignedContextKey`).
- `src/services/purchaseRequisitionServices.js` menambah 4 fungsi endpoint Core Files (`getPurchaseRequisitionQuotationUploadCapabilities`, `initiatePurchaseRequisitionQuotationUpload`, `completePurchaseRequisitionQuotationUpload`, `getPurchaseRequisitionReferenceQuotationDownloadUrl`) dan menjaga larangan kombinasi `quotation_upload_id` dengan `quotationPdf`.
- `src/composables/purchasing/usePurchaseRequisitionForm.js` mengelola seluruh sesi upload dan `pendingSaveSnapshot` hanya di memori per instance (tidak pernah menyimpan signed URL, field POST, file, atau snapshot ke `localStorage`/`sessionStorage`), dengan `AbortController` dan `uploadRunToken` untuk mengabaikan hasil konteks lama.

## Implementasi

| File | Perubahan |
| --- | --- |
| [`src/utils/presignedQuotationUpload.js`](../../src/utils/presignedQuotationUpload.js) | Utilitas baru untuk stage/status presigned, validasi origin/skema, Web Crypto SHA-256 & UUID, `FormData` berurutan (`file` terakhir), klien upload/download storage tanpa kredensial ERP, sanitasi error, `Retry-After`, dan context key. |
| [`src/utils/purchaseRequisitionReference.js`](../../src/utils/purchaseRequisitionReference.js) | Dukungan `maxBytes` dinamis pada `validateQuotationPdfFile()`, `quotationUploadId` pada `resolveReferenceSourcePayload()` (tanpa `remove_quotation_file`/`po_id`), dan kunci error `quotation_upload_id`/`filename`/`size`/`sha256`/`client_request_id` pada `isReferenceSourceErrorKey()`. |
| [`src/services/purchaseRequisitionServices.js`](../../src/services/purchaseRequisitionServices.js) | Tambah `getPurchaseRequisitionQuotationUploadCapabilities()`, `initiatePurchaseRequisitionQuotationUpload()`, `completePurchaseRequisitionQuotationUpload()`, `getPurchaseRequisitionReferenceQuotationDownloadUrl()`, dan guard kombinasi `quotation_upload_id` + `quotationPdf`. |
| [`src/composables/purchasing/usePurchaseRequisitionForm.js`](../../src/composables/purchasing/usePurchaseRequisitionForm.js) | Orkestrasi capability/init/upload/complete/save, penguncian transport presigned per identitas `(contextKey, File)` (`lockedPresignedFile`) sehingga seluruh jalur pemulihan (retry sesi aktif, pemulihan otomatis `410`, klik **Mulai sesi unggah baru**, retry respons init hilang dengan `client_request_id` semula, dan klik ulang pasca `409 presigned_upload_disabled`) tetap pada transport `presigned` tanpa beralih diam-diam ke multipart (sementara unggahan baru tanpa sesi tetap memakai fallback), pemisahan `409 presigned_upload_disabled` sebagai kegagalan layanan unggah (bukan konflik simpan PR), invalidasi sesi berbasis identitas objek `File` & kecocokan `sha256`, batas pemulihan otomatis `410` maksimal 1 sesi pengganti per aksi, pemetaan `422` `supplier_id` dari inisiasi ke `direct_supplier_id` di Langkah 1 + fokus ke pemilih supplier, guard respons save usang pasca unmount/navigasi/ganti konteks, `pendingSaveSnapshot` in-memory (**Coba simpan lagi**) untuk hasil save belum pasti (`network`, `500`/`502`/`503`/`504`) tanpa init/upload/complete ulang, pelepasan segera `isSubmitting` saat pre-save dibatalkan ganti konteks tanpa melepas lock operasi baru, penanganan `410` definitif (**Mulai sesi unggah baru**) vs `410` saat pemulihan (**Periksa Daftar PR**), dan penegakan `Retry-After` pada semua jalur submit termasuk keyboard & resume dari tahap `complete` pada `429`. |
| [`src/components/purchasing/requisition/form/PRProcurementRouteSection.vue`](../../src/components/purchasing/requisition/form/PRProcurementRouteSection.vue) | Live region `role="status"` (`Menyiapkan PDF`/`Mengunggah PDF`/`Memeriksa PDF`/`Menyimpan PR`), panel error/retry & tautan daftar PR (disembunyikan saat `isSaveRecoveryLocked` agar tidak duplikat dengan banner luar fieldset), penguncian tombol saat submit/recovery, serta pratinjau lokal via `ReferenceSourceDisplay`. |
| [`src/views/purchasing/PurchaseRequisitionCreateView.vue`](../../src/views/purchasing/PurchaseRequisitionCreateView.vue) | Pembungkusan input form dengan `<fieldset :disabled="isSaveRecoveryLocked">` agar payload tidak dapat diubah selama pemulihan simpan, penempatan banner status/retry di luar fieldset, dan penguncian tombol bilah aksi selama konfirmasi/submit/recovery. |
| [`src/components/purchasing/ReferenceSourceDisplay.vue`](../../src/components/purchasing/ReferenceSourceDisplay.vue) | Resolver `download-url` (`presigned` dengan 1× auto-refresh saat storage `403`/`400`, `stream` tervalidasi, fallback legacy `404` terkonfirmasi `capabilities` `404`), preview lokal via `URL.createObjectURL(localFile)` (`0` request jaringan), dan watcher identitas lampiran lengkap (`referenceSource`, `quotationFile`, `name`, `size`, `id`, `sha256`, `download_path`) agar penggantian PDF pada PR yang sama selalu membatalkan GET lama. |
| [`tests/presignedQuotationUpload.test.js`](../../tests/presignedQuotationUpload.test.js) | Suite unit test baru (11 kasus) untuk validasi origin/HTTPS, SHA-256 & Web Crypto unavailable, urutan `FormData`, klien storage tanpa kredensial, sanitasi error, `Retry-After`, context key, payload JSON presigned, dan path endpoint ERP. |
| [`tests/browser/purchaseRequisitionReferenceSource.smoke.mjs`](../../tests/browser/purchaseRequisitionReferenceSource.smoke.mjs) | Penambahan skenario presigned (preview lokal 0 request, capability → init → storage POST urutan `file` terakhir → complete → save putus jaringan → **Coba simpan lagi** replay `200`, signed GET dengan 1× refresh pasca `403`, structured `404` tanpa fallback stream, dan `403` akses dicabut) di samping jalur multipart/stream pada `1440×960` dan `390×844`. |

## Verifikasi dan hasil

| Perintah / skenario | Hasil |
| --- | --- |
| `npm test` | Lulus — seluruh suite termasuk `tests/presignedQuotationUpload.test.js` (11 tes baru; total `434/434` tes, `83` suite, `0` gagal). |
| `npm run build` | Lulus — `vite build` selesai dalam `2.59s`. |
| `PLAYWRIGHT_MODULE_PATH=... node tests/browser/purchaseRequisitionReferenceSource.smoke.mjs` | Lulus — `1440×960`, `390×844`, dan reflow viewport `720×480` (terpisah dari pemeriksaan zoom Chromium asli 200% pada profil sementara yang juga lulus dengan lebar CSS `720px` tanpa gulir horizontal, nama PDF panjang, Tab/Shift+Tab, Enter, dan Escape), `0` `pageerror`, mencakup jalur multipart/stream, presigned/replay/local-preview/signed-GET, serta 14 regresi audit (D1–D13 + penggantian metadata PDF pada PR yang sama, termasuk D13 tombol retry pasca `503`/`429` pada tahap `capabilities` memeriksa ulang `capabilities` dan fallback multipart dengan `0` init/upload/complete sembari mempertahankan D8–D12) pada API fixture tersimulasi. |
| `PLAYWRIGHT_MODULE_PATH=... node tests/browser/purchaseOrderReferenceLookup.smoke.mjs` | Lulus — `1440×960` & `390×844` (API fixture tersimulasi). |
| `PLAYWRIGHT_MODULE_PATH=... node tests/browser/directRequisition.smoke.mjs` | Lulus — `1440px` & `390px` (API fixture tersimulasi). |
| `git diff --check` | Lulus — tidak ada masalah whitespace/konflik. |
| Pemeriksaan lingkungan UAT presigned (`php artisan migrate:status`, MinIO health & `HeadBucket`, preflight lokal, `.env` backend) | Migrasi `file_upload_sessions` berstatus `Ran`, MinIO health & `HeadBucket` (`erp-pr-quotations-private`) lulus `200`, akses anonim ditolak (`403`), dan preflight lokal POST/GET lulus `204` (`localhost:5173`, `127.0.0.1:5173`). Terpisah dari pemeriksaan kesiapan bucket/preflight tersebut, UAT end-to-end presigned nyata (transfer upload/unduh MinIO + CORS nyata) masih tertunda karena `presigned_files.enabled=false` dan lifecycle staging belum tersedia (`NoSuchLifecycleConfiguration`). |

## Risiko dan tindak lanjut

- [ ] Jalankan audit/review frontend (`review`) untuk Core Files Fase 1.
- [ ] Jalankan UAT nyata `Vue → Laravel → MySQL + MinIO privat` setelah backend uji memiliki migrasi `file_upload_sessions`, `PR_QUOTATION_PRESIGNED_ENABLED=true`, bucket privat `erp-pr-quotations-private`, lifecycle staging, dan CORS origin Vue.

## Deployment dan pemulihan

Belum dilakukan commit, push, maupun deployment ke staging/produksi. Perubahan masih berada pada working tree lokal.
