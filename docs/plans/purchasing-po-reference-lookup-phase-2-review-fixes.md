# Purchasing — Perbaikan Audit Fase 2 Pemilih PO Referensi PR

- Tanggal **2026-12-14** (WIB)
- Rencana aktif [Fase 2 Pemilih PO Referensi pada PR Repeat Order](purchasing-po-reference-lookup-phase-2-pr-picker.md)
- Catatan implementasi [Pemilih PO Referensi](../changes/2026-12-14-purchasing-pr-po-reference-picker.md)

## Checklist perbaikan

- [x] [Medium] src/composables/purchasing/usePurchaseRequisitionForm.js:704 — Validasi baru di `validateForm()` dan `validateStep()` menghitung unit UTF-16 dengan `.length`. Pada stack terisolasi Laravel menerima `PUT 200` untuk referensi 130 karakter emoji (260 unit UTF-16). Saat draft dibuka ulang, Vue menampilkan referensi lengkap tetapi memblokir tombol **Lanjut** di langkah pertama. Samakan validasi langkah dan simpan dengan batas 255 code point pada Laravel. Selaraskan `maxlength` input di `PRProcurementRouteSection.vue` agar input manual juga memakai batas yang sama. Uji edit draft lama, input manual, serta batas 255 dan 256 untuk karakter BMP dan non-BMP.
- [x] [Low] tests/browser/purchaseOrderReferenceLookup.smoke.mjs:440 — Blok buat PR berakhir setelah kembali ke Langkah 1 dengan `0 POST`, sedangkan pengujian simpan memakai `PUT` pada draft yang dihidrasi dari fixture. Tambahkan penyimpanan eksplisit pada alur buat dan edit untuk referensi dari picker dan teks manual sesuai rencana. Assert tepat satu request, isi referensi, harga, ketentuan pembayaran, dan alamat. Tambahkan cakupan edit PR biasa `revision_requested`. Uji keyboard pada desktop dan mobile dengan Tab mencapai pemicu, serta periksa `0 POST/PUT` dari Enter dan Escape saat lookup.
- [x] [Low] tests/browser/purchaseOrderReferenceLookup.smoke.mjs:266 — Retry yang diuji terjadi pada halaman 1. Cabang fixture `hold-then-stale` untuk halaman 2 tersedia dan skenario utama belum mengaktifkannya. Gunakan gate yang menunggu request tercatat untuk menguji kegagalan halaman 2 dengan kueri aktif serta retry yang identik. Lepas respons lama setelah ganti supplier/perusahaan atau keluar dari panel dan periksa opsi, metadata, loading, dan error milik konteks baru.
- [x] [Low] docs/README.md:163 — Indeks rencana masih menandai fase sebagai **Direncanakan**, sedangkan plan dan catatan perubahan mencatat implementasi lokal. Sinkronkan ketiganya sesuai status setelah perbaikan. Tambahkan hasil audit stack nyata di bawah dan bedakan skenario yang benar-benar dijalankan dari cakupan yang masih terbuka.

## Temuan audit ulang

- [x] [Low] src/utils/purchaseRequisitionReference.js:9 — Validasi frontend menghitung spasi awal dan akhir, sedangkan Laravel menjalankan `TrimStrings` sebelum `max:255`. Referensi manual berisi 255 code point dan satu spasi di ujung ditolak saat klik **Lanjut** walaupun Laravel menerima dan menyimpan nilai 255 code point. Samakan normalisasi referensi pada validasi langkah dan simpan dengan Laravel. Tambahkan regresi untuk nilai pada batas dengan spasi awal atau akhir, serta nilai 256 code point setelah normalisasi.
- [x] [Low] tests/browser/purchaseOrderReferenceLookup.smoke.mjs:324 — Uji ganti supplier melepaskan respons halaman lama sebelum lookup supplier baru dibuka. Uji ganti perusahaan dan unmount memeriksa panel ketika hasil sudah tersembunyi. Regresi yang menimpa loading, error, atau metadata konteks baru masih bisa lolos. Mulai lookup konteks baru sebelum melepas respons lama, lalu pastikan loading tetap aktif sampai request baru selesai dan opsi, paginasi, serta pesan error tetap mengikuti konteks baru. Untuk keluar dari panel, pastikan respons lama telah diselesaikan sebelum memeriksa pembukaan ulang. Gunakan gate dan assertion pada desktop dan mobile.

