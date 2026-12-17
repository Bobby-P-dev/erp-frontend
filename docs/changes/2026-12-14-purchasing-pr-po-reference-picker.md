# Purchasing — Fase 2 Pemilih PO Referensi pada PR Repeat Order

## Ringkasan

| Atribut | Nilai |
| --- | --- |
| Tanggal | 2026-12-14 |
| Jenis | Fitur (Fase 2) |
| Status pekerjaan | Lulus audit lokal pada 14 Desember 2026 WIB |
| Sprint / issue / PR | — |
| Plan terkait | [purchasing-po-reference-lookup-phase-2-pr-picker.md](../plans/purchasing-po-reference-lookup-phase-2-pr-picker.md) dan [purchasing-po-reference-lookup-phase-2-review-fixes.md](../plans/purchasing-po-reference-lookup-phase-2-review-fixes.md) |
| Status rilis | Implemented & tested locally (fixture + audit stack nyata terisolasi); belum deployed |

## Masalah dan dampak

Kolom **Referensi harga / PO sebelumnya** pada jalur **Supplier sudah ditentukan / repeat order** (`direct_supplier`) di form Purchase Requisition sebelumnya hanya menerima ketik manual sehingga rawan salah ketik nomor PO historis dan memperlambat pembuatan PR repeat order.

## Tujuan dan kriteria penerimaan

- [x] Menyediakan aksi **Cari PO sebelumnya** di samping input manual referensi harga / PO pada jalur `direct_supplier` (buat PR, edit draft, dan perbaikan `revision_requested`).
- [x] Memanggil `GET /api/v1/purchase-orders` dengan `reference_only=true`, `company_id`, `supplier_id`, `per_page=10`, `page`, dan `search` yang sudah di-trim (termasuk fragmen `'0'`), dengan `skipGlobalLoader: true` dan `AbortController` `signal`.
- [x] `0` request lookup pada jalur `standard`, tampilan baca-saja (`readonly`), konteks perusahaan/supplier belum lengkap, serta sebelum dropdown dibuka.
- [x] Melindungi state dari respons usang (debounce, pembatalan request, token + validasi konteks pada sukses/error/finally), menyembunyikan tombol **Coba lagi** pada `401`/`403`/`422`, dan mengulang kueri serta halaman terakhir yang gagal pada kegagalan sementara (`500`/jaringan).
- [x] Mengosongkan referensi lama hanya saat ganti supplier secara eksplisit (mempertahankan `payment_terms` & `delivery_address`), sambil mempertahankan referensi pada hidrasi edit dan perpindahan langkah.
- [x] Memetakan error validasi `422` untuk `direct_purchase_terms.reference` ke kolom terkait, kembali ke Langkah 1 bila gagal dari langkah lain, dan mengarahkan fokus ke `#pr-direct-reference` setelah dialog validasi ditutup.
- [x] Mendukung navigasi keyboard penuh tanpa submit tidak sengaja dan responsif desktop (`1440×960`) maupun mobile (`390×844`).

## Cakupan dan rencana

- **Dalam cakupan:** Helper lookup PO referensi di `purchaseOrderServices.js`, peningkatan terbatas `AsyncSearchPicker.vue`, kontrol **Cari PO sebelumnya** & state lookup terpisah di `PRProcurementRouteSection.vue`, pemetaan error `422` & fokus langkah di `usePurchaseRequisitionForm.js`, tes unit, serta smoke Playwright.
- **Di luar cakupan:** Jalur `standard`, dokumen konversi RFQ, Direct Purchase, perubahan workflow/izin, penyalinan harga/item dari PO lama, relasi `reference_po_id`, migrasi, dan deployment.
- **Verifikasi kontrak backend (`var-www-erp-backend`):** Dikonfirmasi melalui `codebase-memory-mcp` pada `PurchaseOrderController::index`, `PurchaseOrderStatus::referenceLookupValues`, `PurchaseOrderPolicy::viewAny`, dan `PurchaseOrderResource::toArray`.

## Solusi dan keputusan

