# Purchasing — Fase 2 Pemilih PO Referensi pada PR Repeat Order

- Tanggal **2026-12-14**
- Status **Lulus audit lokal (14 Desember 2026 WIB), menunggu rilis**
- Terkait [PR supplier langsung → PO](direct-supplier-pr-to-po.md) dan [rencana backend pencarian PO referensi](../../../erp-backend/docs/plans/purchase-order-reference-lookup.md).

## Masalah dan tujuan

Kolom **Referensi harga / PO sebelumnya** pada jalur **Supplier sudah ditentukan / repeat order** masih mengandalkan ketik manual. Tambahkan **Cari PO sebelumnya** di samping kolom referensi. Pengguna dapat mencari sebagian nomor PO historis dari perusahaan dan supplier PR, memilih hasil dari dropdown, atau mengetik referensi penawaran seperti biasa. Cakupan hasil mengikuti akses perusahaan pada API. PO perusahaan yang diterbitkan oleh rekan satu perusahaan dapat dipilih jika memenuhi filter. Pemilihan hanya mengisi teks referensi. Harga satuan tetap diisi pada baris PR dan menjadi dasar PO baru setelah persetujuan.

## Cakupan

- **Dalam cakupan** — Buat PR, edit draft, dan perbaikan PR biasa berstatus `revision_requested` pada jalur `direct_supplier`. Berlaku untuk pemilihan PO, pengisian manual, serta perilaku baca-saja pada tampilan ringkasan atau review yang sudah ada.
- **Di luar cakupan** — Jalur pengadaan `standard`, dokumen konversi RFQ dengan aturan edit tersendiri, modul Direct Purchase, perubahan workflow atau izin, perubahan daftar PO reguler, penyalinan harga/item/ketentuan dari PO lama, relasi `reference_po_id`, migrasi, dan deployment.
- **Dependensi** — Kontrak backend telah lulus audit lokal. Gunakan backend yang memuat implementasi `reference_only` untuk verifikasi lintas aplikasi. Status audit lokal belum menunjukkan ketersediaan di staging atau produksi.

## Target simbol dan file

| Proyek | Simbol dan file | Peran |
| --- | --- | --- |
| `var-www-erp-frontend` | `PRProcurementRouteSection.vue`, `search()` dan `select()` di [`src/components/purchasing/requisition/form/PRProcurementRouteSection.vue`](../../src/components/purchasing/requisition/form/PRProcurementRouteSection.vue) | Pertahankan pemilih supplier. Tambahkan kontrol referensi dengan state lookup PO terpisah dari state lookup supplier. |
| `var-www-erp-frontend` | [`AsyncSearchPicker.vue`](../../src/components/ui/AsyncSearchPicker.vue) | Gunakan ulang popover, slot `option`, input cari, paginasi, loading/error/empty, serta fokus keyboard. Petakan `po_number` ke `name` agar nama aksesibel opsi memuat nomor PO. |
| `var-www-erp-frontend` | `getPurchaseOrders()` di [`purchaseOrderServices.js`](../../src/services/purchaseOrderServices.js) dan `api` di [`api.js`](../../src/services/api.js) | Gunakan serialisasi query yang sudah ada melalui helper lookup PO referensi. Jika menambah konfigurasi request opsional ke `getPurchaseOrders()`, pertahankan kontrak pemanggil yang ada dan teruskan `signal` serta `skipGlobalLoader` ke Axios untuk lookup saja. |
| `var-www-erp-frontend` | `usePurchaseRequisitionForm()`, `validateStep()` dan `handleSubmit()` di [`usePurchaseRequisitionForm.js`](../../src/composables/purchasing/usePurchaseRequisitionForm.js), [`PurchaseRequisitionCreateView.vue`](../../src/views/purchasing/PurchaseRequisitionCreateView.vue), [`purchaseRequisitionServices.js`](../../src/services/purchaseRequisitionServices.js) | Gunakan form bersama pada buat dan edit. Pertahankan hidrasi dan alur simpan. Hubungkan kesalahan field ke kolom referensi pada langkah pertama. |
| `var-www-erp-backend` | `PurchaseOrderController::index`, `PurchaseOrderService::list`, `PurchaseOrderRepository::paginate`, `PurchaseOrderStatus::referenceLookupValues`, `PurchaseOrderPolicy::viewAny`, `PurchaseOrderResource::toArray` | Sumber kebenaran filter, akses, dan respons lookup. |
| `var-www-erp-backend` | `StorePurchaseRequisitionRequest::rules`, `UpdatePurchaseRequisitionRequest::rules`, `DirectRequisitionPurchaseOrderService::line` | Kontrak teks referensi PR dan sumber harga PO baru. |

