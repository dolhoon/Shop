# Toko Ujang

Aplikasi kasir dan manajemen inventaris untuk Toko Ujang berbasis Vite, JavaScript, dan Supabase.

## Persyaratan

- Node.js 20 LTS atau lebih baru
- npm
- Supabase project

## Instalasi

```sh
npm install
cp .env.example .env.local
npm run dev
```

Di Windows PowerShell, gunakan `Copy-Item .env.example .env.local`.

Isi `.env.local`:

```dotenv
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your_publishable_key
```

Gunakan publishable/anon key untuk frontend. Nilai `VITE_*` akan ikut masuk ke bundle browser; publishable/anon key memang dapat dilihat publik dan hanya aman jika RLS serta permission database sudah benar. Jangan memasukkan `SUPABASE_SERVICE_ROLE_KEY`, secret key, atau credential administratif ke variabel `VITE_*` atau frontend. Jangan commit `.env.local`.

## Migrasi database

Migration tersedia di `supabase/migrations/` dan dijalankan berurutan:

1. `001_inventory_core.sql`
2. `002_auth_and_rls.sql`
3. `003_storage.sql`
4. `004_atomic_inventory_functions.sql`
5. `005_category_delete.sql` (produk kategori delete aman; jalankan migration tambahan ini)
6. `006_units_pricing_purchasing.sql` (satuan per produk, harga per satuan, pemasok, dan pembelian)
7. `007_pos_sales.sql` (diskon, snapshot penjualan, dan pembayaran)
8. `008_reporting_analytics.sql` (dashboard, laporan, dan pembatasan akses harga modal)
9. `009_store_preferences.sql` (preferensi toko, receipt, shortcut harga, dan akses logo)
10. `010_receipt_footer.sql` (menambahkan kolom footer struk yang terlewat pada migration 009)
11. `011_safe_stock_adjustment.sql` (RPC penyesuaian stok dengan hasil tanpa data harga pokok)
12. `012_internal_usage_movement_type.sql` (menambahkan jenis pergerakan barang yang dipakai sendiri)
13. `013_debt_usage_and_stock_units.sql` (utang/piutang, pembelian dan penjualan kredit, pemakaian sendiri, koreksi stok per satuan, dan ringkasan laporan)

Jalankan semua file dari Supabase Dashboard:

1. Buka **SQL Editor**.
2. Jalankan hanya migration yang belum diterapkan, satu file per eksekusi dan berurutan.
3. Untuk pengaturan Phase 7, jalankan `009_store_preferences.sql` setelah `008_reporting_analytics.sql` berhasil. Jika `009` sudah terlanjur dijalankan, jalankan `010_receipt_footer.sql` setelahnya.
4. Jalankan `011_safe_stock_adjustment.sql` setelah migration sebelumnya untuk mengaktifkan halaman penyesuaian stok.
5. Periksa pesan error sebelum melanjutkan; jangan jalankan ulang migration yang sudah tercatat.
6. Untuk Phase 9, jalankan `012_internal_usage_movement_type.sql` lalu `013_debt_usage_and_stock_units.sql` satu per satu setelah migration `001`–`011` selesai.

Jalankan migration dari Supabase Dashboard satu per satu setelah membaca isinya. Perintah `supabase db push` menerapkan semua migration yang tertunda dan tidak digunakan oleh alur manual project ini.

Migration menyiapkan tabel produk, kategori, pemasok, pembelian, penjualan, batch, pergerakan stok, profil, pengaturan toko, RLS, Storage bucket, dan fungsi atomik.

Migration `012`–`013` belum dijalankan otomatis oleh aplikasi. Jalankan manual melalui SQL Editor Supabase hanya jika migration sebelumnya sudah tercatat berhasil. Migration ini mempertahankan transaksi lama; data pembelian lama diberi status `unknown`, karena aplikasi tidak dapat memastikan apakah pembayaran lamanya sudah diterima. Utang/piutang pribadi tidak masuk ke ringkasan keuangan toko.

