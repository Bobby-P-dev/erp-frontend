# Core Division — Fase 1 · Integrasi Salin Divisi Antarperusahaan

**Status** Selesai lokal pasca perbaikan review putaran 2 (18 Desember 2026 WIB; menunggu review ulang). Backend telah diimplementasikan dan lulus audit lokal. UI, tes unit (`464/464`, termasuk `12/12` pada `tests/divisionCopy.test.js`), build (`3.39s`), smoke Playwright (`1440×960`, `390×844`, simulasi viewport reflow `720×480` & `deviceScaleFactor: 2` + keyboard `Space`/`Tab`/`Shift+Tab`), probe zoom browser Chromium aktual `200%` (`chrome.tabs.setZoom(tabId, 2)` pada audit putaran 2), dan integrasi nyata Vue–Laravel pada SQLite scratch DB telah lulus lokal; UAT operasional dan deployment belum dilakukan.

## Masalah dan tujuan

Master Division menyimpan setiap divisi pada satu perusahaan. Administrator yang mengelola 2–3 PT dalam satu grup sering membutuhkan struktur divisi yang sama. Saat ini pengguna harus membuat divisi satu per satu pada setiap PT dan mengatur ulang relasi jabatannya.

Tambahkan tindakan **Salin Divisi** pada halaman Master Division. Administrator memilih perusahaan sumber, perusahaan tujuan, dan satu atau beberapa divisi aktif. Backend membuat salinan independen dengan ID baru, memakai relasi jabatan aktif yang sudah ada, dan melewati kode yang telah digunakan pada PT tujuan. Pengguna dapat melihat hasil setiap divisi serta langsung membuka daftar PT tujuan.

## Cakupan dan dependensi

- Dalam cakupan: filter perusahaan pada tabel Division, modal pemilihan dan hasil salin, API client, guard aksi, validasi, state asynchronous, refresh daftar, serta tes frontend desktop/mobile dan integrasi nyata.
- Di luar cakupan: perubahan API/schema/RBAC backend, divisi global atau sinkronisasi antar-PT, salin karyawan/akun/role/approval, perubahan workflow Purchasing/Inventory, dan redesign seluruh master.
- Dependensi backend sudah tersedia lokal dan terverifikasi [PASS](../../../erp-backend/docs/plans/core-division-copy-phase-1-review-fixes.md). Rujuk [plan backend](../../../erp-backend/docs/plans/core-division-copy-phase-1-backend.md) dan [catatan perubahan](../../../erp-backend/docs/changes/2026-12-17-core-division-copy-phase-1-backend.md). Sebelum UAT, pastikan instance API menjalankan versi yang mencakup endpoint baru; status audit lokal tidak menyatakan bahwa endpoint sudah dirilis.
- Gunakan hasil fase Company Address frontend yang telah lulus audit untuk guard master dan kontrak Company. Fitur salin divisi tidak memerlukan migration atau seeder baru. Jika instance backend juga memakai perubahan Company Address, migration alamat perusahaan dari fase tersebut harus sudah diterapkan pada database uji.

## Target file dan simbol

Bukti struktural diperiksa 18 Desember 2026 dengan `codebase-memory-mcp` proyek `var-www-erp-frontend` dan `var-www-erp-backend` melalui pencarian simbol, trace, snippet, dan `check_index_coverage` (20 path frontend, 13 path backend tanpa gap tercatat). Edge generik yang ambigu dikonfirmasi pada sumber dan route. Nama file/simbol baru di bawah merupakan target implementasi.

