# Review — Core Division Copy Fase 1 Frontend

**Status:** PASS / LULUS audit ulang putaran 3 (18 Desember 2026 WIB). Seluruh temuan putaran 1 dan 2 terverifikasi selesai pada working tree lokal.

Plan: [core-division-copy-phase-1-frontend.md](core-division-copy-phase-1-frontend.md). Catatan perubahan: [2026-12-18-core-division-copy-phase-1-frontend.md](../changes/2026-12-18-core-division-copy-phase-1-frontend.md).

## Checklist perbaikan putaran 1 (historis)

- [x] [High] src/views/admin/master/DivisionView.vue:107 — Setelah filter PT A diganti ke PT B dan GET PT B gagal, tabel mempertahankan baris PT A beserta tombol Edit/Delete (template baris 421–470), meskipun dropdown menunjukkan PT B. Probe Playwright mengonfirmasi baris PT A masih terlihat. Ikat baris dan pagination pada konteks request yang berhasil, kosongkan atau sembunyikan data lama ketika konteks berubah/gagal, dan retry halaman serta filter yang benar. Pastikan pengguna tidak dapat menjalankan CRUD terhadap data PT sebelumnya dari tampilan PT baru.
- [x] [Medium] src/composables/useDivisionCopy.js:87 — Validasi keanggotaan perusahaan hanya berjalan ketika `activeIdSet.size > 0`; bila hasil reload hanya berisi perusahaan inaktif, pilihan lama tetap valid. Probe setelah 422 dan reload dua PT menjadi nonaktif menunjukkan tombol Salin tetap aktif dan POST kembali dikirim. `resetAllState` (baris 378) juga mempertahankan daftar Company lama dan `canSubmit` (baris 321) tidak memblokir error lookup. Wajibkan ID sumber/tujuan benar-benar ada pada lookup aktif yang berhasil, blokir submit jika lookup belum valid atau gagal, dan sinkronkan pilihan setelah reload. Lindungi handler submit langsung dengan kondisi yang sama.
- [x] [Medium] src/composables/useDivisionCopy.js:553 — Perubahan search hanya menjadwalkan debounce; request sebelumnya masih dapat mengisi daftar dan mengubah loading selama jeda 300 ms. Probe composable mengubah query menjadi `new`, menyelesaikan GET lama sebelum timer berjalan, dan melihat baris `OLD` dengan loading false. `DivisionView.vue:181` memakai pola serupa. Invalidasi request dan baris lama segera saat input berubah, kaitkan hasil dengan search/page terakhir, dan cegah tindakan pada baris usang selama debounce. Pertahankan selectedMap lintas pencarian. Tambahkan tes request lama selesai selama debounce dan klik pagination ketika debounce tertunda.
- [x] [Medium] src/views/admin/master/DivisionView.vue:210 — `suppressNextFilterWatch` dikembalikan ke false secara sinkron sebelum watcher Vue pada searchQuery berjalan. Jika search tabel sebelumnya terisi, satu copy sukses menghasilkan dua GET target dengan search kosong (terbukti lewat probe Playwright). GET kedua dapat membatalkan refresh pertama dan menghasilkan status error/sukses refresh yang tidak sesuai. Pastikan reset filter/search setelah 200 menghasilkan tepat satu GET; koordinasikan generasi refresh, retry, dan modal baru agar status refresh lama tidak menimpa konteks aktif.
- [x] [Medium] src/composables/useDivisionCopy.js:730 — HTTP 401 hanya mengisi pesan error; interceptor API tidak menangani 401 dan auth store tidak dibersihkan atau diarahkan ke alur login. Probe browser menunjukkan tombol Salin tetap aktif setelah 401. Selain itu, penjagaan respons pada baris 695–699 dan watcher baris 753 hanya memeriksa user ID: probe mengubah role Super Admin menjadi Staff ketika POST tertunda dan respons sukses tetap dipasang meski canCopy false. Tangani sesi kedaluwarsa melalui mekanisme auth/router existing, cabut aksi saat identitas/izin/employee aktif berubah, abaikan hasil dan error dari sesi/otorisasi yang sudah tidak relevan, serta pastikan tidak ada POST atau toast/refresh sukses lanjutan dari sesi lama. Pertahankan penanganan 403.
- [x] [Medium] src/components/admin/master/DivisionCopyDialog.vue:560 — Pada batas 100 pilihan, checkbox divisi ke-101 secara visual tetap checked meskipun handler `toggleDivision` menolak menambahkan ID (baris 573 pada composable). Probe browser pada 11 halaman menghasilkan `checked=true` untuk divisi ke-101 dengan count tetap 100/100. Sinkronkan checked state ketika tindakan ditolak, termasuk checkbox header bila kapasitas tinggal sebagian. Pastikan pengguna dapat mengurangi pilihan dan memilih item lain serta payload selalu sesuai checkbox aktual.
- [x] [Medium] src/components/admin/master/DivisionCopyDialog.vue:128 — Setelah POST timeout/network loss, tombol Muat ulang daftar tujuan mendahulukan targetCompanyId saat ini daripada target snapshot POST. Pengguna dapat mengganti tujuan sebelum klik dan memeriksa PT yang keliru, padahal hasil transaksi pada tujuan asli belum diketahui. Pakai snapshot request yang gagal, tampilkan target yang benar dan status refresh berhasil/gagal, pertahankan retry eksplisit serta pilihan saat ini. Tambahkan tes timeout dengan pergantian target sebelum refresh.
- [x] [Low] docs/plans/core-division-copy-phase-1-frontend.md:3 — Status pembuka masih menyatakan implementasi UI dan tes belum dilakukan walaupun checklist selesai dan docs/README.md serta docs/changes mencatat implementasi lokal. Selaraskan status dengan hasil review dan verifikasi aktual. Pada `tests/browser/divisionCopy.smoke.mjs:126`, label zoom-200 hanya mengubah viewport menjadi 720×480; dokumentasikan sebagai simulasi viewport, lalu jalankan zoom browser aktual 200% dengan pemeriksaan footer, scroll, Tab/Shift+Tab dan keyboard checkbox sesuai plan. Lengkapi bukti regresi untuk temuan di atas.

