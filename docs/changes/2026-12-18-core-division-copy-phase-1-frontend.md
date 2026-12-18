# Core Division — Fase 1 · Integrasi Salin Divisi Antarperusahaan di Frontend

## Ringkasan

| Atribut | Nilai |
| --- | --- |
| Tanggal | 2026-12-18 |
| Jenis | Fitur / Integrasi Frontend |
| Status pekerjaan | Selesai (lokal) |
| Sprint / issue / PR | Core Division Copy — Fase 1 Frontend |
| Plan terkait | [core-division-copy-phase-1-frontend.md](../plans/core-division-copy-phase-1-frontend.md) |
| Status rilis | **Implemented & tested locally** (belum commit, push, atau deploy; UAT operasional terbuka) |

## Masalah dan dampak

Admin perusahaan yang mengelola banyak entitas PT sebelumnya harus memasukkan ulang struktur divisi dan relasi jabatan aktif secara manual satu per satu ketika membuat perusahaan baru atau menyelaraskan struktur organisasi antarperusahaan. Selain itu, halaman Master Division (`/admin/master/division`) belum memiliki filter perusahaan sehingga verifikasi divisi per PT setelah penyalinan atau operasional harian kurang efisien.

## Tujuan dan kriteria penerimaan

- [x] `getDivisions` mendukung query filter (`filter[company_id]`, `filter[is_active]`), `search`, `page`, dan `signal` (`AbortController`) tanpa merusak pemanggil lama, serta `copyDivisions` mengirim tepat 3 field (`source_company_id`, `target_company_id`, `division_ids`) ke `POST /api/v1/division/copy`.
- [x] Daftar Master Division (`DivisionView.vue`) menyediakan filter Perusahaan (memuat seluruh halaman company termasuk PT nonaktif berlabel `(Nonaktif)`), state loading/error/empty yang jelas, guard stale response, serta mempertahankan CRUD Add/Edit/Delete.
- [x] Tombol **Salin Divisi** hanya tampil dan aktif bagi akun employee internal aktif (`Super Admin` atau `Admin` dengan `hasStrictPermission('admin.read')`) melalui `canManageCompanyMaster(authStore)`.
- [x] Modal `DivisionCopyDialog.vue` menyediakan pemilih PT Sumber & PT Tujuan aktif (berbeda), daftar divisi aktif sumber dengan pencarian & pagination, pemilihan lintas halaman (`Map` maks. 100 ID unik), ringkasan sebelum kirim, kunci double-submit, hasil `created`/`skipped` dengan label alasan terstruktur, serta auto-refresh tabel ke PT tujuan tanpa mengulang `POST` bila refresh gagal.
- [x] Terverifikasi melalui unit test, `npm run build`, `git diff --check`, smoke browser Playwright API fixture (`1440×960`, `390×844`, zoom `200%`), serta integrasi nyata Vue–Laravel terisolasi pada SQLite scratch DB.

## Cakupan dan rencana

- **In-Scope:** `src/services/divisionServices.js`, `src/composables/useDivisionCopy.js`, `src/components/admin/master/DivisionCopyDialog.vue`, `src/views/admin/master/DivisionView.vue`, unit test `tests/divisionCopy.test.js`, smoke browser `tests/browser/divisionCopy.smoke.mjs`, serta dokumentasi perubahan.
- **Out-of-Scope:** Perubahan API/schema/RBAC backend, divisi global/tersinkronisasi, penyalinan employee/user/role/approval, modifikasi DB operasional, dan deployment.
- **Kontrak Backend Terverifikasi (`var-www-erp-backend`):**
  - `GET /api/v1/division/get-all`: menerima `search`, `page`, `filter[company_id]`, `filter[is_active]`, mengembalikan `paginate(10)`.
  - `POST /api/v1/division/copy`: dijaga `CopyDivisionsRequest::authorize()` (`CompanyPolicy::manage`), validasi `source_company_id`, `target_company_id` (`different`), `division_ids` (1–100 integer positif unik), mengembalikan `200 { message, data: { source_company_id, target_company_id, created_count, skipped_count, created, skipped } }`, serta `403`/`422`/`409`/`500`.

## Solusi dan keputusan

