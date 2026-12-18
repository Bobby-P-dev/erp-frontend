# Core Company — Fase 1 · Integrasi Alamat Perusahaan dan Pengiriman Purchasing di Frontend

## Ringkasan

| Atribut | Nilai |
| --- | --- |
| Tanggal | 2026-12-17 |
| Jenis | Fitur / Fase 1 |
| Status pekerjaan | Lulus audit lokal putaran 4 (UAT operasional & deployment belum dilakukan) |
| Sprint / issue / PR | Core Company — Fase 1 |
| Plan terkait | [core-company-address-phase-1-frontend.md](../plans/core-company-address-phase-1-frontend.md) |
| Status rilis | Belum dideploy (belum commit/push/deploy) |

## Masalah dan dampak

Master Company belum memiliki kolom/input alamat fisik pengiriman, sementara form PR `direct_supplier` dan PO masih menyediakan textarea alamat bebas, serta RFQ create dan Portal Supplier mengandung fallback alamat hardcode. Hal ini memungkinkan alamat pengiriman pada dokumen Purchasing berbeda dari perusahaan transaksi.

## Tujuan dan kriteria penerimaan

- [x] Admin yang berhak (pegawai internal aktif ber-role `Super Admin`, atau `Admin` dengan strict permission `admin.read`) mengelola satu alamat fisik multiline (maks. 2.000 Unicode code point, whitespace-only dinormalisasi ke `null`) pada Master Company; pengguna lain tidak melihat/memanggil aksi mutasi dan `403` menutup mutasi.
- [x] Form PR `direct_supplier` (Langkah 1 & Review) dan RFQ (`Procurement Plan` & `Initial Need`) menampilkan preview **Alamat pengiriman** read-only dari PT efektif dengan exact-ID lookup, `AbortController`/version guard, pembedaan state (`unselected`, `loading`, `resolved`, `missing`, `legacy_contract`, `not_found`, `error`), dan tanpa fallback hardcode.
- [x] Payload **baru** PR (JSON, multipart, presigned), RFQ (`POST /rfqs`, `PATCH /rfqs/{id}`), dan PO (generate & `PATCH /purchase-orders/{id}`) tidak menyertakan `delivery_address`; snapshot retry presigned yang sudah dibekukan tetap dikirim persis tanpa regenerasi/re-upload.
- [x] Error `422` `direct_purchase_terms.delivery_address` (PR create/edit/submit/modal/list/resubmit) dan `422` `delivery_address` (RFQ create+publish/list/detail) ditangani terpisah tanpa keliru dianggap error referensi PO/PDF; gagal publish RFQ mempertahankan draf tersimpan dan mengarahkan retry pada ID yang sama.
- [x] Detail PR, Approval aktif & riwayat (`submission_round`, `submission_history`), PDF PR, RFQ detail, PO detail, dan Portal Supplier menampilkan snapshot API (`Belum dicantumkan` / `—` untuk `null`) tanpa fallback alamat hardcode dan tanpa `v-html`; `approvalActionServices.js` mempropagasi `401`/`403`/`404` tanpa fallback mock, dan `ApprovalReviewDrawer.vue` mencegah kebocoran `props.task` saat akses ditolak.
- [x] Uji integrasi nyata Vue–Laravel pada database uji terisolasi (SQLite scratch) dengan migrasi `2026_12_17_100000_add_address_to_companies_table` berstatus `Ran` (tanpa menyentuh DB dev operasional `erp`).

## Perbaikan Pasca Review (17 Desember 2026)