## Bukti kontrak dan cakupan audit putaran 1

- Working tree frontend pada main memiliki perubahan fase Division Copy dan perubahan fase sebelumnya. Audit ini memakai diff aktual, index kosong, file untracked yang terkait, dan dokumen plan aktif.
- Graph proyek `var-www-erp-frontend` dan `var-www-erp-backend` siap. Pencarian simbol, trace, snippet, dan pemeriksaan cakupan dilakukan pada file implementasi, guard, tes, controller, FormRequest, repository, resource, policy dan route. Tidak ada gap tercatat pada path yang diperiksa; edge generik yang ambigu diperiksa terhadap sumber.
- `getDivisions` meneruskan search/page, filter company_id/is_active dan signal melalui Axios. `copyDivisions` cocok dengan route POST, payload tiga field, validasi 1–100, respons 200 created/skipped, dan respons Laravel 403/422/409/500. Guard dasar sesuai CompanyPolicy. Modal menyediakan pemilihan lintas halaman, detail hasil, retry GET setelah 200, sumber/tujuan aktif dan label alasan skip.
- Catatan perubahan dan indeks mendokumentasikan hasil unit/build/smoke serta integrasi SQLite lokal pelaksana. Hasil audit di bawah diukur ulang. UAT operasional dan deployment masih terbuka.

## Verifikasi aktual putaran 1

| Pemeriksaan | Hasil |
| --- | --- |
| `node --test tests/divisionCopy.test.js tests/companyAddress.test.js` | PASS — 26/26 tes, 9 suite. |
| `npm test` | PASS — 460/460 tes, 92 suite. |
| `npm run build` | PASS — 6,53 detik; warning ukuran chunk Vite. |
| `git diff --check` dan `git diff --cached --check` | PASS — tanpa keluaran. |
| `node tests/browser/divisionCopy.smoke.mjs` dengan PLAYWRIGHT_MODULE_PATH lokal | PASS — Chromium desktop 1440×960, mobile 390×844, viewport 720×480, cross-page, created/skipped, retry refresh, RBAC, 422/403. Viewport 720×480 merupakan simulasi ukuran layout; zoom browser aktual belum diukur. |
| `APP_ENV=testing DB_CONNECTION=sqlite DB_DATABASE=:memory: DB_URL= CACHE_STORE=array SESSION_DRIVER=array php artisan test --compact tests/Feature/Core/DivisionCopyTest.php` di backend | PASS — 12/12, 231 assertions. |
| Real API + browser Vue dengan Laravel serve, Vite proxy dan SQLite scratch termigrasi | PASS — satu created, dua skip (existing dan soft-deleted), dua jabatan aktif tersalin, repeat semua skip, salin dua ke PT C, refresh serta lookup tujuan, Staff 403, tanpa pageerror. Auth API memakai token Sanctum sementara; UI memakai fixture Super Admin. Login SPA cookie dan UAT pengguna operasional tidak diuji ulang. Server sementara dihentikan, database dan token sementara dihapus. |
| Probe tambahan browser API fixture | FAIL — baris PT lama terlihat setelah filter target gagal; refresh pasca-200 saat search terisi menghasilkan dua GET; submit aktif dan POST terkirim setelah semua PT nonaktif; tombol Salin aktif setelah 401; checkbox ke-101 tetap checked walaupun count 100/100. Fokus kembali ke tombol pemicu setelah Selesai terkonfirmasi. |
| Probe composable dengan promise terkontrol | FAIL — respons search lama diterapkan selama debounce; hasil POST diterapkan setelah role berubah menjadi Staff dengan user ID sama. |

