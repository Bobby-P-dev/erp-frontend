# Inventory — Normalisasi UI Tabel & Keselarasan Visual dengan Purchasing

## Ringkasan

| Atribut | Nilai |
| --- | --- |
| Tanggal | 2026-11-30 |
| Jenis | Perbaikan UI / Konsistensi Desain |
| Status pekerjaan | Selesai (Menunggu checkpoint review) |
| Sprint / issue / PR | Normalisasi UI Modul Inventory |
| Plan terkait | — |
| Status rilis | Belum diverifikasi (belum commit/push/deploy) |

## Masalah dan dampak

Saat berpindah dari modul Purchasing (`PurchaseRequisitionListView.vue` / `PurchaseOrderListView.vue`) ke modul Inventory, terdapat inkonsistensi visual dan perilaku pada tabel utama:

1. **Penerimaan Barang (`GoodsReceiptListView.vue`)**, **Antrean Inspeksi QC (`QcInspectionQueueView.vue`)**, dan **Antrean BC Exim (`EximCustomsQueueView.vue`)** masih menggunakan `<table>` mentah, variasi kartu header/toolbar, warna aksen biru yang berbeda (`blue-600` vs `#014BAA`), serta gaya tab dan badge yang tidak seragam dengan Purchasing.
2. **Stok Gudang (`InventoryStockView.vue` + 3 tab)** memisahkan header, bar tab/perusahaan, filter, dan tabel menjadi beberapa kartu terpisah dengan hierarki teks dan tombol yang berbeda dari PR/PO.
3. **Bug prop `Pagination`** pada `QcInspectionQueueView.vue` dan `EximCustomsQueueView.vue` sebelumnya mengirim prop individual (`:current-page`, `:last-page`) padahal `Pagination.vue` mengharapkan objek `:pagination="meta"`.

## Tujuan dan kriteria penerimaan

- [x] Seluruh 4 area tabel Inventory (`Penerimaan Barang`, `Antrean Inspeksi QC`, `Antrean BC Exim`, `Stok Gudang` termasuk 3 tab) selaras secara visual dengan `PurchaseRequisitionListView.vue` (acuan utama) dan `PurchaseOrderListView.vue` (acuan tambahan).
- [x] `BaseTable.vue`, `TableDocumentCell.vue`, `SearchInput.vue`, `StatusBadge.vue`, dan `Pagination.vue` dipakai ulang tanpa mengubah atau mematahkan perilaku Purchasing.
- [x] Kuantitas rata kanan dengan `tabular-nums` sambil mempertahankan satuan dan presisi desimal.
- [x] Status QC, Karantina, dan BC Exim tetap eksplisit secara teks (tidak hanya warna) dan tetap terpisah sesuai domain.
- [x] Halaman beranda 4 kartu `InventoryHomeView.vue` tetap dipertahankan (`Transfer Stok` dan `Saldo Awal` tetap berada di dalam `Stok Gudang`).
- [x] Semua rute, izin akses, scope perusahaan, filter, pagination, navigasi detail, dan kartu mobile tetap berfungsi tanpa regresi.

## Cakupan dan rencana

1. **Batch 1 (Migrasi ke `BaseTable` + Penyelarasan PR/PO):**
   - `src/views/inventory/GoodsReceiptListView.vue`
   - `src/views/inventory/QcInspectionQueueView.vue`
   - `src/views/inventory/EximCustomsQueueView.vue`
2. **Batch 2 (Penyatuan Surface & Konsistensi Sel/Filter/State Stok Gudang):**
   - `src/views/inventory/InventoryStockView.vue`
   - `src/components/inventory/stock/StockBalanceTab.vue`
   - `src/components/inventory/stock/StockHistoryTab.vue`
   - `src/components/inventory/stock/StockOpeningBalanceTab.vue`
3. **Verifikasi lokal:** `npm test`, `npm run build`, `git diff --check`, smoke Playwright Inventory Sprint 4 & Sprint 5, serta perbandingan visual & fungsional desktop (`1440px`) dan mobile (`390px`).

## Solusi dan keputusan

- **Komponen bersama yang dipakai ulang (tanpa memodifikasi `src/components/ui/`):**
  - `BaseTable.vue` — tabel utama di GR, QC, BC Exim, Saldo Stok, Riwayat Mutasi, dan Saldo Awal.
  - `TableDocumentCell.vue` — sel nomor dokumen interaktif (`GRN`, `#posting`, `OB-...`) untuk membuka detail.
  - `SearchInput.vue` — input pencarian ringkas (`compact clearable`) di GR, QC, BC Exim, dan Saldo Stok.
  - `StatusBadge.vue` — badge status konsisten (`size="sm" :dot="false"`) untuk status pengambilan, QC, BC Exim, tipe lokasi, sumber dokumen, dan versi saldo awal.
  - `Pagination.vue` — termasuk perbaikan kontrak `:pagination="meta"` pada Antrean QC dan Antrean BC Exim sehingga perpindahan halaman kembali berfungsi.