Phase 9 menambahkan RPC yang aman untuk mencatat pembayaran sebagian/pelunasan, penjualan dan pembelian kredit, pemakaian sendiri dengan pengurangan stok serta snapshot HPP, dan penyesuaian stok menggunakan satuan produk yang telah dikonfigurasi. Akses catatan utang/piutang dan laporan keuangan dibatasi Owner; Staff tetap hanya dapat melihat riwayat operasional pemakaian tanpa nilai modal. Tinjau kedua migration sebelum menjalankannya di proyek Supabase.

Penjualan lama dengan metode `credit` tidak otomatis dimasukkan sebagai saldo piutang karena migration sebelumnya tidak menyimpan riwayat pembayaran piutang; Dashboard dan Laporan menandainya sebagai kredit lama yang perlu dicocokkan, dengan nilai transaksi yang bukan saldo terverifikasi. Pergerakan stok lama diisi dengan satuan dasar, atau dengan snapshot transaksi jika detail lama dapat dicocokkan secara unik.

## Storage gambar produk

Migration `003_storage.sql` membuat bucket public `product-images` untuk tampilan gambar. Upload dibatasi:

- Format: JPEG, PNG, WebP
- Ukuran maksimum: 5 MB
- Path: `products/{product_id}/{filename}`

Upload dan perubahan diizinkan untuk pengguna terautentikasi yang memiliki profil aktif. Penghapusan gambar dibatasi owner. Storage policies juga memerlukan folder pertama `products`.

Jika migrasi Storage tidak memiliki izin, buat bucket dari Supabase Dashboard:

1. Buka **Storage**.
2. Buat bucket `product-images`.
3. Aktifkan public access.
4. Atur format yang diizinkan dan batas ukuran 5 MB.
5. Jalankan kembali policy pada `003_storage.sql`.

## Owner awal

Pendaftaran publik tidak tersedia. Buat Owner awal melalui Supabase Dashboard:

1. Buka **Authentication > Users**.
2. Klik **Add user** dan buat email serta password.
3. Catat UUID pengguna dari kolom ID.
4. Pastikan migration `001` dan `002` sudah dijalankan.
5. Jalankan fungsi bootstrap berikut di **SQL Editor** sebagai administrator proyek:

```sql
select public.provision_initial_owner('UUID_PENGGUNA_AUTH');
```

Fungsi ini hanya berhasil jika belum ada Owner. Profil dibuat oleh trigger `on_auth_user_created` sebagai `staff`; perubahan role selanjutnya wajib melalui `update_user_role` dari sesi Owner terautentikasi.

Jangan memasukkan password atau akun default ke source code.

## Akun staff

Setelah migration `009_store_preferences.sql` dijalankan, deploy fungsi Supabase Edge Function:

```sh
npx supabase functions deploy manage-users
```

Pastikan Auth email provider/SMTP siap mengirim undangan. Fungsi memverifikasi JWT dan role Owner; daftar pengguna, undangan, dan aktivasi memakai Supabase Auth Admin API hanya di sisi server. Perubahan role tetap melewati RPC `update_user_role`, termasuk proteksi Owner terakhir. Akun Owner tidak dapat dinonaktifkan dari halaman ini.

`SUPABASE_SERVICE_ROLE_KEY` hanya digunakan sebagai secret runtime Edge Function. Jangan menaruhnya di `VITE_*`, frontend, GitHub Pages secrets yang dipublikasikan ke bundle, atau repository.

## Pengembangan

```sh
npm run dev
npm run build
npm run preview
```

## GitHub Pages

Workflow GitHub Actions membangun Vite dengan base path yang diambil otomatis dari nama repository. Untuk repository project biasa, URL-nya berbentuk `https://<username>.github.io/<nama-repository>/`; repository user site `<username>.github.io` menggunakan root `/`.

Siapkan deployment:

1. Pastikan workflow `.github/workflows/deploy.yml` ikut tersimpan di repository.
2. Pada GitHub, buka **Settings > Pages**, lalu pilih **GitHub Actions** sebagai sumber deployment.
3. Buka **Settings > Secrets and variables > Actions** dan tambahkan repository secrets:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
4. Push perubahan ke branch `main`. Workflow akan build dan deploy; URL publik tampil di **Actions > Deploy GitHub Pages**.
5. Di Supabase, buka **Authentication > URL Configuration** dan masukkan URL GitHub Pages sebagai **Site URL** serta ke **Redirect URLs**.

Jangan tambahkan `SUPABASE_SERVICE_ROLE_KEY` ke workflow frontend. Anon/publishable key akan terlihat di JavaScript hasil build; keamanannya bergantung pada RLS, bukan kerahasiaan key.

## Phase 4: pemasok, pembelian, dan satuan

Jalankan `006_units_pricing_purchasing.sql` secara manual di Supabase SQL Editor setelah migration `001`–`005` berhasil. Jangan jalankan ulang migration yang sudah tercatat di Supabase. Migration ini mempertahankan signature RPC `record_purchase(uuid, text, jsonb)` dan `record_sale(text, text, jsonb)`, serta menambahkan snapshot satuan dan faktor konversi pada detail transaksi.

- Setiap produk memiliki satu satuan dasar dan faktor konversi satuan tambahan yang berlaku hanya untuk produk tersebut.
- Kuantitas stok dan batch disimpan dalam satuan dasar dengan presisi enam desimal.
- Owner mengatur satuan, harga tiap satuan, target markup/margin, pemasok, dan pembelian.
- Pembelian memanggil `record_purchase`; setiap elemen `p_items` dapat berisi `product_id`, `unit_id`, `quantity`, `purchase_price` per satuan transaksi, `purchase_date`, `expiration_date`, dan `batch_number`. Faktor konversi serta harga satuan diambil dari database, bukan dipercaya dari browser.
- Penjualan tetap memanggil `record_sale`; `unit_id` opsional pada tiap item. Jika tidak diberikan, RPC memakai satuan dasar. Harga jual selalu diambil dari harga satuan tersimpan.
- Perubahan satuan/harga lewat RPC Owner `save_product_pricing(uuid, text, boolean, text, numeric, jsonb)`. Target default memakai `update_profit_defaults(text, numeric)`.
- Harga jual transaksi dan modal tersimpan sebagai snapshot. Perubahan konfigurasi satuan tidak mengubah detail transaksi yang sudah tersimpan.
- Pemasok diarsipkan, bukan dihapus; histori pembelian tetap tersimpan.

Target rekomendasi harga tidak menimpa harga jual secara otomatis ketika modal berubah. Owner perlu memilih **Pakai saran** bila memang ingin menerapkan rekomendasi. Margin harus kurang dari 100%.

Modul pembelian dan pemasok di frontend hanya terlihat bagi Owner; fungsi database tetap memeriksa role. Belum ada laporan laba bersih karena biaya operasional belum dicatat. Nilai laba dari transaksi adalah gross profit berdasarkan snapshot harga, bukan net profit.

## Phase 7: pengaturan toko dan input angka

Setelah migration `001`–`008` tersedia, jalankan `009_store_preferences.sql` secara manual di Supabase SQL Editor. Migration ini menambah preferensi receipt/operasional, shortcut harga, kebijakan upload logo Owner, serta RPC dengan pemeriksaan role. Logo disimpan pada bucket public `product-images` di folder `store-logo/`; kebijakan tulis untuk folder tersebut dibatasi ke Owner.

Pengaturan receipt berlaku untuk struk berikutnya; migration tidak menulis ulang transaksi lama. Format tampilan angka ditetapkan ke Indonesia (`1.234,5`) sesuai standar aplikasi, dan zona waktu laporan tetap `Asia/Jakarta`. Presisi nilai database maupun perhitungan transaksi tidak diubah oleh formatter.