## Verifikasi audit

- `npm test` lulus 416/416 tes pada 82 suite. `npm run build` dan `git diff --check` pada kedua repo lulus.
- Chromium dengan API simulasi lulus untuk `purchaseOrderReferenceLookup.smoke.mjs`, `directRequisition.smoke.mjs`, dan `purchaseOrderRedesign.smoke.mjs`.
- Salinan smoke sementara dengan fixture membuktikan retry halaman 2 dan pergantian perusahaan saat respons halaman lama tertahan pada `1440×960` dan `390×844`. Kedua skenario masih perlu dimasukkan ke regresi repo.
- Pemeriksaan lintas repo via `codebase-memory-mcp` dan pembacaan sumber mengonfirmasi filter perusahaan, supplier, status PO referensi, paginasi, dan nilai referensi teks pada PR. Penyimpanan PR berjalan melalui transaksi create/update yang sudah ada. Tes backend `PurchaseOrderReferenceLookupTest`, `DirectRequisitionTest`, dan `PurchaseOrderWorkflowTest` lulus 53/53 dengan 795 assertion pada SQLite in-memory, termasuk pemeriksaan cakupan akses perusahaan dan N+1 relasi tanda tangan.
- Chromium desktop dengan form Vue, Laravel, dan MySQL 8.0.46 terisolasi memakai 12 PO fixture. Dari input referensi, Tab mencapai pemicu. Pencarian `001` menemukan `PO-UAT-001` di luar halaman awal. Pemilihan menghasilkan 0 POST dan simpan eksplisit menghasilkan tepat 1 POST dengan status 201. Buka ulang draft menampilkan referensi yang sama. Query MySQL mengonfirmasi 1 draft, kuantitas 3, harga satuan 55.000 dan 0 baris posting, mutasi, serta saldo stok. Pengujian kedua mereproduksi regresi Unicode pada checklist. Database sementara dihapus setelah pengujian.

## Verifikasi audit ulang

- `npm test` lulus 417/417 pada 82 suite. `npm run build` dan `git diff --check` lulus. Tiga smoke Chromium dengan API simulasi lulus, yaitu `purchaseOrderReferenceLookup.smoke.mjs`, `directRequisition.smoke.mjs`, dan `purchaseOrderRedesign.smoke.mjs`.
- Pemeriksaan melalui `codebase-memory-mcp` dan sumber aktual mengonfirmasi kontrak filter lookup PO, akses perusahaan, transaksi simpan PR, serta harga PO baru yang berasal dari baris PR. Tiga suite backend terkait lulus 53/53 dengan 795 assertion pada SQLite in-memory, termasuk regresi cakupan akses perusahaan dan N+1.
- Pada Vue → Laravel → MySQL 8.0.46 terisolasi, draft berisi 130 emoji tampil utuh, dapat melewati Langkah 1, tersimpan lewat satu `PUT 200`, dan tetap tampil utuh saat dibuka ulang. Saldo, posting, dan mutasi stok masing-masing berjumlah nol.
- Pada stack yang sama, Laravel menerima `PUT 200` untuk 255 emoji dengan satu spasi akhir dan menyimpan 255 code point. Browser menahan input identik di Langkah 1. Laravel menolak 256 emoji tanpa spasi dengan `422`. Database uji sementara telah dihapus.

## Temuan audit ulang setelah perbaikan trim

- [x] [Low] src/utils/purchaseRequisitionReference.js:5 — `String.trim()` tidak membuang semua karakter tepi yang dinormalisasi Laravel `TrimStrings` melalui `Str::trim()`. Pada Vue → Laravel → MySQL 8.0.46 terisolasi, 255 emoji diikuti `U+200B` (zero-width space, dapat terbawa saat menyalin teks) ditolak di Langkah 1 tanpa request simpan. Payload identik lewat API menerima `PUT 200` dan menyimpan 255 code point. Selaraskan normalisasi tepi dengan Laravel pada validasi langkah dan simpan, sambil mempertahankan karakter di tengah referensi. Tambahkan uji batas 255/256 dengan `U+200B` di awal dan akhir, termasuk satu siklus simpan dan buka ulang, serta pertahankan regresi spasi biasa.

