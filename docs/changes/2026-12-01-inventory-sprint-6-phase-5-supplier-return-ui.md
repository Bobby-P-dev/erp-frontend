# Inventory Sprint 6 Fase 5 — UI Retur Supplier & Cross-Tab Recovery

## Ringkasan

| Atribut | Nilai |
| --- | --- |
| Tanggal | 2026-12-01 |
| Jenis | Sprint / Fitur UI Frontend |
| Status pekerjaan | Selesai (Checkpoint Fase 5) |
| Sprint / issue / PR | Inventory Sprint 6 — Fase 5 |
| Plan terkait | [Blueprint Sprint 6](/var/www/erp-backend/docs/plans/inventory-sprint-6-phase-1-supplier-return-blueprint.md), [Plan Reversal Fase 4](/var/www/erp-backend/docs/plans/inventory-sprint-6-phase-4-supplier-return-reversal.md) |
| Status rilis | Implementasi lokal & verifikasi simulasi selesai; UAT terintegrasi UI → Laravel → MySQL (Fase 6) dan deployment belum dijalankan |

## Masalah dan dampak

Setelah backend Inventory Sprint 6 Fase 1–4 (+ perbaikan P2 paginasi dan P2/P3 reversal) menyediakan endpoint Retur Supplier untuk barang gagal QC di lokasi Karantina, UI internal di `/var/www/erp-frontend` belum memiliki antarmuka untuk memilih kandidat Karantina, mengajukan dokumen retur supplier idempoten, memantau riwayat dan preview dokumen retur, membalikkan dokumen retur dengan konfirmasi kondisi fisik Karantina, maupun menampilkan `quantity_supplier_returned` per baris item PO secara konsisten di detail GR PO dan PO.

## Tujuan dan kriteria penerimaan

- [x] Penempatan Retur Supplier terintegrasi di `PoGoodsReceiptDetailView.vue` memakai komponen reusable ERP (`BaseTable`, `Pagination`, `BaseButton`, `StatusBadge`, `DocumentDetailModal`, tanpa `backdrop-blur`) untuk desktop dan mobile, menjaga 4 fitur utama hub Inventory.
- [x] Kontrak API `/api/v1/inventory/companies/{company}` (`view=candidates` & `view=history` dengan `per_page`, `client_request_id`, preview detail, posting, dan reversal) dengan izin terpisah (`goods-receipts.supplier-return.post` dan `goods-receipts.supplier-return.reverse`) dari baca GR PO serta tautan ledger stok tergerbang izin workspace stok.
- [x] Validasi skala 4 (`allows_fraction`), satu lokasi Karantina per dokumen, batas per baris (`quantity_returnable`), batas gabungan per `quarantine_allocation_key` (`quantity_quarantine_held`), dan preview header/rincian/lokasi dari API kandidat.
- [x] Riwayat menampilkan dokumen `posted` & `reversed`, modal preview & reversal wajib alasan + konfirmasi fisik Karantina + catatan kebijakan BC menunggu Exim/Purchasing, serta reload kandidat, histori, dan detail GR setelah mutasi.
- [x] Idempoten & koordinasi antartab (Web Locks + `localStorage` + read-back verification sebelum POST, 0 POST bila storage/lock gagal, penanda konfirmasi `confirmedByUuid` ditulis dan diverifikasi sebelum hapus snapshot, rekonsiliasi read-only saat refresh tanpa auto-POST, pembukaan kunci hanya pada `422` definitif percobaan pertama).
- [x] `PurchaseOrderShipmentHistory.vue` menampilkan `quantity_supplier_returned` dari `purchase_order_summary` per `purchase_order_item_id` tanpa mencampur item PO ber-SKU sama dan menjaga progres PO.
- [x] Seluruh verifikasi lokal (unit test, build Vite, `git diff --check`, smoke Playwright Sprint 6 + regresi Sprint 4/5) lulus penuh setelah perubahan final.

## Cakupan dan rencana