| File frontend | Simbol dan tanggung jawab |
| --- | --- |
| `src/views/admin/master/DivisionView.vue` | `fetchDivisions`, `fetchCompaniesList`, `companyOptions`, `saveDivision`, `openModal`, `pagination`, `searchQuery`. Tambahkan tombol salin, filter PT, state daftar, dan refresh setelah salin. Pertahankan alur Add/Edit/Delete. |
| `src/services/divisionServices.js` | `getDivisions(search, page)` saat ini tanpa filter; perluas dengan opsi konfigurasi Axios/params yang kompatibel dengan pemanggil lama. Tambahkan `copyDivisions(payload)`. |
| `src/services/companyServices.js` | `getCompanies(search, page, config)`, `searchCompanies(search, config)`. Gunakan daftar paginasi Company dan filter status aktual untuk opsi PT. |
| `src/stores/auth.js`, `src/services/authServices.js`, `src/utils/companyAddress.js` | `useAuthStore`, `hasStrictPermission`, `initializeAuth`, `getCurrentUser`, `getProfile`, `canManageCompanyMaster`, `isActiveInternalEmployee`. Reuse guard yang sama dengan CompanyView. |
| `src/views/admin/master/CompanyView.vue` | `canManage`, pola `mutationRevoked` dan penjagaan respons daftar saat request bersamaan. |
| `src/routers/modules/admin.routes.js` | Route `admin.master.division` pada `/admin/master/division`; parent admin memiliki `requiresAuth` dan permission `admin.read`. Tambahkan guard spesifik aksi pada halaman. |
| `src/services/api.js` | Axios instance menggunakan cookie dan XSRF, mengembalikan error melalui interceptor, mendukung `signal` dan `skipGlobalLoader`. |
| `src/components/ui/` | Reuse `SearchableSelect.vue`, `Pagination.vue`, `BaseTable.vue`, `PageHeader.vue`, komponen dialog Reka pada `dialog/`. Pastikan `Pagination` hanya diikat ke satu event (`change-page` atau `page-change`) agar satu klik menghasilkan satu fetch. |
| `src/components/admin/master/DivisionCopyDialog.vue` (baru) | Modal salin, daftar checkbox, ringkasan konfirmasi, validasi per field, status request dan hasil per divisi. |
| `src/composables/useDivisionCopy.js` (baru) | State lokal per pembukaan modal untuk sumber/tujuan, search/pagination, pilihan lintas halaman, snapshot submit, request generation/abort, error, dan hasil; gunakan fungsi yang dapat diuji. Tidak diperlukan store Pinia global baru. |
| `src/views/admin/master/EmployeeView.vue`, `src/services/employeeServices.js` | `loadDivisions`, `getEmployeeDivisions`; konsumen lookup berbasis ID tetap kompatibel. Verifikasi pilihan divisi dan jabatan baru pada PT tujuan. |
| `tests/companyAddress.test.js`, `tests/browser/companyAddress.smoke.mjs` | Referensi tes guard dan harness browser fixture yang sudah berjalan. |
| `tests/divisionCopy.test.js`, `tests/browser/divisionCopy.smoke.mjs` (baru) | Tes helper/composable/API contract dan smoke interaksi halaman Division. |

### Bukti kontrak backend

| File backend | Simbol yang diverifikasi |
| --- | --- |
| `routes/api.php`, `app/Http/Controllers/Api/Core/DivisionController.php` | Route Sanctum `division/get-all`, `division/copy`, `index()`, `copy()`. |
| `app/Http/Requests/Core/CopyDivisionsRequest.php`, `app/Policies/Core/CompanyPolicy.php` | `authorize()`, `rules()`, `withValidator()`, `manage()`, `isActiveInternalEmployee()`. |
| `app/Services/Core/DivisionService.php`, `app/Repositories/Core/DivisionRepository.php` | `getAll()`, `copy()`, `all()`, `classifyCodeConflicts()`, transaksi dan klasifikasi konflik. |
| `app/Http/Resources/Core/DivisionResource.php` | `toArray()` mengembalikan ID, company_id, code, name, is_active, company/positions jika dimuat. |
| `app/Http/Controllers/Api/Core/CompanyController.php`, `app/Repositories/Core/CompanyRepository.php`, `app/Http/Resources/Core/CompanyResource.php` | `index()`, `searchCompany()`, `all()`, `toArray()`; daftar Company 10 per halaman, lookup aktif maks. 5 hasil. |
| `app/Http/Controllers/Api/Core/UserController.php`, `app/Http/Resources/Core/UserResource.php`, `app/Http/Resources/Core/EmployeeResource.php` | `getMe()`, `toArray()`; user account_type, relasi employee/supplier, roles, all_permissions, employee.is_active. |