## Verifikasi audit setelah perbaikan trim

- `npm test` lulus 417/417 pada 82 suite dan `npm run build` lulus. `git diff --check` lulus pada kedua repo. Sembilan file untracked frontend lulus pemeriksaan whitespace, newline akhir, dan marker konflik.
- Tiga smoke Chromium dengan API simulasi lulus, yaitu `purchaseOrderReferenceLookup.smoke.mjs`, `directRequisition.smoke.mjs`, dan `purchaseOrderRedesign.smoke.mjs`. Smoke lookup sempat timeout saat ketiganya berjalan paralel dan lulus saat dijalankan ulang sendiri.
- Kontrak lookup, cakupan akses perusahaan, validasi PR, dan transaksi create/update diverifikasi via `codebase-memory-mcp` serta sumber aktual. `PurchaseOrderReferenceLookupTest`, `DirectRequisitionTest`, dan `PurchaseOrderWorkflowTest` lulus 53/53 dengan 795 assertion di SQLite in-memory, termasuk regresi N+1 relasi tanda tangan dan penggunaan harga baris PR untuk PO baru.
- Pada Vue → Laravel → MySQL 8.0.46 terisolasi, pencarian menemukan `PO-UAT-001` di luar halaman pertama dari 12 PO fixture. Memilih via keyboard menghasilkan 0 POST. Simpan draft eksplisit menghasilkan tepat satu `POST 201` dan nomor PO tetap muncul saat draft dibuka ulang. Edit draft dengan 130 emoji lulus `PUT 200` dan buka ulang. Nilai 255 emoji ditambah spasi biasa di akhir juga lulus `PUT 200` dan dibuka kembali sebagai 255 code point. Laravel menolak 256 emoji tanpa karakter tepi dengan `422`. Kasus `U+200B` mereproduksi temuan di atas.
- Pemeriksaan MySQL mengonfirmasi satu PR, nol posting, nol mutasi, dan nol saldo stok. Database uji dihapus dan jumlah schema dengan nama tersebut menjadi nol.

## Temuan audit ulang setelah penyelarasan karakter tepi

- [x] [Low] src/utils/purchaseRequisitionReference.js:5 — Kelas `\s` JavaScript melewatkan `U+0085` (NEXT LINE). Perbandingan seluruh Unicode scalar value pada runtime proyek menemukan satu selisih di awal dan di akhir. Laravel `Str::trim()` memangkas 65 karakter tepi dan helper frontend memangkas 64. Pada Vue → Laravel → MySQL 8.0.46 terisolasi, nilai 255 emoji dengan `U+0085` di salah satu tepi tertolak di Langkah 1 tanpa request simpan. Laravel menerima nilai yang sama via `PUT 200` dan menyimpan 255 code point. Sertakan `U+0085` pada kelas karakter kedua tepi. Uji batas 255 dan 256 untuk `U+0085` di awal dan akhir, pastikan `U+0085` di tengah tetap dihitung, dan pertahankan regresi `U+200B` serta spasi biasa.

## Verifikasi audit setelah penyelarasan karakter tepi