1. Layanan & izin: `src/services/poGoodsReceiptServices.js`, label & deep-link sumber ledger `goods_receipt_supplier_return` pada `src/utils/stockQuantity.js` dan `src/components/inventory/stock/StockHistoryTab.vue`.
2. Domain & cross-tab utils: `src/utils/poGoodsReceipt.js` (validator scale-4, evaluator dokumen, ringkasan QC-retur, snapshot/marker verification & Web Lock coordination `supplier_return` dan `reverse_supplier_return`).
3. Komponen UI Retur Supplier: `PoGoodsReceiptSupplierReturnPanel.vue`, `PoGoodsReceiptSupplierReturnHistory.vue`, `SupplierReturnPreviewModal.vue`.
4. Integrasi GR Detail, Reversal Modal, QC History & PO Summary: `PoGoodsReceiptReversalModal.vue`, `PoGoodsReceiptQcHistorySection.vue`, `PoGoodsReceiptDetailView.vue`, `PurchaseOrderShipmentHistory.vue`.

## Solusi dan keputusan

- **Generalisasi mekanisme Web Lock Sprint 5 Fase 6**: `coordinateCrossTabActionSubmit` dan `finalizeConfirmedCrossTabSnapshot` diekstrak dari `coordinateCreatePoGrSubmit` dan `finalizeConfirmedCreatePoGrSnapshot` dengan isolasi key `{ kind, userId, companyId, resourceId }` untuk `supplier_return` (`resourceId = receiptId`) dan `reverse_supplier_return` (`resourceId = supplierReturnId`).
- **Rekonsiliasi read-only terpisah**: saat refresh, posting retur memeriksa `GET .../supplier-returns?view=history&client_request_id=...`, sedangkan reversal memeriksa `GET .../goods-receipt-supplier-returns/{id}` dan mewajibkan `status === 'reversed'` serta `reversal_client_request_id` yang identik.
- **P1 (Draft lama lintas tab & konfirmasi tertunda)**: `PoGoodsReceiptSupplierReturnPanel.vue` mengosongkan draf (`rowQuantities`, `reason`, `dispatchReference`, `followUpNote`, `selectedCandidateById` / `candidateCacheByLineId`, `candidates`) segera saat konfirmasi tab lain terdeteksi (lewat `BroadcastChannel`, `storage` pada `markerKey` maupun penghapusan `ctxKey` yang tertunda, `visibilitychange`, atau `stale_summary_confirmed_elsewhere`), memblokir posting (`awaitingFreshCandidates`, `isSubmitBlockedByFreshness`, `reloadingForMarker`) hingga `GET view=candidates` pascakonfirmasi selesai bersih dengan `markerBeforeGet === markerAfterGet`, dan mengikat `loadedConfirmedMarker` ketat ke kandidat yang benar-benar selesai dimuat.
- **P1 lanjutan (Jalur `Muat Ulang`, paginasi, & `per_page` saat event antartab tertahan)**:
  - *Sebelum perbaikan*: bila event `storage`/`BroadcastChannel` ke Tab B ditahan saat Tab A memposting dan menghapus snapshot, klik `Muat Ulang` (atau `@change-page` / ubah `per_page`) membaca `markerBeforeGet === markerAfterGet === markerBaru`, lolos pemeriksaan prakonfirmasi, lalu menimpa `loadedConfirmedMarker` sementara draf lama Tab B tetap terisi sehingga POST kedua (`201` pada API simulasi) masih bisa dikirim dengan UUID berbeda.
  - *Sesudah perbaikan*: `fetchCandidates()` di `PoGoodsReceiptSupplierReturnPanel.vue` melacak `hasLoadedCandidatesForContext` dan membandingkan marker terkini terhadap `loadedConfirmedMarker` (atau `reloadingForMarker` bila `awaitingFreshCandidates` aktif) sebelum memulai GET. Jika berubah, semua pemanggil (`Muat Ulang`, `@change-page`, `watch(candidatesPerPage)`, `refreshTrigger`) masuk ke `beginPostConfirmationReload(..., markerBeforeValue, { syncParent: true })` untuk menghapus draf + cache lintas halaman, menginvalidasi GET lama, serta mengunci posting hingga GET pascakonfirmasi bersih (`markerBeforeValue === markerAfterValue`). Pemuatan awal saat marker historis sudah ada, `Muat Ulang` saat marker sama (tetap mempertahankan draf), serta pemulihan snapshot aktif dengan UUID & payload asli tetap terjaga tanpa auto-POST.