Seluruh temuan pada [core-company-address-phase-1-frontend-review-fixes.md](../plans/core-company-address-phase-1-frontend-review-fixes.md) (putaran 1–4) telah diperbaiki:
1. **[High] `approvalActionServices.js` (keputusan approval & resubmit):** Menghapus fallback mock `401`/`404` pada `processApprovalDecision` dan `resubmitDocument` sehingga kegagalan HTTP selalu dipropagasi tanpa notifikasi sukses palsu, pengurangan `pendingCount` optimistik, atau emit `acted`/`action-success`/`close`.
2. **[High & Medium] `ApprovalReviewDrawer.vue` (loading, kepemilikan dialog loading global, pencabutan izin & respons decision tertunda lintas user/task):** Menghapus fallback `props.task` selama loading/error (`isTrackerVerified`), menangkap penuh konteks keputusan sebelum `await`, membatalkan efek pasca-await bila user/task/drawer berubah atau unmount, serta menambahkan `releaseOwnedLoading(decisionGen)` agar dialog `[data-feedback-type="loading"]` milik decision segera ditutup sebelum reset/revalidasi (termasuk PR `409` dengan alert konflik yang dapat ditutup dan quotation `403` saat pergantian task selama revalidasi) tanpa pernah menutup dialog milik operasi baru.
3. **[Medium] `useCompanyDeliveryAddress.js` (prioritas cache & PT nonaktif):** Memeriksa `sessionCache` sebelum relasi `company` lama saat `!forceRefresh` agar hasil refresh terbaru tidak tertimpa, serta membedakan `is_active: false` sebagai status `inactive` (bukan `resolved`).
4. **[Medium] `CompanyView.vue` (focus trap):** Menambahkan focus trap `Tab`/`Shift+Tab` dua arah pada dialog create/edit dan baca alamat lengkap (`1440×960`, `390×844`, `720×480` zoom 200%).
5. **[Low] Sinkronisasi dokumentasi:** Menyelaraskan status antara change record, plan, dan `docs/README.md`.

## Cakupan dan rencana

Mengikuti [core-company-address-phase-1-frontend.md](../plans/core-company-address-phase-1-frontend.md) dan kontrak backend terverifikasi pada `var-www-erp-backend` (`CompanyController`, `CompanyResource`, `CompanyPolicy`, `CompanyDeliveryAddressService`, `RfqDraftInput`, `ProcurementPlanResource`, `PurchaseRequisitionResource`, `ApprovalRequestResource`, `PurchaseRequisitionReferenceSourceService`).

## Solusi dan keputusan

- **Utilitas & Composable Terpusat:** `src/utils/companyAddress.js` menampung penghitungan Unicode code point (`Array.from`), normalisasi alamat, validasi form (2.000 code point, preservasi kontrak legacy bila field `address` absen & tidak disentuh), pengecekan RBAC ketat `canManageCompanyMaster` (menghindari bypass `hasPermission()` pada Admin), exact-ID lookup lintas paginasi (`resolveCompanyRecordById`), dan ekstraksi error `422`. `src/composables/useCompanyDeliveryAddress.js` menyediakan state preview per-form dengan cache sesi, `AbortController`, dan sequence guard.
- **Preview & Riwayat Reusable:** `CompanyDeliveryAddressPreview.vue` dipakai bersama di PR Langkah 1, PR Review, dan RFQ Terms (di luar disclosure opsional). `SubmissionHistoryPanel.vue` merender `submission_round` dan `submission_history` pada Detail PR dan Approval Summary dengan tetap mematuhi `can_open` dan `download_path` dari entri histori melalui `ReferenceSourceDisplay.vue`.
- **Keamanan & Akses:** Menghapus fallback mock `401`/`404` pada `getApprovalHistory`, `getApprovalTracker`, dan `getApprovalTrackerByDocument` di `approvalActionServices.js`, serta menambahkan guard `trackerAccessDenied` di `ApprovalReviewDrawer.vue` agar kegagalan `401`/`403`/`404` tidak membocorkan data `props.task` maupun tombol aksi approval.

## Implementasi