Audit ini hanya menilai fase Division Copy frontend. Ulangi seluruh verifikasi plan dan skenario regresi di atas setelah perbaikan. Pertahankan pointer review sampai seluruh kriteria relevan terverifikasi.


## Checklist perbaikan putaran 2

- [x] [Medium] src/composables/useDivisionCopy.js:847 — Jika relasi employee pada user yang sama berubah selama POST tetapi kedua employee tetap aktif dan role masih berizin, `getAuthGuardSignature` berubah. Respons dibuang dengan benar, tetapi blok `finally` tidak mengembalikan `submitting` ke false dan watcher pada baris 863 hanya reset jika `canCopy` false atau user ID berbeda. Probe dengan promise tertunda, employee ID 10 → 20, dan Super Admin tetap berizin menghasilkan `result=null`, `canCopy=true`, `submitting=true`, `isOpen=true`, `close()=false`. Dialog terkunci permanen meski POST telah selesai. Invalidasi sesi modal dan bersihkan loading secara konsisten ketika konteks auth berubah, termasuk perubahan relasi employee selama user tetap berizin. Jaga agar respons lama tidak mengubah modal atau refresh milik konteks baru. Tambahkan regresi perubahan employee dengan user ID sama, untuk respons sukses dan error, serta pastikan dialog bisa ditutup/dibuka lagi dan request lama tidak mengubah state baru.
- [x] [Medium] src/views/admin/master/DivisionView.vue:320 — Status refresh outcome tidak pasti hanya direset saat klik refresh atau membuka modal dari tabel. Setelah POST ke PT B timeout, refresh PT B berhasil, kemudian POST baru ke PT C timeout, `DivisionCopyDialog.vue:658` masih menampilkan pesan sukses refresh sebelumnya, sementara label tombol sudah PT C. Probe browser menunjukkan `refreshTargets=["2"]`, tombol `Muat ulang daftar tujuan (PT-C — PT Gamma)` dan status `Daftar divisi perusahaan tujuan berhasil dimuat ulang`. Kaitkan status/loading/error refresh dengan snapshot POST yang sedang ditampilkan, invalidasi ketika mulai submit baru/Salin Lagi atau konteks modal/auth berubah, dan abaikan respons GET lama yang tidak relevan. Tambahkan tes timeout berulang ke target berbeda dan refresh lama yang tertunda saat submit berikutnya dimulai. Pertahankan target snapshot asli untuk tiap refresh.
- [x] [Low] tests/browser/divisionCopy.smoke.mjs:597 — Pengujian berlabel `Real Chromium 200% browser zoom` mengatur viewport 720×480 dan `deviceScaleFactor: 2`, tanpa mengubah zoom browser. Perintah smoke lulus sebagai simulasi reflow dan resolusi. Audit putaran 2 sudah menjalankan zoom browser aktual melalui Chromium `chrome.tabs.setZoom(..., 2)` dan semua pemeriksaan layout/keyboard lulus. Selaraskan label smoke, plan baris 3, catatan perubahan bagian Implementasi/Verifikasi (jumlah tes juga masih tertulis 8 meski aktual 11), serta indeks `docs/README.md` dengan bukti aktual; pisahkan simulasi viewport dari pemeriksaan zoom aktual dan catat cara verifikasi zoom yang dapat diulang. Jangan klaim smoke existing mengubah zoom browser.

## Verifikasi ulang temuan putaran 1