Target dan kontrak di atas diperiksa pada kedua proyek melalui `codebase-memory-mcp`.

## Kontrak teknis

### Lookup PO dan penyimpanan PR

- Kirim `GET /api/v1/purchase-orders?reference_only=true&company_id=7&supplier_id=42&search=PO-2026&page=1&per_page=10`. Selalu sertakan `reference_only=true` dan ID positif perusahaan serta supplier PR. Halaman pertama dengan kueri kosong menampilkan PO terbaru. Pencarian server memakai fragmen `po_number`, termasuk `0`. Gunakan kueri yang sudah di-trim dan `per_page=10`. Filter tanggal, RFQ, dan procurement plan tidak diperlukan pada UI ini.
- API menyaring perusahaan, supplier, dan empat status `issued`, `acknowledged`, `partially_received`, `completed` sebelum paginasi, dengan urutan ID terbaru. Pakai `data[]` dengan `id`, `po_number`, `po_date`, `status_label`, `company_id`, dan `supplier_id`. Gunakan `meta.current_page` serta `meta.last_page` untuk navigasi dan sertakan kembali konteks serta kueri yang sama pada setiap halaman. Tampilkan nomor PO sebagai teks utama. Tanggal dan label status dapat tampil sebagai informasi pendukung dari respons.
- Backend menjalankan `auth:sanctum` dan policy PO. Pegawai internal aktif dibatasi ke perusahaan pegawainya oleh repository. Permintaan yang lolos policy dengan filter perusahaan di luar cakupan mengembalikan hasil kosong. Super Admin internal tetap mencari pada perusahaan yang dipilih di PR. Gunakan guard rute dan izin edit PR yang sudah ada. Render lookup hanya pada panel editable dengan jalur `direct_supplier` dan konteks lengkap. Tangani `403` sebagai akses lookup ditolak dan `401` sebagai sesi bermasalah. Pada `422` atau kegagalan server/jaringan, tampilkan pesan di area lookup. Tawarkan **Coba lagi** untuk kegagalan sementara dengan kueri dan halaman terakhir yang gagal. Bila perlu, beri `AsyncSearchPicker` opsi menyembunyikan tombol retry pada error sesi, akses, atau validasi, dengan perilaku bawaan tetap sama untuk pemilih supplier. Kolom manual tetap dapat digunakan. Seluruh request lookup harus tetap memakai filter referensi.
- Pemilihan menyalin `po_number` ke `form.direct_purchase_terms.reference`. Kolom yang sama menerima penawaran manual atau nilai kosong, maksimal 255 karakter. Teks yang sudah tersimpan pada draft tampil saat dibuka ulang dan dapat diedit, walau PO asal tidak lagi memenuhi syarat lookup. Pakai `POST /api/v1/purchase-requisitions` untuk buat dan `PUT /api/v1/purchase-requisitions/{id}` untuk edit melalui service yang sudah ada. Pertahankan `direct_supplier_id`, `direct_purchase_terms.payment_terms`, `delivery_address`, dan `items[].estimated_price` sesuai form. Tampilkan kesalahan simpan `422` untuk `direct_purchase_terms.reference` pada kolom terkait. Jika simpan ditolak dari langkah lain, tampilkan kembali langkah pertama dan arahkan fokus ke kolom referensi setelah pesan validasi ditutup. Untuk `standard`, payload tetap mengirim `direct_supplier_id` dan `direct_purchase_terms` sebagai `null` seperti saat ini.

### State UI dan interaksi

- Tampilkan petunjuk untuk memilih perusahaan dan supplier saat konteks belum lengkap. Muat hasil pada saat dropdown dibuka. Bedakan kondisi memuat, hasil kosong, dan kegagalan. Pencarian ulang dengan kueri baru kembali ke halaman 1 setelah debounce sekitar 250–300 ms. Selama debounce atau loading, cegah pemilihan hasil dan paginasi milik kueri lama. Jaga nilai referensi pada form saat membuka dropdown, mencari, pindah halaman, menutup dropdown, atau lookup gagal.
- Batalkan request dan timer yang usang dengan `AbortController` dan gunakan token request atau pembanding konteks agar respons lama tidak dapat mengubah hasil, halaman, error, atau loading. Cakup perubahan kueri, perusahaan, supplier, jalur, penutupan, serta unmount. Gunakan guard yang sama pada sukses, error, dan `finally`. Saat ganti supplier secara eksplisit, kosongkan referensi lama dan pertahankan ketentuan pembayaran serta alamat sesuai perilaku yang ada. Pertahankan reset ketentuan yang sudah berlaku ketika ganti perusahaan atau pindah ke `standard`. Hidrasi edit dan pindah langkah dalam konteks yang sama mempertahankan referensi.
- Pada desktop letakkan aksi cari di dekat kolom referensi. Pada ponsel biarkan kontrol bertumpuk dan dropdown tetap di dalam viewport. Pastikan fokus terlihat dan dropdown dapat dibuka via Tab lalu Enter/Space. Fokus awal diarahkan ke input cari. Panah menavigasi hasil, Enter pada opsi memilih, dan Escape menutup dengan fokus kembali ke pemicu. Enter pada input cari, kondisi loading, atau hasil kosong tidak mengirim PR. Jika guard keyboard di komponen bersama perlu disesuaikan, tambahkan secara terbatas dan jalankan regresi pemilih supplier.

