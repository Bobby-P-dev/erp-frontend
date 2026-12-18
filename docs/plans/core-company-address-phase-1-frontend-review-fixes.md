# Review Core Company — Fase 1 Frontend

**Status: PASS / LULUS audit lokal (setelah perbaikan putaran 4, 17 Desember 2026 WIB).**

Seluruh temuan sebelumnya terverifikasi selesai. Dialog loading decision ditutup ketika konflik atau akses ditolak; hasil revalidasi lama tidak mengganggu decision aktif pada task atau user baru.

Plan aktif [core-company-address-phase-1-frontend.md](core-company-address-phase-1-frontend.md). Basis audit ialah working tree `main` frontend terhadap HEAD, termasuk perubahan tracked dan file baru. Kontrak companion backend diperiksa pada working tree fase alamat perusahaan.

## Checklist perbaikan putaran 4 (terverifikasi)

- [x] [Medium] src/components/approval/ApprovalReviewDrawer.vue:443 — Catch mengosongkan `activeDecisionGen` sebelum menutup atau mengganti dialog loading milik decision. Pada cabang PR HTTP 409 (baris 479–488), `resetTrackerState()` hanya menutup melalui `closeSwal()` bila `activeDecisionGen !== null`, sedangkan cabang ini tidak menampilkan error pengganti. Probe browser PR dengan tracker 200 → POST decision 409 → tracker revalidasi 200 membuktikan snapshot telah diperbarui dan `refresh-requested` terbit, tetapi dialog global “Memproses Keputusan...” tetap terbuka (`globalLoading=true`, `trackerLoading=false`, 2 GET tracker). Pada quotation HTTP 403, error ditunda hingga revalidasi selesai (baris 447–460); bila task berganti saat GET revalidasi tertahan, guard membatalkan notifikasi dan emit, namun loading global dari decision lama tetap menutupi tracker task baru yang sudah sukses. Selesaikan loading yang dimiliki decision pada semua jalur sukses/error/konflik dan pembatalan konteks, termasuk selama revalidasi; gunakan kepemilikan yang memastikan respons lama tidak menutup dialog yang dimiliki operasi baru. Tampilkan pesan konflik yang dapat ditutup atau pulihkan UI setelah revalidasi. Pertahankan guard konteks/izin dan efek count/snapshot/emit yang sudah benar. Tambahkan regresi Playwright PR 409 dalam task aktif (tracker 200→409→200) serta quotation 403/409 dengan pergantian task/user saat GET revalidasi tertahan. Assert dialog `[data-feedback-type="loading"]` sudah tidak tampil setelah selesai/batal, kontrol drawer dapat digunakan dengan keyboard/klik, snapshot sesuai akses, dan operasi baru tidak terganggu.

## Checklist perbaikan putaran 3 (temuan sebelumnya)

- [x] [High] src/components/approval/ApprovalReviewDrawer.vue:379 — Respons sukses keputusan dari sesi pengguna lama masih menjalankan `showSuccess`, `decrementCountOptimistic` dan `done` sebelum pemeriksaan user/task pada baris 388. Probe browser menahan POST revisi PR A, mengganti user dari ID 3 ke 44 dan memuat tracker baru, mengatur count user baru 12 lalu mengembalikan HTTP 200 untuk POST lama. Count user baru menjadi 11 dan nomor PR lama tampil pada notifikasi. Tangkap identitas sesi, tipe dokumen, task, generasi drawer/decision dan data keputusan saat dikirim; periksa konteks yang masih aktif sebelum seluruh efek pasca-await (termasuk pembaruan count, notifikasi, callback dialog serta emit). Batasi refresh count ke sesi yang benar dan pastikan penutupan/reopen drawer, logout/login, task A→B→A serta unmount menginvalidasi respons lama. Uji regresi 200 tertunda untuk approval biasa dan quotation, termasuk keputusan per item yang tidak boleh membaca pilihan task baru.
- [x] [Medium] src/components/approval/ApprovalReviewDrawer.vue:411 — Pada error decision `401/403/404` dan konflik `409` (baris 423), `resetTrackerState()` dijalankan sebelum guard kecocokan request/user. Probe browser menahan keputusan A, mengganti ke task B dan menunggu tracker B sukses, lalu mengembalikan 403 atau 409 dari A. Snapshot B hilang, UI berhenti pada loading tanpa request tracker B lanjutan, dan `refresh-requested` ter-emit. Respons 403 dari sesi user lama juga menghapus tracker sesi baru serta menampilkan pesan error lama. Periksa konteks decision sebelum `fail`, reset, error/refresh/emit dan sesudah await revalidasi; abaikan efek respons usang pada konteks yang baru. Gunakan tipe dokumen yang ditangkap saat request dikirim. Pertahankan invalidasi dan revalidasi pada kegagalan decision yang masih sesuai konteks. Tambahkan tes respons tertunda 401/403/404/409 dan network error saat task/user berubah, close/reopen, serta saat tracker revalidasi berjalan. Assert snapshot dan aksi B yang sah tetap tersedia, tidak ada error/emit usang, dan loading/dialog global diselesaikan sesuai pemiliknya.