| File | Perubahan |
| --- | --- |
| [src/utils/companyAddress.js](../../src/utils/companyAddress.js) | Helper baru: Unicode length, normalisasi alamat, validasi Master Company, strict RBAC `canManageCompanyMaster`, exact-ID pagination lookup, dan parser error API. |
| [src/composables/useCompanyDeliveryAddress.js](../../src/composables/useCompanyDeliveryAddress.js) | Composable baru untuk preview alamat pengiriman per konteks form dengan `AbortController` + sequence guard + cache sesi + refresh eksplisit. |
| [src/components/purchasing/CompanyDeliveryAddressPreview.vue](../../src/components/purchasing/CompanyDeliveryAddressPreview.vue) | Komponen baru preview alamat pengiriman read-only multiline, aksesibel, membedakan state loading/unselected/resolved/missing/legacy/error + server error. |
| [src/components/purchasing/SubmissionHistoryPanel.vue](../../src/components/purchasing/SubmissionHistoryPanel.vue) | Komponen baru panel `submission_round` dan `submission_history` dengan snapshot alamat & RBAC tautan PO/PDF per round. |
| [src/services/companyServices.js](../../src/services/companyServices.js) | Dukung `config` (`AbortController` signal) & `params` axios pada `getCompanies`. |
| [src/views/admin/master/CompanyView.vue](../../src/views/admin/master/CompanyView.vue) | Input textarea **Alamat perusahaan** (2.000 Unicode code point), validasi & mapping error 422, modal baca alamat lengkap + Escape, strict RBAC, penutupan mutasi pasca `403`, loading/empty/error + stale guard. |
| [src/composables/purchasing/usePurchaseRequisitionForm.js](../../src/composables/purchasing/usePurchaseRequisitionForm.js) | Integrasi `deliveryAddressPreview`, hapus `delivery_address` dari payload baru (tetap mempertahankan `pendingSaveSnapshot` presigned), hapus fallback PT hardcode (`6`/pertama/`PADMA SOODE`), tambah sequence guard divisi/approval config, fokus error `direct_purchase_terms.delivery_address`. |
| [src/components/purchasing/requisition/form/PRProcurementRouteSection.vue](../../src/components/purchasing/requisition/form/PRProcurementRouteSection.vue) | Ganti textarea alamat dengan `CompanyDeliveryAddressPreview` read-only. |
| [src/components/purchasing/requisition/form/PRReviewSection.vue](../../src/components/purchasing/requisition/form/PRReviewSection.vue) | Tampilkan `CompanyDeliveryAddressPreview` sinkron pada Step 3 Review. |
| [src/views/purchasing/PurchaseRequisitionCreateView.vue](../../src/views/purchasing/PurchaseRequisitionCreateView.vue) | Teruskan `deliveryAddressPreview` & `refreshDeliveryAddress` ke Langkah 1 dan Review. |
| [src/utils/purchaseRequisitionReference.js](../../src/utils/purchaseRequisitionReference.js) | Pisahkan klasifikasi `isDeliveryAddressError` dari `isReferenceError` pada `extractFirstReferenceSubmitError`. |
| [src/components/purchasing/PurchaseRequisitionSubmitModal.vue](../../src/components/purchasing/PurchaseRequisitionSubmitModal.vue) | Tangani `422` alamat pengiriman tanpa menawarkan "Lengkapi di Form Edit"; tampilkan tautan Master Company hanya untuk admin berhak. |
| [src/views/purchasing/PurchaseRequisitionListView.vue](../../src/views/purchasing/PurchaseRequisitionListView.vue) | Tangani error alamat pengiriman pada submit/resubmit tanpa keliru sebagai error referensi. |
| [src/utils/rfqSource.js](../../src/utils/rfqSource.js) | Hilangkan `delivery_address` dari `buildRfqDraftPayload`. |
| [src/composables/purchasing/useRfqCreateForm.js](../../src/composables/purchasing/useRfqCreateForm.js) | Hapus alamat hardcode, integrasikan `deliveryAddressPreview` untuk Procurement Plan (batasi additional plan satu PT) & Initial Need (PT aktor), tangani gagal publish setelah create dengan mempertahankan ID draf. |
| [src/components/purchasing/rfq/form/RfqTermsFormSection.vue](../../src/components/purchasing/rfq/form/RfqTermsFormSection.vue) | Tampilkan `CompanyDeliveryAddressPreview` di luar disclosure opsional; hapus textarea alamat bebas. |
| [src/views/purchasing/RfqCreateView.vue](../../src/views/purchasing/RfqCreateView.vue) | Teruskan `deliveryAddressPreview` & `refreshDeliveryAddress`. |
| [src/composables/purchasing/useRfqDetail.js](../../src/composables/purchasing/useRfqDetail.js), [src/composables/purchasing/useRfqList.js](../../src/composables/purchasing/useRfqList.js), [src/components/purchasing/rfq/detail/RfqMetadataCards.vue](../../src/components/purchasing/rfq/detail/RfqMetadataCards.vue) | Tangani `422 errors.delivery_address` pada publish; tampilkan snapshot atau `Belum dicantumkan`. |
| [src/components/purchasing/order/PurchaseOrderDetail.vue](../../src/components/purchasing/order/PurchaseOrderDetail.vue) | Kunci `po.delivery_address` read-only pada form edit dan hilangkan dari payload `PATCH /purchase-orders/{id}`. |
| [src/services/approval/approvalActionServices.js](../../src/services/approval/approvalActionServices.js) | Hapus fallback mock `401`/`404` pada `getApprovalHistory`, `getApprovalTracker`, dan `getApprovalTrackerByDocument`. |
| [src/components/approval/ApprovalReviewDrawer.vue](../../src/components/approval/ApprovalReviewDrawer.vue), [src/components/approval/ApprovalReviewSummary.vue](../../src/components/approval/ApprovalReviewSummary.vue), [src/components/purchasing/detail/PRDetailSummary.vue](../../src/components/purchasing/detail/PRDetailSummary.vue) | Cegah kebocoran `props.task` pada `401`/`403`/`404` tracker; tampilkan snapshot alamat & `SubmissionHistoryPanel`. |
| [src/utils/pdf/purchaseRequisitionPdfGenerator.js](../../src/utils/pdf/purchaseRequisitionPdfGenerator.js), [src/views/portal/supplier/SupplierRfqListView.vue](../../src/views/portal/supplier/SupplierRfqListView.vue), [src/components/purchasing/rfq/portal/SupplierRfqHeaderBanner.vue](../../src/components/purchasing/rfq/portal/SupplierRfqHeaderBanner.vue), [src/views/portal/supplier/SupplierPurchaseOrderDetailView.vue](../../src/views/portal/supplier/SupplierPurchaseOrderDetailView.vue) | Hapus fallback alamat hardcode dan tampilkan `Belum dicantumkan` untuk data historis `null`. |
| [tests/companyAddress.test.js](../../tests/companyAddress.test.js), [tests/approval.test.js](../../tests/approval.test.js), [tests/browser/companyAddress.smoke.mjs](../../tests/browser/companyAddress.smoke.mjs), [tests/browser/directRequisition.smoke.mjs](../../tests/browser/directRequisition.smoke.mjs), [tests/browser/purchaseRequisitionReferenceSource.smoke.mjs](../../tests/browser/purchaseRequisitionReferenceSource.smoke.mjs) | Tes unit & smoke browser baru serta pembaruan fixture lama agar memverifikasi kontrak aktual. |

