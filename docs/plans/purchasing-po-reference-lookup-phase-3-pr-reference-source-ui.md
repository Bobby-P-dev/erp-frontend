# Purchasing — Fase 3 Sumber Referensi dan PDF Penawaran pada PR

- Tanggal **2026-12-15 WIB**
- Status **Selesai lokal (seluruh perbaikan review & UAT terisolasi Vue → Laravel → MySQL + storage privat lulus; menunggu review ulang & rilis).**
- Prasyarat [Pemilih PO frontend Fase 2](purchasing-po-reference-lookup-phase-2-pr-picker.md) dan [kontrak backend Fase 3](../../../erp-backend/docs/plans/purchasing-po-reference-lookup-phase-3-pr-source-and-quotation.md).

## Masalah dan tujuan

Form PR repeat order saat ini menyalin nomor dari dropdown PO ke kolom referensi bebas. Pemohon juga belum bisa melampirkan PDF penawaran supplier pada bagian ini. Satukan pilihan di bagian **Sumber referensi** pada Langkah 1 agar pemohon memahami bukti yang dipilih, dapat memberi catatan opsional, dan approver dapat membuka sumber yang diajukan sesuai izin.

| Pilihan | Kontrol | Ringkasan |
| --- | --- | --- |
| **PO sebelumnya** | Dropdown **Cari PO sebelumnya**, nomor PO terpilih, dan **Catatan referensi (opsional)**. | Nomor PO, aksi **Buka PO** bila tersedia, dan catatan. |
| **Penawaran supplier** | **Unggah PDF penawaran**, nama file dan aksi ganti/hapus, serta **Nomor penawaran atau catatan (opsional)**. | Nama PDF, aksi **Buka PDF** bila tersedia, dan catatan. |
| **Belum ada referensi** | Sumber kosong. PR lama dengan teks tersimpan menampilkan **Referensi lama** yang tetap dapat diedit. | Teks historis atau **Belum ada referensi**. |

## Cakupan

- **Dalam cakupan** — PR biasa jalur `direct_supplier`. Buat, simpan dan buka ulang draft, edit dan ajukan ulang setelah revisi, serta tampilkan referensi pada review pemohon, detail PR, dan approval. Cakup hak edit yang sudah berlaku dan pengajuan draft dari daftar/detail. UAT memakai Vue, Laravel, MySQL dan storage privat terisolasi.
- **Di luar cakupan** — Perubahan backend atau skema, perubahan aturan approval, jalur standar atau PR konversi RFQ, fitur Direct Purchase, portal supplier, OCR, penyalinan harga/item dari dokumen, dan deployment.

## Target simbol dan file

| Proyek | Target terverifikasi | Pekerjaan |
| --- | --- | --- |
| `var-www-erp-frontend` | `PRProcurementRouteSection.vue`, `AsyncSearchPicker.vue`, `getPurchaseOrderReferences()` di `purchaseOrderServices.js` | Gunakan pemilih Fase 2 dengan ID PO dan nomor tampilan terpisah dari catatan. Pertahankan perilaku konsumen picker lain. |
| `var-www-erp-frontend` | `usePurchaseRequisitionForm()` dan `handleSubmit`, `PurchaseRequisitionCreateView.vue`, `src/utils/purchaseRequisitionReference.js` | Rehidrasi sumber, state file lokal dan metadata tersimpan, validasi, pemetaan error, dan pemilihan payload. |
| `var-www-erp-frontend` | `createPurchaseRequisition()`, `updatePurchaseRequisition()`, `submitPurchaseRequisition()` di `purchaseRequisitionServices.js`, serta klien `api.js` | Tambahkan transport multipart dan baca PDF privat dengan sesi yang sama. Pertahankan tanda tangan pemanggil JSON. |
| `var-www-erp-frontend` | `PRReviewSection.vue`, `PRDetailSummary.vue`, `PurchaseRequisitionDetailModal.vue`, `PurchaseRequisitionListView.handleSubmitPR`, `PurchaseRequisitionSubmitModal.vue` | Ringkasan sumber pemohon dan penanganan error sumber saat ajukan dari daftar/detail. |
| `var-www-erp-frontend` | `ApprovalReviewDrawer.vue`, `ApprovalReviewSummary.vue`, `user.purchasing.orders.detail` pada `src/routers/modules/purchasing.routes.js` | Tampilkan versi sumber dari dokumen approval dan buka dokumen sesuai otorisasi. |
| `var-www-erp-backend` | `PurchaseOrderController::index`, `PurchaseRequisitionController::{store,show,update,submit,downloadReferenceQuotation}`, `StorePurchaseRequisitionRequest`, `UpdatePurchaseRequisitionRequest` | Kontrak lookup, validasi, simpan, submit dan unduh yang sudah tersedia. |
| `var-www-erp-backend` | `PurchaseRequisitionResource`, `ApprovalRequestResource`, `PurchaseRequisitionReferenceSourceService::{resolveForSave,assertReadyForSubmit,formatResource,downloadQuotation}` | Struktur sumber, kompatibilitas teks, snapshot persetujuan dan akses lampiran. |