## Kontrak teknis

### API lookup dan filter daftar

- `GET /api/v1/companies/get-all?search=&page=1` mengembalikan `data` dan `meta` Laravel dengan ID, code, name, is_active dan address. Untuk skala 2–3 PT, muat daftar Company dengan paginasi sampai halaman terakhir; opsi filter tabel mencakup Semua Perusahaan serta PT yang masih tercatat, termasuk inaktif. Sumber/tujuan salin hanya opsi aktif. Lookup `GET /api/v1/companies/search?search=...` tetap tersedia untuk CRUD lama; batas 5 hasil membuatnya kurang sesuai sebagai daftar lengkap. Label opsi memakai kode dan nama PT. PT terhapus dikecualikan oleh backend.
- `GET /api/v1/division/get-all` menerima query `search`, `page`, `filter[company_id]`, `filter[is_active]`. Gunakan Axios params dengan encoding yang benar dan verifikasi URL yang dikirim, misalnya `GET /api/v1/division/get-all?filter%5Bcompany_id%5D=1&filter%5Bis_active%5D=1&page=2&search=PUR`. Filter tabel utama berdasarkan PT pilihan (hilangkan filter ketika Semua Perusahaan). Modal selalu mengirim `filter[company_id]=<sumber>` dan `filter[is_active]=1`; hasil server maksimal 10 per halaman.
- Gunakan `data` dan `meta.current_page`, `meta.last_page`, `meta.total`, `meta.from`, `meta.to`. Hindari menebak kelengkapan daftar dari panjang array atau endpoint `division/search` yang dibatasi 5 hasil. DivisionResource list memuat company ringkas; id, code, name, company_id, is_active cukup untuk pemilihan. Relasi positions bila tidak dimuat tidak menghalangi penyalinan.
- API service mempertahankan signature dua argumen `getDivisions(search = '', page = 1)`; usulan argumen ketiga `config = {}` dengan `params` dan `signal`, mengikuti `getCompanies`. Pakai client `api` existing untuk seluruh request.

### API salin dan hasil

`POST /api/v1/division/copy` dengan payload JSON:

```json
{
  "source_company_id": 1,
  "target_company_id": 2,
  "division_ids": [11, 12, 13]
}
```

Kirim hanya tiga field tersebut. ID integer positif, perusahaan berbeda, maksimal 100 divisi unik. Backend memvalidasi kembali perusahaan dan keanggotaan divisi dalam transaksi. Contoh respons HTTP 200:

```json
{
  "message": "Salin divisi selesai.",
  "data": {
    "source_company_id": 1,
    "target_company_id": 2,
    "created_count": 1,
    "skipped_count": 2,
    "created": [
      {
        "source_division_id": 11,
        "id": 45,
        "company_id": 2,
        "code": "PUR",
        "name": "PURCHASING",
        "is_active": true,
        "position_ids": [4, 5]
      }
    ],
    "skipped": [
      {"source_division_id": 12, "code": "FIN", "reason": "already_exists"},
      {"source_division_id": 13, "code": "HRD", "reason": "soft_deleted_conflict"}
    ]
  }
}
```