## Checklist eksekusi

- [x] Tambahkan pemanggilan lookup referensi pada API client frontend dengan serialisasi query, dukungan pembatalan request, dan indikator loading lokal.
- [x] Tambahkan kontrol **Cari PO sebelumnya** pada bagian jalur `direct_supplier`, dengan kolom manual tetap tersedia dan hasil dipetakan untuk `AsyncSearchPicker`.
- [x] Implementasikan batas konteks perusahaan/supplier, pencarian berpaginasi, retry, pembatalan, dan perlindungan terhadap respons usang. Verifikasi pilihan lama dibersihkan hanya saat konteks berubah melalui interaksi pengguna atau aturan reset yang sudah ada.
- [x] Integrasikan kesalahan validasi field pada buat/edit dan pastikan payload PR serta ringkasan tetap memakai `direct_purchase_terms.reference`.
- [x] Tambahkan smoke Playwright `tests/browser/purchaseOrderReferenceLookup.smoke.mjs` dengan respons fixture dan assertion jaringan pada lookup serta penyimpanan form. Pertahankan smoke pemilih supplier dan daftar PO reguler.
- [x] Jalankan verifikasi dan catat bukti aktual di `docs/changes/2026-12-14-purchasing-pr-po-reference-picker.md` berdasarkan template, lalu perbarui status plan dan indeks `docs/README.md` saat implementasi selesai.

## Verifikasi dan kriteria penerimaan

Jalankan dari `/var/www/erp-frontend` setelah implementasi.

```bash
npm test
npm run build
node tests/browser/purchaseOrderReferenceLookup.smoke.mjs
node tests/browser/directRequisition.smoke.mjs
node tests/browser/purchaseOrderRedesign.smoke.mjs
git diff --check
```

| Skenario | Kriteria penerimaan |
| --- | --- |
| Konteks dan akses | `0` GET referensi pada `standard`, tampilan baca-saja, sebelum perusahaan/supplier lengkap, dan sebelum dropdown dibuka. Setiap GET lookup membawa `reference_only=true`, perusahaan dan supplier aktif pada form, query dan halaman yang benar. Uji hasil kosong saat backend membatasi akses perusahaan dan respons `403` saat policy menolak lookup. Input manual tetap bisa digunakan pada keduanya. |
| Katalog dan pencarian | Fixture lebih dari satu halaman. Halaman awal menampilkan PO terbaru. Fragmen `0` dan nomor unik di luar halaman pertama dapat dicari server-side. Berikutnya/Sebelumnya mempertahankan kueri dan konteks. Opsi final menyalin nomor PO saja. |
| Respons usang dan retry | Tahan respons kueri atau halaman lama, lalu ganti kueri, supplier, perusahaan, atau keluar dari panel. Respons terlambat, termasuk yang gagal, tidak menimpa UI baru. Simulasikan hasil kosong, `422`, `403`, dan `500`. Retry pada kegagalan sementara mengirim ulang kueri dan halaman yang gagal. |
| Payload dan data lama | Buat dan edit PR dengan pilihan PO maupun teks manual. `POST`/`PUT` hanya mengubah nilai referensi sesuai tindakan pengguna dan mempertahankan harga baris, ketentuan serta alamat yang dimasukkan. Uji hidrasi draft, lintas langkah, ganti supplier, perpindahan ke `standard`, dan pemetaan kesalahan `422` pada kolom referensi. |
| Keyboard dan responsif | Chromium pada `1440×960` dan `390×844`, tanpa `pageerror` atau overflow horizontal. Selesaikan pemilihan tanpa mouse. Pencarian, pemilihan, dan Escape menghasilkan `0` `POST`/`PUT` PR. Simpan draft atau edit secara eksplisit menghasilkan satu request dengan nilai yang tampil. |
| Regresi dan backend | Smoke pemilih supplier dan daftar PO reguler lulus. Di lingkungan lokal terisolasi dengan backend yang sudah memuat kontrak referensi, cek satu PR dengan memilih PO, simpan draft, lalu buka ulang. Catat hasil stack nyata terpisah dari Playwright fixture. |
