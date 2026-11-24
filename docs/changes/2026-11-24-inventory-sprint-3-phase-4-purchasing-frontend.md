# Purchasing — Inventory Sprint 3 Fase 4: Tujuan Penerimaan PO dan Riwayat Pengiriman

## Ringkasan

| Atribut | Nilai |
| --- | --- |
| Tanggal | 2026-11-24 |
| Jenis | Hasil sprint (Fase 4 — Frontend Purchasing) |
| Status pekerjaan | Selesai lokal (menunggu checkpoint pengguna sebelum Fase 5) |
| Sprint / issue / PR | Inventory Sprint 3 — Fase 4 |
| Plan terkait | [Blueprint Fase 4](/var/www/erp-backend/docs/plans/inventory-sprint-3-phase-4-purchasing-frontend.md) \| [Plan Sprint 3](/var/www/erp-backend/docs/plans/inventory-sprint-3-po-destination-and-supplier-shipment.md) |
| Status rilis | Build produksi & verifikasi lokal lulus; UAT manual akun nyata dan deployment belum dilakukan |

## Masalah dan dampak

- Setelah kontrak backend Fase 2 (tujuan penerimaan PO, klasifikasi `fulfillment_type`, verifikasi PO historis) dan Fase 3 (pengiriman parsial/penuh supplier, lot terstruktur, nomor BC referensi, pengalihan tujuan teraudit) selesai, antarmuka Purchasing di `/var/www/erp-frontend` belum menampilkan tujuan penerimaan fisik, pemilih gudang/lokasi, aksi verifikasi historis, pengalihan tujuan, maupun progres dan riwayat kiriman supplier.
- Ketika penerbitan PO gagal dengan `422` karena tujuan penerimaan belum dipilih atau baris belum terklasifikasi, pengguna sebelumnya hanya menerima pesan error generik tanpa arahan langsung ke tab **Pengiriman** untuk koreksi.

## Tujuan dan kriteria penerimaan

- [x] Tab **Pengiriman** pada detail dan modal PO menampilkan tujuan penerimaan fisik gudang (terpisah dari alamat pengiriman komersial), dengan pemilih gudang aktif perusahaan PO dan lokasi aktif bertipe `Penerimaan` yang bisa dicari.
- [x] Penggantian gudang langsung mengosongkan lokasi terpilih dan mengabaikan respons lookup lama; PO jasa murni menyembunyikan pemilih gudang dan dapat terbit tanpa lokasi; penyimpanan tujuan draft hanya mengirim field tujuan dan klasifikasi yang berubah tanpa menyentuh ketentuan komersial PR.
- [x] Aksi langsung **Terbitkan PO** dipertahankan (approval tetap di PR); error `422` pada `receiving_warehouse_id`, `receiving_location_id`, atau `item_classifications` menampilkan pesan spesifik dan akses langsung ke tab **Pengiriman** baik dari detail PO maupun daftar PO; error `403` lookup master gudang menampilkan penjelasan izin yang dibutuhkan (`warehouse-master.read` / `warehouse-master.manage`).
- [x] Tombol **Verifikasi tujuan** tampil hanya untuk PO historis `needs_destination_verification` dan karyawan internal pemegang `purchase-orders.destination.verify`; tombol **Alihkan tujuan** tampil hanya untuk PO barang `issued`/`acknowledged` dengan snapshot, tanpa penerimaan, dan setelah riwayat pengiriman berhasil dimuat tanpa kiriman aktif maupun batal.
- [x] Dialog pengalihan menampilkan tujuan lama vs tujuan baru, mewajibkan alasan, menangani `403`/`422`, dan menyegarkan data PO serta riwayat saat sukses atau menerima `409`.
- [x] Progres per material menampilkan jumlah dipesan, terkirim, dan sisa dari server dalam format desimal Indonesia (`formatStockQuantity`) beserta satuan API, memisahkan 3 dimensi status (Status PO, Progres pengiriman supplier, Penerimaan gudang), serta menampilkan riwayat kiriman (aktif/batal, tanggal, surat jalan, snapshot tujuan per kiriman, Nomor BC referensi, dan rincian lot yang dapat dibuka) dengan state loading/kosong/gagal + aksi **Muat ulang**.

## Cakupan dan rencana

- **Termasuk:** Kode Vue/JS, composable, service, helper, pengujian unit & browser di `/var/www/erp-frontend`, serta catatan implementasi dan pembaruan status plan Sprint 3.
- **Di luar cakupan:** Perubahan skema/migrasi/seeder backend, form Portal Supplier (Fase 5), Goods Receipt / posting stok / penetapan nomor BC per material atau lot oleh Exim (Sprint 4), dan perbaikan 2 tes baseline backend di luar cakupan Fase 4.