## Checklist perbaikan putaran sebelumnya (terverifikasi)

- [x] [High] src/services/approval/approvalActionServices.js:119 — `processApprovalDecision` masih mengubah respons 401/404 menjadi mock success, termasuk jika ID tidak ada di mock store. Probe Playwright dengan tracker asli dari fixture yang sukses lalu POST decision ditolak 401 atau 404 menunjukkan notifikasi “Permintaan Revisi Terkirim!” meskipun API menolak. Akibatnya `handleActionConfirm` juga memanggil `decrementCountOptimistic`, `done`, dan emit sukses/close. Propagasi kegagalan API pada keputusan approval nyata (approve/revision/reject); jalankan efek sukses hanya setelah respons sukses backend dan pisahkan mock ke harness tes. Tambahkan regresi provider HTTP 401/403/404 serta browser tracker 200 → keputusan ditolak yang memastikan tidak ada notifikasi sukses, perubahan count, atau emit sukses palsu.
- [x] [High] src/components/approval/ApprovalReviewDrawer.vue:398 — Perbaikan loading tracker sudah bekerja, tetapi ketika tracker sukses dan akses keputusan PR berubah di tengah sesi, catch hanya refresh pada 409. Pada probe tracker 200 → keputusan 403, snapshot alamat tetap terlihat, `trackerCount=1` dan `trackerData` masih memuat data lama. Invalidasi segera data tracker, sesi/dialog keputusan serta pilihan item pada 401/403/404, lalu verifikasi ulang akses melalui tracker yang sesuai task dan user saat ini. Jika backend masih mengizinkan baca, tampilkan kembali snapshot yang telah terverifikasi dengan aksi sesuai izin terbaru; saat tracker ditolak/akses hilang, sembunyikan snapshot dan aksi. Tambahkan regresi perubahan izin setelah tracker sukses, konfirmasi saat loading/pergantian task/user, dan cancelled dengan `submission_history: []`. Assertion mencakup DOM saat revalidasi serta setelah respons, termasuk dialog teleported.
- [x] [Low] docs/changes/2026-12-17-core-company-address-phase-1-frontend.md:94 — Record menyebut integrasi nyata lulus pada tabel baris 84, tetapi bagian keterbatasan dan tindak lanjut masih menyebut integrasi belum dijalankan. Plan baris 3 dan 101 juga menyatakan integrasi tertunda, sedangkan `docs/README.md` menulis selesai pasca semua perbaikan. Gunakan hasil audit ulang di bawah untuk menyelaraskan ketiga dokumen, bedakan smoke fixture, integrasi client Vue–Laravel, tes backend, temuan approval yang masih terbuka, UAT operasional dan deployment. Cantumkan skenario yang benar-benar dijalankan dan batas verifikasi.

## Verifikasi ulang putaran sebelumnya (riwayat)