1. **Service & Multi-Page Company Lookup:** `getDivisions(search, page, config)` menggunakan objek `params` Axios agar spasi/karakter khusus ter-encode aman dan `signal` diteruskan untuk pembatalan request. `fetchAllCompaniesPaginated` memuat semua halaman `getCompanies` dengan batas halaman pengaman agar dropdown filter tabel dan modal tidak kehilangan PT pada halaman berikutnya.
2. **Composable & Race-Condition Guards (`useDivisionCopy.js`):** State modal (lookup perusahaan, daftar divisi sumber, `selectedMap`, `submitting`, `copyResult`, `submitError`, `mutationRevoked`) terpisah dari tabel utama. Setiap GET memakai `AbortController` dan counter generasi per request; perubahan sesi auth membatalkan respons lama. Snapshot payload dan label perusahaan dibekukan sebelum `POST`, dilengkapi pengaman single-POST dan pemetaan error `422` `division_ids.<index>` ke item snapshot tepat (termasuk item dari halaman lain). Error jaringan/timeout menampilkan pesan outcome tidak pasti tanpa mengklaim gagal/berhasil palsu.
3. **Dialog Aksesibel (`DivisionCopyDialog.vue`):** Menggunakan Reka UI `Dialog` (`@/components/ui/dialog`) dengan focus trap, label/description, penutupan via `Escape` saat idle yang mengembalikan fokus ke tombol pemicu, dan penguncian tutup saat `POST` berlangsung. Komponen `Pagination` hanya diikat ke `@change-page` untuk menghindari duplikasi event. Kegagalan refresh tabel pasca-`200` menampilkan banner retry **Muat ulang tabel** yang hanya mengulang `GET` tanpa pernah mengirim ulang `POST`.
4. **Master Division (`DivisionView.vue`):** Filter perusahaan terhubung ke `filter[company_id]`, reset ke halaman 1 saat filter/search berubah, dan otomatis beralih ke PT tujuan (halaman 1, pencarian kosong) setelah penyalinan selesai.

## Implementasi

| File | Perubahan |
| --- | --- |
| [src/services/divisionServices.js](../../src/services/divisionServices.js) | Perluasan `getDivisions` & `searchDivisions` dengan `params` (`filter[company_id]`, `filter[is_active]`) + `signal`, serta penambahan `copyDivisions(payload, config)`. |
| [src/composables/useDivisionCopy.js](../../src/composables/useDivisionCopy.js) | Composable state lokal modal salin divisi, helper pure (`fetchAllCompaniesPaginated`, `buildCopyDivisionsPayload`, `validateDivisionCopySelection`, `extractDivisionCopyApiError`, `formatCompanyOptionLabel`, `formatSkippedReasonLabel`), guard RBAC `canManageCompanyMaster`, `AbortController`, dan snapshot submit. |
| [src/components/admin/master/DivisionCopyDialog.vue](../../src/components/admin/master/DivisionCopyDialog.vue) | Modal salin divisi antarperusahaan responsif & aksesibel dengan pemilih PT aktif, daftar divisi sumber berpaginasi/searchable, seleksi lintas halaman, ringkasan konfirmasi, hasil created/skipped, dan retry refresh tabel. |
| [src/views/admin/master/DivisionView.vue](../../src/views/admin/master/DivisionView.vue) | Penambahan filter Perusahaan, tombol **Salin Divisi** berbasis `canCopy`, state loading/error/empty + guard stale response pada daftar, integrasi `DivisionCopyDialog`, serta auto-refresh ke PT tujuan pasca salin. |
| [tests/divisionCopy.test.js](../../tests/divisionCopy.test.js) | 12 unit test (3 suite) mencakup service params/payload, multi-page company lookup, validasi 0/100/101/sama/nonaktif & semua PT nonaktif/lookup gagal, pemetaan `422` per-index & timeout, RBAC, seleksi lintas halaman, stale GET selama debounce + pagination, revokasi `403`, `401` clearAuth/`onUnauthorized`, demosi role dengan user ID sama, serta perubahan relasi employee saat tetap berizin (sukses & error). |
| [tests/browser/divisionCopy.smoke.mjs](../../tests/browser/divisionCopy.smoke.mjs) | Smoke test Playwright API fixture pada `1440×960`, `390×844`, serta simulasi viewport reflow `720×480` & `deviceScaleFactor: 2` (tidak mengubah tingkat zoom browser): filter PT, salin lintas halaman, campuran created/skipped, retry refresh pasca-`200` tepat 1 GET tanpa re-POST, penyembunyian baris PT lama saat GET gagal, sinkronisasi DOM checkbox ke-101, timeout berulang ke target berbeda (PT B → PT C) dengan pengikatan status ke snapshot, keyboard `Space`/`Tab`/`Shift+Tab`/`Escape`, `0` horizontal overflow, RBAC, dan `422`/`403`. |

## Verifikasi dan hasil

