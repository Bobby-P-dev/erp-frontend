---
description: Fix Codex review findings from docs/plans/*-review-fixes.md (or docs/plans/.active-handoff) in High-to-Low priority order with build/test/browser verification and updated change records.
---

# Workflow: Fix Review Findings (`/fix-review [path-review-file]`)

Perbaiki temuan audit/review Codex pada `docs/plans/` secara tuntas pada akar masalah dengan minimal diff dan verifikasi regresi nyata.

## Langkah Eksekusi

1. **Tentukan & Baca File Review beserta Plan Pasangannya**
   - Jika `/fix-review` dipanggil dengan argumen path, baca file review tersebut di `docs/plans/`.
   - Jika dipanggil **tanpa argumen file**, baca `docs/plans/.active-handoff` dan ambil nilai `active_review` (serta `active_plan` sebagai konteks pasangan). Jika `active_review` tidak ada, kosong, atau `none`, berhenti dan laporkan ke user bahwa tidak ada review aktif.
   - Baca juga file plan fase pasangannya agar kontrak teknis dan batasan ruang lingkup tetap terjaga.

2. **Periksa Konteks Kode Tertarget via MCP**
   - Telusuri simbol, jalur pemanggilan, dan lokasi kode terkait melalui `codebase-memory-mcp` dengan `"project": "var-www-erp-frontend"` sebelum membaca rentang baris tertarget (`start_line`–`end_line`).
   - Jika temuan menyangkut endpoint, query, payload, status HTTP, validasi, atau izin API, verifikasi kontrak aktual pada `"project": "var-www-erp-backend"` via `codebase-memory-mcp`.

3. **Perbaiki Temuan Berurutan: High → Medium → Low**
   - Tangani temuan mulai dari prioritas `High`, lalu `Medium`, kemudian `Low` langsung pada akar masalahnya dengan perubahan minimal diff (`SEARCH-REPLACE`).
   - Rujuk spesialis frontend yang relevan di `.agents/agents/` sesuai kategori temuan (misalnya `atelier-ui` / `erp-ui-ux-specialist` untuk UI/UX & responsivitas, `frontend-access-control-reviewer` untuk izin/guard rute, `api-integration-specialist` untuk kontrak API & error handling, `frontend-form-specialist` untuk validasi form, `frontend-test-reviewer` untuk regresi, `frontend-architect` / `frontend-implementer` untuk struktur & implementasi). Jangan mengubah isi `.agents/agents/`.
   - Tambahkan atau perkuat tes regresi (unit test dan/atau smoke test) untuk setiap temuan yang diperbaiki agar celah tidak berulang.

4. **Perbarui Checklist File Review**
   - Ubah `- [ ]` menjadi `- [x]` pada setiap item temuan yang telah selesai diperbaiki di file review (`docs/plans/*-review-fixes.md`).

5. **Verifikasi Ulang Build, Tes & Browser**
   - Jalankan ulang verifikasi nyata sesuai `package.json`: `npm test` (dan tes terfokus yang ditambahkan), `npm run build`, script lint/typecheck bila ada di `package.json`, smoke Playwright terdampak jika relevan, serta `git diff --check`.
   - Jika dev server aktif dan perbaikan menyentuh tampilan atau alur UI, verifikasi ulang lewat **Browser Subagent** untuk memastikan masalah tertutup, **0 console error**, dan **0 network `4xx`/`5xx` tak terduga**.
   - Perbarui catatan implementasi & hasil verifikasi aktual di `docs/changes/` (mengikuti `docs/templates/change-record.md`) serta perbarui `docs/README.md` (dan status plan pasangan di `docs/plans/` bila status berubah).

6. **Ringkasan Penutup**
   - Sampaikan ringkasan perbaikan per item berurutan `High` → `Medium` → `Low` beserta file yang diubah, perintah verifikasi nyata dan hasil aktualnya (unit test, build, browser check), serta status eksplisit (**implemented & tested locally, belum deployed**).