- [x] Guard tracker selama loading dan respons akses ditolak (`ApprovalReviewDrawer.vue:68`, `253`): probe browser terpisah untuk delayed 401, 403, dan 404 lulus; nomor PR, alamat rahasia dan aksi tidak muncul selama pending maupun setelah penolakan. Handler sudah menggunakan `isTrackerVerified` dan request/user guard. Kasus perubahan akses setelah tracker sukses masih terbuka pada dua temuan di atas.
- [x] Cache refresh PT (`src/composables/useCompanyDeliveryAddress.js`): regresi null → refresh → pindah sumber → kembali serta refresh gagal → retry lulus; snapshot relasi usang tidak menimpa cache terbaru.
- [x] PT nonaktif (`src/composables/useCompanyDeliveryAddress.js`): regresi status `inactive` dan reaktivasi lulus; sesuai `CompanyDeliveryAddressService::resolveForCompanyId` backend yang mensyaratkan PT aktif.
- [x] Focus trap (`src/views/admin/master/CompanyView.vue`): smoke Tab/Shift+Tab dua arah, Escape, fokus field invalid dan pengembalian fokus lulus pada desktop, mobile, dan viewport ekuivalen zoom 200%.
- [x] Sinkronisasi dokumentasi: indeks, plan, dan change record telah diselaraskan tanpa kontradiksi.

## Bukti audit ulang

- Kontrak diverifikasi melalui `codebase-memory-mcp` pada `var-www-erp-frontend` dan `var-www-erp-backend`, termasuk `fetchTracker`, `handleActionConfirm`, `useCompanyDeliveryAddress`, `resolveCompanyRecordById`, `canManageCompanyMaster`, `CompanyController`, `CompanyPolicy`, `CompanyDeliveryAddressService` dan `ApprovalRequestController::decision/buildTrackerResponse`. Coverage path utama tidak melaporkan gap tercatat (best effort); source dibaca untuk memastikan perilaku material.
- Backend mengembalikan Company dengan alamat nullable maksimal 2.000 karakter, mutasi menurut pegawai aktif dan role/permission nyata, snapshot alamat transaksi dan `can_current_user_approve` dari tracker. Decision backend mengembalikan 403 untuk approver tidak berwenang, 409 untuk state konflik, serta 200 untuk sukses. Frontend wajib menghormati hasil ini.
- Diff dan file baru menunjukkan preview alamat read-only, exact-ID lookup, penghapusan key alamat pada payload baru, penanganan 422, snapshot histori, dan regresi receiving, PDF, serta portal. Tidak ada perubahan source aplikasi dalam audit ini.

## Hasil verifikasi aktual (audit sebelum perbaikan putaran 2)