- `npm test` lulus 417/417 pada 82 suite. `npm run build`, ketiga smoke Chromium dengan API simulasi (`purchaseOrderReferenceLookup.smoke.mjs`, `directRequisition.smoke.mjs`, dan `purchaseOrderRedesign.smoke.mjs`), serta `git diff --check` kedua repo lulus. Sembilan file untracked frontend lulus pemeriksaan whitespace, newline akhir, dan marker konflik.
- `PurchaseOrderReferenceLookupTest`, `DirectRequisitionTest`, dan `PurchaseOrderWorkflowTest` lulus 53/53 dengan 795 assertion pada SQLite in-memory. Pemeriksaan graph lintas repo dan sumber aktual mengonfirmasi kontrak lookup, cakupan akses perusahaan, transaksi simpan PR, dan eager loading yang diuji untuk relasi tanda tangan.
- Pada Vue → Laravel → MySQL 8.0.46 terisolasi, `PO-UAT-001` ditemukan melalui pencarian dan pemilihan lewat keyboard menghasilkan 0 POST. Simpan eksplisit menghasilkan tepat satu `POST 201` dan referensi tampil kembali saat draft dibuka ulang. Edit 130 emoji, 255 emoji dengan spasi biasa, dan 255 emoji dengan `U+200B` di kedua tepi masing-masing berhasil melalui `PUT 200` dan buka ulang. Browser mereproduksi temuan `U+0085` di kedua tepi. Laravel menolak 256 code point saat `U+0085` berada di tengah.
- MySQL mencatat satu PR, nol posting, nol mutasi, dan nol saldo stok. Database uji dihapus dan jumlah schema dengan nama tersebut menjadi nol.

## Verifikasi ulang sebelum penambahan `U+0085`

- Status audit **BELUM LULUS**. Temuan `U+0085` masih terbuka pada putaran tersebut. Pada pengujian Chromium tambahan dengan API simulasi, 255 emoji dengan `U+0085` di awal maupun akhir tertahan di Langkah 1 tanpa POST atau PUT. Perbandingan seluruh Unicode scalar value pada JavaScript dan `Str::trim()` versi Laravel terpasang menemukan satu selisih di kedua tepi, yaitu `U+0085`. Karakter tersebut tetap dihitung saat berada di tengah, sedangkan spasi biasa dan `U+200B` di tepi lulus.
- `npm test` lulus 417/417 pada 82 suite. Build, tiga smoke Chromium dengan API simulasi (`purchaseOrderReferenceLookup`, `directRequisition`, dan `purchaseOrderRedesign`), serta `git diff HEAD --check` dan pemeriksaan file untracked di kedua repo lulus. Suite backend terkait lulus 53/53 dengan 795 assertion pada SQLite in-memory.
- Penelusuran lintas repo mengonfirmasi pembatasan perusahaan, supplier, dan status pada lookup, transaksi simpan PR, serta harga PO baru yang bersumber dari baris PR. Regresi eager loading tanda tangan lulus. Bukti ledger dan siklus simpan ke MySQL berasal dari audit terisolasi yang dicatat di atas.

## Audit akhir setelah penambahan `U+0085`

- **PASS / LULUS lokal (14 Desember 2026 WIB).** Seluruh temuan pada checklist telah terverifikasi. Pemeriksaan seluruh Unicode scalar value menemukan himpunan 65 karakter yang sama di masing-masing tepi pada Vue dan Laravel `Str::trim()`.
- `npm test` lulus 417/417 pada 82 suite. Build dan tiga smoke Chromium dengan API simulasi lulus, termasuk lookup di 1440×960 dan 390×844, retry halaman 2, respons usang, keyboard, dan simpan buat/edit. Suite backend terkait lulus 53/53 dengan 795 assertion pada SQLite in-memory, termasuk RBAC perusahaan dan eager loading relasi tanda tangan. `git diff HEAD --check` kedua repo dan pemeriksaan file frontend untracked lulus.
- Pada Vue → Laravel → MySQL 8.0.46 terisolasi, pemilihan `PO-UAT-001` menghasilkan 0 POST. Simpan eksplisit menghasilkan 1 `POST 201`, harga satuan 55.000 dipertahankan, dan referensi tampil kembali saat draft dibuka. Tiga edit dengan 255 emoji dan `U+0085` di awal, akhir, atau kedua tepi masing-masing lulus `PUT 200` dan tampil kembali sebagai 255 code point. Input yang tetap 256 code point setelah trim, termasuk 255 emoji dengan `U+0085` di tengah, ditahan di langkah pertama tanpa request simpan.
- MySQL mencatat 1 PR dan 0 baris pada masing-masing tabel posting, mutasi, dan saldo stok. Database uji sementara telah dihapus. Hasil audit berlaku untuk checkpoint lokal.
