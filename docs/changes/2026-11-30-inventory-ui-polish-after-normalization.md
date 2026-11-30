# Inventory — Penyempurnaan UI Setelah Normalisasi Tabel Purchasing

## Ringkasan

| Atribut | Nilai |
| --- | --- |
| Tanggal | 2026-11-30 |
| Jenis | Perbaikan UI / Konsistensi & Navigasi |
| Status pekerjaan | Selesai (Menunggu checkpoint review) |
| Sprint / issue / PR | Penyempurnaan UI Modul Inventory |
| Plan terkait | — |
| Status rilis | Belum diverifikasi (belum commit/push/deploy) |

## Masalah dan dampak

Setelah normalisasi tabel Inventory ke pola Purchasing (`PurchaseRequisitionListView.vue` & `PurchaseOrderListView.vue`), masih terdapat empat celah perilaku dan UX:

1. **Error muat vs daftar kosong (`GoodsReceiptListView.vue` & `useDataTable.js`)**: Saat permintaan daftar Penerimaan Barang gagal, UI tetap menampilkan pesan daftar kosong dan `Pagination` tidak menyembunyikan data lama secara eksplisit, serta belum tersedia tombol `Coba Lagi` yang memakai pencarian, filter, dan halaman aktif.
2. **KPI pencampur satuan (`GoodsReceiptListView.vue`)**: Kartu KPI keempat (*Total Fisik Unit Diterima*) menjumlahkan kuantitas baris di halaman aktif lintas satuan berbeda.
3. **Navigasi kembali dari Detail GR PO (`PoGoodsReceiptDetailView.vue`)**: Kembali dari detail GR PO yang dibuka lewat Antrean QC atau Antrean BC Exim belum memulihkan filter, pencarian, lokasi, halaman, maupun perusahaan asal (termasuk setelah reload), belum memiliki fallback aman berbasis izin untuk tautan langsung, dan belum menyediakan tautan `Lihat PO` terpisah sesuai hak akses PO (`rfq.read`).
4. **Preview baca-saja di Penerimaan Barang**: Klik nomor GRN langsung meninggalkan daftar; belum ada dialog ringkasan baca-saja berpola `DocumentDetailModal` sebelum membuka detail lengkap.

## Tujuan dan kriteria penerimaan

- [x] `GoodsReceiptListView.vue` membedakan state gagal muat (`loadError` + tombol `Coba Lagi` memanggil `retry` dengan pencarian, filter, dan halaman aktif) dari daftar kosong (`hasLoaded && !loadError && items.length === 0`) tanpa mengganggu pemanggil `useDataTable.js` lain.
- [x] Kartu KPI `Total Fisik Unit Diterima` dihapus; 3 kartu KPI tersisa dirapikan dalam grid `grid-cols-1 sm:grid-cols-3`, dan kolom `Pemeriksaan Fisik` menampilkan kuantitas per grup satuan tanpa mencampur satuan berbeda.
- [x] Navigasi ke `PoGoodsReceiptDetailView.vue` dari `QcInspectionQueueView.vue`, `EximCustomsQueueView.vue`, dan `PurchaseOrderShipmentHistory.vue` menjaga state asal via route query; `Kembali` memulihkan filter/pencarian/lokasi/halaman/perusahaan dan fallback aman berbasis izin; `Lihat PO` hanya tampil jika `canReadPurchaseOrderDetail` terpenuhi.
- [x] Klik nomor GRN (`TableDocumentCell`) atau ikon mata di `GoodsReceiptListView.vue` membuka dialog preview baca-saja `GoodsReceiptPreviewModal.vue` (berbasis `DocumentDetailModal.vue`) dengan fokus kembali ke pemicu saat ditutup (`Escape`/`Tutup`/`X`), perlindungan context switch akun/perusahaan, penanganan error `403`/jaringan + `Coba Lagi`, dan tautan `Buka Detail Lengkap`.
- [x] Beranda 4 kartu `InventoryHomeView.vue` (`Transfer Stok` & `Saldo Awal` tetap di dalam `Stok Gudang`), perilaku QC, BC Exim, dan dialog Workspace Stok Gudang tetap terjaga.

## File yang diubah