| Temuan | Hasil audit ulang |
| --- | --- |
| Baris PT lama saat filter target gagal | Lulus — browser fixture PT A → PT B dengan HTTP 500, baris PT A hilang, retry GET memuat PT B. |
| Lookup PT nonaktif/kegagalan lookup | Lulus — tes reactive composable mengosongkan sumber/tujuan saat semua PT nonaktif dan memblokir submit langsung; lookup gagal juga memblokir POST. |
| Stale GET selama debounce | Lulus — tes promise GET lama selesai selama debounce dan pagination memakai query terbaru; selectedMap bertahan. Tabel utama juga membatalkan GET dan menyembunyikan baris saat query berubah. |
| Refresh ganda pasca-200 | Lulus — browser dengan search terisi mencatat tepat satu GET target, search kosong. |
| 401 dan demosi role | Regresi awal lulus — unit test demosi Super Admin → Staff dengan ID sama membuang respons POST, dan probe browser HTTP 401 menutup modal, menyembunyikan tombol serta mengarahkan router ke login. Perubahan employee saat tetap berizin masih mengunci dialog (temuan Medium putaran 2). |
| Checkbox ke-101 | Lulus — browser count 100/100, baris ke-101 tetap unchecked dan header pada halaman 11 juga tetap unchecked saat batas tercapai. |
| Snapshot target timeout | Regresi awal lulus — setelah target dropdown diubah ke PT C, refresh timeout pertama tetap GET PT B. Status refresh pada timeout kedua masih usang (temuan Medium putaran 2). |
| Status dokumentasi dan zoom | Status implementasi lokal sudah selaras; smoke menguji simulasi deviceScaleFactor, dan probe zoom aktual lulus. Label dan bukti yang dicatat perlu dikoreksi (temuan Low putaran 2). |

## Bukti kontrak dan hasil verifikasi putaran 2

- `git status --short --branch` menunjukkan main dengan perubahan Division Copy dan Company Address sebelumnya. `git diff`, `git diff --cached` (kosong), daftar file untracked, file baru terkait dan dokumentasi aktif diperiksa. Cakupan audit ini adalah Division Copy frontend.
- Graph `var-www-erp-frontend` dan `var-www-erp-backend` diperiksa melalui pencarian simbol, trace dan snippet, serta pemeriksaan cakupan 10 path frontend dan 10 backend tanpa gap tercatat. Kontrak `GET /api/v1/division/get-all`, `POST /api/v1/division/copy`, payload tiga field, batas 1–100 ID, CompanyPolicy, Company lookup dan response created/skipped tetap sesuai backend. Integrasi nyata di bawah menguatkan kontrak tersebut.
- `docs/changes/2026-12-18-core-division-copy-phase-1-frontend.md` dan `docs/README.md` mencatat unit, build, smoke, integrasi lokal dan status belum deploy. Klaim zoom browser dari smoke dan jumlah tes pada tabel implementasi masih perlu diselaraskan sesuai checklist.

| Pemeriksaan | Hasil aktual |
| --- | --- |
| `node --test tests/divisionCopy.test.js tests/companyAddress.test.js` | PASS — 29/29 tes, 9 suite. |
| `npm test` | PASS — 463/463 tes, 92 suite. |
| `npm run build` | PASS — 6,61 detik, warning ukuran chunk Vite. |
| `git diff --check` dan `git diff --cached --check` | PASS — tanpa keluaran. |
| `node tests/browser/divisionCopy.smoke.mjs` dengan Playwright lokal | PASS — desktop 1440×960, mobile 390×844, reflow 720×480 dan simulasi DPR 2, cross-page, retry GET pasca-200, stale-error hide, satu GET refresh, batas checkbox, timeout snapshot pertama, RBAC, 422/403. |
| Probe browser Chromium zoom aktual | PASS — profil Chromium terisolasi, extension sementara menggunakan `chrome.tabs.setZoom(tabId, 2)` dan `chrome.tabs.getZoom` mengembalikan 2; viewport CSS 1440×873 → 720×436, DPR 1 → 2, overflow 0, body modal scrollable, footer terjangkau, Space/Tab/Shift+Tab lulus, tanpa pageerror. |
| Probe browser HTTP 401 dan checkbox header kapasitas penuh | PASS — modal ditutup, aksi salin hilang, route login; header dan checkbox ke-101 sinkron dengan pilihan. |
| Probe composable perubahan employee saat POST tertunda | FAIL — dialog tetap terbuka dan terkunci dengan `submitting=true`, walaupun respons sudah selesai dan user masih berizin. |
| Probe browser dua timeout dengan target berbeda | FAIL — status refresh sukses PT B tetap muncul pada timeout berikutnya untuk PT C sebelum PT C dimuat ulang. |
| `APP_ENV=testing DB_CONNECTION=sqlite DB_DATABASE=:memory: DB_URL= CACHE_STORE=array SESSION_DRIVER=array php artisan test --compact tests/Feature/Core/DivisionCopyTest.php` di backend | PASS — 12/12, 231 assertions. |
| Real API + browser Vue, Laravel dan SQLite scratch termigrasi | PASS — rerun pada working tree saat ini, 1 created/2 skipped, dua relasi jabatan aktif tersalin, repeat semua skip, PT C created 2, filter dan lookup tujuan, Staff 403, tanpa pageerror. Token Sanctum sementara untuk API dan fixture Super Admin untuk UI; login SPA cookie serta UAT operasional belum diuji. Server, database scratch dan token sementara dibersihkan. |

