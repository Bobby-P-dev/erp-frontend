# Dokumentasi Pengembangan ERP Frontend

- [Core Files — Fase 1 · Presigned URL untuk PDF Penawaran PR di Vue](changes/2026-12-16-core-presigned-files-phase-1-pr-quotation-ui.md). Integrasi presigned POST/GET untuk PDF penawaran PR pada jalur `direct_supplier` melalui `src/utils/presignedQuotationUpload.js` (validasi origin/skema storage, SHA-256 Web Crypto, `FormData` dengan `file` terakhir, klien storage tanpa kredensial ERP/referrer/redirect, sanitasi error, `Retry-After`), 4 fungsi endpoint Core Files di `purchaseRequisitionServices.js`, orkestrasi upload & `pendingSaveSnapshot` in-memory (**Coba simpan lagi**) di `usePurchaseRequisitionForm.js` (termasuk perbaikan audit: penguncian transport presigned per `(contextKey, File)` hanya setelah `capabilities` memilih `presigned` sehingga retry setelah `503`/`429` pada `capabilities` memeriksa ulang `capabilities` & fallback multipart sementara seluruh pemulihan sesi presigned D8–D12 tetap terkunci di `presigned`, pemisahan `409 presigned_upload_disabled` sebagai kegagalan layanan unggah bukan konflik simpan PR, invalidasi berbasis identitas objek `File` & `sha256`, batas pemulihan otomatis `410` maksimal 1 sesi baru per aksi, pemetaan `422` `supplier_id` inisiasi ke `direct_supplier_id` Langkah 1 + fokus pemilih supplier, guard save usang pasca unmount/navigasi, penguncian input via `<fieldset :disabled="isSaveRecoveryLocked">` & replay snapshot identik pada `503`/putus koneksi, pelepasan `isSubmitting` saat pembatalan pre-save, pemulihan `410` save pertama vs ambigu, dan penegakan `Retry-After` pada semua jalur submit + resume `complete`), pengumuman status non-fokus (`Menyiapkan PDF`/`Mengunggah PDF`/`Memeriksa PDF`/`Menyimpan PR`) & panel retry di `PRProcurementRouteSection.vue` + `PurchaseRequisitionCreateView.vue`, serta resolver `download-url` (signed GET dengan 1× auto-refresh pasca `403`, `stream`, fallback legacy `404` terkonfirmasi `capabilities`, preview lokal 0 request, dan pembatalan GET lama saat metadata PDF diganti pada PR yang sama) di `ReferenceSourceDisplay.vue`. `434/434` tes unit (`83` suite termasuk `tests/presignedQuotationUpload.test.js`), `npm run build` (`2.59s`), `git diff --check`, 3 smoke Playwright (`purchaseRequisitionReferenceSource` multipart + presigned + 14 regresi audit D1–D13, `purchaseOrderReferenceLookup`, `directRequisition` pada `1440×960`, `390×844`, dan reflow viewport `720×480`), serta pemeriksaan zoom Chromium asli 200% (lebar CSS `720px`, `0` overflow, keyboard/focus lulus) lulus pada API fixture tersimulasi. Pemeriksaan kesiapan MinIO lokal sebelumnya lulus (`file_upload_sessions` `Ran`, `HeadBucket` `erp-pr-quotations-private` `200`, akses anonim `403`, preflight lokal `204` untuk `localhost:5173`/`127.0.0.1:5173`), terpisah dari UAT end-to-end presigned nyata yang masih tertunda (`presigned_files.enabled=false`, lifecycle staging `NoSuchLifecycleConfiguration`, dan MinIO lokal offline saat audit 17 Des); menunggu review ulang; belum commit/push/deploy.

- [Purchasing — Fase 3 Sumber Referensi dan PDF Penawaran pada PR](changes/2026-12-15-purchasing-pr-reference-source-and-pdf-ui.md). Susunan vertikal Langkah 1 (**Supplier tujuan**, **Referensi pembelian (opsional)**: `Pakai PO sebelumnya`, `Unggah penawaran PDF`, `Lanjut tanpa referensi`, dan **Pembayaran dan pengiriman**) di `PRProcurementRouteSection.vue` dengan input file tunggal di luar `v-for` (`Pilih file PDF`/`Ganti PDF` membuka `filechooser` lewat klik & Enter termasuk pilih ulang pasca-hapus/tolak), `triggerClass` (`16px`) di `AsyncSearchPicker.vue`, area sentuh `>= 44px` & teks `16px` di `ReferenceSourceDisplay.vue`, dialog modal pratinjau PDF (`@/components/ui/dialog`) + guard `Escape` berlapis di `BaseModal.vue` (diuji pada `PRDetailSummary` maupun `PurchaseRequisitionDetailModal` asli di `1440×960` & `390×844`: fokus awal terlihat, perangkap `Tab`/`Shift+Tab`, `Escape` pertama hanya menutup dialog PDF + revoke Object URL + memulihkan fokus ke **Buka PDF** sembari mempertahankan Detail PR, dan `Escape` kedua menutup Detail PR), persistensi penghapusan PDF tersimpan lintas ganti mode, file lokal, dan perpindahan jalur bolak-balik (`direct_supplier → standard → direct_supplier`), pembungkusan nama PDF panjang tanpa spasi (`min-w-0 max-w-full` + `[overflow-wrap:anywhere]`) pada form & ringkasan, urutan Tab melewati input `sr-only` langsung ke tombol `#pr-quotation-pdf-trigger`, pemulihan status `checked` kedua grup radio saat batal konfirmasi, fokus terlihat pasca `413`/`422`, transport JSON & multipart (`payload`, `quotation_pdf`, `_method=PUT`), `ReferenceSourceDisplay.vue` pada Review/Detail/Approval (**Buka PO** berbasis `can_open && rfq.read` dan **Buka PDF** privat berbasis blob/Object URL), serta penanganan `422` submit modal/daftar. `423/423` tes unit (`82` suite), `npm run build`, `git diff --check`, 4 smoke Playwright (`1440×960`, `390×844`, zoom `200%`), serta UAT nyata terisolasi `Vue → Laravel → MySQL 8.0.46 + storage privat` (lewat klik & Enter pada tombol unggah/ganti PDF) lulus. Menunggu review ulang & observasi pengguna bisnis; belum commit/push/deploy.

