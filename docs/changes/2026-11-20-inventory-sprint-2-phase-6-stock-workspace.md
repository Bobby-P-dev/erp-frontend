# Inventory — Workspace Stok Gudang (Saldo, Riwayat, Saldo Awal, Transfer, dan Reversal)

## Ringkasan

| Atribut | Nilai |
| --- | --- |
| Tanggal | 2026-11-20 (finalisasi UX & browser smoke 2026-11-23) |
| Jenis | Fitur frontend |
| Status pekerjaan | Selesai lokal, menunggu UAT manual & checkpoint Sprint 2 Fase 6 |
| Sprint / issue / PR | Inventory Sprint 2 Fase 6 |
| Plan terkait | [Blueprint Fase 6](/var/www/erp-backend/docs/plans/inventory-sprint-2-phase-6-frontend-uat-blueprint.md) |
| Status rilis | Build produksi lulus lokal; UAT pengguna dan deployment belum dilakukan |

## Masalah dan dampak

Operasional gudang belum memiliki antarmuka web untuk memantau saldo fisik dan saldo tersedia per lokasi, menelusuri riwayat posting ledger, membuat/meninjau/memposting saldo awal hitung fisik, memindahkan stok dalam satu gudang, serta membalikkan mutasi yang keliru.

## Tujuan dan kriteria penerimaan

- [x] Sediakan workspace `/inventory/stock` dengan 3 tab (`Saldo Stok`, `Riwayat Mutasi`, `Saldo Awal`) yang tersinkronisasi dengan query URL `?tab=`.
- [x] Sediakan form penuh `/inventory/stock/opening-balances/create`, `/inventory/stock/opening-balances/:id/edit`, dan `/inventory/stock/transfers/create` dengan guard `account_type === 'employee'` + `hasStrictPermission()`.
- [x] Tampilkan angka stok dalam format Indonesia (`20 kg`, `0,01 kg`, `1.234,5 kg`) tanpa parsing `Number` / `parseFloat` agar presisi `DECIMAL(18,4)` terjaga.
- [x] Pertahankan `client_request_id` UUID v4 yang sama saat retry gangguan jaringan pada transfer dan tampilkan peringatan jelas untuk konflik `409` maupun validasi `422`.
- [x] Sediakan panduan *empty-state* ketika perusahaan belum memiliki barang stok (`stock_items`) atau gudang belum memiliki lokasi eligibel (`Bahan Baku` / `Barang Jadi`).

## Cakupan

Implementasi UI operasional Inventory Sprint 2 Fase 6 di `/var/www/erp-frontend` sesuai blueprint, tanpa mengubah route `/inventory` lama, header/footer global, maupun alur Penerimaan Barang (Goods Receipts).

## Solusi dan keputusan

- **Presisi desimal murni string/BigInt**: [stockQuantity.js](../../src/utils/stockQuantity.js) memformat, menormalisasi, dan menegasi delta stok tanpa pernah melewati IEEE-754 `Number`.
- **UUID v4 bersama**: Generator berbasis `crypto.getRandomValues` dipindah ke [uuid.js](../../src/utils/uuid.js) agar aman di hostname HTTP internal dan dipakai bersama oleh [rfqRequisition.js](../../src/utils/rfqRequisition.js) serta [StockTransferFormView.vue](../../src/views/inventory/StockTransferFormView.vue).
- **Komponen reusable & aksesibilitas**: Menggunakan `BaseTable`, `Pagination`, `SearchableSelect`, `BaseButton`, `BaseBreadcrumb`, serta Reka UI `Dialog` tanpa `backdrop-blur`, dengan konten scrollable (`max-h-[85vh] overflow-y-auto`) dan manajemen fokus tombol tutup pasca-aksi.
- **Guard ketat**: [stockInventoryServices.js](../../src/services/stockInventoryServices.js) dan [inventory.routes.js](../../src/routers/modules/inventory.routes.js) selalu memeriksa `account_type === 'employee'` dan `hasStrictPermission()`.