## Solusi dan keputusan

- **Helper domain murni (`purchaseOrderDestination.js`):** Memisahkan guard izin ketat (`account_type === 'employee'` + `hasStrictPermission`), filter gudang/lokasi aktif, pembentuk payload minimal (`PATCH` draft, `PUT` verifikasi historis, `POST` pengalihan), ekstraksi error `422`/`403`/`409`, dan perhitungan eligibilitas pengalihan tujuan agar teruji langsung via `node --test`.
- **Dialog multi-mode dengan combobox top-layer (`PurchaseOrderReceivingDestinationDialog.vue`):** Mendukung mode `draft`, `verify`, dan `redirect` memakai `PopoverPortal` (`reka-ui`) agar dropdown pencarian gudang dan lokasi tidak terpotong oleh area scroll modal, lengkap dengan token versi anti-stale-response untuk pergantian gudang maupun pergantian PO. `DocumentDetailModal.vue` disesuaikan agar tidak mencegat `Escape`/`Tab` saat dialog tujuan (`data-nested-dialog`) sedang terbuka di atasnya.
- **Integrasi aksi terbit bersama (`usePurchaseOrderActions.js`):** Menambahkan callback `onDestinationError` secara backwards-compatible: dari detail PO langsung berpindah ke tab **Pengiriman** dengan banner validasi `422` dan tombol koreksi; dari daftar PO menawarkan konfirmasi **Buka tab Pengiriman** yang membuka modal detail langsung pada tab **Pengiriman**.
- **Komponen progres & riwayat pengiriman (`PurchaseOrderShipmentHistory.vue`):** Memakai `formatStockQuantity` (string/BigInt tanpa hilangnya presisi `Number`) untuk kuantitas dipesan/terkirim/sisa serta lot, membedakan snapshot tujuan PO saat ini vs snapshot tujuan per kiriman, dan menjaga tampilan awal ringkas lewat disclosure `<details>` per kiriman.

## Implementasi

| File | Perubahan |
| --- | --- |
| [src/services/purchaseOrderServices.js](../../src/services/purchaseOrderServices.js) | Tambah `verifyPurchaseOrderDestination`, `redirectPurchaseOrderDestination`, dan `getPurchaseOrderShipments`. |
| [src/utils/purchaseOrderDestination.js](../../src/utils/purchaseOrderDestination.js) | Baru: helper izin ketat, filter gudang/lokasi aktif, pembentuk payload minimal, parser error `422`/`403`/`409`, label tujuan/sumber, dan status penerimaan. |
| [src/composables/purchasing/usePurchaseOrderActions.js](../../src/composables/purchasing/usePurchaseOrderActions.js) | Tangani error `422` tujuan/klasifikasi saat `issue` dan arahkan pengguna ke tab **Pengiriman** secara konsisten. |
| [src/components/purchasing/order/PurchaseOrderReceivingDestinationDialog.vue](../../src/components/purchasing/order/PurchaseOrderReceivingDestinationDialog.vue) | Baru: dialog pemilihan/edit tujuan draft, verifikasi PO historis, dan pengalihan tujuan dengan dropdown gudang & lokasi searchable, anti-stale lookup, penanganan `403`/`409`/`422`, dan klasifikasi baris custom/historis. |
| [src/components/purchasing/order/PurchaseOrderShipmentHistory.vue](../../src/components/purchasing/order/PurchaseOrderShipmentHistory.vue) | Baru: strip 3 dimensi status, tabel/kartu progres per material format Indonesia, dan kartu riwayat kiriman aktif/batal dengan snapshot tujuan, Nomor BC referensi, rincian lot collapsible, dan tombol **Muat ulang**. |
| [src/components/purchasing/order/PurchaseOrderDetail.vue](../../src/components/purchasing/order/PurchaseOrderDetail.vue) | Integrasi kartu tujuan penerimaan fisik, banner error terbit `422`, aksi sesuai izin, komponen riwayat kiriman, badge tipe baris (`Barang`/`Jasa`/`Perlu klasifikasi`), serta sinkronisasi `initialTab` & anti-stale load saat PO berubah. |
| [src/components/purchasing/order/PurchaseOrderDetailModal.vue](../../src/components/purchasing/order/PurchaseOrderDetailModal.vue), [src/views/purchasing/PurchaseOrderDetailView.vue](../../src/views/purchasing/PurchaseOrderDetailView.vue), [src/views/purchasing/PurchaseOrderListView.vue](../../src/views/purchasing/PurchaseOrderListView.vue), [src/components/ui/DocumentDetailModal.vue](../../src/components/ui/DocumentDetailModal.vue) | Teruskan `initialTab`/`initialIssueError` (termasuk query `?tab=delivery`), arahkan gagal terbit daftar PO ke tab **Pengiriman**, dan lindungi fokus/Escape untuk dialog bersarang. |
| [tests/purchaseOrderDestination.test.js](../../tests/purchaseOrderDestination.test.js) | Baru: 11 tes kontrak layanan, guard izin ketat, klasifikasi & payload minimal, eligibilitas verifikasi/pengalihan, filter lookup, dan ekstraksi error `422`/`403`/`409`. |
| [tests/browser/purchaseOrderRedesign.smoke.mjs](../../tests/browser/purchaseOrderRedesign.smoke.mjs) | Diperluas dengan skenario Phase 4 desktop (`1440px`) & ponsel (`390px`) memakai akun Purchasing non-admin, error `422` & `403`, anti-stale reset lokasi, PO jasa/campuran/historis, pengalihan sebelum/sesudah kiriman (termasuk kiriman batal), serta riwayat `50 kg` / `30 kg` dalam 2 lot (`12,5 kg` + `17,5 kg`) / sisa `20 kg` + `BC-23-000123`. |