- [Purchasing — Fase 2 Pemilih PO Referensi pada PR Repeat Order](changes/2026-12-14-purchasing-pr-po-reference-picker.md). Penambahan kontrol **Cari PO sebelumnya** pada jalur `direct_supplier` di `PRProcurementRouteSection.vue` dengan helper `getPurchaseOrderReferences()` (`reference_only=true`, `skipGlobalLoader`, `AbortController`), peningkatan terbatas `AsyncSearchPicker.vue` (`disabled`, `showRetry`, guard Enter), pembersihan referensi saat ganti supplier eksplisit, normalisasi tepi `65/65` selaras `Illuminate\Support\Str::trim()` (termasuk `U+0085` & `U+200B` di tepi, mempertahankan karakter di tengah) + validasi 255 Unicode code point (`src/utils/purchaseRequisitionReference.js`, tanpa `maxlength` UTF-16), serta pemetaan error `422` `direct_purchase_terms.reference` kembali ke Langkah 1 dengan fokus otomatis di `usePurchaseRequisitionForm.js`. `417/417` tes unit (`82` suite), `npm run build`, `git diff --check`, dan 3 smoke Playwright (`purchaseOrderReferenceLookup.smoke.mjs` termasuk overlapping stale-context gates & regresi `U+0085`/`U+200B`, `directRequisition.smoke.mjs`, `purchaseOrderRedesign.smoke.mjs` pada desktop/mobile dengan API fixture tersimulasi) lulus; audit stack nyata terisolasi Vue + Laravel + MySQL 8.0.46 lulus pada alur utama (`POST 201`), `130` emoji (`PUT 200`), `255` emoji + spasi (`PUT 200`), `255` emoji + `U+200B` (`PUT 200`), dan `255` emoji + `U+0085` di tepi (`PUT 200` dan buka ulang). Lulus audit lokal. Belum commit, push, atau deploy.

- [Inventory Sprint 7 Fase 5 — UI Transfer Antargudang](changes/2026-12-02-inventory-sprint-7-phase-5-inter-warehouse-transfer-ui.md). Penambahan tab `Transfer Antargudang` di `InventoryStockView.vue` (daftar berpaginasi, filter status/gudang asal/tujuan, detail rute Asal → Transit → Tujuan, buat/edit/batal draft, konfirmasi kirim, penerimaan penuh/parsial IWR, histori & preview IWR, pembalikan penerimaan & pengiriman wajib alasan + konfirmasi fisik, isolasi akses pengguna tanpa izin ledger via `canEnterStockWorkspaceRoute`, label/filter & deep link `stock_inter_warehouse_dispatch`/`stock_inter_warehouse_receipt`, serta koordinasi Web Locks + snapshot UUID v4 lintas tab, termasuk perbaikan P2.1–P2.3, penguncian kontrol edit saat PATCH belum pasti, idempotensi finalisasi GET lama di bawah Web Lock, isolasi event antartab lintas-akun, retensi bukti sukses lintas tutup/buka modal saat GET `503`, pemulihan marker belum tuntas saat snapshot kosong pada seluruh aksi termasuk penerimaan parsial & pasca-reload, dan pemisahan pengiriman sesi vs pencatatan marker pasca-broadcast agar event `confirmed` tetap `1 → 1 → 1`). `385/385` tes unit (`82` suite), `npm run build`, `git diff --check`, dan smoke Playwright Sprint 7 Fase 5 (`desktop 1440x960` & `mobile 390x844`) pada API tersimulasi lulus. Berhenti di checkpoint Fase 5 (UAT Vue → Laravel → MySQL Fase 6 belum dijalankan; belum commit/push/deploy).