- **Hierarki & interaksi:**
  - Header halaman terbuka dengan lencana ikon `bg-blue-50 text-[#014BAA]`, judul `text-2xl font-semibold text-slate-900 tracking-tight`, dan CTA utama flat `bg-[#014BAA] hover:bg-[#013C89] rounded-xl`.
  - Kontainer putih tunggal (`rounded-2xl border border-slate-200/80`) menyatukan tab garis bawah (`role="tablist"`, aksen `#014BAA`), toolbar filter, tabel `BaseTable`, skeleton loading, empty/error/403 state, serta `Pagination`.
  - Gaya `focus-visible` (`outline: 2px solid #014baa; outline-offset: 2px`) diterapkan konsisten pada seluruh halaman tabel Inventory.
  - Kartu mobile (`lg:hidden`) di QC dan BC Exim dipertahankan dan diselaraskan agar nyaman dibaca pada viewport `390px` tanpa horizontal overflow halaman.

## Implementasi

| File | Perubahan |
| --- | --- |
| [GoodsReceiptListView.vue](../../src/views/inventory/GoodsReceiptListView.vue) | Migrasi tabel utama ke `BaseTable`, pakai `TableDocumentCell`, `SearchInput`, `StatusBadge`, `Pagination`, tab garis bawah, skeleton loading, kuantitas fisik rata kanan `tabular-nums`, dan CTA `#014BAA`. |
| [QcInspectionQueueView.vue](../../src/views/inventory/QcInspectionQueueView.vue) | Migrasi tabel desktop ke `BaseTable`, pakai `TableDocumentCell`, `SearchInput`, `StatusBadge`, penyelarasan tab/toolbar/kartu mobile, kuantitas 5 tahap `tabular-nums`, dan perbaikan prop `Pagination` (`:pagination="meta"`). |
| [EximCustomsQueueView.vue](../../src/views/inventory/EximCustomsQueueView.vue) | Migrasi tabel desktop ke `BaseTable`, pakai `TableDocumentCell`, `SearchInput`, `StatusBadge`, penyelarasan tab/toolbar/kartu mobile, kuantitas rata kanan `tabular-nums`, dan perbaikan prop `Pagination` (`:pagination="meta"`). |
| [InventoryStockView.vue](../../src/views/inventory/InventoryStockView.vue) | Penyelarasan header terbuka & CTA `#014BAA`, penyatuan tab garis bawah (`role="tablist"`) + konteks perusahaan dalam satu kontainer kartu putih bersama isi tab. |
| [StockBalanceTab.vue](../../src/components/inventory/stock/StockBalanceTab.vue) | Integrasi ke kontainer tunggal, penggantian input cari ke `SearchInput`, badge `StatusBadge`, skeleton loading, dan kuantitas saldo fisik rata kanan `tabular-nums`. |
| [StockHistoryTab.vue](../../src/components/inventory/stock/StockHistoryTab.vue) | Integrasi ke kontainer tunggal, `TableDocumentCell` untuk ID posting, `StatusBadge` sumber dokumen & status aktif, aksi rata kanan, penyelarasan baseline label filter, dan delta `tabular-nums`. |
| [StockOpeningBalanceTab.vue](../../src/components/inventory/stock/StockOpeningBalanceTab.vue) | Integrasi ke kontainer tunggal, `TableDocumentCell` untuk referensi dokumen, `StatusBadge` status & versi, filter status `#014BAA`, aksi rata kanan, dan kuantitas dialog `tabular-nums`. |

## Verifikasi dan hasil

| Perintah / skenario | Hasil |
| --- | --- |
| `npm test` | Lulus — `344/344` tes (`71` suite, `0` gagal) |
| `npm run build` | Lulus — Vite production build bersih |
| `git diff --check` | Lulus — 0 masalah whitespace / konflik |
| `node tests/browser/inventorySprint4Phase5.smoke.mjs` | Lulus — `PASS [desktop 1440x960]`, `PASS XTAB [desktop 1440x960]`, `PASS [mobile 390x844]`, `PASS XTAB [mobile 390x844]` |
| `node tests/browser/inventorySprint5Phase5.smoke.mjs` | Lulus — `PASS S5P5 [desktop 1440x960]`, `PASS S5P5 [mobile 390x844]` |
| Skrip perbandingan browser PR & PO vs 4 area Inventory (`1440x960` & `390x844`) | Lulus — 9 tampilan per viewport tanpa `pageerror`, tanpa horizontal overflow halaman, pagination lintas halaman lulus di 4 area Inventory, cek fokus keyboard & akun izin terbatas (`403` / akses ditolak) lulus |

### Belum diverifikasi / Batasan

- UAT end-to-end dengan backend Laravel + MySQL hidup dan data operasional nyata belum dijalankan pada sesi ini (verifikasi browser menggunakan fixture API terisolasi yang sesuai kontrak).
- Perubahan belum di-commit, belum di-push, dan belum di-deploy (berhenti di checkpoint review).

## Risiko dan tindak lanjut

- [ ] Review visual & fungsional oleh pengguna pada lingkungan UAT nyata (data produksi/staging, semua peran operator Gudang, QC, Exim, dan akun izin terbatas).
- [ ] Commit & push setelah disetujui pengguna.

## Deployment dan pemulihan

- Status rilis: **Belum dideploy**.
- Pemulihan: seluruh perubahan berada di working tree lokal frontend dan tidak mengubah skema database atau kontrak API backend.