## Verifikasi dan hasil

| Perintah / skenario | Hasil | Catatan |
| --- | --- | --- |
| `npm test` | Lulus | **302/302** tes lulus across **60** suite (`0` gagal), termasuk 11 tes baru di `tests/purchaseOrderDestination.test.js`. |
| `npm run build` | Lulus | Build produksi Vite selesai bersih dalam `2.60s`. |
| `git diff --check` | Lulus | Tidak ada masalah whitespace diff. |
| `tests/browser/purchaseOrderRedesign.smoke.mjs` (Chromium, `1440px`, `1024px`, `390px`) | Lulus | Seluruh skenario regresi PO dan skenario Fase 4 desktop (`1440px`) + ponsel (`390px`) lulus tanpa `pageerror` dan tanpa horizontal overflow. |
| `tests/browser/purchasingDirectActions.smoke.mjs` (`1440px`, `390px`) | Lulus | Aksi langsung daftar PR & PO (termasuk guard status, cancel, retry `422`, refresh) lulus. |
| `tests/browser/requisitionPurchaseOrders.smoke.mjs` (`1440px`, `390px`) | Lulus | Jalur pembuatan draft PO dari PR alokasi penawaran & tautan detail PO lulus. |
| Regresi backend SQLite (`/var/www/erp-backend`): `PurchaseOrderDestinationTest`, `PurchaseOrderShipmentTest`, `PurchaseOrderWorkflowTest`, `DirectRequisitionTest`, `RfqRequisitionTest`, `RfqWorkflowTest`, `SupplierPortalDashboardTest` | 183 lulus, 14 dilewati (konkurensi MySQL), 2 gagal pra-eksisting di luar cakupan | Seluruh tes jalur PO (RFQ Award, PR alokasi penawaran, PR supplier langsung, tujuan PO, dan shipment) **lulus penuh** (`2.674` assertion). 2 kegagalan baseline pra-eksisting terkonfirmasi **tidak menghalangi** jalur PO: (1) `RfqWorkflowTest::test_draft_header_deadline_update_and_publish_sync_invitation_snapshot` (baris 1932, tanggal hardcode masa lalu `2026-11-15`/`2026-11-16` terhadap tanggal sistem `2026-11-24`); (2) `SupplierPortalDashboardTest::test_inactive_supplier_is_forbidden_from_accessing_supplier_portal` (baris 225, perlu ditinjau sebelum pengujian portal Fase 5). |

## Risiko dan tindak lanjut

- [ ] Review & persetujuan checkpoint Fase 4 oleh pengguna sebelum melanjut ke **Fase 5 — Frontend Portal Supplier**.
- [ ] Pastikan migrasi & seeder backend Fase 2–3 (`php artisan migrate` dan `php artisan db:seed --class=PurchaseOrderDestinationPermissionSeeder`) sudah dijalankan pada database aplikasi lokal sebelum UAT manual end-to-end dengan akun Purchasing non-admin.
- [ ] Tinjau kegagalan pra-eksisting `SupplierPortalDashboardTest:225` sebelum menjalankan alur portal supplier pada Fase 5.

## Deployment dan pemulihan

Perubahan masih bersifat lokal (belum di-commit, belum di-push, dan belum dideploy). Tidak ada perubahan skema database maupun migrasi pada Fase 4. Pemulihan lokal cukup melalui `git checkout` / revert file frontend terkait.