## Verifikasi dan hasil

| Perintah / skenario | Hasil |
| --- | --- |
| `php artisan migrate:status` (`/var/www/erp-backend`) | `2026_12_17_100000_add_address_to_companies_table` berstatus `Pending` pada DB dev lokal (tidak dimodifikasi). |
| `node --test tests/companyAddress.test.js ... tests/supplierPortal.test.js` (11 file target) | **PASS** — `132/132` tes (`30` suite), 0 gagal. |
| `node --test` 11 file target plan | **PASS** — `136/136` tes (`32` suite, termasuk `18/18` pada `tests/companyAddress.test.js` dan regresi HTTP `401`/`403`/`404` pada `processApprovalDecision`/`resubmitDocument`). |
| `npm test` | **PASS** — `452/452` tes (`89` suite), 0 gagal. |
| `npm run build` | **PASS** — `vite build` selesai dalam `2.67s`, 0 error. |
| `node tests/browser/companyAddress.smoke.mjs` | **PASS** — Master Company CRUD/Unicode/focus trap `Tab`/`Shift+Tab`/Escape (`1440×960`, `390×844`, `720×480` zoom 200%, 0 overflow), RBAC strict Admin, PR submit modal 422, RFQ terms preview, PO edit read-only tanpa key `delivery_address`, Submission History + Portal tanpa hardcode, Approval Drawer delayed `403`, tracker `200` → decision `401`/`403`/`404`, respons decision tertunda `200`/`403`/`409` lintas pergantian user & task, konflik PR `409` dalam task aktif (loading global tertutup, alert konflik dapat ditutup, snapshot terbarui), quotation `403` dengan task switch selama revalidasi GET tertahan (loading global tertutup sebelum revalidasi, task baru tetap dapat digunakan), dan status `cancelled` dengan `submission_history: []`. |
| Integrasi nyata Vue–Laravel (SQLite uji terisolasi, `2026_12_17_100000_add_address_to_companies_table` `Ran`) | **PASS** — (1) Super Admin Master Company UI CRUD + reload tersimpan, (2) Strict RBAC (`Admin+admin.read` `200`; `Admin` tanpa `admin.read` / `Staff` / `Supplier` `403`; `Inactive` diblokir login `422`), (3) PR `direct_supplier` draft `201` → submit `422` `direct_purchase_terms.delivery_address` → isi master → submit `200` → ubah master → snapshot tetap, (4) RFQ `initial_need` draft `201` → publish `422` `delivery_address` → isi master → retry publish ID sama `200` → ubah master → snapshot tetap. DB dev operasional tidak dimodifikasi. |
| Backend PHPUnit (`CompanyAddressTest`, `CompanyDeliveryAddressTest` di SQLite `:memory:`) | **PASS** — `15` tes, `482` assertions (terverifikasi pada audit ulang). |
| `node tests/browser/prSubmitWorkflow.smoke.mjs` | **PASS** (`1440px` & `390px`). |
| `node tests/browser/directRequisition.smoke.mjs` | **PASS** (`1440px` & `390px`). |
| `node tests/browser/purchaseRequisitionReferenceSource.smoke.mjs` | **PASS** (`1440×960` & `390×844`, multipart + presigned + D1–D13). |
| `node tests/browser/rfqInitialNeed.smoke.mjs` | **PASS** (`1440px` & `390px`). |
| `node tests/browser/rfqRequisitionLifecycle.smoke.mjs` | **PASS** (`1440px` & `390px`). |
| `node tests/browser/requisitionPurchaseOrders.smoke.mjs` | **PASS** (`1440px` & `390px`). |
| `node tests/browser/purchaseOrderRedesign.smoke.mjs` | **PASS** (`1440px`, `1024px`, `390px` + Phase 4 receiving destination). |
| `git diff --check` | **PASS** — 0 masalah whitespace/conflict marker. |