| Perintah / skenario | Mode | Hasil |
| --- | --- | --- |
| `node --test tests/divisionCopy.test.js` | Unit test lokal | **PASS** — `12/12` tes (`3` suite, `0` fail; termasuk regresi semua PT nonaktif/lookup gagal, debounce search + pagination, `401` clearAuth/`onUnauthorized`, demosi role dengan user ID sama, dan perubahan relasi employee dengan user ID sama saat tetap berizin) |
| `npm test` | Suite unit lengkap | **PASS** — `464/464` tes (`92` suite, `0` fail) |
| `npm run build` | Build produksi Vite | **PASS** — selesai dalam `3.39s` (`3043` modul) |
| `git diff --check` | Pemeriksaan whitespace/konflik | **PASS** — `0` temuan |
| `node tests/browser/divisionCopy.smoke.mjs` | Playwright (API fixture tersimulasi) | **PASS** — desktop `1440×960`, mobile `390×844`, simulasi viewport reflow `720×480` & `deviceScaleFactor: 2` (bukan zoom browser; memverifikasi footer terjangkau, body scrollable, `0` overflow, `Space`/`Tab`/`Shift+Tab`), penyembunyian baris PT lama saat GET PT baru gagal, tepat 1 GET refresh pasca-`200` saat search terisi, sinkronisasi DOM checkbox ke-101 (`checked=false`), timeout berulang ke target berbeda (PT B → PT C) dengan status refresh terikat ke `submitId` snapshot, cross-page copy, created/skipped, retry refresh tanpa re-POST, RBAC, `422`/`403`, `0` pageerror |
| Probe zoom browser Chromium aktual `200%` (terpisah dari smoke) | Profil Chromium terisolasi + `chrome.tabs.setZoom(tabId, 2)` | **PASS** (diverifikasi pada audit putaran 2) — `chrome.tabs.getZoom` = `2`, viewport CSS `1440×873 → 720×436`, DPR `1 → 2`, `0` overflow, body modal scrollable, footer terjangkau, `Space`/`Tab`/`Shift+Tab` lulus, `0` pageerror. Dapat diulang dengan membuka `/admin/master/division` pada Chromium berprofil terisolasi, menyetel zoom tab ke `200%` (`Ctrl`+`+` atau `chrome.tabs.setZoom(tabId, 2)`), lalu memverifikasi scroll modal, keterjangkauan tombol submit footer, dan interaksi keyboard |
| Integrasi Vue–Laravel terisolasi (SQLite scratch DB, DB operasional tidak disentuh) | Real-stack Playwright + `php artisan serve` + Vite proxy | **PASS** — Super Admin filter PT (termasuk PT nonaktif), salin PT A → PT B (`created: 1` dengan tepat 2 jabatan aktif / jabatan nonaktif tidak ikut disalin, `skipped: 2` untuk kode existing & soft-deleted), auto-refresh ke PT B, salin ulang idempoten (`created: 0, skipped: 1`), salin ke PT C (`created: 2`), lookup divisi aktif PT B terverifikasi, Admin+`admin.read` melihat tombol, serta Admin tanpa `admin.read`, Staff, dan Supplier menerima `403` pada `POST /api/v1/division/copy`; `0` console error, `0` page error, `0` HTTP `4xx`/`5xx` tak terduga |

**Batasan pengujian:**
- Pengujian real-stack dijalankan terhadap SQLite scratch DB yang dimigrasi penuh (`php artisan migrate --force`) dan dihapus setelah tes selesai; database development/operasional tidak diubah.
- UAT pengguna operasional dan deployment belum dilakukan.

## Risiko dan tindak lanjut

- [x] Perbaikan temuan review putaran 1 (`1 High`, `6 Medium`, `1 Low`) pada [core-division-copy-phase-1-frontend-review-fixes.md](../plans/core-division-copy-phase-1-frontend-review-fixes.md): pengosongan baris/pagination lama saat pindah konteks atau GET gagal di `DivisionView.vue`; validasi wajib keanggotaan perusahaan aktif saat `activeCompanies` kosong/gagal lookup + sinkronisasi pilihan pasca reload di `useDivisionCopy.js`; invalidasi segera GET lama & baris usang selama debounce search (menjaga `selectedMap`) + pembatalan timer saat pagination; perbaikan `suppressNextFilterWatch` agar refresh pasca-`200` saat search terisi hanya mengirim tepat 1 GET + koordinasi `postCopyRefreshGen`; penanganan `401` (`clearAuth`, `localStorage`, `onUnauthorized` → login) dan guard tanda tangan auth penuh (`getAuthGuardSignature`) untuk demosi role dengan user ID sama; sinkronisasi DOM checkbox ke-101 & header di `DivisionCopyDialog.vue`; penguncian target refresh timeout ke `lastSubmitSnapshot.targetCompanyId` dengan status eksplisit; serta penyelarasan status plan dan pengujian zoom browser 200%.
- [x] Perbaikan temuan review putaran 2 (`2 Medium`, `1 Low`) pada [core-division-copy-phase-1-frontend-review-fixes.md](../plans/core-division-copy-phase-1-frontend-review-fixes.md): invalidasi & reset penuh sesi modal pada setiap perubahan `getAuthGuardSignature` (termasuk perubahan relasi employee dengan user ID sama saat masih berizin) agar `submitting` tidak pernah terkunci permanen; pengikatan status refresh timeout ke `submitId` snapshot (`unknownOutcomeRefreshSnapshotId`) dan reset otomatis saat submit baru/ganti konteks sehingga status refresh timeout PT B tidak bocor ke timeout PT C; serta pelurusan label simulasi viewport/DPR-2 pada smoke test & dokumentasi terpisah dari probe zoom Chromium aktual `200%`.
- [ ] Audit/review ulang terhadap perbaikan putaran 2.
- [ ] UAT pengguna operasional di lingkungan staging/integrasi bersama backend.
- [ ] Commit, push, dan deployment setelah disetujui user.

## Deployment dan pemulihan

Belum dilakukan commit, push, maupun deployment. Perubahan sepenuhnya berada di working tree lokal. Jika diperlukan rollback sebelum commit, perubahan dapat dikembalikan dengan membatalkan modifikasi pada 4 file sumber dan menghapus 2 file tes baru.