Handoff review tetap aktif. Ulangi pemeriksaan regresi putaran 2 dan tes yang relevan setelah perbaikan. UAT operasional dan deployment masih terbuka.


## Audit ulang putaran 3 — 18 Desember 2026 WIB

Seluruh checklist putaran 1 dan 2 lulus verifikasi ulang. Cakupan audit tetap fase salin divisi frontend pada main, dengan perubahan fase Company Address yang masih berada di working tree. Diff aktual, index kosong, file baru terkait, plan, catatan perubahan dan indeks dokumentasi diperiksa.

- Perubahan identitas/relasi employee pada user yang tetap memiliki izin menutup dan mereset sesi dialog; respons POST sukses maupun gagal dari sesi sebelumnya tidak meninggalkan loading terkunci. Regresi unit mencakup kedua hasil.
- Status refresh timeout terikat ke `submitId` dari snapshot POST. Smoke menunjukkan timeout PT B dan PT C masing-masing memiliki status refresh sendiri. Probe tambahan menahan GET PT B sampai POST PT C timeout; respons PT B tidak menampilkan status refresh pada modal PT C, tombol refresh PT C dapat digunakan, dan GET PT C berhasil.
- Simulasi viewport/DPR pada smoke sudah didokumentasikan sesuai pengujian. Jumlah tes lokal pada catatan perubahan dan indeks sesuai suite. Pengujian zoom browser aktual dilakukan terpisah, termasuk pengulangan pada putaran ini.
- Graph kedua proyek siap. Pencarian simbol dan trace pada composable, service, handler refresh, controller, request dan policy mengonfirmasi kontrak payload tiga field, batas 1–100 divisi, otorisasi internal dan respons hasil. Pemeriksaan cakupan path terkait frontend dan backend tidak menemukan gap tercatat; integrasi nyata mengonfirmasi kontrak aktual.
- Catatan perubahan dan indeks mencatat implementasi serta hasil uji lokal, dengan audit ulang masih menunggu ketika dibuat. Hasil audit terbaru dicatat pada dokumen ini.

| Pemeriksaan | Hasil aktual |
| --- | --- |
| `node --test tests/divisionCopy.test.js tests/companyAddress.test.js` | PASS — 30/30 tes, 9 suite. |
| `npm test` | PASS — 464/464 tes, 92 suite. |
| `npm run build` | PASS — 5,12 detik, warning ukuran chunk Vite. |
| `git diff --check` dan `git diff --cached --check` | PASS. |
| `node tests/browser/divisionCopy.smoke.mjs` dengan Playwright lokal | PASS — desktop 1440×960, mobile 390×844, viewport 720×480 dan simulasi DPR 2, stale-error hide, satu GET refresh, checkbox ke-101, timeout berulang, seleksi lintas halaman, RBAC, 422/403. |
| Probe tambahan GET timeout tertunda | PASS — GET PT B selesai setelah timeout POST PT C; status PT B tidak muncul pada timeout PT C dan GET PT C berhasil. |
| Probe browser HTTP 401 dan checkbox header pada batas 100 | PASS — dialog tertutup, aksi salin hilang, route login; checkbox header dan baris ke-101 tetap sinkron. |
| Zoom browser Chromium aktual 200% | PASS — profil terisolasi, pengaturan Chrome Appearance / Page zoom 200%; viewport CSS 1440×960 → 720×480, DPR 1 → 2, overflow 0, isi modal dapat discroll, footer terjangkau, Space/Tab/Shift+Tab lulus. |
| `APP_ENV=testing DB_CONNECTION=sqlite DB_DATABASE=:memory: DB_URL= CACHE_STORE=array SESSION_DRIVER=array php artisan test --compact tests/Feature/Core/DivisionCopyTest.php` | PASS — 12/12 tes, 231 assertions. |
| Real API + Vue browser dengan SQLite scratch DB termigrasi | PASS — created 1, skipped 2, dua jabatan aktif, repeat semua skip, PT C created 2, lookup tujuan, Staff 403, tanpa pageerror. Token Sanctum sementara dipakai untuk API dan fixture auth untuk UI. Server dan database sementara dibersihkan. |

**Keputusan audit** — PASS. Tidak ada checklist perbaikan terbuka. Handoff mengarah ke plan awal dengan `active_review: none`. UAT pengguna operasional dan deployment masih terbuka; login SPA cookie belum diuji dalam integrasi terisolasi. Probe tambahan dijalankan dengan harness sementara di luar repository.