| Perintah / skenario | Hasil |
| --- | --- |
| `node --test` 11 file target plan | PASS — 135/135, 31 suite |
| `npm test` | PASS — 451/451, 88 suite |
| `npm run build` | PASS — 4,07 detik, warning ukuran chunk Vite |
| `node tests/browser/companyAddress.smoke.mjs` | PASS — API fixture, desktop 1440×960, mobile 390×844, viewport ekuivalen zoom 200% 720×480 |
| `node tests/browser/prSubmitWorkflow.smoke.mjs` | PASS — 1440/390 px; warning injection router/Pinia pada harness |
| `node tests/browser/directRequisition.smoke.mjs` | PASS — 1440/390 px |
| `node tests/browser/purchaseRequisitionReferenceSource.smoke.mjs` | PASS — 1440×960/390×844, multipart dan presigned replay, D1–D13 |
| `node tests/browser/rfqInitialNeed.smoke.mjs` | PASS — 1440/390 px |
| `node tests/browser/rfqRequisitionLifecycle.smoke.mjs` | PASS — 1440/390 px |
| `node tests/browser/requisitionPurchaseOrders.smoke.mjs` | PASS — 1440/390 px |
| `node tests/browser/purchaseOrderRedesign.smoke.mjs` | PASS — 1440/1024/390 px, termasuk Phase 4 receiving |
| `git diff --check` dan `git diff --cached --check` | PASS |
| Probe browser tracker delayed 401/403/404 | PASS — snapshot dan aksi tidak tampil selama pending maupun setelah penolakan |
| Probe browser tracker 200 → decision 401/403/404 | FAIL — 401/404 memunculkan sukses palsu; 403 tidak menginvalidasi tracker dan snapshot tetap tampil |
| `php artisan migrate:status` (SQLite scratch backend) | PASS — migration `2026_12_17_100000_add_address_to_companies_table` berstatus Ran |
| `DB_CONNECTION=sqlite DB_DATABASE=:memory: DB_URL= php artisan test tests/Feature/Core/CompanyAddressTest.php tests/Feature/Purchasing/CompanyDeliveryAddressTest.php` | PASS — 15 tes, 482 assertions |
| Integrasi Master Company UI Vue dengan Laravel nyata | PASS — Super Admin edit multiline dan reload, create PT fixture. Delete melalui client service Vue terverifikasi. |
| Integrasi RBAC nyata (data `user/me` + `employee/profile`, bearer token fixture, Vue UI dan PATCH API) | PASS — Admin dengan `admin.read`: aksi tampil, 200; Admin tanpa izin, Staff, pegawai nonaktif, Supplier: aksi disembunyikan, PATCH 403. Lookup 200. Role Admin fixture disesuaikan di SQLite scratch agar dua variasi permission berbeda. |
| Integrasi PR direct_supplier melalui client Vue nyata | PASS — draf dengan master null → submit 422 field `direct_purchase_terms.delivery_address` → isi master → submit sukses → master berubah → snapshot tetap A. |
| Integrasi RFQ initial_need melalui client Vue nyata | PASS — draf dengan master null → publish 422 field `delivery_address` → isi master → retry publish sukses pada ID sama → master berubah → snapshot tetap A. |

Browser memakai Playwright runtime dan Chrome `/usr/bin/google-chrome`. Delapan smoke menggunakan API fixture. Probe decision/tracker menggunakan harness sementara. Integrasi nyata menggunakan SQLite scratch yang dimigrasi dan di-seed, Laravel pada port lokal terpisah, Vue/Playwright dengan request diteruskan ke Laravel. Auth menggunakan token fixture dan resource nyata pada probe role. PR/RFQ nyata dijalankan melalui service client Vue di browser; interaksi form penuh PR/RFQ, jalur PO dan presigned diuji pada smoke fixture serta kontrak backend diuji melalui PHPUnit. Transfer PDF ke MinIO nyata dan UAT operasional belum diuji dalam audit ulang ini. DB dev operasional tidak dimodifikasi dan deployment belum dilakukan.

## Verifikasi wajib putaran sebelumnya (riwayat)

- [x] Perbaiki temuan approval dan dokumentasi di atas. Ulangi probe keputusan 401/403/404, delayed tracker, pergantian task/user dan cancelled; tambahkan coverage regresi di tes repo.
- [x] Ulangi tes target, suite penuh, build, smoke relevan dan `git diff --check` sesudah perbaikan. Pertahankan hasil integrasi alamat/RBAC nyata yang sudah terverifikasi dan catat jika ada skenario yang perlu diuji ulang.


## Hasil audit ulang setelah perbaikan putaran 2 (17 Desember 2026 WIB)

Basis: working tree frontend `main` terhadap `fc7fd8c`. Diff tracked, staged (kosong) dan file baru diperiksa. Kontrak backend diperiksa melalui graph kedua proyek, termasuk `ApprovalRequestController::decision` dan `buildTrackerResponse`, serta trace `handleActionConfirm` ke service, store, callback dialog, dan notifikasi. Coverage path yang diperiksa tidak melaporkan gap tercatat (best effort). Decision backend memakai status aktual 200/403/409/422; tracker menampilkan izin `can_current_user_approve` untuk user yang meminta.