- Gunakan data hasil dari respons server. Kedua array dapat kosong; jumlah dibuat + dilewati sama dengan jumlah input valid. Kode existing aktif atau inaktif dilewati tanpa perubahan, kode soft-deleted dilewati dengan alasan terpisah. Backend menentukan ekuivalensi kode termasuk collation Unicode MySQL; frontend tidak perlu menyimpulkan konflik sendiri.
- Tampilkan angka berhasil dibuat dan dilewati serta detail kode/nama yang dibuat, jumlah relasi jabatan dari `position_ids.length`, kode yang dilewati dengan label “Kode sudah tersedia” atau “Kode masih digunakan divisi terhapus”. Untuk alasan tak dikenal, tampilkan alasan umum secara aman. Semua skip tetap hasil sukses yang sah.
- Setelah HTTP 200, refresh tabel dengan filter PT tujuan dari snapshot submit, halaman 1, dan search dikosongkan agar hasil dapat ditemukan. Jika refresh gagal, pertahankan bukti sukses dan tampilkan tombol muat ulang tabel; pengiriman ulang salin tidak diperlukan. Modal hasil dapat ditutup atau memulai salin baru dengan form bersih.
- HTTP 422 memakai Laravel `message` dan `errors`. Petakan source_company_id/target_company_id ke field yang sesuai, division_ids ke pilihan keseluruhan, dan division_ids.<index> ke ID dari urutan snapshot payload (termasuk pilihan di halaman lain). Pertahankan input; tampilkan pesan dan sediakan muat ulang daftar sumber/perusahaan untuk koreksi data yang berubah.
- HTTP 409: tampilkan pesan konflik, pertahankan pilihan, muat ulang data, dan izinkan retry eksplisit. HTTP 500: tampilkan kegagalan generik dengan pilihan retry. Timeout/network loss setelah POST dapat berarti hasil belum diketahui; tampilkan kondisi tersebut dan sarankan refresh daftar tujuan sebelum retry pilihan yang sama. Backend idempoten terhadap kode existing, sehingga retry aman. Hindari retry otomatis atas POST atau kesimpulan sukses/rollback dari gangguan jaringan saja.

### Guard UI dan akses

- Aksi salin hanya bagi akun employee internal aktif dan memiliki relasi employee yang valid, role `Super Admin`, atau role `Admin` dengan permission `admin.read`. Gunakan `canManageCompanyMaster(authStore)` yang sudah mencerminkan aturan tersebut. `hasPermission` biasa memberi bypass kepada Admin sehingga guard aksi tetap memerlukan pemeriksaan strict. Tinjau user yang sedang loading, logout, supplier, staff, admin tanpa izin, dan employee inaktif/terhapus.
- Sembunyikan aksi salin dan cegah handler/open/submit ketika guard gagal. Route Division dan CRUD existing dipertahankan. Backend merupakan otoritas akhir; apabila izin berubah saat modal terbuka, respons 403 menutup akses mutasi sesi tersebut, memberi pesan, dan mencegah submit lanjutan. Perubahan auth aktif selama request harus membatalkan penerapan respons ke UI pengguna baru. HTTP 401 ikuti alur auth/login existing. Kegagalan 403/401 tidak menghasilkan toast sukses.

### Alur UI, validasi dan state