- [Inventory Sprint 6 Fase 5 — UI Retur Supplier & Cross-Tab Recovery](changes/2026-12-01-inventory-sprint-6-phase-5-supplier-return-ui.md). Implementasi panel kandidat Karantina berpaginasi (`PoGoodsReceiptSupplierReturnPanel.vue`), histori & preview dokumen retur (`PoGoodsReceiptSupplierReturnHistory.vue`, `SupplierReturnPreviewModal.vue`), reversal ber-checkbox konfirmasi fisik Karantina & catatan Exim BC (`PoGoodsReceiptReversalModal.vue`), validasi skala 4 / lokasi tunggal / batas gabungan `quarantine_allocation_key` + koordinasi antartab Web Locks (`poGoodsReceipt.js`), deep-link ledger (`StockHistoryTab.vue`), guard retur aktif lintas seluruh halaman histori & pembatalan draf basi antartab (perbaikan P1 & P2 di `PoGoodsReceiptSupplierReturnPanel.vue`, `PoGoodsReceiptDetailView.vue`, `PoGoodsReceiptQcHistorySection.vue`, termasuk penjagaan jalur `Muat Ulang`/paginasi/`per_page` saat event tertahan), serta tampilan `quantity_supplier_returned` per `purchase_order_item_id` (`PurchaseOrderShipmentHistory.vue`). `363/363` tes unit (`79` suite), `npm run build`, `git diff --check`, smoke Playwright Sprint 6 & regresi lintas tab Sprint 4 (`desktop 1440px` & `mobile 390px`) pada API tersimulasi lulus. Berhenti di checkpoint Fase 5 (UAT UI → Laravel → MySQL di Fase 6 belum dijalankan; belum commit/push/deploy).

- [Inventory — Penyempurnaan UI Setelah Normalisasi Tabel Purchasing](changes/2026-11-30-inventory-ui-polish-after-normalization.md). Pemisahan error muat vs daftar kosong dan tombol `Coba Lagi` kontekstual di `GoodsReceiptListView.vue` / `useDataTable.js`, penghapusan KPI pencampur satuan serta ringkasan kuantitas per satuan, pemulihan penuh navigasi kembali Detail GR PO dari Antrean QC/BC Exim + tautan `Lihat PO` berbasis izin (`rfq.read`), serta dialog preview baca-saja `GoodsReceiptPreviewModal.vue`. 351/351 tes unit (74 suite), `npm run build`, `git diff --check`, 4 smoke Playwright (desktop `1440px` & mobile `390px`), serta uji penuh terisolasi Vue → Laravel → MySQL `8.0.46` lulus. Menunggu checkpoint review sebelum commit/push/deploy.

- [Inventory — Normalisasi UI Tabel & Keselarasan Visual dengan Purchasing](changes/2026-11-30-inventory-table-ui-normalization.md). Migrasi tabel utama Penerimaan Barang, Antrean QC, dan Antrean BC Exim ke `BaseTable`, penyelarasan 3 tab Stok Gudang (`TableDocumentCell`, `SearchInput`, `StatusBadge`, `Pagination`), perbaikan prop `Pagination` pada QC & Exim, serta penyelarasan hierarki/warna `#014BAA` dengan PR/PO. 344 tes unit, build Vite, `git diff --check`, smoke Playwright Sprint 4 & Sprint 5, serta uji browser perbandingan desktop (`1440px`) dan mobile (`390px`) lulus. Menunggu checkpoint review sebelum commit/push/deploy.

- [Inventory Sprint 3 — Perbaikan Hasil Review (Portal Supplier & Cross-Repo)](/var/www/erp-backend/docs/changes/2026-11-24-inventory-sprint-3-review-fixes.md). Penguatan snapshot `sessionStorage` sebelum `POST` (0 `POST` bila storage gagal), kunci pemulihan tanpa tombol UUID baru, rekonsiliasi riwayat berbasis UUID & payload, guard respons lama saat pindah PO/akun, serta perbaikan `watch` tuple Vue 3. 321 tes frontend, build Vite, dan smoke browser Purchasing & Supplier lulus. Menunggu checkpoint sebelum Sprint 4.

- [Portal Supplier — Inventory Sprint 3 Fase 5: Akses Supplier Nonaktif & Pencatatan Pengiriman PO](changes/2026-11-24-inventory-sprint-3-phase-5-supplier-portal.md). Perbaikan stale relation `EnsureUserIsSupplier` (`403` supplier nonaktif), integrasi tujuan gudang, form 3 tahap catat pengiriman (surat jalan, lot terstruktur, nomor BC referensi), retry idempoten lintas refresh tab, riwayat & pembatalan kiriman di `/portal/supplier/purchase-orders/:id`. 15 tes backend + Pint, 320 tes frontend, build Vite, dan smoke browser desktop/HP lulus. Menunggu checkpoint Fase 5.