**Keterbatasan & batas verifikasi:** Delapan smoke Playwright berjalan terhadap API fixture tersimulasi. Integrasi nyata Vue–Laravel berjalan pada SQLite uji terisolasi yang dimigrasi (`2026_12_17_100000_add_address_to_companies_table` `Ran`) untuk Master Company UI CRUD, RBAC 5 peran, PR `direct_supplier`, dan RFQ `initial_need` melalui client Vue nyata; interaksi form penuh PR/RFQ, jalur PO, dan presigned diuji pada smoke fixture serta kontrak backend melalui PHPUnit. Transfer PDF ke MinIO nyata, migrasi DB dev/operasional `erp`, UAT operasional (pengisian alamat resmi PT), dan deployment belum dijalankan.

## Risiko dan tindak lanjut

- [ ] Jalankan UAT bisnis (termasuk pengisian alamat resmi PT di Master Company dan transfer PDF MinIO bila aktif) di lingkungan staging/operasional setelah migrasi backend diterapkan.
- [x] Review ulang akhir oleh Planner/Reviewer lulus lokal (17 Desember 2026 WIB). [Bukti audit putaran 4](../plans/core-company-address-phase-1-frontend-review-fixes.md).

## Deployment dan pemulihan

Belum dideploy. Urutan rilis yang direkomendasikan: deploy backend + jalankan migrasi `2026_12_17_100000_add_address_to_companies_table` → deploy frontend → admin mengisi alamat resmi pada Master Company → UAT operasional.
