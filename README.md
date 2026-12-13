# CourtControl

CourtControl adalah aplikasi manajemen turnamen bulu tangkis untuk panitia, wasit, monitor lapangan, dan penonton. Aplikasi menangani alur dari komunitas dan pendaftaran hingga jadwal, skor langsung, klasemen, bagan, dan hasil akhir.

## Fitur utama

- **Komunitas dan akses** — setiap turnamen berada di dalam komunitas. Peran anggota mencakup owner, admin, dan member; penugasan wasit juga dapat dibatasi per turnamen, kategori, atau lapangan.
- **Manajemen turnamen** — buat turnamen, kategori tunggal/ganda/beregu, lapangan, pemain, klub, tim, konfigurasi skor, grup, dan bagan sistem gugur.
- **Pendaftaran dan peserta** — kelola pendaftaran manual, pemain dari direktori bersama, pasangan, roster tim beregu, serta sinkronisasi TMS bila integrasi diaktifkan.
- **Jadwal dan operasional** — buat jadwal dari aplikasi atau impor jadwal PBSI/Tournament Planner, panggil pertandingan ke lapangan, dan ekspor hasil.
- **Wasit** — halaman `/scorer` menyimpan pilihan lapangan perangkat, mendukung pencatatan poin cepat, pembatalan poin, koreksi servis, walkover, retirement, dan sinkronisasi saat koneksi kembali tersedia.
- **Live score publik** — halaman `/tournaments` menampilkan jadwal, pencarian pemain/tim/kategori, filter status, skor langsung, pemain yang sedang servis, hasil, klasemen, serta bagan.
- **Monitor lapangan** — alamat `/monitor` membuka versi TV yang ringan, untuk satu lapangan atau semua lapangan aktif dalam satu layar; versi React ada di `/monitor/modern`. Satu pertandingan memakai layar penuh; dua hingga empat pertandingan ditampilkan sebagai grid.
- **Realtime** — skor dan perubahan pertandingan disiarkan melalui Socket.IO setelah transaksi database berhasil. Klien menyamakan data memakai nomor revisi agar pembaruan lama tidak menimpa skor terbaru.

## Arsitektur

```text
Next.js web  ──┐
               ├── Express API ── Application services ── Domain engine
Scorer / monitor ┘                    │                         │
                                      ├── PostgreSQL / Drizzle   └── aturan turnamen murni
                                      └── Socket.IO
```

Aturan skor, klasemen, kualifikasi, dan bagan berada di `packages/domain`. UI dan API tidak menghitung hasil turnamen sendiri. PostgreSQL tetap menjadi sumber data utama; Socket.IO hanya menyebarkan pembaruan setelah data tersimpan.

## Teknologi

| Bagian | Teknologi |
| --- | --- |
| Web | Next.js 16, React 19, TypeScript, Tailwind CSS |
| API | Express 5, TypeScript, Socket.IO |
| Data | PostgreSQL 17, Drizzle ORM |
| Kontrak | Zod dan TypeScript bersama |
| Pengujian | Vitest dan Testing Library |
| Lokal | Docker Compose untuk PostgreSQL |

## Menjalankan secara lokal

Prasyarat: Node.js 20+, npm, Docker Desktop, dan port `3000`, `3005`, serta `5436` tersedia.

```powershell
git clone <repository-url>
cd tournament-badminton-management
npm install
Copy-Item .env.example .env
npm run db:up
npm run db:migrate
```

Jalankan API dan web pada dua terminal berbeda.

```powershell
# Terminal 1
npm run dev --workspace @tournament/api

# Terminal 2
npm run dev --workspace @tournament/web
```

Buka aplikasi web di `http://localhost:3005`. API berjalan di `http://localhost:3000` sesuai nilai bawaan `.env.example`.

Untuk data contoh turnamen, jalankan:

```powershell
npm run db:seed
```

Untuk membuat akun owner pengembangan, jalankan berikut dan gunakan email serta kata sandi yang dicetak oleh perintah tersebut:

```powershell
npm run db:seed:admin
```