- [Purchasing — Inventory Sprint 3 Fase 4: Tujuan Penerimaan PO & Riwayat Pengiriman](changes/2026-11-24-inventory-sprint-3-phase-4-purchasing-frontend.md). Pemilih gudang & lokasi Penerimaan searchable pada tab Pengiriman PO, penanganan `422` terbit & `403` lookup, verifikasi PO historis, pengalihan tujuan teraudit, serta progres per material dan riwayat kiriman multi-lot + Nomor BC referensi. 302 tes, build Vite, dan 3 smoke test browser desktop/ponsel lulus. Menunggu checkpoint Fase 4.

- [Inventory - Workspace Stok Gudang (Sprint 2 Fase 6)](changes/2026-11-20-inventory-sprint-2-phase-6-stock-workspace.md). Workspace `/inventory/stock`, saldo awal, transfer internal, pembalikan mutasi, dan panduan empty-state. 287 tes, build Vite, dan smoke browser Desktop (`1440px`) serta Mobile (`390px`) pada MySQL terisolasi lulus. Menunggu UAT manual & checkpoint.

- [Inventory - Menu Warehouses & Locations](changes/2026-11-19-inventory-sprint-1-phase-4-warehouse-admin.md). Integrasi data master dan penerimaan default. Build, 282 tes, dan uji browser lulus.

- [PR - Pilihan workflow langsung terlihat di modal Ajukan PR](changes/2026-11-19-pr-submit-workflow-visibility.md). Build, 282 tes frontend, dan smoke test browser lulus.

- [Employee — Kosongkan Position saat edit](changes/2026-11-19-employee-clear-position.md). Build, tes frontend, dan verifikasi payload dengan data uji di browser lulus.

- [PR langsung → PO: validasi JSON dan jumlah saat scroll](changes/2026-11-17-direct-pr-json-snapshot-and-quantity-scroll.md): perbaikan penolakan snapshot MySQL serta input 30 menjadi 28; regresi lokal lulus, UAT/deployment terbuka.

- [PR supplier langsung → PO](changes/2026-11-16-direct-supplier-pr-to-po.md): pilihan supplier pada PR, approval PR lalu PO tanpa PP/RFQ; implementasi/regresi lokal selesai, UAT/deployment terbuka.

- [Preview PDF, TTD biasa dan aksi PR](changes/2026-11-16-pdf-preview-signature-pr-actions.md): preview PR/BAST, hapus QR cetak, edit/hapus sebelum persetujuan pertama; tes lokal selesai, UAT/deployment terbuka.

- [Case 4 — Buat draft PO dan terbitkan langsung dari tabel](changes/2026-11-16-purchasing-direct-po-actions.md): aksi tanpa preview, handler reusable dan konfirmasi singkat; build, browser kedua daftar/regresi detail serta 3 tes backend terkait lulus. UAT/deployment belum diverifikasi.

- [PR RFQ langsung ke PO — petunjuk dan koreksi antrean PP](changes/2026-11-16-rfq-pr-direct-po-guidance.md). Backend menyaring item RFQ; detail PR memperjelas langkah ke PO. Regresi lokal lulus, UAT/deployment terbuka.

- [Case 3 — Pilihan workflow saat mengajukan PR dari RFQ awal](changes/2026-11-16-rfq-pr-workflow-selection.md): modal pilihan/preview pada pengajuan draft, 35 tes terkait, build dan browser desktop/ponsel lulus; UAT akun nyata/deployment belum diverifikasi.

Catat masalah, solusi, keputusan, rencana, dan hasil setiap perbaikan atau pengembangan fitur di folder ini.

## Struktur dan penggunaan

| Folder | Isi |
| --- | --- |
| `changes/` | Hasil perbaikan, fitur, atau sprint, termasuk bukti verifikasi. |
| `plans/` | Urutan kerja, dependensi, status, dan tindak lanjut. |
| `templates/` | Format catatan untuk pekerjaan berikutnya. |

1. Salin [template perubahan](templates/change-record.md) ke `changes/YYYY-MM-DD-modul-deskripsi.md` saat memulai pekerjaan.
2. Isi masalah, tujuan, cakupan, dan rencana; tautkan plan bila pekerjaan terdiri dari beberapa tahap.
3. Perbarui catatan yang sama selama implementasi. Sertakan keputusan, file terkait, perintah tes dan hasilnya, serta batasan yang belum diuji.
4. Tambahkan tautan pada daftar perubahan ini dan perbarui plan sebelum menutup pekerjaan. Nomor sprint/issue hanya diisi jika tersedia.
5. Pisahkan status pekerjaan dari status rilis. Tes lokal lulus belum membuktikan deployment selesai.

Status pekerjaan: **Direncanakan**, **Dikerjakan**, **Terblokir**, atau **Selesai**. Jangan menulis kredensial, token, isi `.env`, atau data pribadi dalam dokumentasi.

## Pedoman desain

Gunakan [prinsip desain aplikasi internal](guides/design-principles.md): clean, modern, elegan, hidup dan interaktif secukupnya tanpa berlebihan.

## Catatan perubahan