- `getPurchaseOrders(search, page, filters, config)` diperluas secara kompatibel dengan parameter opsional `config = {}` dan pengecekan `search !== '' && search !== null && search !== undefined` agar fragmen `'0'` tidak terbuang. Ditambahkan helper `getPurchaseOrderReferences()` yang selalu mengirim `reference_only=true`, `company_id`, `supplier_id`, `per_page=10`, `skipGlobalLoader: true`, dan `signal`.
- `AsyncSearchPicker.vue` mendapat prop opsional `disabled`, `showRetry` (default `true`), `align`, `contentClass`, serta `@keydown.enter.prevent` pada input cari agar perilaku pemilih supplier tetap identik sementara pemilih PO dapat menonaktifkan pemicu saat konteks belum lengkap dan menyembunyikan tombol retry pada `401`/`403`/`422`.
- `PRProcurementRouteSection.vue` memisahkan sepenuhnya state lookup PO dari state lookup supplier, mengosongkan `direct_purchase_terms.reference` saat pengguna mengganti supplier secara eksplisit di `select(row)`, dan memetakan `po_number` ke `name` agar nama aksesibel opsi memuat nomor PO.
- `usePurchaseRequisitionForm.js` memakai helper `normalizeDirectPurchaseReference()`, `countUnicodeCodePoints()`, dan `isDirectPurchaseReferenceWithinLimit()` di `src/utils/purchaseRequisitionReference.js` untuk menyamakan normalisasi karakter tepi (`Illuminate\Support\Str::trim()`, mencakup 65 Unicode scalar value termasuk PCRE `\s` / `U+0085` + `\0` + `Str::INVISIBLE_CHARACTERS` seperti `U+200B` hanya di tepi sambil mempertahankan karakter di tengah) dan batas 255 Unicode code point dengan Laravel (`mb_strlen`), menyelaraskan input manual di `PRProcurementRouteSection.vue` (menghapus `maxlength="255"` berbasis UTF-16), menyertakan `direct_purchase_terms.*` pada pemetaan error Langkah 1, menunggu penutupan `showError(...)` pada respons `422`, lalu memfokuskan `[aria-invalid="true"]` (`#pr-direct-reference`).

## Implementasi

| File | Perubahan |
| --- | --- |
| [`src/services/purchaseOrderServices.js`](../../src/services/purchaseOrderServices.js) | Menambahkan parameter `config` opsional pada `getPurchaseOrders()`, perbaikan guard fragmen `'0'`, dan helper `getPurchaseOrderReferences()`. |
| [`src/components/ui/AsyncSearchPicker.vue`](../../src/components/ui/AsyncSearchPicker.vue) | Menambahkan prop `disabled`, `showRetry`, `align`, `contentClass`, dan guard `@keydown.enter.prevent` pada input pencarian. |
| [`src/components/purchasing/requisition/form/PRProcurementRouteSection.vue`](../../src/components/purchasing/requisition/form/PRProcurementRouteSection.vue) | Menambahkan kontrol **Cari PO sebelumnya**, petunjuk konteks, state lookup PO terpisah dengan `AbortController`/token guard/debounce/retry, pembersihan referensi saat ganti supplier eksplisit, dan tampilan error `direct_purchase_terms.reference`. |
| [`src/utils/purchaseRequisitionReference.js`](../../src/utils/purchaseRequisitionReference.js) | Helper `normalizeDirectPurchaseReference()`, `countUnicodeCodePoints()`, dan `isDirectPurchaseReferenceWithinLimit()` (normalisasi trim + batas 255 Unicode code point selaras Laravel). |
| [`src/composables/purchasing/usePurchaseRequisitionForm.js`](../../src/composables/purchasing/usePurchaseRequisitionForm.js) | Validasi panjang referensi berbasis Unicode code point (BMP & non-BMP), pemetaan error `422` `direct_purchase_terms.*` kembali ke Langkah 1, dan fokus otomatis ke `[aria-invalid="true"]` setelah dialog validasi ditutup. |
| [`tests/purchaseOrderReferenceLookup.test.js`](../../tests/purchaseOrderReferenceLookup.test.js) | Tes unit serialisasi query lookup PO referensi (termasuk `'0'`, trim, `skipGlobalLoader`, `signal`), kompatibilitas `getPurchaseOrders()`, serta batas 255/256 Unicode code point (BMP & non-BMP termasuk 130 emoji). |
| [`tests/browser/purchaseOrderReferenceLookup.smoke.mjs`](../../tests/browser/purchaseOrderReferenceLookup.smoke.mjs) | Smoke Playwright Chromium (`1440×960` & `390×844`) untuk konteks/akses, pencarian/paginasi, retry halaman 2 dengan kueri aktif, gate deterministik respons usang (ganti supplier/perusahaan/unmount), error `403`/`422`/`500`, keyboard Tab-ke-pemicu (`1440`/`390`) & `0 POST/PUT`, simpan eksplisit buat (`POST`) & edit (`PUT`) picker/manual, edit `revision_requested`, batas Unicode `130`/`255`/`256`, bounce-back `422`, dan jalur `standard`. |
| [`tests/browser/directRequisition.smoke.mjs`](../../tests/browser/directRequisition.smoke.mjs) | Menyelaraskan assertion pembersihan `direct_purchase_terms.reference` saat ganti supplier eksplisit sesuai kontrak Fase 2. |