- **P2 (Paginasi histori & guard pembalikan Hasil QC / GR PO)**: `fetchCompleteSupplierReturnHistory` di `poGoodsReceipt.js` mengambil seluruh halaman (`per_page=100`, `1..last_page`) dengan isolasi `(companyId, receiptId, userId)`, pembatalan `stale` saat ganti konteks, dan mode gagal tertutup (`error`) pada kegagalan halaman parsial. `PoGoodsReceiptDetailView.vue` memisahkan `supplierReturnsSummary` dari tabel histori terpaginasi dan memuat ulang guard saat perubahan konteks, submit, reversal, atau klik `Muat Ulang`; `PoGoodsReceiptQcHistorySection.vue` menahan tombol pembalikan selama guard belum `ready` atau retur aktif masih ada, sambil tetap menjaga tombol `Coba Ulang Reversal` bila snapshot lokal reversal masih ada.

## Implementasi

| File | Perubahan |
| --- | --- |
| [poGoodsReceiptServices.js](file:///var/www/erp-frontend/src/services/poGoodsReceiptServices.js) | Tambah permission & helper `canPostSupplierReturn`, `canReverseSupplierReturn`, serta 4 fungsi endpoint retur supplier. |
| [stockQuantity.js](file:///var/www/erp-frontend/src/utils/stockQuantity.js) | Tambah label `SOURCE_TYPE_LABELS` termasuk `goods_receipt_supplier_return`. |
| [StockHistoryTab.vue](file:///var/www/erp-frontend/src/components/inventory/stock/StockHistoryTab.vue) | Tambah opsi filter `goods_receipt_supplier_return` dan dukungan deep-link query `source_type` & `posting_id`. |
| [poGoodsReceipt.js](file:///var/www/erp-frontend/src/utils/poGoodsReceipt.js) | Tambah validator retur, validator respons dokumen post/reversal, `summarizeSupplierReturnsByQcResult`, `fetchCompleteSupplierReturnHistory`, `QC_STAGE_META.supplier_returned`, ekstensi `inspectPendingActionSnapshot` & `parseConfirmedMarkerData`, serta helper antartab Web Locks. |
| [PoGoodsReceiptSupplierReturnPanel.vue](file:///var/www/erp-frontend/src/components/inventory/PoGoodsReceiptSupplierReturnPanel.vue) | Panel kandidat Karantina berpaginasi (`view=candidates`), form & preview retur supplier, validasi lokasi tunggal & `quarantine_allocation_key`, recovery/retry UUID asli, deteksi perubahan marker awal GET untuk semua pemanggil `fetchCandidates()` (`Muat Ulang`, paginasi, `per_page`), pembatalan GET prakonfirmasi, blokir submit hingga reload kandidat pascakonfirmasi bersih (`awaitingFreshCandidates`, `loadedConfirmedMarker`, `hasLoadedCandidatesForContext`), dan pembersihan draf/cache antartab pada desktop/mobile. |
| [SupplierReturnPreviewModal.vue](file:///var/www/erp-frontend/src/components/inventory/SupplierReturnPreviewModal.vue) | Modal preview dokumen (`DocumentDetailModal`), muat detail `403`/`404`/retry, tautan posting tergerbang izin, catatan kebijakan BC, dan trigger reversal. |
| [PoGoodsReceiptSupplierReturnHistory.vue](file:///var/www/erp-frontend/src/components/inventory/PoGoodsReceiptSupplierReturnHistory.vue) | Tabel desktop & kartu mobile histori retur supplier (`view=history` berpaginasi), status `posted`/`reversed`, tautan ledger stok tergerbang izin, serta aksi detail/reversal tanpa mencemari guard kelengkapan halaman. |
| [PoGoodsReceiptReversalModal.vue](file:///var/www/erp-frontend/src/components/inventory/PoGoodsReceiptReversalModal.vue) | Tambah mode `supplier_return` dengan checkbox konfirmasi kondisi fisik Karantina, catatan Exim BC, Web Lock + read-back snapshot/marker, dan rekonsiliasi `GET`. |
| [PoGoodsReceiptQcHistorySection.vue](file:///var/www/erp-frontend/src/components/inventory/PoGoodsReceiptQcHistorySection.vue) | Tautkan dokumen retur supplier aktif ke kartu hasil QC, tahan tombol `Balikkan Hasil QC` secara gagal tertutup saat guard `loading`/`error`/masih ada retur aktif, tambah tombol `Muat Ulang Status Retur`, dan pertahankan `Coba Ulang Reversal` bila snapshot lokal ada. |
| [PoGoodsReceiptDetailView.vue](file:///var/www/erp-frontend/src/views/inventory/PoGoodsReceiptDetailView.vue) | Integrasi panel kandidat, histori, modal preview, breakdown `Retur Supplier` per lot, indikator GR reversal tertahan, state recovery reversal retur, serta guard retur aktif lintas seluruh halaman histori ber-scope `(companyId, receiptId, userId)`. |
| [PurchaseOrderShipmentHistory.vue](file:///var/www/erp-frontend/src/components/purchasing/order/PurchaseOrderShipmentHistory.vue) | Tampilkan kolom/kartu `Retur supplier` dari `purchase_order_summary` per `purchase_order_item_id`. |
| [poGoodsReceiptSupplierReturn.test.js](file:///var/www/erp-frontend/tests/poGoodsReceiptSupplierReturn.test.js) | Unit test izin, validasi skala 4 / lokasi tunggal / alokasi gabungan, pemisahan item PO ber-SKU sama, koordinasi Web Locks + marker antartab, serta guard paginasi lengkap & isolasi konteks P2. |
| [inventorySprint6Phase5.smoke.mjs](file:///var/www/erp-frontend/tests/browser/inventorySprint6Phase5.smoke.mjs) | Smoke Playwright real Vue components desktop (`1440x960`) & mobile (`390x844`) pada API tersimulasi, termasuk regresi deterministik P1 (event antartab tertunda + GET tertahan `500` + reload + `stale_summary_confirmed_elsewhere` + jalur `Muat Ulang` saat event terus tertahan pada GET `200` maupun tertahan/`500` lalu lanjutan UUID baru) dan P2 (paginasi `per_page=2` histori menyembunyikan retur aktif + izin `goods-receipts.qc.inspect` + error guard fail-closed + unlock pascareversal). |

## Verifikasi dan hasil

| Perintah / skenario | Hasil |
| --- | --- |
| `node --test tests/poGoodsReceiptSupplierReturn.test.js` | Lulus (`12/12` tes, `5` suite): izin terpisah `post`/`reverse`, validasi skala 4 (`allows_fraction`), lokasi tunggal, batas gabungan `quarantine_allocation_key`, pemisahan `purchase_order_item_id`, isolasi key/Web Locks & marker antartab, serta pengambilan histori lengkap guard P2 & isolasi konteks. |
| `npm test` | Lulus (`363/363` tes, `79` suite, `0` gagal, `0` dilewati). |
| `npm run build` | Lulus (Vite bersih, tanpa error). |
| `git -C /var/www/erp-frontend diff --check` | Lulus (0 masalah whitespace/conflict marker). |
| `CHROME_EXECUTABLE_PATH=/usr/bin/google-chrome PLAYWRIGHT_MODULE_PATH=... node tests/browser/inventorySprint6Phase5.smoke.mjs` | Lulus (`PASS S6P5 [desktop 1440x960]` & `PASS S6P5 [mobile 390x844]`, `0` `pageerror`, `0` overflow horizontal; **API tersimulasi**): alur `28 kg -> putaway 25 kg -> Karantina 3 kg -> retur 2 kg -> retur 1 kg -> reverse 1 kg`, wajib konfirmasi fisik Karantina & catatan Exim BC, regresi P2 pada GR `#103` (`RET-2026-0901` tetap menahan `Hasil QC #52` saat halaman 1 histori `per_page=2` hanya menampilkan `RET-2026-0903` & `RET-2026-0902`, `Hasil QC #53` aktif untuk izin `goods-receipts.qc.inspect`, guard error fail-closed & pulih via `Muat Ulang Status Retur`, lalu `#52` terbuka pascareversal `RET-2026-0901`), regresi P1a/P1b pada GR `#104` (event tertunda + GET `500` menghasilkan `0` POST tambahan pada `postCountAfterHeld=3`, lanjut UUID berbeda `RET-2026-0004`, dan `stale_summary_confirmed_elsewhere` pascakonfirmasi `RET-2026-0005` menghasilkan `0` POST pada `postCountAfterStaleClick=5` serta membersihkan draf basi), serta regresi P1c jalur `Muat Ulang` saat event Tab B terus tertahan (normal `Muat Ulang` same-marker mempertahankan draf; pascakonfirmasi Tab A `RET-2026-0006`, klik `Muat Ulang` di Tab B mengosongkan draf dan percobaan submit memicu `0` POST tambahan pada `postCountAfterMuatUlang=6` di desktop & mobile; pengulangan dengan Tab A `RET-2026-0007` dan GET `Muat Ulang` tertahan lalu `500` mengosongkan input, memicu `0` POST tambahan pada `postCountAfterMuatUlang500=7`, lalu `Muat Ulang Kandidat Terbaru` & draf lanjutan memosting tepat `1` POST baru `RET-2026-0008` dengan UUID v4 berbeda dari `RET-2026-0007`), plus paginasi, batas gabungan `quarantine_allocation_key`, user baca-saja, `422`, `409`, lost-response `503` + retry UUID identik, submit 2 tab (`RET-2026-0009`), `PurchaseOrderDetailView`, dan hub Inventory. |
| Regresi lintas tab Sprint 4 (`inventorySprint4Phase5.smoke.mjs`) & Suite Regresi Sprint 5 (`inventorySprint5Phase5.smoke.mjs`, `inventoryUiPolish.smoke.mjs`, `purchaseOrderRedesign.smoke.mjs`) | Lulus seluruhnya dengan `CHROME_EXECUTABLE_PATH=/usr/bin/google-chrome` (`desktop 1440px`, `mobile 390px`, termasuk multi-tab `XTAB`; **API tersimulasi**). |

*Catatan batasan & kejujuran lingkungan:* Seluruh pengujian browser dijalankan terhadap state backend tersimulasi di Playwright yang mencocokkan kontrak Laravel Sprint 6 Fase 2–4. Pengujian end-to-end terintegrasi nyata Vue → Laravel → MySQL terisolasi belum dijalankan pada checkpoint Fase 5 ini dan dijadwalkan pada Sprint 6 Fase 6. Tidak ada file backend `/var/www/erp-backend` atau database live `erp` yang dimodifikasi.

## Risiko dan tindak lanjut

- [ ] Lanjutkan ke Sprint 6 Fase 6 untuk UAT terintegrasi penuh Vue → Laravel → MySQL terisolasi bila disetujui pada checkpoint review Fase 5.
- [ ] Keputusan resmi kebijakan dokumen BC pengembalian retur supplier menunggu konfirmasi tim Exim/Purchasing.

## Deployment dan pemulihan

Belum ada perubahan yang di-commit, di-push, atau di-deploy; backend `/var/www/erp-backend` dan database aplikasi `erp` tidak dimodifikasi pada Fase 5.