- [Purchasing — Form Pembelian Langsung kembali tampil, 2026-12-12](changes/2026-12-12-direct-purchase-form-preview-fix.md). Form, validasi, dan dialog pengajuan terverifikasi di Chromium dengan Super Admin 1. Sebanyak 414 tes unit dan build lulus.

- [RFQ — Batas langsung jumlah PR dari penawaran, 2026-11-16](changes/2026-11-16-rfq-pr-quantity-input-limit.md). Input dibatasi sisa kebutuhan/penawaran dan pembagian supplier; 8 tes unit, build dan browser desktop/ponsel lulus. UAT/deployment belum diverifikasi.

- [RFQ — Reset supplier ketika barang berubah, 2026-11-16](changes/2026-11-16-rfq-supplier-reset-on-item-change.md). Pilihan/filter direset dan rekomendasi diperbarui; edit jumlah/harga tetap mempertahankan supplier. Build dan browser fixture desktop/ponsel lulus. UAT/deployment belum diverifikasi.

- [RFQ — Dropdown pencarian dan perapihan form tender, 2026-11-16](changes/2026-11-16-rfq-create-search-dropdown-ux.md). Pemilih katalog/supplier reusable, informasi tambahan dapat dibuka saat diperlukan, navigasi bagian; 280 tes, build dan smoke browser desktop/ponsel lulus. UAT perusahaan/deployment belum diverifikasi.

- [RFQ — Fase 6 regresi UI/API dan UAT, 2026-11-16](changes/2026-11-16-rfq-catalog-supplier-selection-phase-6.md). Selesai lokal: 280 tes/build/browser lulus; integrasi nyata katalog/custom/campuran, penawaran subset dan PP lulus. Batching 101 pilihan teruji desktop/ponsel; checklist penerimaan disimpan pada dokumentasi backend. UAT perusahaan/deployment belum dilakukan.

- [RFQ — Fase 5 penawaran sebagian barang, 2026-11-16](changes/2026-11-16-rfq-catalog-supplier-selection-phase-5.md). Portal/manual dapat memilih subset; revisi mempertahankan pilihan, total/payload hanya barang aktif. 280 tes frontend, build dan browser komponen desktop/ponsel lulus; regresi backend 126 tes MySQL lulus. Fase 6, UAT dan deployment belum selesai.

- [RFQ — Fase 4 kandidat dan pemilihan supplier, 2026-11-16](changes/2026-11-16-rfq-catalog-supplier-selection-phase-4.md). Rekomendasi katalog, pencarian supplier lain, pagination, pilihan bertahan dan status kecocokan terbaru; 273 tes/build dan browser fixture desktop/ponsel lulus. API MySQL 35 tes lulus; integrasi penawaran, UAT dan deployment belum selesai.

- [RFQ — Fase 3 form katalog/custom, 2026-11-16](changes/2026-11-16-rfq-catalog-supplier-selection-phase-3.md). Pilihan per baris, pencarian/pagination dan nama/satuan master tanpa harga otomatis. 273 tes/build/browser fixture desktop/ponsel lulus; kandidat supplier fase 4, integrasi/UAT dan rilis belum selesai.

- [Procurement — Sprint 2 fase 6: integrasi dan regresi, 2026-11-13](changes/2026-11-13-procurement-sprint-2-phase-6.md). 269 tes, build, smoke lifecycle/PO desktop/ponsel dan integrasi UI/API dua sumber lulus. UAT/deployment belum dilakukan; hasil MySQL dan temuan Auth/Core dicatat di backend.

- [Procurement — Sprint 2 fase 5: PO dari PR disetujui, 2026-11-13](changes/2026-11-13-procurement-sprint-2-phase-5.md). Kartu supplier, konfirmasi Buat draft PO, refresh/tautan dan penjagaan form edit PO selesai lokal. 269 tes, build, browser desktop/ponsel dan UI/API nyata hingga issue/cancel lulus. Fase 6 konkurensi MySQL/UAT/rilis terbuka.

- [Procurement — Sprint 2 fase 4: lifecycle PR dari penawaran, 2026-11-13](changes/2026-11-13-procurement-sprint-2-phase-4.md). Revisi jumlah/pilihan dan pembatalan pada detail PR, izin submit/resubmit serta pembaruan total selesai lokal; 269 tes, build dan browser lifecycle desktop/ponsel lulus. PO fase 5/UAT/rilis belum selesai.

- [Procurement — Sprint 2 fase 3: PR dari penawaran, 2026-11-13](changes/2026-11-13-procurement-sprint-2-phase-3.md). Pemilihan supplier/jumlah, preview biaya, draft PR dan retry setelah koneksi terputus selesai lokal; 269 tes, build, browser fixture dan integrasi UI/API Laravel nyata lulus. Approval PR/PO fase 4–5 belum tersedia.