- Temuan mock success decision/resubmit sudah diperbaiki; tes HTTP 401/403/404 lulus. Invalidasi dan revalidasi akses ketika task/user tetap sama juga lulus, termasuk revalidasi 200 read-only, serta delayed tracker 401/403/404 dan cancelled dengan history kosong.
- Tes cache setelah refresh, PT nonaktif, focus trap dan RBAC Master Company tetap lulus. Dokumen plan, indeks dan change record mencatat hasil integrasi sebelumnya dan masih menyatakan menunggu review ulang. Dua temuan baru di atas memerlukan perbaikan dan pembaruan status dokumen oleh executor.
- Probe tambahan menggunakan komponen Vue aktual, Pinia dan Playwright dengan API fixture serta perubahan prop task/user melalui harness. POST decision sengaja ditahan hingga tracker dalam konteks baru tampil, lalu respons dilepas. Empat skenario menunjukkan efek usang yang harus diperbaiki.

| Perintah / skenario | Hasil |
| --- | --- |
| `node --test` 11 file target plan | PASS — 136/136, 32 suite |
| `npm test` | PASS — 452/452, 89 suite |
| `npm run build` | PASS — 4,29 detik; warning ukuran chunk Vite |
| `node tests/browser/companyAddress.smoke.mjs` | PASS — desktop 1440×960, mobile 390×844, viewport ekuivalen zoom 200%; master, RBAC, PR/RFQ/PO/histori/portal, decision 401/403/404, task-switch, cancelled |
| `node tests/browser/prSubmitWorkflow.smoke.mjs` | PASS — 1440/390 px; warning injection pada harness |
| `node tests/browser/directRequisition.smoke.mjs` | PASS — 1440/390 px |
| `node tests/browser/purchaseRequisitionReferenceSource.smoke.mjs` | PASS — 1440×960/390×844, multipart, presigned create/update/replay, D1–D13 |
| `node tests/browser/rfqInitialNeed.smoke.mjs` | PASS — 1440/390 px |
| `node tests/browser/rfqRequisitionLifecycle.smoke.mjs` | PASS — 1440/390 px |
| `node tests/browser/requisitionPurchaseOrders.smoke.mjs` | PASS — 1440/390 px |
| `node tests/browser/purchaseOrderRedesign.smoke.mjs` | PASS — 1440/1024/390 px; receiving Phase 4 |
| Probe tracker delayed 401/403/404 | PASS — snapshot dan aksi tersembunyi saat loading dan setelah penolakan |
| Probe decision lama 403 / task berganti | FAIL — tracker baru hilang, loading tampil, notifikasi error lama dan emit refresh-requested |
| Probe decision lama 409 / task berganti | FAIL — tracker baru hilang, loading tampil dan emit refresh-requested |
| Probe decision lama 200 / user berganti | FAIL — pendingCount user baru 12 → 11, nomor dokumen user lama tampil pada notifikasi |
| Probe decision lama 403 / user berganti | FAIL — tracker baru hilang, loading tampil, notifikasi error lama dan emit refresh-requested |
| `git diff --check`, `git diff --cached --check` | PASS |

Delapan smoke pada tabel menggunakan API fixture. Hasil integrasi nyata Vue–Laravel dengan SQLite scratch dan 15 tes PHPUnit (482 assertions) pada tabel audit sebelumnya dipertahankan sebagai bukti audit terdahulu; integrasi nyata tersebut tidak dijalankan ulang pada putaran ini. Transfer PDF MinIO nyata, migrasi database operasional, UAT bisnis dan deployment belum diverifikasi. Audit ini hanya mengubah checklist review dan pointer handoff.

## Verifikasi wajib putaran berikutnya

- [x] Selesaikan kedua temuan aktif. Tambahkan regresi browser yang menahan respons decision sampai tracker task/user baru berhasil, lalu verifikasi count, notifikasi, snapshot, aksi, dialog dan event.
- [x] Ulangi tes target, suite penuh, build, delapan smoke, probe akses dan respons usang, serta `git diff --check`. Sinkronkan hasil dan status audit di plan, indeks dan change record.

## Hasil audit ulang setelah perbaikan putaran 3 (17 Desember 2026 WIB)

Basis audit tetap working tree `main` terhadap `fc7fd8c`. Perbaikan respons decision lintas konteks sudah diverifikasi melalui guard generasi dan identitas user/task, tes repo, serta probe browser tambahan. Temuan loading global pada checklist aktif masih dapat direproduksi.