- `src/composables/useDataTable.js` — Tambahan `loadError`, `hasLoaded`, `activePage`, guard `requestToken`, pembersihan saat unmount, dan `retry()`.
- `src/utils/goodsReceiptDisplay.js` — Helper presisi skala-4 (`BigInt`): `resolveGoodsReceiptItemUnit`, `normalizeGoodsReceiptQuantityString`, `formatGoodsReceiptQty`, dan `summarizeGoodsReceiptPhysicalByUnit`.
- `src/utils/poGoodsReceiptNavigation.js` — Helper query & fallback navigasi QC/Exim/PO GR Detail: `parseQcQueueRouteQuery`, `buildQcQueueRouteQuery`, `parseEximQueueRouteQuery`, `buildEximQueueRouteQuery`, `buildPoGrDetailOriginQuery`, `canReadPurchaseOrderDetail`, dan `resolvePoGrBackTarget`.
- `src/components/ui/TableDocumentCell.vue` — Mengirim `$event` pada event `open` agar pemanggil dapat menyimpan elemen pemicu fokus.
- `src/components/ui/DocumentDetailModal.vue` — Prop opsional `returnFocusTo` dan `restoreFocus`, kelas `overscroll-contain`, serta slot `#footer-actions`.
- `src/components/inventory/GoodsReceiptPreviewModal.vue` — Dialog preview baca-saja Penerimaan Barang (No. GRN, tanggal, surat jalan/kurir, acuan DP/PR, rincian barang + kuantitas & satuan, status serah terima, dan `Buka Detail Lengkap`).
- `src/views/inventory/GoodsReceiptListView.vue` — Error vs empty state + retry, grid 3 KPI, ringkasan kuantitas per satuan, integrasi preview modal & context-switch guard.
- `src/views/inventory/GoodsReceiptDetailView.vue` — Penyelarasan guard akses pegawai internal aktif, error/403 state + `Coba Lagi`, dan pemantauan perubahan konteks akun/ID.
- `src/views/inventory/QcInspectionQueueView.vue` — Hidrasi & sinkronisasi query URL (`company_id`, `stage`, `warehouse_location_id`, `search`, `page`), `handleCompanyChange` eksplisit, dan pengiriman state asal ke Detail GR PO.
- `src/views/inventory/EximCustomsQueueView.vue` — Hidrasi & sinkronisasi query URL (`company_id`, `status`, `search`, `page`), `handleCompanyChange` eksplisit, dan pengiriman state asal ke Detail GR PO.
- `src/views/inventory/PoGoodsReceiptDetailView.vue` — Tombol `Kembali` berbasis `resolvePoGrBackTarget` dan tautan terpisah `Lihat PO` berizin `rfq.read`.
- `src/components/purchasing/order/PurchaseOrderShipmentHistory.vue` — Menambahkan query `{ from: 'po', po_id }` pada tautan Detail GR PO.
- `tests/inventoryUiPolish.test.js` — 7 tes unit composable/utility.
- `tests/browser/inventoryUiPolish.smoke.mjs` — Regresi Playwright desktop (`1440x960`) & mobile (`390x844`) serta navigasi keyboard.

## Verifikasi dan hasil

- **Tes unit & build:**
  - `npm test`: 351/351 lulus pada 74 suite (termasuk 7 tes baru di `tests/inventoryUiPolish.test.js`).
  - `npm run build`: sukses (`vite build` exit 0).
  - `git diff --check`: bersih (exit 0).
- **Uji browser API tersimulasi (Playwright):**
  - `tests/browser/inventoryUiPolish.smoke.mjs`: lulus di desktop (`1440x960`) & mobile (`390x844`) — error vs empty + retry, penghapusan KPI campur satuan, preview dialog (loading/500/403/context-switch/focus-return/keyboard Tab & Escape), QC & Exim → Detail GR → reload → `Kembali`, `Lihat PO`, dan pembatasan akses akun QC tanpa izin PO/Exim.
  - `tests/browser/inventorySprint4Phase5.smoke.mjs`: lulus desktop & mobile (`PASS`, `PASS XTAB`).
  - `tests/browser/inventorySprint5Phase5.smoke.mjs`: lulus desktop & mobile (`PASS S5P5`).
  - `tests/browser/purchaseOrderRedesign.smoke.mjs`: lulus pada `1440px`, `1024px`, dan `390px` (termasuk fase 4).
- **Uji penuh terisolasi Vue → Laravel → MySQL `8.0.46`:**
  - Dijalankan dengan database sementara `erp_inv_polish_mysql_*` (otomatis di-drop pada cleanup), Laravel PHP server, dan Vite proxy di `1440x960` dan `390x844`.
  - Memverifikasi Direct Purchase GR multi-unit (`100 PCS`, `2,5 KG` baik, `0,5 KG` ditolak) + dialog preview + buka detail lengkap; QC Queue (perusahaan B, `Menunggu QC`, lokasi `Area QC B`, pencarian, halaman 2) → Detail GR → full `page.reload()` → `Lihat PO` → `Kembali` mempertahankan filter lengkap; Exim Queue (`Sudah Ditetapkan`, pencarian, halaman 2) → Detail GR → `page.reload()` → `Kembali`; serta akun QC tanpa `rfq.read`/`goods-receipts.customs.assign` dengan `Lihat PO` tersembunyi dan fallback aman ke Antrean QC.