Target diperiksa melalui `codebase-memory-mcp` pada kedua proyek dan dicocokkan dengan sumber aktual. Route PO di frontend memakai guard `rfq.read`, sedangkan `can_open` dari backend juga bergantung pada ketersediaan PO dan cakupan akun.

## Kontrak teknis

### Lookup, simpan, dan baca

| Aksi | Kontrak API |
| --- | --- |
| Cari PO | `GET /api/v1/purchase-orders` dengan `reference_only=true`, `company_id`, `supplier_id`, `search`, `page`, `per_page`. Ambil `id` dan `po_number` dari hasil. Pertahankan pencarian `0`, paginasi, serta status referensi `issued`, `acknowledged`, `partially_received`, `completed` yang dipilih server. |
| Simpan tanpa file baru | `POST /api/v1/purchase-requisitions` atau `PUT /api/v1/purchase-requisitions/{id}` dengan JSON. Pertahankan payload PR yang sudah digunakan, termasuk aksi draft/submit, `direct_purchase_terms.payment_terms` dan `direct_purchase_terms.delivery_address`. |
| Simpan file baru | `POST` ke URL create/update menggunakan `FormData` dengan `payload` berisi JSON PR dan `quotation_pdf` berisi satu `File`. Untuk URL update tambahkan `_method=PUT`. Atur header per request agar default `application/json` di `api.js` dilepas untuk multipart dan browser memberi boundary. |
| Ajukan draft tersimpan | `POST /api/v1/purchase-requisitions/{id}/submit` melalui alur yang sudah ada. Untuk simpan sekaligus ajukan, kirim aksi submit pada request simpan yang sama. |
| Baca referensi | Detail PR dan dokumen approval menyediakan `reference_source` berupa `null` atau objek `{ type, note, purchase_order, quotation_file }`. `purchase_order` memuat `{ id, number, can_open }` dan `quotation_file` memuat `{ name, size, download_path }`. Objek anak dapat bernilai `null`. Pada approval, `download_path` dapat bernilai `null` meskipun nama historis tersedia. |
| Buka PDF | Gunakan `GET /api/v1/purchase-requisitions/{id}/reference-quotation` dengan sesi aplikasi dan `responseType: 'blob'`. Gunakan `download_path` dari resource untuk PR yang sedang dibuka dan batasi ke path API internal yang sesuai. Tampilkan PDF melalui object URL lalu lepaskan URL saat penampil ditutup atau konteks berubah. Tangani `403` dan `404` sesuai pesan akses atau berkas tidak tersedia. |

### Aturan payload dan state form

- Mode PO mengirim `reference_source: { type: 'purchase_order', po_id, note }`. Nomor PO yang ditampilkan berasal dari pilihan atau detail API. Server mengisi `direct_purchase_terms.reference` dengan nomor PO. Mode penawaran mengirim `reference_source: { type: 'supplier_quotation', note }`. Gunakan `remove_quotation_file: true` untuk menghapus PDF tersimpan pada mode penawaran. Saat mengganti PDF, kirim file baru tanpa flag hapus. Backend menggunakan catatan penawaran sebagai teks kompatibilitas. ID metadata file berasal dari server.
- Pada konteks edit yang sama, abaikan key `reference_source` jika sumber tidak berubah. `reference_source: null` membersihkan sumber terstruktur saat pengguna memilih **Belum ada referensi**. Bersihkan juga `direct_purchase_terms.reference` lama yang merupakan salinan sumber sebelumnya. Pada PR lama yang hanya punya teks, simpan kembali nilai tersebut melalui `direct_purchase_terms.reference` sampai pengguna mengganti atau menghapusnya. Biarkan nomor historis sebagai teks tanpa mencocokkannya otomatis dengan PO.
- Simpan file lokal di state form yang bertahan ketika pengguna pindah langkah. Pisahkan metadata PDF yang tersimpan, file pengganti lokal, dan status penghapusan. Setelah respons sukses, rehidrasi dari `data` API. Saat permintaan gagal, pertahankan isian serta file yang masih relevan untuk dicoba ulang. Jika PR lama kehilangan akses ke PO atau PDF, tampilkan keadaan yang dikembalikan server dan beri pemohon cara memilih sumber yang tersedia.
- Saat sumber, perusahaan, supplier, atau jalur berubah, reset pilihan lama, file lokal, catatan, dan error terkait sesuai konteks. Minta konfirmasi jika perubahan akan membuang isian sumber. Pembatalan konfirmasi mempertahankan nilai dan pilihan awal. Abort lookup sebelumnya dan abaikan respons lambat, termasuk hasil paginasi dan error, setelah konteks berubah atau form dilepas. Pertahankan pembayaran dan alamat sesuai perilaku form dan masukan pengguna. Pada edit, hormati pembatasan backend atas perubahan perusahaan PR.
- Simpan draft boleh tanpa sumber, atau dengan tipe yang belum memiliki PO/PDF. Saat ajukan, tipe PO memerlukan PO valid dan tipe penawaran memerlukan PDF baru atau PDF tersimpan yang masih aktif. Tipe kosong dan teks lama tetap opsional. Gunakan validator Fase 2 untuk menghitung maksimal 255 Unicode code point setelah normalisasi tepi, termasuk emoji. Terima satu PDF maksimal `10 MiB` (`10.485.760` byte), dengan validasi isi tetap pada backend.
- Petakan `422` pada `reference_source.type`, `reference_source.po_id`, `reference_source.note`, `quotation_pdf`, dan `direct_purchase_terms.reference` ke kontrol terkait di Langkah 1. Buka langkah dan fokuskan kontrol saat pengajuan dari wizard gagal. Untuk ajukan dari daftar/detail, tampilkan pesan spesifik dan arahkan pemohon yang berhak ke form untuk melengkapinya. Tangani `422` pesan umum maupun `413` dengan pesan yang sesuai dan pertahankan isian. Cegah simpan ganda dengan guard aksi form.

