---
description: Execute an approved frontend phase plan from docs/plans/ (or docs/plans/.active-handoff) following ERP frontend standards, build/test verification, browser checks, and change records.
---

# Workflow: Run Frontend Phase (`/run-phase [path-plan]`)

Jalankan spesifikasi fase frontend yang ditulis Codex di `docs/plans/` secara terstruktur, minimal diff, dan terverifikasi nyata.

## Langkah Eksekusi

1. **Tentukan & Baca Plan Target**
   - Jika `/run-phase` dipanggil dengan argumen path, baca file plan tersebut di `docs/plans/`.
   - Jika dipanggil **tanpa argumen file**, baca `docs/plans/.active-handoff` dan ambil nilai `active_plan`. Jika file pointer tidak ada atau `active_plan` kosong/`none`, berhenti dan minta klarifikasi user.
   - Pahami seluruh bagian plan: *Problem & Goal*, *In-Scope / Out-of-Scope*, *Target Symbols & Files*, *Technical Contract* (kontrak API, RBAC, validasi/state, UX desktop/mobile, edge case), *Execution Checklist*, dan *Verification & Acceptance Criteria*.

2. **Petakan Simbol & Cek Kontrak API Lintas-Repo**
   - Verifikasi simbol, komponen, service, store, dan file target melalui `codebase-memory-mcp` dengan `"project": "var-www-erp-frontend"` (`search_graph`, `trace_path`, `get_code_snippet`) sebelum membaca potongan baris tertarget (`start_line`–`end_line`).
   - Setiap kali plan menyentuh integrasi API (endpoint, filter, payload, validasi, status HTTP, resource, atau izin), verifikasi kontrak aktual pada `"project": "var-www-erp-backend"` via `codebase-memory-mcp`.
   - **Berhenti dan laporkan ke user sebelum mengedit kode** apabila ditemukan konflik besar terhadap codebase frontend aktual atau kontrak backend yang tidak terantisipasi di plan.

3. **Rujuk Spesialis Frontend yang Relevan**
   - Sesuaikan acuan/delegasi dengan spesialis di `.agents/agents/` sesuai cakupan fase (tanpa mengubah isi `.agents/agents/`):
     - `atelier-ui` (serta `humancraft-ui` bila tersedia) — kualitas visual, komposisi, dan interaksi antarmuka
     - `erp-ui-ux-specialist` — struktur halaman ERP, tabel, detail, filter, status loading/kosong/error, responsivitas
     - `frontend-architect` — batas fitur, kepemilikan komponen, routing, dan state
     - `frontend-implementer` — implementasi halaman, komponen, modal, composable, dan service
     - `api-integration-specialist` — integrasi endpoint Laravel, paginasi, error contract, enum
     - `frontend-form-specialist` — form kompleks, validasi desimal/kuantitas, repeater, pemetaan error `422`
     - `frontend-access-control-reviewer` — guard rute, visibilitas aksi, isolasi perusahaan/portal
     - `frontend-test-reviewer` — desain tes regresi dan pemeriksaan edge case

4. **Eksekusi Execution Checklist**
   - Kerjakan item checklist pada file plan secara bertahap dan berurutan dengan perubahan minimal diff (`SEARCH-REPLACE`).
   - Delegasi sub-agent paralel hanya diperbolehkan jika daftar file target antar tugas benar-benar terpisah dan tidak saling bertabrakan.
   - Pastikan validasi form, guard respons usang (`AbortController`/sequence), RBAC/visibilitas aksi, dan perilaku desktop/mobile sesuai *Technical Contract*.
   - Ubah `- [ ]` menjadi `- [x]` pada file plan di `docs/plans/` setiap item selesai diimplementasikan.

5. **Jalankan Verifikasi Nyata (`package.json`) & Browser Check**
   - Jalankan perintah verifikasi nyata sesuai `package.json`:
     - `npm test` (atau tes terfokus `node --test tests/...` ditambah suite lengkap `npm test`)
     - `npm run build`
     - Script `lint` / `typecheck` jika tersedia di `package.json`
     - Smoke Playwright terkait jika disyaratkan plan, serta `git diff --check`
   - Jika dev server sedang aktif dan ada perubahan tampilan atau alur UI, jalankan verifikasi lewat **Browser Subagent** (desktop & mobile bila relevan) untuk memastikan alur berfungsi, **0 console error**, dan **0 network `4xx`/`5xx` tak terduga**.
   - Dilarang mengakali validasi, melemahkan guard akses/state, atau menghapus/melewati tes yang valid agar pemeriksaan hijau.

6. **Perbarui Dokumentasi Perubahan**
   - Jika repo memiliki struktur dokumentasi `docs/changes/` dan `docs/README.md`, buat atau perbarui catatan di `docs/changes/` mengikuti template `docs/templates/change-record.md` (masalah, rencana, implementasi, perintah & hasil verifikasi aktual, batasan, tindak lanjut).
   - Perbarui `docs/README.md` serta status fase pada file plan di `docs/plans/`.

7. **Laporan Penutup Singkat**
   - Laporkan secara ringkas:
     - File yang dibuat/diubah.
     - Ringkasan kesesuaian kontrak API terhadap `erp-backend` (atau nyatakan tidak ada perubahan integrasi API).
     - Perintah verifikasi nyata yang dijalankan beserta hasil aktualnya (unit test, build, smoke/browser check — bedakan jelas API simulasi vs backend nyata).
     - Status eksplisit: **implemented & tested locally, belum deployed** (serta pemeriksaan yang masih tertunda jika ada).