## Implementasi

| File / komponen | Perubahan |
| --- | --- |
| [uuid.js](../../src/utils/uuid.js) & [rfqRequisition.js](../../src/utils/rfqRequisition.js) | Util UUID v4 bersama sambil mempertahankan `newRequisitionKey()`. |
| [stockQuantity.js](../../src/utils/stockQuantity.js) | Normalisasi input desimal, format Indonesia (`20 kg`, `0,01 kg`, `1.234,5 kg`), delta bertanda, negasi, dan label entitas. |
| [stockInventoryServices.js](../../src/services/stockInventoryServices.js) | Adapter Axios untuk API Fase 3–6 serta helper izin ketat dan ekstraksi error jaringan/409/422. |
| [inventory.routes.js](../../src/routers/modules/inventory.routes.js), [BaseBreadcrumb.vue](../../src/components/ui/BaseBreadcrumb.vue), [GoodsReceiptListView.vue](../../src/views/inventory/GoodsReceiptListView.vue) | 4 route stok baru dengan guard `beforeEnter`, breadcrumb, dan tombol **Stok Gudang** khusus pengguna berhak. |
| [InventoryStockView.vue](../../src/views/inventory/InventoryStockView.vue), [StockOpeningBalanceFormView.vue](../../src/views/inventory/StockOpeningBalanceFormView.vue), [StockTransferFormView.vue](../../src/views/inventory/StockTransferFormView.vue) | Workspace 3 tab (termasuk switcher perusahaan untuk `Super Admin` internal) dan form lebar saldo awal & transfer dengan panduan empty-state. |
| [StockBalanceTab.vue](../../src/components/inventory/stock/StockBalanceTab.vue), [StockHistoryTab.vue](../../src/components/inventory/stock/StockHistoryTab.vue), [StockOpeningBalanceTab.vue](../../src/components/inventory/stock/StockOpeningBalanceTab.vue), [StockReversalDialog.vue](../../src/components/inventory/stock/StockReversalDialog.vue) | Tab saldo (filter gudang/lokasi/cari/stok tersedia), tab riwayat & detail mutasi, tab saldo awal & modal review versi, dan dialog konfirmasi pembalikan. |
| [stockInventory.test.js](../../tests/stockInventory.test.js) | Unit test UUID v4, format/normalisasi presisi `DECIMAL(18,4)`, guard supplier/employee/permission, dan ekstraksi error jaringan/409/422. |

## Verifikasi

| Skenario / perintah | Hasil | Catatan |
| --- | --- | --- |
| `npm test` | Lulus | 287 tes (55 suite, 0 gagal), termasuk `tests/stockInventory.test.js`. |
| `npm run build` | Lulus | Kompilasi Vite selesai dalam `2.58s`. |
| Smoke test browser Playwright Desktop (`1440px`) & Mobile (`390px`) terhadap Laravel + MySQL terisolasi (`erp_inv_s2p6_test`) | Lulus | Alur lengkap OB `100 kg` → Transfer `20 kg` A→B → Transfer `5 kg` A→QC → Filter stok tersedia → Reversal A→B (`95`/`0`/`5`) → Mobile `390px` dialog → RBAC akun baca-saja & redirect supplier; nol `pageerror`. |
| `git diff --check` | Lulus | Tidak ada masalah whitespace diff. |

## Hasil

Seluruh alur operasional Sprint 2 dapat dijalankan dari antarmuka `/inventory/stock` pada desktop maupun ponsel dengan isolasi hak akses yang selaras dengan backend.

## Risiko dan batasan

- Belum terdapat halaman UI untuk mengaktifkan tracking `stock_items` (di luar cakupan Fase 6; banner panduan sudah ditambahkan pada form ketika data kosong).
- UAT manual oleh pengguna perusahaan belum diselesaikan.

## Tindak lanjut

- [ ] UAT manual oleh pengguna dan checkpoint penutupan Sprint 2.