### Tampilan dan izin

- Pertahankan hak edit dan ajukan PR yang berlaku. Kontrol sumber hanya tampil pada `direct_supplier`. Gunakan nomor PO sebagai teks ketika `can_open` bernilai `false` atau guard rute menolak. Buka PO lewat rute detail yang sudah tersedia saat `can_open === true` dan akun memenuhi guard rute.
- Pada approval, sumber dan teks historis berasal dari objek dokumen approval untuk versi yang diajukan. Pertahankan nama PDF historis tanpa tombol buka jika `download_path` bernilai `null`. Tampilkan catatan yang diterima pada versi itu walaupun pemohon sedang mengedit revisi. Saat izin dicabut atau file diganti, tangani penolakan unduh tanpa beralih ke lampiran aktif lain.
- Beri label yang terhubung dengan kontrol, fokus yang terlihat, status loading/kosong/error dan aksi **Coba Lagi** pada lookup atau unduh yang gagal. Pertahankan klik, tombol keyboard, dan navigasi balik. Aksi cari, pilih, ganti, hapus lokal, buka dokumen serta Enter di picker tidak mengirim simpan PR. Gunakan susunan satu kolom dan aksi yang tetap terbaca di layar sempit, termasuk nama file dan nomor PO panjang.

## Checklist eksekusi

- [x] Susun bagian **Sumber referensi**, pengikatan ID PO, input PDF, catatan opsional dan tampilan referensi lama di Langkah 1.
- [x] Tambahkan rehidrasi, reset konteks, validasi draft/submit, pemetaan error dan guard permintaan ganda pada form.
- [x] Integrasikan payload JSON dan multipart, verifikasi boundary HTTP dan method spoof, serta unduh PDF privat melalui API.
- [x] Selaraskan tampilan pada review form, detail PR, dan approval. Pertahankan versi dokumen approval dan visibilitas aksi sesuai izin.
- [x] Tambahkan tes transport, validasi dan state sumber, perluas regresi picker bila diperlukan, serta tambahkan smoke browser Fase 3.
- [x] Jalankan verifikasi lokal dan UAT terisolasi. Catat hasil aktual di `docs/changes/` memakai `docs/templates/change-record.md`, lalu sinkronkan plan dan indeks.

## Verifikasi dan kriteria penerimaan

- Jalankan `npm test`, `npm run build`, `node tests/browser/purchaseOrderReferenceLookup.smoke.mjs`, `node tests/browser/directRequisition.smoke.mjs`, `node tests/browser/purchaseOrderRedesign.smoke.mjs`, dan smoke baru `node tests/browser/purchaseRequisitionReferenceSource.smoke.mjs`. Gunakan Chromium desktop `1440×960` dan mobile `390×844` untuk smoke Fase 3. Uji JSON create/update, multipart create/update, hapus tanpa upload, payload saat konteks berubah, error `422` dan `413`, serta batas 255/256 code point.
- Di Chromium, verifikasi PO tetap terpilih setelah pindah langkah dan buka ulang, PDF lokal bertahan setelah kembali dari review, PDF tersimpan bisa diganti/dihapus, dan kegagalan simpan mempertahankan isian. Uji PDF di batas dan di atas batas, isi PDF yang salah, percobaan ulang, ganti sumber/supplier dengan lookup tertahan, dokumen lama dan rute standar/RFQ tanpa kontrol baru. Verifikasi semua aksi non-simpan menghasilkan nol request simpan dan simpan eksplisit menghasilkan tepat satu request untuk tiap aksi.
- UAT nyata di MySQL dan storage privat terisolasi. Buat dan ajukan satu PR dengan PO dan satu PR dengan PDF melalui UI, lalu buka sumber dari akun approver berizin. Uji pula penolakan akses via UI dan API untuk akun di luar cakupan, serta pastikan approver tetap melihat versi yang diajukan saat pemohon menyimpan revisi. Cocokkan harga item, pembayaran, alamat, dan nol mutasi stok. Catat bukti respons HTTP serta asal dokumen uji, lalu bersihkan data uji terisolasi sesuai skenario. Jalankan `git diff --check` pada kedua repo.
