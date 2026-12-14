# Purchasing — Form Pembelian Langsung kembali tampil

## Ringkasan

| Atribut | Nilai |
| --- | --- |
| Tanggal | 2026-12-12 |
| Jenis | Perbaikan |
| Status pekerjaan | Selesai dan terverifikasi lokal |
| Sprint / issue / PR | Belum ditentukan |
| Plan terkait | [Redesign form Pembelian Langsung](2026-11-11-direct-purchase-create-redesign.md) |
| Status rilis | Perubahan lokal |

## Masalah dan dampak

Klik **Buat pembelian** pada rencana `PP-2026-000001` membuka halaman kosong. Chromium mencatat `formErrorSummary is not defined` saat Vue menjalankan composable. Setelah form dapat dimuat, validasi kolom wajib mengungkap error tambahan `showToast is not defined`.

## Tujuan dan kriteria penerimaan

- [x] Form buat terbuka dan menampilkan rencana beserta barangnya.
- [x] Validasi kolom wajib dan konfirmasi pengajuan pembayaran berjalan tanpa error JavaScript.

## Cakupan dan rencana

Reproduksi masalah di Chromium, perbaiki referensi yang belum dideklarasikan, lalu uji alur dari pemuatan rencana sampai dialog konfirmasi.

## Solusi dan keputusan

Inisialisasikan ringkasan validasi dengan `ref('')` dan gunakan helper `showToast` yang sudah tersedia.

## Implementasi

| File | Perubahan |
| --- | --- |
| [useDirectPurchaseForm.js](../../src/composables/purchasing/useDirectPurchaseForm.js) | Deklarasi `formErrorSummary` dan impor `showToast` pada composable yang dipakai oleh form buat dan edit. |

## Verifikasi dan hasil

| Perintah / skenario | Hasil |
| --- | --- |
| Chromium, Super Admin 1, API baca lokal | Rencana `PP-2026-000001` memuat Baut `ITEM-001`. Validasi nama toko dan nomor VA muncul. Dua barang seharga Rp25.000 menghasilkan total Rp50.000. Dialog konfirmasi dibuka dan dibatalkan. Nol permintaan tulis dan nol error JavaScript. |
| `npm test` | 414/414 lulus. |
| `npm run build` | Lulus dengan peringatan Vite untuk ukuran chunk di atas 500 kB. |

## Risiko dan tindak lanjut

- [ ] Verifikasi penyimpanan draft dan pengajuan ke Finance dengan data transaksi uji. Uji Chromium ini berakhir pada dialog konfirmasi.

## Deployment dan pemulihan

Perubahan ada di working tree frontend. Rollback lokal dapat dilakukan dengan mengembalikan deklarasi dan impor pada composable. Perbaikan ini tidak memerlukan migrasi.