## Verifikasi dan hasil

| Perintah / skenario | Hasil |
| --- | --- |
| `npm test` | Lulus — `417/417` tes (`82` suite), `0` gagal. |
| `npm run build` | Lulus — `vite build` selesai dalam `2.95s`. |
| Pemindaian seluruh Unicode scalar value (`U+0000`–`U+10FFFF`) | Lulus — `65` karakter tepi cocok tepat `65/65` dengan Laravel `Str::trim()` (termasuk `U+0085` dan `U+200B`). |
| `PLAYWRIGHT_MODULE_PATH=... node tests/browser/purchaseOrderReferenceLookup.smoke.mjs` | Lulus — `1440×960` & `390×844`, `0` `pageerror`, `0` overflow horizontal (API fixture tersimulasi; mencakup buat/edit/revisi, retry halaman 2, overlapping gate respons usang vs lookup konteks baru pada ganti supplier/perusahaan serta unmount → settle → buka ulang, keyboard Tab desktop/mobile, dan batas Unicode `130`/`255`/`256` dengan spasi biasa, `U+200B`, maupun `U+0085` di tepi & tengah termasuk siklus simpan + buka ulang). |
| `PLAYWRIGHT_MODULE_PATH=... node tests/browser/directRequisition.smoke.mjs` | Lulus — `1440px` & `390px` (API fixture tersimulasi). |
| `PLAYWRIGHT_MODULE_PATH=... CHROME_EXECUTABLE_PATH=/usr/bin/google-chrome node tests/browser/purchaseOrderRedesign.smoke.mjs` | Lulus — `1440px`, `1024px`, `390px` termasuk regresi Phase 4 (API fixture tersimulasi). |
| `git diff --check` | Lulus — tidak ada masalah whitespace/konflik. |
| Audit stack nyata terisolasi (Vue + Laravel + MySQL 8.0.46, dicatat pada review Codex) | Lulus untuk alur utama (`POST 201` + buka ulang draft), edit draft `130` emoji (`PUT 200` utuh), `255` emoji + spasi biasa (`PUT 200`), `255` emoji + `U+200B` di kedua tepi (`PUT 200` + buka ulang), penolakan `256` code point (`422`), 0 mutasi/saldo stok, serta `53/53` tes backend (`795` assertion). |
| Verifikasi ulang pasca-penambahan `U+0085` pada Vue → Laravel → MySQL 8.0.46 terisolasi | Lulus. Satu `POST 201` lalu buka ulang draft. Tiga edit dengan 255 emoji dan `U+0085` di awal, akhir, atau kedua tepi masing-masing lulus `PUT 200` dan buka ulang sebagai 255 code point. Panjang 256 setelah trim, termasuk `U+0085` di tengah, ditolak oleh form tanpa request simpan. Terverifikasi 1 PR dan 0 posting, mutasi, maupun saldo stok. Database uji dihapus. |

## Risiko dan tindak lanjut

- [x] Review ulang Codex lulus. Bukti audit tersimpan di [checklist perbaikan](../plans/purchasing-po-reference-lookup-phase-2-review-fixes.md).

## Deployment dan pemulihan

Belum dilakukan commit, push, maupun deployment ke staging/produksi. Perubahan masih berada pada working tree lokal.
