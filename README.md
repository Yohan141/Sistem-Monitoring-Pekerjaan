# Unit Monitoring System — Website V1

Aplikasi web dengan backend Express, database SQLite, login berbasis session, dan validasi Role-Based Access Control (RBAC) di server. Data unit dan riwayat disimpan di database server, bukan di LocalStorage browser.

## 1. Kebutuhan

- Node.js 20 atau lebih baru (disarankan Node.js 22 LTS).
- npm.
- Komputer yang akan menjadi server aplikasi.

## 2. Instalasi di komputer server

1. Extract folder proyek.
2. Buka terminal di folder `unit_monitoring_website_v1`.
3. Jalankan:

   ```bash
   npm install
   ```

4. Salin `.env.example` menjadi `.env`.
5. Edit `.env`, terutama `SESSION_SECRET`, dengan string acak yang panjang. Contoh membuat secret:

   ```bash
   node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
   ```

6. Jalankan server:

   ```bash
   npm start
   ```

7. Buka browser pada komputer server: `http://localhost:3000`.

Database otomatis dibuat pada `data/unit-monitoring.sqlite` ketika server pertama kali dijalankan.

## 3. Akun awal

Akun berikut dibuat otomatis saat database masih kosong. Password awal semua akun adalah `demo123`.

| Username | Role |
|---|---|
| admin | Administrator |
| management | Management |
| unit_entry | Petugas Unit Masuk |
| diva | DIVA |
| op_dismantling | Operator Dismantling |
| sup_dismantling | Supervisor Dismantling |
| op_preparations | Operator Preparations |
| sup_preparations | Supervisor Preparations |
| op_assembly | Operator Assembly |
| sup_assembly | Supervisor Assembly |
| op_final_test | Operator Final Test |
| sup_final_test | Supervisor Final Test |
| op_shipping | Operator Shipping |
| sup_shipping | Supervisor Shipping |
| qc | Quality Check |

**Wajib:** Setelah login pertama, setiap akun demo harus mengganti password melalui tombol **Ubah Password**. Admin dapat membuat akun individual di menu **Manajemen Akun**. Akun baru menggunakan password minimal 10 karakter.

## 4. Workflow yang diimplementasikan

1. Unit Entry membuat data unit. Unit masuk antrean Management.
2. Management menyetujui penerimaan atau mengembalikan data untuk koreksi Unit Entry.
3. DIVA memverifikasi apakah unit siap dibongkar. Jika dikembalikan, unit kembali ke Management.
4. Operator Dismantling mengonfirmasi bahwa unit sudah diterima.
5. QC melakukan QC Before. PASS mengizinkan pengerjaan; temuan membuat HOLD.
6. Operator menyelesaikan pekerjaan dan mengajukan QC After.
7. QC melakukan QC After. PASS mengirim unit ke Supervisor Dismantling.
8. Supervisor menyetujui tahap Dismantling.
9. Preparations mencatat part dengan status Rebuild, Tidak Ada, atau New.
10. QC memeriksa daftar part. Part wajib berstatus Tidak Ada tidak dapat memperoleh QC PASS.
11. Supervisor Preparations menyetujui dan unit masuk Assembly.
12. Assembly, Final Test, dan Shipping memakai pola QC Before → pengerjaan → QC After → Supervisor.
13. Supervisor Shipping menyelesaikan workflow; status unit menjadi Finished.

QC untuk Dismantling, Assembly, Final Test, dan Shipping menggunakan Before/After. Preparations menggunakan verifikasi daftar part oleh QC.

## 5. HOLD dan Rework

- Operator dan QC dapat membuat laporan HOLD pada kondisi yang diizinkan.
- Supervisor divisi aktif memutuskan HOLD.
- HOLD Approved dari laporan Operator / QC Before melanjutkan status yang tersimpan.
- HOLD Approved dari QC After / QC Parts dicatat sebagai persetujuan dengan pengecualian dan unit maju ke tahap berikutnya.
- HOLD Rejected mengembalikan unit ke tahapan sebelumnya dan membuat siklus pekerjaan baru.
- Riwayat inspeksi, HOLD, persetujuan, dan siklus lama tetap tersimpan.

## 6. Akses dari komputer lain di jaringan kantor

1. Pastikan komputer server dan komputer karyawan berada pada jaringan LAN/Wi-Fi kantor yang sama.
2. Cari alamat IPv4 komputer server:
   - Windows: buka Command Prompt, jalankan `ipconfig`.
   - Catat IPv4 Address, misalnya `192.168.1.20`.
3. Jalankan aplikasi dengan `npm start` dan biarkan terminal/server tetap hidup.
4. Dari komputer karyawan, buka `http://192.168.1.20:3000` (ganti dengan IP server sebenarnya).
5. Jika tidak dapat diakses, periksa Windows Firewall dan izinkan koneksi masuk TCP port 3000 pada jaringan privat.

Semua komputer mengakses satu database pada komputer server. Jangan menyalin file database ke masing-masing komputer jika ingin data bersama.

## 7. Keamanan dan batasan V1

- Password disimpan dalam bentuk hash bcrypt.
- Login memakai session cookie HttpOnly dan SameSite=Lax; session disimpan di SQLite.
- Endpoint API memeriksa role dan status di backend.
- Terdapat pembatasan percobaan login.
- Gunakan HTTPS, backup database terjadwal, firewall, serta pengelolaan akun yang benar sebelum penggunaan produksi.
- SQLite cocok untuk instalasi awal dan beban internal ringan hingga menengah. Untuk penggunaan perusahaan berskala lebih besar, rencanakan migrasi PostgreSQL.
- Upload foto bukti QC, notifikasi real-time, export laporan, dan pengaturan checklist QC per model unit belum termasuk V1.
- Server harus tetap menyala agar website dapat diakses komputer lain.

## 8. Backup database

Matikan server, lalu salin file `data/unit-monitoring.sqlite` ke lokasi backup yang aman. Untuk backup saat server berjalan, gunakan mekanisme SQLite backup, jangan menyalin file database WAL secara sembarangan.

## 9. Perintah pengembangan

```bash
npm run dev
```

Perintah tersebut menjalankan Node dalam mode watch. Untuk pemakaian normal gunakan `npm start`.