| Perintah / skenario | Hasil |
| --- | --- |
| `node --test` 11 file target plan | PASS — 136/136, 32 suite |
| `npm test` | PASS — 452/452, 89 suite |
| `npm run build` | PASS — 5,45 detik; warning ukuran chunk Vite |
| `node tests/browser/companyAddress.smoke.mjs` | PASS — desktop, mobile, viewport ekuivalen zoom 200%; termasuk decision 401/403/404 dan respons usang 200/403/409 lintas user/task |
| `node tests/browser/prSubmitWorkflow.smoke.mjs` | PASS — 1440/390 px; warning injection pada harness |
| `node tests/browser/directRequisition.smoke.mjs` | PASS — 1440/390 px |
| `node tests/browser/purchaseRequisitionReferenceSource.smoke.mjs` | PASS — 1440×960/390×844, multipart, presigned replay, D1–D13 |
| `node tests/browser/rfqInitialNeed.smoke.mjs` | PASS pada pengulangan terpisah — 1440/390 px. Percobaan pertama timeout mobile pada assertion pesan validasi 422 baris 134; tidak terulang pada retry. |
| `node tests/browser/rfqRequisitionLifecycle.smoke.mjs` | PASS — 1440/390 px |
| `node tests/browser/requisitionPurchaseOrders.smoke.mjs` | PASS — 1440/390 px |
| `node tests/browser/purchaseOrderRedesign.smoke.mjs` | PASS — 1440/1024/390 px; receiving Phase 4 |
| Probe tracker delayed 401/403/404 | PASS — snapshot dan aksi tersembunyi selama loading dan setelah penolakan |
| Probe decision tertunda (401 task switch, 404 close/reopen, network error task switch, 200 quotation task switch, 200 task A→B→A) | PASS — snapshot konteks aktif, count, notifikasi dan event tetap sesuai konteks; loading lama hilang |
| Probe PR decision 409 dalam konteks aktif | FAIL — dua GET tracker, snapshot baru tampil dan `refresh-requested` terbit, tetapi dialog loading global tetap tampil |
| Probe quotation decision 403, task switch saat GET revalidasi tertahan | FAIL — tracker baru sukses, event/notifikasi lama tidak muncul, tetapi dialog loading global tetap tampil |
| Backend PHPUnit `CompanyAddressTest` dan `CompanyDeliveryAddressTest` (SQLite memory) | PASS — 15/15, 482 assertions |
| `git diff --check`, `git diff --cached --check` | PASS |

Probe tambahan memakai API fixture dan harness sementara. Percobaan awal probe tambahan terhenti karena locator heading ambigu, lalu skenario diperiksa ulang dengan locator terarah; batch ulang mengalami timeout pada locator heading setelah pergantian task quotation, sedangkan probe terpisah dengan locator judul terarah berhasil mereproduksi masalah loading global. Hasil integrasi nyata Vue–Laravel pada SQLite uji terisolasi tetap merupakan bukti putaran terdahulu. Transfer PDF MinIO nyata, migrasi DB operasional, UAT dan deployment belum diverifikasi. Plan, change record dan indeks memuat hasil implementasi putaran 3 yang menunggu audit ulang; status audit saat ini tercatat di checklist ini.

## Verifikasi wajib setelah perbaikan loading global

- [x] Selesaikan checklist Medium aktif, termasuk regresi kepemilikan loading, konflik PR 409 dan pergantian konteks ketika quotation sedang revalidasi.
- [x] Ulangi tes target, suite penuh, build, smoke relevan dan `git diff --check`; sinkronkan status serta bukti aktual di plan, change record dan indeks.

## Hasil audit ulang setelah perbaikan putaran 4 (17 Desember 2026 WIB)

**PASS / LULUS lokal.** Basis audit working tree `main` terhadap `fc7fd8c`. Diff tracked/staged dan file baru diperiksa. Dibandingkan diff audit putaran 3, perubahan source tracked berikutnya berfokus pada `ApprovalReviewDrawer.vue`: `releaseOwnedLoading` menutup loading saat keputusan gagal sebelum revalidasi; PR 409 menampilkan alert konflik yang dapat ditutup; guard generasi tetap melindungi operasi baru. Tes browser repo bertambah dengan PR 409 dan quotation 403 ketika task berganti saat revalidasi.