- [Procurement — Sprint 1 fase 6: integrasi RFQ dua sumber, 2026-11-12](changes/2026-11-12-procurement-sprint-1-phase-6.md). Sprint 1 selesai implementasi/regresi lokal; 263 tes frontend, build dan browser API nyata lulus. Backend 357 lulus, 4 tes race MySQL dilewati; UAT/rilis belum selesai.
- [Procurement — Sprint 1 fase 5: frontend RFQ dua sumber, 2026-11-12](changes/2026-11-12-procurement-sprint-1-phase-5.md). Selesai lokal: 263 tes, build dan browser fixture desktop/ponsel lulus; integrasi aktual ditutup pada fase 6 di atas.

- [RFQ — harga final supplier saat jumlah berubah, 2026-11-12](changes/2026-11-12-rfq-price-reconfirmation.md). Permintaan dari evaluasi, form supplier dan revisi manual; selesai lokal, UAT/rilis belum diverifikasi.

- [Portal supplier — tanda terima dan hasil evaluasi, 2026-11-12](changes/2026-11-12-supplier-rfq-receipt.md). Nama/satuan, angka ringkas, alokasi dan tindak lanjut PO; selesai lokal, UAT/rilis belum diverifikasi.

- [Evaluasi RFQ — alasan alokasi terblokir oleh minimum supplier, 2026-11-12](changes/2026-11-12-rfq-award-minimum-feedback.md). Minimum dan alasan penolakan tampil dekat input serta tombol lanjut; 248 tes, build dan browser fixture desktop/ponsel lulus.

- [Form isi penawaran supplier — 2026-11-12](changes/2026-11-12-supplier-quotation-form-ux.md). Penyederhanaan isian harga, disclosure, dokumen dan ringkasan di bawah form.

- [RFQ — minimum pembelian default 1, 2026-11-12](changes/2026-11-12-rfq-default-minimum-quantity.md). Default proporsional lebih mudah dipahami; minimum tersimpan tetap dipertahankan.

- [RFQ — jumlah dan nominal preview tanpa nol desimal berlebih, 2026-11-12](changes/2026-11-12-rfq-quantity-display.md). Jumlah lebih ringkas; total dan harga ekuivalen memakai pemisah ribuan serta pecahan seperlunya tanpa kehilangan presisi.

- [Detail barang RFQ — hierarki visual dan panel rincian interaktif, 2026-11-12](changes/2026-11-12-rfq-item-detail-refinement.md). Build dan browser fixture desktop/tablet/ponsel lulus; rincian per barang atau sekaligus dengan aksen visual secukupnya.

- [RFQ quantity pricing — tahap 5 aktivasi submit dan revisi, 2026-11-12](changes/2026-11-12-rfq-quantity-pricing-stage-5.md). Implementasi lokal selesai; 244 tes, build dan 4 skenario browser fixture lulus. UAT perusahaan dan deployment belum dilakukan.

- [RFQ quantity pricing — tahap 4 preview alokasi dan rincian PO, 2026-11-12](changes/2026-11-12-rfq-quantity-pricing-stage-4.md). Integrasi lokal selesai; 244 tes dan build lulus. Submit v1 masih pratinjau sampai aktivasi tahap 5.

- [RFQ quantity pricing — tahap 3 form dan preview portal, 2026-11-12](changes/2026-11-12-rfq-quantity-pricing-stage-3.md). Editor manual/portal selesai lokal; transaksi mode baru menunggu tahap 4.

- [RFQ harga berdasarkan jumlah — tahap 1 spesifikasi UI, 2026-11-12](changes/2026-11-12-rfq-quantity-pricing-stage-1.md). Dokumentasi selesai; implementasi mengikuti backend dan integrasi award/PO.

- [Penyempurnaan visual detail PO dan prinsip desain — 2026-11-11](changes/2026-11-11-po-detail-visual-refinement.md).

- [Penyempurnaan biaya & ketentuan supplier RFQ — 2026-11-11](changes/2026-11-11-rfq-supplier-costs-refinement.md).

- [Penyempurnaan rincian penawaran barang RFQ — 2026-11-11](changes/2026-11-11-rfq-offer-details-refinement.md).

- [Perbaikan pembagian satu barang RFQ ke beberapa supplier — 2026-11-11](changes/2026-11-11-rfq-same-item-split-award.md).

- [Alur pengadaan dengan approval cukup pada PR — 2026-11-11](changes/2026-11-11-pr-only-procurement-approval.md).

