# Portal Supplier — Inventory Sprint 3 Fase 5: Akses Supplier Nonaktif dan Pencatatan Pengiriman PO

## Ringkasan

| Atribut | Nilai |
| --- | --- |
| Tanggal | 2026-11-24 |
| Jenis | Hasil sprint (Fase 5 — Portal Supplier + perbaikan akses backend) |
| Status pekerjaan | Selesai lokal (menunggu checkpoint pengguna sebelum Fase 6) |
| Sprint / issue / PR | Inventory Sprint 3 — Fase 5 |
| Plan terkait | [Blueprint Fase 5](/var/www/erp-backend/docs/plans/inventory-sprint-3-phase-5-supplier-portal.md) \| [Plan Sprint 3](/var/www/erp-backend/docs/plans/inventory-sprint-3-po-destination-and-supplier-shipment.md) \| [Kontrak Fase 3](/var/www/erp-backend/docs/changes/2026-11-24-inventory-sprint-3-phase-3-supplier-shipment.md#kontrak-api-final-fase-3) |
| Status rilis | Tes backend, unit frontend, build Vite, dan smoke browser desktop/HP lulus; UAT manual akun nyata dan deployment belum dilakukan |

## Masalah dan dampak

1. **Regresi akses supplier nonaktif (`200` vs `403`):** `SupplierPortalDashboardTest::test_inactive_supplier_is_forbidden_from_accessing_supplier_portal` mengembalikan `200` padahal status supplier di database sudah dinonaktifkan (`is_active = false`).
   - **Akar masalah:** Model `User` memakai trait `AuditsActivity` (`LogsActivity`). Saat `User::create(...)` dijalankan, `User::auditSubjectLabel()` mengakses `$this->supplier?->name`, yang langsung memuat dan men-cache relasi `supplier` (`is_active = true`) di memori instance `User`. Ketika supplier kemudian dinonaktifkan (`$supplier->update(['is_active' => false])`), middleware `EnsureUserIsSupplier` membaca relasi cache lama `$user->supplier` sehingga guard `is_active` membaca nilai usang (`true`) dan meloloskan request.
2. **Portal Supplier belum memiliki alur pencatatan pengiriman:** Halaman detail PO supplier (`/portal/supplier/purchase-orders/:id`) sebelumnya hanya menampilkan data komersial dan konfirmasi kesanggupan PO, tanpa tujuan penerimaan gudang, progres kirim per material, form pencatatan kiriman (surat jalan, lot terstruktur, nomor BC referensi), mekanisme retry idempoten lintas refresh tab, maupun riwayat dan pembatalan kiriman.

## Tujuan dan kriteria penerimaan

- [x] `EnsureUserIsSupplier` selalu membaca status supplier terkini dari database dan menolak supplier nonaktif dengan `403` pada dashboard serta seluruh endpoint pengiriman (`GET /shipments`, `POST /shipments`, `POST /shipments/{id}/cancel`), sementara supplier aktif tetap dapat mengakses PO miliknya dan PO milik supplier lain tetap mengembalikan `404`.
- [x] Halaman `/portal/supplier/purchase-orders/:id` menampilkan **Tujuan Penerimaan Gudang** terpisah dari **Alamat Pengiriman (Komersial)**, 3 dimensi status (Status PO, Progres Pengiriman, Penerimaan Gudang), dan progres dipesan/terkirim/sisa per material dari API dalam format Indonesia (`formatStockQuantity`).
- [x] Alur konfirmasi PO (`POST /acknowledge`) tetap dipertahankan dan langsung memuat ulang detail PO beserta riwayat pengiriman sehingga tombol **Catat Pengiriman** aktif sesuai aturan eligibilitas Fase 3 (status `acknowledged`/`partially_received`, tujuan valid, tidak ada baris belum terklasifikasi, bukan PO jasa murni, sisa kirim > 0).
- [x] Form **Catat Pengiriman** tersusun 3 tahap (1. Surat Jalan & Nomor BC Referensi opsional + detail ekspedisi/resi/jadwal/catatan yang dapat dibuka -> 2. Material & Lot opsional -> 3. Ringkasan), memakai validasi `BigInt` skala-4 tanpa float (`<= 4` angka desimal, bilangan bulat untuk `PCS`, jumlah positif <= sisa, total lot sama persis dengan jumlah kirim, nomor lot unik case-insensitive per material).
- [x] Pencegahan submit ganda dan pemulihan retry idempoten memakai `client_request_id` UUID v4 + snapshot `sessionStorage` terisolasi per `(accountKey, poId)`: setelah timeout/jaringan/`5xx` (termasuk setelah refresh tab), tombol **Coba Lagi** mengirim ulang UUID dan payload yang persis sama; `201` dan replay `200` diperlakukan sebagai sukses; `409` memuat ulang riwayat; `422` dipetakan ke field terkait dan menyegarkan sisa bila berubah; respons usang saat PO/akun berganti diabaikan.
- [x] Riwayat menampilkan kiriman aktif dan batal lengkap dengan snapshot tujuan, nomor BC referensi, rincian lot collapsible, dan tombol **Batalkan kiriman** dengan alasan wajib (`1..1000` karakter) yang menyegarkan sisa kirim.

## Cakupan dan rencana

- **Termasuk:** Perbaikan middleware `EnsureUserIsSupplier` dan tes regresi akses di `/var/www/erp-backend`; layanan, helper domain, komponen dialog & riwayat pengiriman, integrasi `SupplierPurchaseOrderDetailView.vue`, unit test, dan smoke test Playwright desktop/HP di `/var/www/erp-frontend`; pembaruan dokumentasi & status plan.
- **Di luar cakupan:** Migrasi skema database, seeding ulang, perubahan endpoint kontrak Fase 3, Goods Receipt, posting saldo/ledger stok, dan penetapan nomor BC resmi per material/lot oleh Exim (masuk Sprint 4).

## Solusi dan keputusan

- **Fresh DB read di middleware (`EnsureUserIsSupplier.php`):** Mengganti `$supplier = $user->supplier;` menjadi `$supplier = $user->supplier()->first();` diikuti `$user->setRelation('supplier', $supplier);` agar setiap request memverifikasi status aktif langsung ke database sekaligus menyinkronkan relasi untuk controller hilir.
- **Validasi kuantitas & lot tanpa float (`supplierPurchaseOrderShipment.js`):** Seluruh perhitungan sisa kirim dan pencocokan total lot memakai `BigInt` skala-4 (`parseScaledQuantity`, `normalizeQuantityInput`, `scaledToCanonicalString`) sehingga pecahan seperti `12,5 + 17,5 = 30` tidak mengalami galat presisi IEEE-754.
- **Isolasi snapshot pemulihan (`sessionStorage`):** Kunci penyimpanan `supplierPortal.poShipment.pending.v1:a{accountKey}:po{poId}` divalidasi ketat (fail-closed jika JSON rusak atau storage diblokir) dan di-reset otomatis bila akun atau PO berubah, sambil mempertahankan snapshot bila retry dari percobaan sebelumnya masih belum pasti hasilnya.
- **Penyelarasan kontrak respons Laravel (`PurchaseOrderShipmentResource`):** Pembacaan nomor pengiriman hasil `POST /shipments` mendukung struktur langsung `data.shipment_number` sesuai resource backend aktual.

## Implementasi

| Repo / File | Perubahan |
| --- | --- |
| `/var/www/erp-backend/app/Http/Middleware/EnsureUserIsSupplier.php` | Muat ulang relasi `supplier` langsung dari database (`$user->supplier()->first()`) lalu sinkronkan via `setRelation()` sebelum pengecekan `is_active`. |
| `/var/www/erp-backend/tests/Feature/Purchasing/SupplierPortalDashboardTest.php` | Perkuat `test_inactive_supplier_is_forbidden_from_accessing_supplier_portal` memverifikasi status nonaktif tersimpan di DB serta penolakan `403` untuk instance user cache lama maupun `fresh()`. |
| `/var/www/erp-backend/tests/Feature/Purchasing/PurchaseOrderShipmentTest.php` | Tambah `test_deactivated_owning_supplier_is_forbidden_from_shipment_history_create_and_cancel` (verifikasi `403` pada history/create/cancel saat supplier dinonaktifkan dan `404` untuk PO supplier lain) serta assertion `StockBalance::count()` & `StockMovement::count()` tetap sama sebelum dan sesudah pembatalan kiriman `30 kg`. |
| [src/services/supplierPortalServices.js](../../src/services/supplierPortalServices.js) | Tambah `getSupplierPortalPurchaseOrderShipments`, `createSupplierPortalPurchaseOrderShipment` (mengembalikan `_httpStatus` untuk membedakan `201` dan replay `200`), dan `cancelSupplierPortalPurchaseOrderShipment`. |
| [src/utils/supplierPurchaseOrderShipment.js](../../src/utils/supplierPurchaseOrderShipment.js) | Baru: parser & formatter `BigInt` skala-4, aturan satuan (`PCS` vs pecahan), evaluasi eligibilitas Fase 3, validator form + lot, builder payload, penyimpanan snapshot `sessionStorage` terisolasi, dan klasifikasi error submit. |
| [src/components/portal/supplier/SupplierPurchaseOrderShipmentDialog.vue](../../src/components/portal/supplier/SupplierPurchaseOrderShipmentDialog.vue) | Baru: dialog 3 tahap (Surat Jalan & BC Referensi -> Material & Lot -> Ringkasan), mode pemulihan retry dengan UUID & payload terkunci, pencegahan submit ganda, pemetaan error `422`/`409`/`403`/`5xx`, dan guard anti-stale. |
| [src/components/portal/supplier/SupplierPurchaseOrderShipments.vue](../../src/components/portal/supplier/SupplierPurchaseOrderShipments.vue) | Baru: banner pemulihan retry, kartu Tujuan Penerimaan Gudang, tombol Catat Pengiriman + alasan saat tidak aktif, strip 3 dimensi status, progres per material (tabel desktop + kartu HP), riwayat kiriman aktif/batal, rincian lot collapsible, tombol Muat Ulang, dan aksi Batalkan kiriman. |
| [src/views/portal/supplier/SupplierPurchaseOrderDetailView.vue](../../src/views/portal/supplier/SupplierPurchaseOrderDetailView.vue) | Integrasi lengkap komponen pengiriman & dialog, pemisahan label alamat komersial, reload otomatis detail + riwayat sesudah konfirmasi PO, dialog alasan wajib pembatalan (`showPrompt`), serta guard anti-stale saat PO atau akun berubah. |
| [tests/supplierPurchaseOrderShipment.test.js](../../tests/supplierPurchaseOrderShipment.test.js) | Baru: 18 unit test untuk kontrak layanan, aritmetika `BigInt` skala-4, eligibilitas PO, validasi form & lot (`50 kg` / `30 kg` dalam `12,5` + `17,5` / tolak `21 kg` / terima `20 kg`), isolasi `sessionStorage`, dan klasifikasi error. |
| [tests/browser/supplierPurchaseOrderShipment.smoke.mjs](../../tests/browser/supplierPurchaseOrderShipment.smoke.mjs) | Baru: smoke test Playwright Chromium pada desktop (`1440px`) dan HP (`390px`) dengan fixture API stateful Fase 3 mencakup konfirmasi PO, catat `30 kg` (2 lot + BC), simulasi respons hilang `502` sesudah commit + `page.reload()` + retry menghasilkan 1 dokumen, tolak `21 kg` & terima `20 kg`, pembatalan `30 kg` mengembalikan sisa ke `50 kg`, PO jasa murni, PO campuran, dan PO historis tanpa tujuan. |

## Verifikasi dan hasil

| Perintah / skenario | Hasil | Catatan |
| --- | --- | --- |
| Backend: `DB_CONNECTION=sqlite DB_DATABASE=:memory: php artisan test --compact tests/Feature/Purchasing/SupplierPortalDashboardTest.php tests/Feature/Purchasing/PurchaseOrderShipmentTest.php` | Lulus | **15/15 tes lulus** (`214` assertion, `1.373 ms`). Membuktikan: supplier nonaktif `403` pada dashboard & endpoint shipment; supplier lain `404`; PO `50 kg` -> `30 kg` (lot `12,5` + `17,5` + BC) -> sisa `20 kg` -> `21 kg` ditolak -> `20 kg` diterima; replay `200` & konflik `409`; pembatalan `30 kg` memulihkan sisa ke `50 kg`; **`StockBalance::count()` dan `StockMovement::count()` identik sebelum & sesudah kirim maupun batal**. |
| Backend: `./vendor/bin/pint --test app/Http/Middleware/EnsureUserIsSupplier.php tests/Feature/Purchasing/SupplierPortalDashboardTest.php tests/Feature/Purchasing/PurchaseOrderShipmentTest.php` | Lulus | Format kode Laravel Pint bersih. |
| Backend: `git diff --check` | Lulus | Tidak ada masalah whitespace diff. |
| Frontend: `npm test` | Lulus | **320/320 tes lulus** across **66 suite** (`0` gagal), termasuk 18 tes baru di `tests/supplierPurchaseOrderShipment.test.js`. |
| Frontend: `npm run build` | Lulus | Build produksi Vite selesai bersih tanpa error. |
| Frontend: `git diff --check` | Lulus | Tidak ada masalah whitespace diff. |
| Browser smoke: `node tests/browser/supplierPurchaseOrderShipment.smoke.mjs` (`1440px` & `390px`) | Lulus | Seluruh skenario desktop & HP lulus tanpa `pageerror` dan tanpa horizontal overflow. |

## Skenario yang belum diverifikasi

- UAT manual end-to-end dengan akun supplier aktif/nonaktif nyata dan database MySQL terintegrasi (termasuk uji konkurensi MySQL dan lintas peran Purchasing + Portal Supplier pada Fase 6).
- Deployment staging/produksi.