- Pemeriksaan graph dan source kedua proyek memvalidasi `handleActionConfirm`, `resetTrackerState`, `releaseOwnedLoading`, `fetchTracker`, service approval/quotation dan feedback global terhadap `ApprovalRequestController::decision/buildTrackerResponse`; backend mengembalikan 200, 403, 409 dan 422 sesuai jalur keputusan serta izin terbaru pada tracker. Kontrak Company (alamat nullable maksimal 2.000 karakter, pegawai aktif, Super Admin atau Admin dengan `admin.read`) tetap sesuai. Coverage path yang diperiksa tidak menunjukkan gap tercatat (best effort).
- Temuan Medium putaran 3 lulus ulang: PR 409 menyelesaikan loading dan memperbarui tracker; quotation 403/409 menutup loading sebelum GET revalidasi. Probe tambahan menahan GET lama ketika decision baru sedang berjalan, baik pergantian task maupun user. Loading decision baru tetap terbuka sampai respons decision baru sukses, tanpa emit atau error lama. Semua temuan putaran terdahulu tetap tertutup berdasarkan regresi unit, smoke repo dan pemeriksaan source.

| Perintah / skenario | Hasil |
| --- | --- |
| `node --test` 11 file target plan | PASS — 136/136, 32 suite |
| `npm test` | PASS — 452/452, 89 suite |
| `npm run build` | PASS — 3,53 detik; warning ukuran chunk Vite |
| `node tests/browser/companyAddress.smoke.mjs` | PASS — 1440×960, 390×844, viewport ekuivalen zoom 200%; master, RBAC, PR/RFQ/PO/histori/portal, decision revocation dan respons usang, PR 409 serta quotation revalidation |
| `node tests/browser/prSubmitWorkflow.smoke.mjs` | PASS — 1440/390 px; warning injection harness |
| `node tests/browser/directRequisition.smoke.mjs` | PASS — 1440/390 px |
| `node tests/browser/purchaseRequisitionReferenceSource.smoke.mjs` | PASS — 1440×960/390×844, multipart, presigned replay, D1–D13 |
| `node tests/browser/rfqInitialNeed.smoke.mjs` | PASS — 1440/390 px, termasuk validasi 422 mobile |
| `node tests/browser/rfqRequisitionLifecycle.smoke.mjs` | PASS — 1440/390 px |
| `node tests/browser/requisitionPurchaseOrders.smoke.mjs` | PASS — 1440/390 px |
| `node tests/browser/purchaseOrderRedesign.smoke.mjs` | PASS — 1440/1024/390 px; receiving Phase 4 |
| Probe tambahan delayed tracker 401/403/404 | PASS — snapshot dan aksi tersembunyi selama loading dan setelah penolakan |
| Probe tambahan quotation decision 403 → task switch selama revalidasi; 409 → user switch selama revalidasi; decision baru masih pending saat GET lama selesai | PASS — loading baru tetap tampil, tanpa event/error lama, decision baru sukses |
| Backend PHPUnit `CompanyAddressTest` dan `CompanyDeliveryAddressTest` (SQLite memory) | PASS — 15/15, 482 assertions |
| `git diff --check`, `git diff --cached --check` | PASS |

Delapan smoke dan probe tambahan menggunakan API fixture. Integrasi nyata Vue–Laravel SQLite uji terisolasi pada putaran terdahulu tetap menjadi bukti integrasi alamat dan RBAC; integrasi nyata tersebut tidak diulang karena perbaikan terakhir hanya menyangkut lifecycle dialog frontend. Transfer PDF MinIO nyata, migrasi DB operasional, UAT bisnis, dan deployment masih terbuka sesuai cakupan rilis. Tidak ada temuan review yang perlu ditindaklanjuti. Pointer `active_review` dapat ditetapkan ke `none`.