| Tanggal | Modul | Catatan | Status |
| --- | --- | --- | --- |
| 2026-11-11 | Purchasing / Purchase Order | [Redesign daftar dan detail PO dalam modal](changes/2026-11-11-purchase-order-redesign.md) | 227 tes, build dan browser fixture 3 ukuran lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing / Tender RFQ | [Alur evaluasi dan keputusan pemenang](changes/2026-11-11-rfq-evaluation-award-ux.md) | Build, 59 tes, wizard 3 ukuran dan 4 browser smoke lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing / Tender RFQ | [Redesign detail tender dan pemisahan informasi](changes/2026-11-11-rfq-detail-redesign.md) | Build, 45 tes RFQ dan browser fixture 3 ukuran lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing / Tender RFQ | [Matriks perbandingan penawaran, acuan ERPNext](changes/2026-11-11-rfq-comparison-redesign.md) | Build, 45 tes RFQ dan browser fixture 3 ukuran termasuk 6 supplier lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing / Tender RFQ | [Redesign form buat paket tender](changes/2026-11-11-rfq-create-redesign.md) | Build, 45 tes RFQ dan browser fixture 3 ukuran lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing / Tender RFQ | [Redesign daftar dan antrean rencana](changes/2026-11-11-rfq-list-redesign.md) | Build, 51 tes dan browser fixture 3 ukuran lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing / Direct Purchase | [Penyempurnaan preview, tautan produk dan pemisahan aksi Finance](changes/2026-11-11-direct-purchase-preview-ux-refinement.md) | Build, 17 tes dan browser fixture 3 ukuran lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing / Direct Purchase | [Redesign detail menjadi modal dan tab](changes/2026-11-11-direct-purchase-detail-redesign.md) | Build, 17 tes dan browser fixture 3 ukuran lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing / Direct Purchase | [Redesign form, koreksi lebar penuh dan input teks](changes/2026-11-11-direct-purchase-create-redesign.md) | Build, 17 tes kontrak dan browser fixture lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing / Direct Purchase | [Redesign daftar pembelian langsung](changes/2026-11-11-direct-purchase-list-redesign.md) | Build, 17 tes kontrak dan browser fixture 3 ukuran lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing / Rencana pengadaan | [Perbaikan lebar pagination](changes/2026-11-11-procurement-plan-pagination-layout.md) | Build dan browser fixture 3 ukuran lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing / Rencana pengadaan | [Redesign modal PR sumber](changes/2026-11-11-procurement-plan-source-pr-modal.md) | Build, 6 tes dan browser fixture 3 ukuran lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing / Rencana pengadaan | [Redesign detail dan modal dari daftar](changes/2026-11-11-procurement-plan-detail-redesign.md) | Build, 6 tes dan browser fixture 3 ukuran lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing / Rencana pengadaan | [Redesign form buat rencana dan ringkasan bawah](changes/2026-11-11-procurement-plan-create-redesign.md) | Build, 6 tes dan browser fixture 3 ukuran lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing / Rencana pengadaan | [Redesign daftar rencana dan antrean PR](changes/2026-11-11-procurement-plans-redesign.md) | Build, 6 tes dan browser fixture 3 ukuran lulus; UAT/rilis terbuka |
| 2026-11-11 | Approval / UI | [Redesign dialog Setujui, Tolak dan Revisi](changes/2026-11-11-approval-decision-dialog-redesign.md) | Build, 46 tes dan 10 skenario browser fixture lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing / Approval | [Redesign preview persetujuan](changes/2026-11-11-approval-preview-redesign.md) | Build, 46 tes dan browser fixture PR/quotation lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing / Approval & UI | [Redesign approval dan pola tabel reusable](changes/2026-11-11-approval-table-redesign.md) | Build, 34 tes dan browser fixture PR/approval 3 ukuran lulus; UAT/rilis terbuka |
| 2026-11-11 | UI Global | [Redesign dialog konfirmasi dan feedback](changes/2026-11-11-global-feedback-redesign.md) | Build dan browser fixture 3 ukuran lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing / PR | [Redesign form create PR](changes/2026-11-11-pr-create-redesign.md) | Build, 7 tes kontrak dan 3 skenario browser fixture lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing / PR | [Redesign modal detail pengajuan](changes/2026-11-11-pr-detail-redesign.md) | Build dan 5 skenario browser fixture lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing / PR | [Redesign tabel daftar pengajuan](changes/2026-11-11-pr-list-redesign.md) | Build dan 3 skenario browser fixture lulus; UAT/rilis terbuka |
| 2026-11-11 | Purchasing | [Redesign halaman awal dan panduan opsional](changes/2026-11-11-purchasing-home-redesign.md) | Build dan 4 skenario browser fixture lulus; review akun nyata/UAT/rilis terbuka |
| 2026-11-11 | Dashboard | [Redesign ruang kerja internal](changes/2026-11-11-dashboard-redesign.md) | Build dan browser fixture desktop/mobile lulus; review pengguna/UAT/rilis terbuka |
| 2026-11-10 | RFQ / Sprint 3 | [Tahap 6: regresi dan browser komponen](changes/2026-11-10-rfq-sprint-3-stage-6-regression.md) | 224 tes, build dan 4 skenario Chrome fixture lulus; UAT perusahaan dan rilis terbuka |
| 2026-11-10 | RFQ / Sprint 3 | [Tahap 5: evaluasi dan alasan award](changes/2026-11-10-rfq-sprint-3-stage-5-evaluation.md) | Selesai lokal; 224 tes dan build lulus; backend/migrasi lokal tersedia, UAT/rilis belum diverifikasi |
| 2026-11-10 | RFQ / Sprint 3 | [Tahap 4: revisi dan riwayat quotation](changes/2026-11-10-rfq-sprint-3-stage-4-revisions.md) | Selesai lokal; 222 tes frontend dan build lulus; migrasi backend lokal diterapkan, UAT/rilis belum diverifikasi |
| 2026-11-10 | RFQ / Sprint 3 | [Tahap 3: review buyer dan status supplier](changes/2026-11-10-rfq-sprint-3-stage-3-review.md) | Selesai lokal; 215 tes frontend, build dan 145 tes backend lulus; browser/UAT/rilis belum diverifikasi |
| 2026-11-10 | RFQ | [Timestamp aktivitas dalam WIB](changes/2026-11-10-rfq-timestamp-wib.md) | 202 tes dan build lulus; browser/rilis belum diverifikasi |
| 2026-11-09 | RFQ / Sprint 2 | [Tahap 6: regresi dan penutupan lokal](changes/2026-11-09-rfq-sprint-2-stage-6-regression.md) | 199 tes dan build lulus; 78 tes backend RFQ lulus, 7 temuan suite backend penuh masih terbuka; UAT/rilis belum dijalankan |
| 2026-11-09 | RFQ / Sprint 2 | [Tahap 5: status, retry dan riwayat undangan](changes/2026-11-09-rfq-sprint-2-stage-5-invitations.md) | Selesai; 199 tes dan build lulus; memerlukan backend tahap 5, belum dirilis |
| 2026-11-09 | RFQ / Sprint 2 | [Tahap 4: deadline dan perpanjangan](changes/2026-11-09-rfq-sprint-2-stage-4-deadline.md) | Selesai; 194 tes dan build lulus; backend memerlukan migrasi, belum dirilis |
| 2026-11-09 | RFQ / Sprint 2 | [Tahap 3: validitas quotation dan pengaman award/PO](changes/2026-11-09-rfq-sprint-2-stage-3-validity.md) | Selesai; 187 tes dan build lokal lulus, rilis belum diverifikasi |
| 2026-11-09 | RFQ | [Integrasi perbandingan mata uang, ranking biaya, dan award terkunci](changes/2026-11-09-rfq-comparison-integration.md) | Selesai; 172 tes dan build lokal lulus, rilis belum diverifikasi |