1. Tabel Master Division menampilkan filter Perusahaan dan pencarian yang sudah ada. Tombol Salin Divisi berada di sebelah Add Division, tampil untuk role yang diizinkan. Pergantian filter/search kembali ke halaman 1. Pertahankan fungsi edit/hapus serta panggilan refresh existing terhadap filter aktif.
2. Modal menampilkan dua dropdown PT berlabel, sumber dapat dipilih dari filter tabel bila aktif, tujuan harus dipilih eksplisit dan tidak boleh sama. Muat opsi Company aktif saat dibuka; tangani loading, gagal/retry, kosong, dan kondisi hanya satu PT aktif. Gunakan ID untuk value dan key.
3. Setelah memilih sumber, tampilkan kode dan nama divisi aktif dengan checkbox, search dan pagination. Checkbox header hanya memilih item pada halaman yang sedang terlihat; label menyatakan batas tersebut. Jumlah pilihan global terlihat, tersedia ringkasan pilihan dan cara membatalkan pilihan termasuk item di halaman lain. Penyimpanan ID menggunakan struktur unik (mis. Map berdasarkan ID normalisasi), bertahan saat search/page berubah. Mengubah sumber mengosongkan pilihan, error dan pagination; perubahan tujuan valid mempertahankan pilihan sumber.
4. Validasi sebelum konfirmasi dan submit: kedua ID perusahaan aktif yang berbeda; 1–100 ID positif unik berasal dari pilihan sumber saat ini; blok pemilihan ke-101, pesan jelas; tombol submit aktif ketika form lengkap dan tidak sedang loading/submit. Jangan membuang pilihan karena item tidak muncul pada halaman atau hasil pencarian saat ini. Backend tetap memeriksa state terbaru.
5. Ringkasan sebelum kirim menampilkan PT sumber, PT tujuan, total divisi dan informasi bahwa jabatan aktif disalin, konflik kode dilewati, dan hasil merupakan master independen. Tombol konfirmasi eksplisit “Salin N Divisi”. Snapshot payload dan label perusahaan ketika submit; disable penggantian pilihan, sumber/tujuan, dan submit selama request. Cegah double click maupun keyboard submit ganda. Batasi penutupan modal ketika POST sedang berlangsung, dengan indikator proses. Setelah selesai, tampilkan hasil/validasi/gagal dengan kontrol yang dapat dioperasikan kembali.
6. Pisahkan state daftar tabel, lookup Company, daftar sumber modal, submit, dan hasil. Debounce pencarian seperlunya, batalkan GET lama dengan AbortController serta nomor generasi per request; hanya request terbaru untuk konteks, search, page dan sesi modal yang boleh mengubah data/loading/error. Tutup modal atau unmount membatalkan GET, timer dan respons yang usang. Hindari menganggap POST batal di server ketika UI unmount; bila sesi masih relevan, muat ulang data saat pengguna kembali.
7. Loading menampilkan indikator/skeleton dan menghindari pemilihan baris milik source sebelumnya. Empty state membedakan “Pilih perusahaan sumber”, “Tidak ada divisi aktif”, dan hasil search kosong. Error daftar tampil inline dengan retry; tidak dapat berubah menjadi empty/sukses palsu. Setelah sukses, tabel tetap menggunakan data hasil GET aktual tanpa insert optimistis.
8. Desktop: form sumber/tujuan sejajar, daftar pilihan dan hasil memiliki scroll terkontrol. Mobile: dropdown satu kolom, tombol tindakan dapat dijangkau, daftar kode/nama dan ringkasan mudah dibaca tanpa scroll horizontal halaman. Reuse dialog yang mengelola fokus, label/description, Escape ketika idle, focus trap, keyboard dropdown dan checkbox, fokus kembali ke pemicu, serta live status untuk loading/hasil/error. Pada zoom 200%, footer tetap dapat dijangkau dan isi modal dapat discroll.

## Checklist eksekusi frontend

- [x] Periksa baseline API dan UI serta buat catatan perubahan `docs/changes/<tanggal>-core-division-copy-phase-1-frontend.md` dari template repo; konfirmasi endpoint tersedia pada environment integrasi.
- [x] Perluas `getDivisions` dengan query filter serta cancellation, tambahkan `copyDivisions`, dan reuse `getCompanies` untuk daftar opsi PT.
- [x] Tambahkan filter perusahaan, state loading/error/empty dan penjagaan stale response pada daftar Division, dengan CRUD lama tetap berfungsi.
- [x] Implementasikan guard aksi salin menggunakan `canManageCompanyMaster`, modal dengan pilihan perusahaan dan divisi lintas halaman, serta state lokal composable.
- [x] Implementasikan validasi 1–100, deduplikasi ID, ringkasan dan snapshot submit, request tunggal serta penanganan 401/403/422/409/500/network.
- [x] Tampilkan hasil created/skipped dan refresh PT tujuan. Pastikan kegagalan refresh dan retry tidak mengirim POST yang tidak perlu.
- [x] Verifikasi semua interaksi keyboard, label, fokus, scroll, viewport desktop/mobile serta zoom.
- [x] Tambahkan tes frontend dan smoke sesuai skenario di bawah. Jalankan suite, build, dan tes browser menggunakan fixture serta UAT terhadap backend terisolasi.
- [x] Catat hasil aktual dan kendala di catatan perubahan, perbarui checklist plan dan indeks dokumentasi, pisahkan status audit, UAT dan deployment.

