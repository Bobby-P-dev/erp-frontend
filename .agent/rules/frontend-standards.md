---
trigger: always_on
---

# ERP Frontend Execution Standards (Antigravity Executor)

Aturan permanen ini melengkapi `AGENTS.md` untuk peran **Role B: Executor (Antigravity)** pada repository `erp-frontend` (Vue 3 + Vite + Pinia + Vue Router + Tailwind CSS v4 + shadcn-vue — Purchasing, Warehouse, Inventory, Supplier Portal).

## 1. Navigasi Codebase & Efisiensi Konteks
- Selalu gunakan `codebase-memory-mcp` dengan `"project": "var-www-erp-frontend"` (`search_graph`, `trace_path`, `get_code_snippet`, `get_architecture`) sebelum membaca file sumber.
- Baca hanya rentang baris tertarget (`start_line`–`end_line`) setelah lokasi simbol terkonfirmasi; hindari pembacaan file penuh (`read_file` utuh) atau pencarian `grep` luas.

## 2. Verifikasi Kontrak API Lintas-Repo (Cross-Repo)
- Setiap kali menyentuh integrasi API (endpoint, query filter, paginasi, payload create/update/action, pemetaan error validasi `422`, kode konflik `409`, izin `403`/`404`, enum, atau struktur respons), wajib verifikasi kontrak aktual pada `"project": "var-www-erp-backend"` via `codebase-memory-mcp` (Route, Controller, FormRequest, JSON Resource, Policy).
- Dilarang menebak nama field, struktur respons, atau aturan izin backend. Jika ditemukan ketidaksesuaian kontrak yang tidak tercakup di plan, hentikan eksekusi dan laporkan ke user sebelum memaksakan workaround.

## 3. Disiplin Diff, Ruang Lingkup & Spesialis Frontend
- Terapkan perubahan kode secara minimal diff (`SEARCH-REPLACE` / edit tertarget); jangan menulis ulang file utuh atau melakukan refactor di luar cakupan.
- Patuhi ketat batasan `In-Scope` dan `Out-of-Scope` pada file plan atau review di `docs/plans/`.
- Rujuk spesialis frontend & UI yang relevan di `.agents/agents/` sesuai jenis pekerjaan (jangan mengubah atau menghapus isi `.agents/agents/`):
  - `atelier-ui` (serta `humancraft-ui` bila tersedia di lingkungan) — kualitas visual, tata letak editorial/taktil, dan interaksi UI presisi
  - `erp-ui-ux-specialist` — struktur halaman ERP, hierarki tabel/form/detail, status loading/empty/error, dan responsivitas desktop/mobile
  - `frontend-architect` — batas fitur, kepemilikan komponen, state management, dan routing
  - `frontend-implementer` — implementasi komponen, halaman, dialog, service, dan konvensi proyek
  - `api-integration-specialist` — kontrak API Laravel, paginasi, filter, penanganan error & server state
  - `frontend-form-specialist` — form kompleks, repeater/baris dinamis, validasi desimal/kuantitas, dan pemetaan error `422`
  - `frontend-access-control-reviewer` — guard rute, visibilitas aksi berbasis `can_*`/izin, dan isolasi portal/perusahaan
  - `frontend-test-reviewer` — cakupan tes regresi dan verifikasi alur UI

## 4. Kualitas UI, Keamanan Akses & Ketahanan State
- Pastikan perpindahan perusahaan, filter, tab, atau dokumen menginvalidasi respons lama (`AbortController` / sequence guard) agar data usang tidak menimpa konteks aktif.
- Pertahankan mekanisme idempotensi, kunci submit/replay, pemetaan validasi backend, aksesibilitas keyboard, dan tata letak responsif desktop (`1440×960`) maupun mobile (`390×844`).
- Gunakan izin dan flag `can_*` dari backend untuk visibilitas aksi serta guard rute tanpa mengasumsikan bypass akses.

## 5. Dokumentasi Perubahan
- Untuk setiap fitur, perbaikan, atau inkremen fase, buat atau perbarui catatan implementasi di `docs/changes/` mengikuti struktur `docs/templates/change-record.md`.
- Perbarui `docs/README.md` serta status dan checklist (`- [ ]` → `- [x]`) pada dokumen terkait di `docs/plans/`.

## 6. Verifikasi Nyata, Browser Check & Pelaporan Jujur
- Wajib jalankan verifikasi nyata sesuai script pada `package.json` (`npm test` dan `npm run build`, serta script lint/typecheck jika tersedia di `package.json`, ditambah tes terfokus/smoke relevan dan `git diff --check`) sebelum menyatakan pekerjaan selesai.
- Jika dev server aktif dan ada perubahan tampilan atau alur UI, wajib uji lewat **Browser Subagent** untuk memverifikasi interaksi nyata, memastikan tidak ada console error, dan memastikan tidak ada respons network `4xx`/`5xx` tak terduga.
- Dilarang mengklaim pemeriksaan atau pengujian yang tidak benar-benar dijalankan. Selalu bedakan status **implemented & tested locally** (termasuk mode API simulasi vs backend nyata) dari **deployed**; jangan commit, push, atau deploy tanpa instruksi eksplisit user.