## Rencana aktif

Panduan komponen: [Pola tabel reusable](guides/table-pattern.md).

- [Core Files — Fase 1 Presigned URL untuk PDF Penawaran PR di Vue](plans/core-presigned-files-phase-1-pr-quotation-ui.md). **Selesai lokal pasca perbaikan audit (menunggu review ulang; belum rilis).** Integrasi upload langsung ke MinIO/S3 privat, retry simpan terkunci, pratinjau sesuai izin, serta jalur multipart dan stream lama (`434/434` tes unit, build, 3 smoke Chromium pada `1440×960`, `390×844`, dan reflow viewport `720×480`, ditambah pemeriksaan terpisah zoom Chromium asli 200% yang lulus dengan lebar CSS `720px` tanpa gulir horizontal). Audit backend lulus lokal (`29/29` tes), migrasi `file_upload_sessions` berstatus `Ran`, dan pemeriksaan bucket privat `erp-pr-quotations-private` lulus (`HeadBucket` `200`, akses anonim `403`, preflight lokal `204`), namun UAT end-to-end presigned nyata masih tertunda karena `presigned_files.enabled=false` dan lifecycle staging belum tersedia (`NoSuchLifecycleConfiguration`).
- [Purchasing — Fase 3 Sumber Referensi dan PDF Penawaran pada PR](plans/purchasing-po-reference-lookup-phase-3-pr-reference-source-ui.md). **Selesai lokal (perbaikan review & UAT terisolasi Vue → Laravel → MySQL 8.0.46 + storage privat lulus; menunggu review ulang & rilis).** Integrasi pilihan PO, PDF penawaran dan catatan opsional pada PR `direct_supplier`, susunan vertikal Langkah 1, akses dokumen dari approval, `423/423` tes unit, build, 4 smoke Chromium (`1440×960`, `390×844`, zoom `200%`), serta UAT stack nyata terisolasi lulus. Observasi pengguna bisnis & deployment masih terbuka.
- [Purchasing — Fase 2 Pemilih PO Referensi pada PR Repeat Order](plans/purchasing-po-reference-lookup-phase-2-pr-picker.md). **Lulus audit lokal (14 Desember 2026 WIB), menunggu rilis.** Mengikuti kontrak lookup backend yang lulus audit lokal (`53/53` tes backend) serta alur utama stack nyata terisolasi Vue + Laravel + MySQL 8.0.46; perbaikan audit Unicode 255 code point & perluasan smoke Playwright lulus lokal (`417/417` tes unit, build, 3 smoke Chromium).
- [Redesign dashboard internal](plans/dashboard-redesign.md)
- [Penyesuaian frontend RFQ](plans/rfq-frontend-alignment.md)
- [Sprint 3: review quotation](plans/rfq-sprint-3-review.md)
- [Sprint 2 RFQ: UAT dan rencana rilis bersama](../../erp-backend/docs/plans/rfq-sprint-2-release.md)