## Verifikasi dan kriteria penerimaan

Jalankan dari root frontend setelah implementasi. `npm test` dan `npm run build` telah diverifikasi tersedia pada package.json. Dua nama tes salin divisi adalah target file baru.

```bash
node --test tests/divisionCopy.test.js tests/companyAddress.test.js
npm test
npm run build
node tests/browser/divisionCopy.smoke.mjs
git diff --check
```

Gunakan pola harness Vite + Playwright dari `companyAddress.smoke.mjs` dengan `PLAYWRIGHT_MODULE_PATH` dan `CHROME_EXECUTABLE_PATH` jika diperlukan. Mock API lewat fixture untuk response normal dan error, termasuk delay bersilangan, cek request method/query/payload, jumlah POST, serta page errors. Lakukan smoke pada 1440×960 dan 390×844, serta keyboard dan zoom 200%. Untuk integrasi nyata, jalankan frontend `npm run dev` atau `npm run preview` setelah build dengan instance backend yang sudah memuat endpoint salin. Gunakan data fixture pada database uji yang dimigrasi dan akun sesuai role; catat hasil aktual terpisah dari smoke mock.

| Skenario | Kriteria penerimaan |
| --- | --- |
| Daftar master dan filter | Filter PT mengirim query yang tepat, reset page; search dengan spasi/karakter khusus ter-encode; Add/Edit/Delete tetap berfungsi dan refresh menghormati filter. Lookup Company banyak halaman lengkap, copy hanya PT aktif. |
| Salin sebagian / lintas halaman | PT A memiliki >10 divisi aktif, pilih sebagian dari dua halaman/search, count dan ringkasan tepat; payload hanya ID terpilih unik; PT B menerima ID baru. |
| Validasi | PT sama, PT inaktif, 0 pilihan dan >100 diblokir; batas 100 bisa dikirim. Pilihan tetap saat page/search/tujuan berubah dan reset saat source berubah. |
| Konflik dan hasil | Campuran created, already_exists dan soft_deleted_conflict tampil benar; semua skip tetap sukses; divisi tanpa jabatan valid; data tujuan lama tidak tertimpa. |
| Retry | 422 per-index menunjuk ID snapshot yang tepat termasuk di halaman lain. 409/500/timeout memberi error yang sesuai, input dipertahankan, retry eksplisit; kegagalan refresh pasca-200 tidak mengulang POST. |
| RBAC | Super Admin dan Admin berizin + employee aktif dapat salin lintas PT, staff/supplier/admin tanpa permission/employee inaktif atau tidak tersedia tidak melihat aksi dan handler tidak memanggil POST. 401/403 saat submit ditangani tanpa sukses palsu. |
| Race dan loading | GET lambat dari source/halaman lama tidak menimpa konteks baru atau loading terbaru, modal dibuka kembali bersih, submit ganda menghasilkan tepat satu POST, respon dari sesi auth lama diabaikan. |
| Aksesibilitas dan responsivitas | Tab/Shift+Tab, Enter/Space pada checkbox, fokus dialog, Escape saat idle, fokus kembali, label dan error dapat diakses; desktop/mobile/zoom tidak memotong aksi. |
| Integrasi nyata | Pakai PT A dan B dengan kombinasi divisi aktif/inaktif dan posisi aktif/inaktif; salin sebagian, ulangi dan salin ke PT ketiga jika tersedia. Periksa hasil pada tabel PT tujuan dan lookup Employee/Position; data sumber dan master posisi tetap independen, approval dan dokumen historis tidak ikut tersalin. Uji kasus konflik target, akun terlarang, dan re-fetch setelah salin. |

Fase frontend lulus jika kontrak API, guard, form, hasil, edge case asynchronous, smoke desktop/mobile, tes otomatis dan build terverifikasi. Catat pengujian integrasi nyata beserta kendala jika environment belum siap. Deployment dan UAT pengguna operasional merupakan tahap berikutnya.