Perintah seed aman dijalankan kembali. Seed turnamen hanya menambahkan data contoh bila belum ada, sementara seed owner memperbarui kata sandi akun pengembangan bila emailnya sudah ada.

## Rute aplikasi

| Rute | Tujuan |
| --- | --- |
| `/register` dan `/communities` | Membuat akun, komunitas, dan mengelola anggota |
| `/admin` | Operasional panitia: turnamen, kategori, peserta, jadwal, lapangan, pertandingan, hasil |
| `/admin/schedule-import` | Impor jadwal PBSI/Tournament Planner |
| `/admin/call-desk` | Meja panggil pertandingan ke lapangan |
| `/scorer` | Perangkat wasit untuk lapangan yang dipilih |
| `/monitor` | Monitor satu atau semua lapangan (versi TV) |
| `/monitor/modern` | Monitor satu lapangan atau semua lapangan aktif |
| `/tournaments` | Tampilan publik untuk jadwal dan live score |

## Konfigurasi lingkungan

`.env.example` berisi seluruh variabel yang diperlukan. Yang paling sering diubah saat pengembangan adalah:

| Variabel | Kegunaan |
| --- | --- |
| `DATABASE_URL` | Koneksi PostgreSQL utama |
| `TEST_DATABASE_URL` | Koneksi database integrasi terpisah |
| `API_PORT` | Port API, bawaan `3000` |
| `API_ORIGIN` | Asal API yang dipanggil Next.js pada render server |
| `NEXT_PUBLIC_SOCKET_URL` | Alamat Socket.IO di browser |
| `JWT_SECRET` | Rahasia token; ganti dengan nilai acak minimal 32 karakter |
| `TMS_API_BASE_URL` dan `TMS_API_PASSKEY` | Integrasi TMS opsional |
| `NEXT_PUBLIC_PUBLIC_LIVE` | Isi `polling` bila penonton publik tidak boleh membuka koneksi Socket.IO |
| `NEXT_PUBLIC_ADMIN_LIVE` | Isi `polling` bila hosting membatasi permintaan bersamaan: layar admin bertanya tiap 2 detik, wasit dan monitor tetap realtime |
| `PUBLIC_LIVE_MODE` | Saklar darurat skor live penonton untuk semua turnamen: `NORMAL` (bawaan), `SLOW`, atau `PAUSED` |
| `OPEN_REGISTRATION` | `true` membuka pendaftaran akun untuk siapa pun; bawaan: hanya lewat link undangan |
| `PLATFORM_OWNER_EMAILS` | Email akun yang boleh membuat komunitas baru, dipisah koma; kosong: semua akun boleh |

Setelah mengubah konfigurasi API atau Socket.IO, mulai ulang kedua server pengembangan.

## Perintah penting

```powershell
# Kualitas kode
npm run typecheck
npm run lint
npm test

# Database
npm run db:up
npm run db:migrate
npm run db:test
npm run db:down

# Build produksi
npm run build
```

`npm run db:test` menerapkan migrasi ke database pengujian lalu menjalankan pengujian integrasi database. Jangan gunakan database utama sebagai `TEST_DATABASE_URL`.

## Struktur proyek

```text
apps/
  api/          Express API, autentikasi, realtime, dan use case
  web/          Next.js untuk admin, wasit, monitor, dan publik
packages/
  domain/       Aturan turnamen murni dan deterministik
  contracts/    Skema Zod serta tipe data bersama
  database/     Skema Drizzle, migrasi, repository, dan seed
docs/
  panduan/      Panduan penggunaan dan deployment VPS
  architecture/ Arsitektur serta keputusan teknis
  api/          Kontrak endpoint dan realtime
  domain/       Aturan skor, klasemen, grup, dan bagan
```

## Dokumentasi lanjut

- [Status implementasi](docs/development/current-status.md)
- [Arsitektur](docs/architecture/architecture.md)
- [Desain API](docs/api/api-design.md)
- [Aturan turnamen](docs/domain/tournament-rules.md)
- [Panduan deployment VPS](docs/panduan/deploy-vps.md)
- [Panduan penggunaan CourtControl](docs/panduan/Panduan-Penggunaan-CourtControl.pdf)
